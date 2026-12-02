import { expect, test, type Route } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { mockTranscriptCapabilities, openOcrDialog } from './transcript-workspace-fixtures';

function audio() {
  const rate = 8000;
  const samples = rate * 8;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

const ok = (route: Route, data: unknown) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) });

test('OCR task details load on demand and retain Chinese cleanup and timing evidence', async ({
  page,
}) => {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '字幕区域清洗证据',
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:08,000\nA visible English sentence.\n',
      audio: { name: 'ocr-evidence.wav', mimeType: 'audio/wav', buffer: audio() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data;
  await mockTranscriptCapabilities(page);
  await page.route(`**/api/v1/materials/${materialId}/video-source`, (route) =>
    ok(route, {
      materialId,
      status: 'ready',
      reason: null,
      width: 1280,
      height: 720,
      durationMs: 8000,
      sourceUrl: null,
      fetchJobId: null,
    }),
  );
  await page.route(`**/api/v1/materials/${materialId}/video-source/frame**`, (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaGj4DwAFhAKAjM1mJgAAAABJRU5ErkJggg==',
        'base64',
      ),
    }),
  );
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, async (route) => {
    const input = route.request().postDataJSON();
    await ok(route, {
      engine: input.engine,
      warnings: [],
      performance: { elapsedMs: 140, processedFrames: 1, secondsPerFrame: 0.14 },
      frames: input.timestampsMs.map((atMs: number) => ({
        atMs,
        cropUrl: null,
        lines: [
          { text: 'A visible English sentence.', language: 'en', confidence: 0.9, kept: true },
        ],
      })),
    });
  });

  let startedInput: Record<string, unknown> | null = null;
  const now = new Date().toISOString();
  const running: TaskRecord = {
    id: 'round19-ocr-evidence-task',
    type: 'subtitle_ocr',
    status: 'running',
    stage: '逐帧识别',
    input: { materialId },
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  const sha = 'c9567efbe9c1' + '0123456789abcdef'.repeat(3) + '0123';
  const completed: TaskRecord = {
    ...running,
    status: 'needs_review',
    stage: '请校对原文与句子播放时间',
    checkpoints: {
      ocrCleanup: {
        version: 'local-cleanup-v1',
        removed: [{ atMs: 4200, text: 'HomeKit', reason: 'outside_bilingual_caption_band' }],
        repairs: [],
        mergedVariants: 0,
      },
      subtitleDeduplication: {
        version: 'temporal-v3',
        changes: [],
      },
      subtitleWordVotes: { version: 'word-v1', changes: [] },
    },
    output: {
      revisionId: 'round19-ocr-evidence-revision',
      cueCount: 3,
      segmentCount: 2,
      lowConfidenceCount: 1,
      translationCount: 1,
      timingReviewCount: 1,
      listeningReviewCount: 0,
      alignmentEngine: 'wav2vec2-base-960h-onnx-int8-v3-c9567efbe9c1',
      alignmentModelSha256: sha,
      warnings: [],
    },
  };
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr`, async (route) => {
    startedInput = route.request().postDataJSON();
    await ok(route, running);
  });
  let taskDetailReads = 0;
  await page.route(taskReadRoute(completed.id), async (route) => {
    if (new URL(route.request().url()).searchParams.get('view') === 'summary') {
      await ok(route, taskSummary(completed));
      return;
    }
    taskDetailReads += 1;
    await ok(route, completed);
  });
  await page.route(
    (url) => new URL(url).pathname === '/api/v1/jobs',
    (route) => ok(route, []),
  );

  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const dialog = await openOcrDialog(page);
  await expect(dialog.getByRole('button', { name: '开始识别' })).toBeEnabled();
  await dialog.getByRole('button', { name: '开始识别' }).click();
  await expect(dialog).toBeHidden();
  expect(startedInput).toMatchObject({ engine: 'local_bilingual', materialId });

  const details = page.locator('.transcript-ocr-result-details');
  await expect(details).toContainText('识别与清洗详情');
  await expect(page.locator('.transcript-task-banner')).toContainText('2 句');
  await expect(page.locator('.transcript-task-banner')).toContainText('1 句识别把握较低');
  await expect(page.locator('.transcript-task-banner')).toContainText('1 句带中文翻译');
  expect(taskDetailReads).toBe(0);

  await details.locator('summary').click();
  await expect.poll(() => taskDetailReads).toBe(1);
  await expect(details).toContainText('字幕双语区域之外的背景文字');
  await expect(details).toContainText('00:04.2');
  await expect(details).toContainText('HomeKit');
  await expect(details).toContainText('音频定位：1 句待试听确认');
  await expect(details).toContainText('本地英文对齐（CTC）');
  await expect(details).toContainText('模型 c9567efbe9c1');
});
