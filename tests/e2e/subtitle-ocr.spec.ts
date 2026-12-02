import { expect, test, type Page, type Route } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';
import type { TaskRecord, TranscriptCapabilities } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import {
  configuredTranscriptCapabilities,
  mockTranscriptCapabilities,
  openOcrDialog,
} from './transcript-workspace-fixtures';

const frame = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaGj4DwAFhAKAjM1mJgAAAABJRU5ErkJggg==',
  'base64',
);

function sampleAudio() {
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

async function createMaterial(page: Page, title: string) {
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title,
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:08,000\nWe have two dogs.\n',
      audio: { name: 'ocr.wav', mimeType: 'audio/wav', buffer: sampleAudio() },
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data.materialId as string;
}

function capabilities(options?: { local?: boolean; api?: boolean }): TranscriptCapabilities {
  return {
    ...configuredTranscriptCapabilities,
    ocr: {
      local: {
        configured: options?.local ?? true,
        reason: options?.local === false ? '本地 OCR 未安装。' : null,
      },
      api: {
        configured: options?.api ?? true,
        model: options?.api === false ? null : 'fixture-vision',
      },
      performance: null,
    },
  };
}

async function mockOcrMaterial(page: Page, materialId: string, capability: TranscriptCapabilities) {
  await mockTranscriptCapabilities(page, capability);
  await page.route(`**/api/v1/materials/${materialId}/video-source`, (route) =>
    ok(route, {
      materialId,
      status: 'ready',
      reason: null,
      width: 1280,
      height: 720,
      durationMs: 8000,
      sourceUrl: 'https://www.bilibili.com/video/BV1example/',
      fetchJobId: null,
    }),
  );
  await page.route(`**/api/v1/materials/${materialId}/video-source/frame**`, (route) =>
    route.fulfill({ contentType: 'image/png', body: frame }),
  );
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/detect-region`, (route) =>
    ok(route, {
      region: { top: 0.72, bottom: 1, left: 0.1, right: 0.9 },
      confidence: 0.92,
      sampledFrames: 12,
      framesWithText: 10,
      warnings: [],
    }),
  );
}

function taskFixture(id: string, materialId: string, status: TaskRecord['status']): TaskRecord {
  const now = new Date().toISOString();
  return {
    id,
    type: 'subtitle_ocr',
    status,
    stage: status === 'succeeded' ? '完成' : status === 'failed' ? '识别失败' : '识别字幕',
    input: { materialId },
    ...(status === 'failed' ? { error: '视觉模型暂时不可用，请检查模型设置后重试。' } : {}),
    ...(status === 'succeeded'
      ? {
          output: {
            revisionId: 'revision_ocr_result',
            cueCount: 3,
            segmentCount: 2,
            lowConfidenceCount: 0,
            translationCount: 2,
            warnings: [],
          },
        }
      : {}),
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
}

test('local OCR previews one frame, offers six-frame inspection, then starts a task', async ({
  page,
}) => {
  const materialId = await createMaterial(page, '画面字幕识别');
  await mockOcrMaterial(page, materialId, capabilities());
  const previews: Array<Record<string, any>> = [];
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, async (route) => {
    const input = route.request().postDataJSON();
    previews.push(input);
    await ok(route, {
      engine: input.engine,
      warnings: [],
      performance: {
        elapsedMs: 240,
        processedFrames: input.timestampsMs.length,
        secondsPerFrame: 0.24,
      },
      frames: input.timestampsMs.map((atMs: number, index: number) => ({
        atMs,
        cropUrl: null,
        lines:
          index === 0
            ? [
                { text: 'Channel watermark', language: 'en', confidence: 0.8, kept: false },
                { text: 'We have two dogs.', language: 'en', confidence: 0.94, kept: true },
                {
                  text: '我们有两条狗。',
                  language: 'zh',
                  confidence: 0.9,
                  kept: false,
                  translationEvidence: {
                    useAsTranslation: true,
                    needsReview: false,
                    reasons: [],
                  },
                },
              ]
            : [],
      })),
    });
  });

  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const dialog = await openOcrDialog(page);
  await expect(dialog.getByLabel('识别引擎')).toHaveAttribute('value', 'local_bilingual');
  await expect(dialog.getByLabel('试识别画面时间')).toHaveAttribute('max', '7999');
  await expect.poll(() => previews.length).toBe(1);
  expect(previews[0]!.timestampsMs).toHaveLength(1);
  expect(previews[0]!.timestampsMs[0]).toBeLessThan(8000);
  const firstPreview = dialog.locator('.transcript-ocr-dialog__preview-lines li');
  await expect(firstPreview.nth(0)).toContainText('We have two dogs.');
  await expect(firstPreview.nth(1)).toContainText('我们有两条狗。');
  await expect(firstPreview.nth(1)).toContainText('中文译文');
  await expect(firstPreview.nth(2)).toContainText('Channel watermark');
  await expect(firstPreview.nth(2)).toContainText('不进入原文');

  const presets = dialog.getByRole('group', { name: '常用字幕位置' });
  await presets.getByRole('button', { name: '底部单行' }).click();
  await expect.poll(() => previews.length).toBe(2);
  expect(previews[1]!.region.top).toBe(0.84);
  await expect(dialog.locator('.transcript-ocr-dialog__sample-list button')).toHaveCount(6);
  await dialog.getByRole('button', { name: '检查6帧识别结果' }).click();
  await expect.poll(() => previews.length).toBe(3);
  expect(previews[2]!.timestampsMs).toHaveLength(6);
  expect(previews[2]!.timestampsMs.every((atMs: number) => atMs < 8000)).toBe(true);
  await expect(dialog.getByRole('button', { name: '开始识别' })).toBeEnabled();

  await dialog.locator('.transcript-ocr-dialog__advanced summary').click();
  await expect(dialog.locator('.transcript-ocr-dialog__protection input').nth(0)).toHaveValue('80');
  await dialog.locator('.transcript-ocr-dialog__protection input').nth(0).fill('0');
  await dialog.locator('.transcript-ocr-dialog__protection input').nth(1).fill('250');
  await chooseStudioOption(dialog.getByLabel('取样频率'), '8');
  await chooseStudioOption(dialog.getByLabel('断句'), 'cue');

  let startedInput: Record<string, any> | null = null;
  const runningTask = taskFixture('ocr-local-task', materialId, 'running');
  const completedTask = {
    ...taskFixture('ocr-local-task', materialId, 'succeeded'),
    output: {
      revisionId: 'revision_ocr_result',
      cueCount: 3,
      segmentCount: 2,
      lowConfidenceCount: 0,
      translationCount: 2,
      warnings: [],
    },
  };
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr`, async (route) => {
    startedInput = route.request().postDataJSON();
    await ok(route, runningTask);
  });
  await page.route(taskReadRoute('ocr-local-task'), (route) =>
    ok(route, taskSummary(completedTask)),
  );
  await page.route(
    (url) => new URL(url).pathname === '/api/v1/jobs',
    (route) => ok(route, []),
  );
  await dialog.getByRole('button', { name: '开始识别' }).click();
  await expect(dialog).toBeHidden();
  expect(startedInput).toMatchObject({
    materialId,
    engine: 'local_bilingual',
    lineFilter: 'english',
    sampleFps: 8,
    segmentation: 'cue',
    timing: 'align',
    rangeStartMs: null,
    rangeEndMs: null,
    chineseAsTranslation: true,
    boundaryPadding: { startMs: 0, endMs: 250 },
  });
  await expect(page.locator('.transcript-task-banner')).toContainText(
    '识别已完成 · 生成 2 句 · 2 句带中文翻译',
  );
});

