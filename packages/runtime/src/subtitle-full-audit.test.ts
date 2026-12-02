import { expect, it, vi } from 'vitest';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import ffmpeg from '@ffmpeg-installer/ffmpeg';
import { runTool } from './index.js';
import { auditFullSubtitleApi } from '../../../scripts/audit-subtitle-ocr-full.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';
vi.mock('../../../apps/worker/src/runner.js', async (original) => {
  const actual = await original<typeof import('../../../apps/worker/src/runner.js')>();
  return {
    ...actual,
    defaultAdapters: (dir: string) => ({
      ...actual.defaultAdapters(dir),
      acousticAligner: {
        align: async () => {
          throw new Error('Offline test: no acoustic engine');
        },
      },
    }),
  };
});
it('runs isolated full audit through transient recovery, records actual sends and saves subtitle translations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'full-audit-test-'));
  const out = join(dir, 'out');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  let calls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (++calls === 1) throw new TypeError('fetch failed');
      const images = JSON.parse(init!.body as string).messages[1].content.filter(
        (p: { type: string }) => p.type === 'image_url',
      );
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  frames: images.map((_: unknown, index: number) => ({
                    index,
                    englishLines: ['Hello world.'],
                    chineseLines: ['你好世界。'],
                    backgroundLines: [],
                  })),
                }),
              },
            },
          ],
        }),
      );
    }),
  );
  try {
    configureTestModels(dir, {
      text: {
        baseURL: 'https://fixture.test/v1',
        model: 'fixture',
        apiKey: 'SECRET_CANARY_NEVER_IN_OUTPUT',
      },
    });
    const audio = join(dir, 'audio.m4a'),
      video = join(dir, 'video.mp4');
    await runTool(ffmpeg.path, [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=5',
      '-c:a',
      'aac',
      audio,
    ]);
    await runTool(ffmpeg.path, [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x240:rate=4:duration=5',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      video,
    ]);
    await auditFullSubtitleApi([
      '--video',
      video,
      '--audio',
      audio,
      '--data-dir',
      dir,
      '--output',
      out,
      '--retry-transient',
      '--concurrency',
      '2',
      '--yes',
    ]);
    const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8'));
    const ledger = JSON.parse(await readFile(join(out, 'calls.json'), 'utf8'));
    const revision = JSON.parse(await readFile(join(out, 'revision.json'), 'utf8'));
    const recognitionPlan = JSON.parse(await readFile(join(out, 'recognition-plan.json'), 'utf8'));
    expect(recognitionPlan.sampledFrames).toBe(20);
    expect(recognitionPlan.selectedFrames).toBeGreaterThan(0);
    expect(recognitionPlan.selectedFrames).toBeLessThanOrEqual(20);
    expect(report.status).toBe('needs_review');
    expect(report.providerErrors[0].kind).toBe('network');
    expect(report.attemptMs).toHaveLength(1);
    expect(report.retryWaitMs).toBe(0);
    expect(ledger.retries.length).toBeGreaterThan(0);
    expect(ledger.requests).toBe(calls);
    expect(ledger.entries[0].status).toBeUndefined();
    expect(report.frames).toBe(20);
    expect(report.translationCount).toBe(1);
    expect(revision.translations[0]).toMatchObject({ text: '你好世界。', source: 'subtitle' });
    expect(JSON.parse(await readFile(join(out, 'alignment.json'), 'utf8'))).toBeNull();
    for (const name of await readdir(out))
      expect(await readFile(join(out, name), 'utf8')).not.toContain('SECRET_CANARY');
    expect(log.mock.calls.flat().join(' ')).not.toContain('SECRET_CANARY');
  } finally {
    log.mockRestore();
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
