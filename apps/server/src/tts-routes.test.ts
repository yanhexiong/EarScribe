import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultModelSettings, parseWavDurationMs, saveModelSettings } from '@listening/runtime';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { speechMp3Frames, speechWav } from '../../../tests/fixtures/speech-audio.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildServerForTest>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-tts-route-'));
  built = await buildServerForTest({ dataDir: dir, serveWeb: false });
  vi.stubEnv('LISTENING_FFPROBE_BIN', join(dir, 'missing-ffprobe.exe'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
});

function configureTts() {
  const settings = defaultModelSettings();
  settings.providers.push({
    id: 'tts-fixture',
    name: 'Local synthesis',
    protocol: 'openai-speech',
    baseURL: 'http://127.0.0.1:9991/v1',
    apiKey: '',
    models: [{ id: 'fixture-kokoro', capabilities: ['tts'], voice: 'coral' }],
  });
  settings.features.tts = { providerId: 'tts-fixture', model: 'fixture-kokoro' };
  saveModelSettings(dir, settings);
}

function createMaterial() {
  const lines = ['A bright morning.', 'An excluded note.', 'They opened the door.'];
  return built.runtime.app.createMaterial({
    title: 'Isolated speech fixture',
    initialText: lines.join('\n'),
    initialSegments: lines.map((text, index) => {
      const start = lines.slice(0, index).reduce((total, line) => total + line.length + 1, 0);
      return {
        text,
        textStartOffset: start,
        textEndOffset: start + text.length,
        excludedFromExercises: index === 1,
      };
    }),
  });
}

it('validates speak input and streams WAV bytes through a configured keyless model', async () => {
  const request = (payload: unknown) =>
    built.server.inject({
      method: 'POST',
      url: '/api/v1/tts/speak',
      payload: JSON.stringify(payload),
      headers: { 'content-type': 'application/json' },
    });
  expect((await request({ text: '  ' })).statusCode).toBe(400);
  expect((await request({ text: 'x'.repeat(601) })).statusCode).toBe(400);
  expect((await request({ text: 'Read this.', speed: 2.1 })).statusCode).toBe(400);
  expect((await request({ text: 'Read this.' })).statusCode).toBe(422);
  configureTts();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      new Response(speechWav(500), { headers: { 'content-type': 'application/audio' } }),
    );
  const response = await request({ text: '  Read this. ', speed: 1.15, voice: 'nova' });
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toBe('audio/wav');
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(parseWavDurationMs(response.rawPayload)).toBe(500);
  expect(fetch.mock.calls[0]?.[0]).toBe('http://127.0.0.1:9991/v1/audio/speech');
  expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body as string)).toMatchObject({
    input: 'Read this.',
    speed: 1.15,
    voice: 'nova',
  });
});

it('attaches audio without FFprobe and saves only the spoken ranges without confirming the transcript', async () => {
  configureTts();
  const detail = createMaterial();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(speechWav(400)))
    .mockResolvedValueOnce(new Response(speechWav(600)));
  const url = `/api/v1/materials/${detail.material.id}/tts`;
  const response = await built.server.inject({
    method: 'POST',
    url,
    payload: { revisionId: detail.revision!.id },
  });
  expect(response.statusCode, response.body).toBe(200);
  const updated = response.json().data;
  expect(updated.material).toMatchObject({ mediaId: expect.any(String), durationMs: 1320 });
  expect(updated.revision).toMatchObject({
    id: detail.revision!.id,
    version: detail.revision!.version + 1,
    status: 'draft',
  });
  expect(updated.segments).toMatchObject([
    { id: detail.segments[0]!.id, timeStartMs: 0, timeEndMs: 400, alignmentStatus: 'aligned' },
    { id: detail.segments[1]!.id, timeStartMs: null, timeEndMs: null, excludedFromExercises: true },
    { id: detail.segments[2]!.id, timeStartMs: 720, timeEndMs: 1320, alignmentStatus: 'aligned' },
  ]);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(init?.body as string).input)).toEqual([
    'A bright morning.',
    'They opened the door.',
  ]);
  expect(await readdir(join(dir, 'tmp'))).toEqual([]);
  expect((await built.server.inject({ method: 'POST', url })).statusCode).toBe(409);
});

