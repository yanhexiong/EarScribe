import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServerForTest } from '../../../tests/helpers/server.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';
import { defaultAdapters, JobRunner } from '../../worker/src/runner.js';
import { isCompanionDownloadPath } from './companion-tickets.js';

let dir: string;
let built: Awaited<ReturnType<typeof buildServerForTest>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-subrip-'));
  built = await buildServerForTest({ dataDir: dir, serveWeb: false });
});

afterEach(async () => {
  await built.server.close();
  await rm(dir, { recursive: true, force: true });
});

function material() {
  return built.runtime.app.createMaterial({
    title: '字幕 > Demo',
    initialText: 'First line.\nSecond line.\nNo timings.',
    initialSegments: [
      {
        text: 'First line.',
        textStartOffset: 0,
        textEndOffset: 11,
        timeStartMs: 123,
        timeEndMs: 2456,
        alignmentStatus: 'manual',
      },
      {
        text: 'Second line.',
        textStartOffset: 12,
        textEndOffset: 24,
        timeStartMs: 4010,
        timeEndMs: 6754,
        alignmentStatus: 'manual',
        excludedFromExercises: true,
      },
      { text: 'No timings.', textStartOffset: 25, textEndOffset: 36 },
    ],
  });
}

it('offers immediate source export and gates translated modes without calling a provider', async () => {
  const { revision } = material();
  const endpoint = `/api/v1/revisions/${revision!.id}/subtitle-export`;
  const preview = await built.server.inject(`${endpoint}/bilingual-zh-en`);
  expect(preview.json().data).toMatchObject({
    cueCount: 2,
    skippedCount: 1,
    missingTranslationCount: 2,
    modelConfigured: false,
    sample: '',
  });
  const source = await built.server.inject(`${endpoint}/source/utf8/download`);
  expect(source.statusCode).toBe(200);
  expect(source.headers['content-type']).toBe('application/x-subrip; charset=utf-8');
  expect(source.headers['content-disposition']).toContain(
    "filename*=UTF-8''%E5%AD%97%E5%B9%95%20%20%20Demo-source.srt",
  );
  expect(source.rawPayload).toEqual(
    Buffer.from(
      '1\r\n00:00:00,123 --> 00:00:02,456\r\nFirst line.\r\n\r\n2\r\n00:00:04,010 --> 00:00:06,754\r\nSecond line.\r\n',
    ),
  );
  const bom = await built.server.inject(`${endpoint}/source/utf8-bom/download`);
  expect(bom.rawPayload).toEqual(
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), source.rawPayload]),
  );
  expect((await built.server.inject(`${endpoint}/translation/utf8/download`)).statusCode).toBe(409);
  expect((await built.server.inject(`${endpoint}/unknown`)).statusCode).toBe(400);
  expect((await built.server.inject(`${endpoint}/source/ascii/download`)).statusCode).toBe(400);
  expect(
    (await built.server.inject('/api/v1/revisions/missing/subtitle-export/source')).statusCode,
  ).toBe(404);
  expect(isCompanionDownloadPath(`${endpoint.slice(7)}/source/utf8-bom/download`)).toBe(true);
  expect(isCompanionDownloadPath(`${endpoint.slice(7)}/source/ascii/download`)).toBe(false);
});

it('downloads bilingual SRT after explicitly queueing exact missing cue IDs through the existing mocked model task', async () => {
  const { revision, segments } = material();
  const root = `/api/v1/revisions/${revision!.id}`;
  const endpoint = `${root}/subtitle-export/bilingual-zh-en`;
  const saved = await built.server.inject({
    method: 'PUT',
    url: `${root}/translations/${segments[0]!.id}`,
    payload: { text: '人工译文。', expectedVersion: null },
  });
  expect(saved.statusCode).toBe(200);

  configureTestModels(dir, { text: { baseURL: 'https://fixture-model.invalid/v1' } });
  const adapters = defaultAdapters(dir);
  const generateStructured = vi.fn(async () => ({
    data: { text: '补全译文。' },
    model: 'fixture-text',
    responseId: null,
    finishReason: 'stop',
    usage: null,
  }));
  adapters.text = () => ({ kind: 'text', generateStructured });
  const preview = (await built.server.inject(endpoint)).json().data;
  expect(preview).toMatchObject({
    modelConfigured: true,
    missingTranslationCount: 1,
    missingSegmentIds: [segments[1]!.id],
    sample: '1\r\n00:00:00,123 --> 00:00:02,456\r\n人工译文。\r\nFirst line.\r\n',
  });
  expect(generateStructured).not.toHaveBeenCalled();
  const queued = await built.server.inject({
    method: 'POST',
    url: `${root}/translations/generate`,
    payload: { scope: 'missing', includeExcluded: true, segmentIds: preview.missingSegmentIds },
  });
  expect(queued.statusCode).toBe(200);
  await new JobRunner(built.runtime, adapters).runOnce();
  expect(built.runtime.jobs.get(queued.json().data.id)?.status).toBe('succeeded');
  expect(generateStructured).toHaveBeenCalledTimes(1);
  const download = await built.server.inject(`${endpoint}/utf8/download`);
  expect(download.statusCode).toBe(200);
  expect(download.body).toBe(
    '1\r\n00:00:00,123 --> 00:00:02,456\r\n人工译文。\r\nFirst line.\r\n\r\n2\r\n00:00:04,010 --> 00:00:06,754\r\n补全译文。\r\nSecond line.\r\n',
  );
});

it('keeps unusable manual translations out of the model scope and rejects an entirely untimed revision', async () => {
  const { revision, segments } = material();
  const root = `/api/v1/revisions/${revision!.id}`;
  await built.server.inject({
    method: 'PUT',
    url: `${root}/translations/${segments[0]!.id}`,
    payload: { text: '<i></i>', expectedVersion: null },
  });
  const preview = (await built.server.inject(`${root}/subtitle-export/translation`)).json().data;
  expect(preview).toMatchObject({
    missingTranslationCount: 2,
    invalidTranslationCount: 1,
    missingSegmentIds: [segments[1]!.id],
  });

  const untimed = built.runtime.app.createMaterial({
    title: 'Untimed',
    initialText: 'One line.',
    initialSegments: [{ text: 'One line.', textStartOffset: 0, textEndOffset: 9 }],
  });
  const url = `/api/v1/revisions/${untimed.revision!.id}/subtitle-export/source`;
  expect((await built.server.inject(url)).json().data).toMatchObject({
    cueCount: 0,
    skippedCount: 1,
  });
  expect((await built.server.inject(url + '/utf8/download')).statusCode).toBe(409);
});
