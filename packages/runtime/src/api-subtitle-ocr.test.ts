import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiSubtitleOcrEngine, createConfiguredSubtitleOcrEngine } from './api-subtitle-ocr.js';
import { createOpenAICompatibleTextProvider, type TextProvider } from '@listening/providers';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';

const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
function response(data: unknown) {
  return new Response(
    JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }],
    }),
  );
}
it('uses configured API with ordered images, English instructions, and no invented confidence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-api-ocr-'));
  dirs.push(dir);
  configureTestModels(dir, {
    text: {
      baseURL: 'https://vision.test/v1/chat/completions',
      apiKey: 'fixture-key',
      model: 'fixture-vision',
    },
  });
  const fetcher = vi.fn(async () =>
    response({
      frames: [
        { index: 1, englishLines: [], chineseLines: [], backgroundLines: [] },
        {
          index: 0,
          englishLines: ["But, now that's no longer profitable,"],
          chineseLines: ['但是，现在已不再盈利。'],
          backgroundLines: ['https://example.com', 'SHIRT LOGO'],
        },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const engine = createConfiguredSubtitleOcrEngine(dir, 'api');
  expect(engine.name).toContain('画面字幕识别 API');
  const result = await engine.recognizeBatch!([Buffer.from('image0'), Buffer.from('image1')]);
  expect(engine.restoreSpacing).toBe(false);
  expect(result).toEqual([
    [
      { text: "But, now that's no longer profitable,", confidence: null },
      { text: '但是，现在已不再盈利。', confidence: null },
    ],
    [],
  ]);
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://vision.test/v1/chat/completions');
  const request = JSON.parse(init.body as string);
  expect(request.model).toBe('fixture-vision');
  expect(request.response_format).toMatchObject({
    type: 'json_schema',
    json_schema: { name: 'subtitle_frames', strict: true },
  });
  expect(request.messages[0].content).toContain('English subtitles');
  expect(request.messages[1].content.slice(1)).toEqual(
    ['image0', 'image1'].map((text) => ({
      type: 'image_url',
      image_url: {
        url: 'data:image/jpeg;base64,' + Buffer.from(text).toString('base64'),
        detail: 'high',
      },
    })),
  );
});
it('fails clearly without configuration and does not start a local fallback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-api-ocr-'));
  dirs.push(dir);
  expect(() => createConfiguredSubtitleOcrEngine(dir, 'api')).toThrow('画面字幕识别未配置');
});
it('defaults to local bilingual even when a paid vision model is configured', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'listening-local-default-'));
  dirs.push(dir);
  configureTestModels(dir, { text: { model: 'paid-model', apiKey: 'fixture-key' } });
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const engine = createConfiguredSubtitleOcrEngine(dir);
  expect(engine.name).toContain('中文');
  expect(fetcher).not.toHaveBeenCalled();
  engine.close?.();
});
it.each([
  {
    frames: [
      { index: 0, englishLines: [], chineseLines: [], backgroundLines: [] },
      { index: 0, englishLines: [], chineseLines: [], backgroundLines: [] },
    ],
  },
  { frames: [{ index: 0, englishLines: [], chineseLines: [], backgroundLines: [] }] },
  {
    frames: [
      { index: 0, englishLines: [], chineseLines: [], backgroundLines: [] },
      { index: 2, englishLines: [], chineseLines: [], backgroundLines: [] },
    ],
  },
  {
    frames: [
      { index: 0, englishLines: [12], chineseLines: [], backgroundLines: [] },
      { index: 1, englishLines: [], chineseLines: [], backgroundLines: [] },
    ],
  },
])(
  'rejects malformed/missing/duplicate frame output instead of shifting timestamps: %j',
  async (data) => {
    const provider = { generateStructured: async () => ({ data }) } as unknown as TextProvider;
    await expect(
      new ApiSubtitleOcrEngine(provider, 'fixture').recognizeBatch([
        Buffer.from('a'),
        Buffer.from('b'),
      ]),
    ).rejects.toThrow('画面编号');
  },
);
it('propagates API failures and cancellation without retries or local fallback', async () => {
  const fetcher = vi.fn(async () => new Response('{}', { status: 429 }));
  const provider = createOpenAICompatibleTextProvider(
    { baseUrl: 'https://vision.test/v1', apiKey: 'fixture', model: 'vision' },
    fetcher,
  );
  const engine = new ApiSubtitleOcrEngine(provider, 'fixture');
  await expect(engine.recognizeBatch([Buffer.from('a')])).rejects.toMatchObject({
    status: 429,
    retryable: true,
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  const controller = new AbortController();
  controller.abort(new Error('Stopped'));
  await expect(engine.recognizeBatch([Buffer.from('a')], controller.signal)).rejects.toThrow(
    'Stopped',
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('passes active cancellation through to the network request', async () => {
  const controller = new AbortController();
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    controller.abort(new Error('Stopped'));
    expect(init?.signal?.aborted).toBe(true);
    return response({
      frames: [{ index: 0, englishLines: [], chineseLines: [], backgroundLines: [] }],
    });
  });
  const provider = createOpenAICompatibleTextProvider(
    { baseUrl: 'https://vision.test/v1', apiKey: 'fixture', model: 'vision' },
    fetcher,
  );
  await expect(
    new ApiSubtitleOcrEngine(provider, 'fixture').recognizeBatch(
      [Buffer.from('a')],
      controller.signal,
    ),
  ).rejects.toThrow('Stopped');
});

it('rejects missing language channels', async () => {
  for (const frame of [{ index: 0, englishLines: ['Hello.'], chineseLines: [] }]) {
    const provider = {
      generateStructured: async () => ({ data: { frames: [frame] } }),
    } as unknown as TextProvider;
    await expect(
      new ApiSubtitleOcrEngine(provider, 'fixture').recognizeBatch([Buffer.from('a')]),
    ).rejects.toThrow('画面编号');
  }
});
it('reports invalid provider JSON instead of treating it as subtitle text', async () => {
  const provider = createOpenAICompatibleTextProvider(
    { baseUrl: 'https://vision.test/v1', apiKey: 'fixture', model: 'vision' },
    async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{broken JSON' } }] })),
  );
  await expect(
    new ApiSubtitleOcrEngine(provider, 'fixture').recognizeBatch([Buffer.from('a')]),
  ).rejects.toThrow('valid JSON');
});

it('repairs language channels per line without discarding valid frames', async () => {
  const provider = {
    generateStructured: async () => ({
      data: {
        frames: [
          {
            index: 0,
            englishLines: ['Hello world.', '你好 RTX'],
            chineseLines: ['RTX 4090', '你好 RTX'],
            backgroundLines: [],
          },
        ],
      },
    }),
  } as unknown as TextProvider;
  const engine = new ApiSubtitleOcrEngine(provider, 'fixture');
  expect(await engine.recognizeBatch([Buffer.from('a')])).toEqual([
    [
      { text: 'Hello world.', confidence: null },
      { text: '你好 RTX', confidence: null },
    ],
  ]);
  expect(engine.drainWarnings()).toHaveLength(2);
  expect(engine.drainWarnings()).toHaveLength(0);
});