it('uses MP3 frame durations when the gateway supplies only MP3 and FFprobe is unavailable', async () => {
  configureTts();
  const detail = createMaterial();
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 415 }))
    .mockResolvedValueOnce(new Response(speechMp3Frames(10)))
    .mockResolvedValueOnce(new Response(speechMp3Frames(15)));
  const response = await built.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${detail.material.id}/tts`,
  });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().data.material.durationMs).toBe(653);
  expect(
    response.json().data.segments.map((segment: { timeEndMs: number | null }) => segment.timeEndMs),
  ).toEqual([261, null, 653]);
  expect(
    fetch.mock.calls.map(([, init]) => JSON.parse(init?.body as string).response_format),
  ).toEqual(['wav', 'mp3', 'mp3']);
});

it('rolls back a staged audio file when the source revision changes during synthesis', async () => {
  configureTts();
  const detail = createMaterial();
  vi.spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async () => {
      built.runtime.app.updateRevision(detail.revision!.id, detail.revision!.version, {
        correctedText: detail.revision!.correctedText,
        segments: detail.segments,
      });
      return new Response(speechWav(400));
    })
    .mockResolvedValueOnce(new Response(speechWav(400)));
  const response = await built.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${detail.material.id}/tts`,
  });
  expect(response.statusCode).toBe(409);
  expect(built.runtime.app.getMaterialDetail(detail.material.id).material.mediaId).toBeNull();
  expect(built.runtime.store.list('media')).toEqual([]);
  expect(await readdir(join(dir, 'media'))).toEqual([]);
  expect(await readdir(join(dir, 'tmp'))).toEqual([]);
});

it('patches only the editable material metadata and validates field bounds', async () => {
  const detail = createMaterial();
  const url = `/api/v1/materials/${detail.material.id}`;
  const before = (await built.server.inject(url)).json().data;
  const patch = (payload: object) => built.server.inject({ method: 'PATCH', url, payload });
  expect((await patch({ title: '   ' })).statusCode).toBe(400);
  expect((await patch({ series: 's'.repeat(141) })).statusCode).toBe(400);
  expect((await patch({ mediaId: 'unapproved' })).statusCode).toBe(400);
  const response = await patch({
    title: '  Revised material ',
    series: '  Story time ',
    chapter: null,
    narrator: ' Alice ',
    difficulty: '   ',
  });
  expect(response.statusCode).toBe(200);
  expect(response.json().data).toMatchObject({
    material: {
      id: detail.material.id,
      title: 'Revised material',
      series: 'Story time',
      chapter: null,
      narrator: 'Alice',
      difficulty: null,
      mediaId: null,
    },
    revision: before.revision,
    segments: before.segments,
  });
});

it('reads the original review sentence on the server and returns only speech audio before submission', async () => {
  configureTts();
  const { app, store } = built.runtime;
  const text = 'They found a silver compass beside the road.';
  const answer = 'silver compass';
  const material = app.createMaterial({
    title: 'Review fixture',
    mediaId: 'fixture-media',
    durationMs: 1500,
    initialText: text,
    initialSegments: [
      {
        text,
        textStartOffset: 0,
        textEndOffset: text.length,
        timeStartMs: 0,
        timeEndMs: 1500,
        alignmentStatus: 'manual',
      },
    ],
  });
  app.publishRevision(material.revision!.id, material.revision!.version);
  const segment = material.segments[0]!;
  const exercise = app.createExerciseDraft({
    materialId: material.material.id,
    materialRevisionId: material.revision!.id,
    title: 'Review source',
    segmentIds: [segment.id],
    blanks: [
      {
        segmentId: segment.id,
        startOffset: text.indexOf(answer),
        endOffset: text.indexOf(answer) + answer.length,
      },
    ],
  });
  app.publishExerciseVersion(exercise.exerciseVersion.id, exercise.exerciseVersion.version);
  app.createLearningItem({
    exerciseVersionId: exercise.exerciseVersion.id,
    blankId: exercise.blanks[0]!.id,
    favorite: true,
  });
  store.run(
    (state) => {
      state.materials[0]!.mediaId = null;
    },
    { aggregate: 'material', id: material.material.id },
  );

  const due = await built.server.inject('/api/v1/reviews/due');
  const [card] = due.json().data;
  expect(due.body).not.toContain(answer);
  expect(card.segment.clozeText).toContain('{{blank:');
  expect(card).not.toHaveProperty('targetText');
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(speechWav(500)));
  const response = await built.server.inject({
    method: 'POST',
    url: `/api/v1/reviews/${card.card.id}/speak`,
  });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.headers['content-type']).toBe('audio/wav');
  expect(parseWavDurationMs(response.rawPayload)).toBe(500);
  expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body as string).input).toBe(text);
  expect(
    (await built.server.inject({ method: 'POST', url: '/api/v1/reviews/missing/speak' }))
      .statusCode,
  ).toBe(404);
});