test('API OCR sends frames only after explicit action and waits for full-video calibration', async ({
  page,
}) => {
  const materialId = await createMaterial(page, '视觉 API 试识别');
  await mockOcrMaterial(page, materialId, capabilities({ local: false, api: true }));
  await page.route('**/api/v1/components/capabilities', (route) =>
    ok(route, [
      {
        id: 'subtitle-ocr',
        title: '本地画面字幕识别',
        status: 'missing',
        settingsPath: '/settings#components',
        dependencies: [
          {
            id: 'subtitle-ocr',
            title: '字幕 OCR 模型',
            componentId: 'subtitle-ocr',
            status: 'missing',
          },
        ],
      },
    ]),
  );
  const previews: Array<Record<string, any>> = [];
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, async (route) => {
    const input = route.request().postDataJSON();
    previews.push(input);
    await ok(route, {
      engine: 'mock-vision',
      warnings: [],
      performance: {
        elapsedMs: 180,
        processedFrames: input.timestampsMs.length,
        secondsPerFrame: 0.2,
      },
      frames: input.timestampsMs.map((atMs: number, index: number) => ({
        atMs,
        cropUrl: null,
        lines:
          index === 0
            ? [{ text: 'Visual subtitle example.', language: 'en', confidence: 0.91, kept: true }]
            : [],
      })),
    });
  });

  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const dialog = await openOcrDialog(page);
  await expect(dialog.getByLabel('识别引擎')).toHaveAttribute('value', 'local_bilingual');
  await expect(dialog.locator('.capability-gate')).toHaveAttribute('data-state', 'missing');
  await expect(dialog.getByRole('button', { name: '开始识别' })).toBeDisabled();
  await chooseStudioOption(dialog.getByLabel('识别引擎'), 'api');
  await page.waitForTimeout(500);
  expect(previews).toHaveLength(0);

  await dialog.getByRole('button', { name: '明确发送当前帧试识别' }).click();
  await expect.poll(() => previews.length).toBe(1);
  expect(previews[0]!.engine).toBe('api');
  expect(previews[0]!.timestampsMs).toEqual([0]);
  await expect(dialog.getByText('Visual subtitle example.')).toBeVisible();
  await expect(dialog.locator('.transcript-ocr-dialog__estimate')).toContainText(
    '视觉 API 整段速率待测',
  );

  await dialog.getByLabel('试识别画面时间').focus();
  await dialog.getByLabel('试识别画面时间').press('End');
  await expect(dialog.getByText('Visual subtitle example.')).toHaveCount(0);
  await page.waitForTimeout(450);
  expect(previews).toHaveLength(1);
  await dialog.getByRole('button', { name: '明确发送当前帧试识别' }).click();
  await expect.poll(() => previews.length).toBe(2);
  expect(previews[1]!.timestampsMs).toEqual([7900]);

  await dialog.getByRole('button', { name: '明确发送6帧试识别' }).click();
  await expect.poll(() => previews.length).toBe(3);
  expect(previews[2]!.timestampsMs).toHaveLength(6);
  expect(previews[2]!.timestampsMs.every((atMs: number) => atMs < 8000)).toBe(true);
});

