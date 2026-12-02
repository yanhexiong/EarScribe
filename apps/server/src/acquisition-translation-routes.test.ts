import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { saveTranslation } from '@listening/domain';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { validateCompleteInput } from './task-input-validation.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildServerForTest>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-translation-acquisition-'));
  built = await buildServerForTest({ dataDir: dir, serveWeb: false });
});

afterEach(async () => {
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
});

const translation = {
  source: {
    kind: 'subtitle_file',
    fileName: 'zh.srt',
    text: '1\n00:00:00,000 --> 00:00:02,000\n我们听见鸟叫。',
  },
};

async function sendMultipart(url: string, fields: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const request = new Request('http://localhost', { method: 'POST', body: form });
  return built.server.inject({
    method: 'POST',
    url,
    headers: { 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  });
}

it('returns a follow-up translation task for synchronous transcript and material imports', async () => {
  const material = built.runtime.app.createMaterial({
    title: 'Existing audio',
    durationMs: 5000,
    mediaId: 'media-existing',
    initialText: 'Old transcript.',
    initialSegments: [
      { text: 'Old transcript.', textStartOffset: 0, textEndOffset: 'Old transcript.'.length },
    ],
  });
  const attached = await sendMultipart(`/api/v1/materials/${material.material.id}/transcript`, {
    expectedRevisionId: material.revision!.id,
    text: 'We hear birds.',
    translation: JSON.stringify(translation),
  });
  expect(attached.statusCode).toBe(200);
  const attachedData = attached.json().data;
  expect(attachedData.translationJobId).toBeTruthy();
  expect(built.runtime.jobs.get(attachedData.translationJobId)).toMatchObject({
    type: 'translation_import',
    input: { revisionId: attachedData.revisionId, source: translation.source },
  });

  const imported = await sendMultipart('/api/v1/materials/import', {
    title: 'Pasted transcript',
    format: 'text',
    text: 'A new spoken sentence.',
    translation: JSON.stringify(translation),
  });
  expect(imported.statusCode).toBe(200);
  const importedData = imported.json().data;
  expect(importedData.translationJobId).toBeTruthy();
  expect(built.runtime.jobs.get(importedData.translationJobId)).toMatchObject({
    type: 'translation_import',
    input: { revisionId: importedData.revisionId, source: translation.source },
  });
});

it('persists optional translation inputs on URL and multipart local acquisition tasks', async () => {
  const url = await built.server.inject({
    method: 'POST',
    url: '/api/v1/imports/url',
    payload: {
      url: 'https://example.test/lesson.mp3',
      kind: 'audio',
      translation,
    },
  });
  expect(url.statusCode).toBe(202);
  const urlJob = built.runtime.jobs.get(url.json().data.jobId)!;
  expect(urlJob.input.translation).toEqual({ ...translation, overwrite: 'empty_only' });

  const local = await sendMultipart('/api/v1/imports/local', {
    title: 'Audio lesson',
    text: 'We are learning.',
    format: 'text',
    translation: JSON.stringify(translation),
  });
  expect(local.statusCode).toBe(202);
  const localJob = built.runtime.jobs.get(local.json().data.jobId)!;
  expect(localJob.input.translation).toEqual({ ...translation, overwrite: 'empty_only' });
});

it('passes keepTranslations=false through synchronous revision creation and source task validation', async () => {
  const material = built.runtime.app.createMaterial({
    title: 'Do not carry forward',
    initialText: 'A retained sentence.',
    initialSegments: [{ text: 'A retained sentence.', textStartOffset: 0, textEndOffset: 20 }],
  });
  const sourceSegment = material.segments[0]!;
  built.runtime.store.run(
    (state) =>
      saveTranslation(
        state,
        material.revision!.id,
        sourceSegment.id,
        '保留的译文。',
        'user',
        null,
        new Date().toISOString(),
      ),
    { aggregate: 'revision', id: material.revision!.id },
  );

  const response = await built.server.inject({
    method: 'POST',
    url: `/api/v1/materials/${material.material.id}/revisions`,
    payload: {
      correctedText: 'Another sentence.',
      segments: [{ text: 'Another sentence.', textStartOffset: 0, textEndOffset: 17 }],
      keepTranslations: false,
    },
  });
  expect(response.statusCode).toBe(200);
  expect(response.json().data.translationCarryover).toEqual({ carriedCount: 0, droppedCount: 1 });

  const localSpeech = validateCompleteInput(built.runtime, 'local_transcribe', {
    materialId: material.material.id,
    modelId: 'small.en',
    startMs: 0,
    endMs: 1000,
    keepTranslations: false,
  });
  expect(localSpeech.keepTranslations).toBe(false);
  const alignment = validateCompleteInput(built.runtime, 'align', {
    materialId: material.material.id,
    transcribe: true,
    keepTranslations: false,
  });
  expect(alignment.keepTranslations).toBe(false);
});