test('failed OCR task banner shows a Chinese cause, task link and retry action', async ({
  page,
}) => {
  const materialId = await createMaterial(page, '字幕任务失败提示');
  await mockOcrMaterial(page, materialId, capabilities());
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, async (route) => {
    const input = route.request().postDataJSON();
    await ok(route, {
      engine: input.engine,
      warnings: [],
      performance: { elapsedMs: 100, processedFrames: 1, secondsPerFrame: 0.1 },
      frames: input.timestampsMs.map((atMs: number) => ({ atMs, cropUrl: null, lines: [] })),
    });
  });
  const failedTask = taskFixture('ocr-failed-task', materialId, 'failed');
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr`, (route) =>
    ok(route, { ...failedTask, status: 'running', error: undefined }),
  );
  await page.route(taskReadRoute('ocr-failed-task'), (route) =>
    new URL(route.request().url()).searchParams.get('view') === 'summary'
      ? ok(route, taskSummary(failedTask))
      : ok(route, failedTask),
  );
  await page.route(
    (url) => new URL(url).pathname === '/api/v1/jobs',
    (route) => ok(route, []),
  );

  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const dialog = await openOcrDialog(page);
  await expect(dialog.getByRole('button', { name: '开始识别' })).toBeEnabled();
  await dialog.getByRole('button', { name: '开始识别' }).click();
  await expect(dialog).toBeHidden();
  const banner = page.locator('.transcript-task-banner');
  await expect(banner).toContainText('视觉模型暂时不可用，请检查模型设置后重试。');
  await expect(banner.getByRole('link', { name: '查看任务' })).toHaveAttribute(
    'href',
    /\/jobs\?task=ocr-failed-task/,
  );
  await banner.getByRole('button', { name: '重新设置识别' }).click();
  await expect(page.getByRole('dialog', { name: '识别画面字幕' })).toBeVisible();
});
const CHINESE_SRT = '1\n00:00:00,200 --> 00:00:03,000\n旅行者们在黎明前准备出发。\n';

test('OCR with a separate translation source keeps the Chinese lines of the picture out', async ({
  page,
}) => {
  const materialId = await createMaterial(page, '画面字幕另配译文');
  await mockOcrMaterial(page, materialId, capabilities());
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, (route) =>
    ok(route, {
      engine: 'local_bilingual',
      warnings: [],
      performance: { elapsedMs: 10, processedFrames: 1, secondsPerFrame: 0.2 },
      frames: [],
    }),
  );
  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const dialog = await openOcrDialog(page);
  const start = dialog.getByRole('button', { name: '开始识别' });
  await expect(start).toBeEnabled();

  const section = dialog.locator('.acquisition-translation');
  await section.locator('summary').click();
  // The dialog reads the picture itself; it does not offer it twice.
  await expect(section.getByRole('radio', { name: /识别画面里的中文字幕/u })).toHaveCount(0);
  await section.getByRole('radio', { name: /中文或双语字幕文件/u }).check();
  await expect(section).toContainText('画面里的中文行不再写入译文');
  await expect(start).toBeDisabled();
  await section.getByLabel('选择字幕文件').setInputFiles({
    name: 'lesson.zh.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(CHINESE_SRT),
  });
  await expect(start).toBeEnabled();

  let startedInput: Record<string, any> | null = null;
  const running = taskFixture('ocr-translation-task', materialId, 'running');
  const done: TaskRecord = {
    ...taskFixture('ocr-translation-task', materialId, 'succeeded'),
    output: {
      revisionId: 'revision_ocr_result',
      cueCount: 1,
      segmentCount: 1,
      lowConfidenceCount: 0,
      translationCount: 0,
      warnings: [],
      translationCarriedCount: 1,
      translationDroppedCount: 0,
      translationFilledCount: 1,
      translationReplacedCount: 0,
      translationKeptCount: 1,
      translationConflictCount: 0,
      translationNoCueCount: 0,
      translationUnmatchedCueCount: 1,
    },
  };
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr`, async (route) => {
    startedInput = route.request().postDataJSON();
    await ok(route, running);
  });
  let fullTaskDetailReads = 0;
  await page.route(taskReadRoute('ocr-translation-task'), (route) => {
    const summary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    if (!summary) fullTaskDetailReads += 1;
    return ok(route, summary ? taskSummary(done) : done);
  });
  await page.route(
    (url) => new URL(url).pathname === '/api/v1/jobs',
    (route) => ok(route, []),
  );
  await start.click();
  await expect(dialog).toBeHidden();
  expect(startedInput).toMatchObject({
    materialId,
    lineFilter: 'english',
    chineseAsTranslation: false,
    keepTranslations: true,
    translation: {
      overwrite: 'empty_only',
      source: { kind: 'subtitle_file', fileName: 'lesson.zh.srt' },
    },
  });
  const result = page.locator('.transcript-task-banner').getByRole('region', { name: '译文结果' });
  await expect(result).toContainText('从上一版带过来 1 句译文');
  await expect(result).toContainText('另导入的译文：填入 1 句原本没有译文的句子');
  await expect(result).toContainText('另导入的译文：1 句按覆盖范围保留了原译文');
  await expect(result).toContainText('1 条字幕没对上任何句子，可在校对页重新「导入译文」查看');
  expect(fullTaskDetailReads).toBe(0);
});
