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

function audio() {
  const bytes = Buffer.alloc(44 + 8000 * 8 * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

const ok = (route: Route, data: unknown) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) });

function ocrCapabilities(local: boolean): TranscriptCapabilities {
  return {
    ...configuredTranscriptCapabilities,
    ocr: {
      local: {
        configured: local,
        reason: local ? null : '本地 OCR 未安装。',
      },
      api: { configured: true, model: 'fixture-vision' },
      performance: null,
    },
  };
}

async function createMaterial(page: Page, title: string) {
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title,
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:08,000\nWe have two dogs.\n',
      audio: { name: 'local-engine.wav', mimeType: 'audio/wav', buffer: audio() },
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data.materialId as string;
}

async function mockOcrPage(page: Page, materialId: string, localAvailable: boolean) {
  await mockTranscriptCapabilities(page, ocrCapabilities(localAvailable));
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
    route.fulfill({ contentType: 'image/png', body: frame }),
  );
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/detect-region`, (route) =>
    ok(route, {
      region: { top: 0.72, bottom: 1, left: 0, right: 1 },
      confidence: 0.9,
      sampledFrames: 12,
      framesWithText: 8,
      warnings: [],
    }),
  );
}

function taskFixture(id: string, materialId: string): TaskRecord {
  const now = new Date().toISOString();
  return {
    id,
    type: 'subtitle_ocr',
    status: 'running',
    stage: '排队',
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
}

test('default local engine previews automatically; API previews only after explicit action', async ({
  page,
}) => {
  const materialId = await createMaterial(page, '本地字幕引擎参数');
  await mockOcrPage(page, materialId, true);
  const previewInputs: Array<Record<string, any>> = [];
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, async (route) => {
    const input = route.request().postDataJSON();
    previewInputs.push(input);
    await ok(route, {
      engine: 'mock-' + input.engine,
      warnings: [],
      performance: { elapsedMs: 125, processedFrames: 1, secondsPerFrame: 0.125 },
      frames: input.timestampsMs.map((atMs: number) => ({
        atMs,
        cropUrl: null,
        lines: [{ text: 'We have two dogs.', language: 'en', confidence: 0.94, kept: true }],
      })),
    });
  });

  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const dialog = await openOcrDialog(page);
  const engine = dialog.getByLabel('识别引擎');
  await expect(engine).toHaveAttribute('value', 'local_bilingual');
  await expect.poll(() => previewInputs.length).toBe(1);
  expect(previewInputs[0]!.engine).toBe('local_bilingual');
  expect(previewInputs[0]!.timestampsMs).toHaveLength(1);

  await chooseStudioOption(engine, 'api');
  await page.waitForTimeout(500);
  expect(previewInputs).toHaveLength(1);
  await dialog.getByRole('button', { name: '明确发送当前帧试识别' }).click();
  await expect.poll(() => previewInputs.length).toBe(2);
  expect(previewInputs[1]!.engine).toBe('api');
  expect(previewInputs[1]!.timestampsMs).toHaveLength(1);

  await chooseStudioOption(engine, 'local_english');
  await expect.poll(() => previewInputs.length).toBe(3);
  expect(previewInputs[2]!.engine).toBe('local_english');
  expect(previewInputs[2]!.timestampsMs).toHaveLength(1);

  let startedInput: Record<string, unknown> | null = null;
  const task = taskFixture('round19-local-engine-task', materialId);
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr`, async (route) => {
    startedInput = route.request().postDataJSON();
    await ok(route, task);
  });
  await page.route(taskReadRoute(task.id), (route) => ok(route, taskSummary(task)));
  await page.route(
    (url) => new URL(url).pathname === '/api/v1/jobs',
    (route) => ok(route, []),
  );
  await dialog.getByRole('button', { name: '开始识别' }).click();
  await expect(dialog).toBeHidden();
  expect(startedInput).toMatchObject({ materialId, engine: 'local_english' });
});

test('missing local OCR offers a one-click install and never falls back to API automatically', async ({
  page,
}) => {
  const materialId = await createMaterial(page, '本地 OCR 安装提示');
  await mockOcrPage(page, materialId, false);
  await page.route('**/api/v1/components/capabilities', (route) =>
    ok(route, [
      {
        id: 'subtitle-ocr',
        title: '本地画面字幕识别',
        status: 'missing',
        settingsPath: '/settings#components',
        dependencies: [
          { id: 'ffmpeg', title: 'FFmpeg / FFprobe', componentId: 'ffmpeg', status: 'ready' },
          {
            id: 'local-runtime',
            title: '本地推理环境',
            componentId: 'local-runtime',
            status: 'missing',
          },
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
  const previewInputs: Array<Record<string, any>> = [];
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, async (route) => {
    const input = route.request().postDataJSON();
    previewInputs.push(input);
    await ok(route, {
      engine: 'fixture-vision',
      warnings: [],
      performance: { elapsedMs: 180, processedFrames: 1, secondsPerFrame: 0.18 },
      frames: input.timestampsMs.map((atMs: number) => ({
        atMs,
        cropUrl: null,
        lines: [{ text: 'Visual subtitle.', language: 'en', confidence: 0.9, kept: true }],
      })),
    });
  });

  await page.goto(`/materials/${materialId}/edit?step=transcript`);
  const dialog = await openOcrDialog(page);
  const engine = dialog.getByLabel('识别引擎');
  await expect(engine).toHaveAttribute('value', 'local_bilingual');
  const setup = dialog.locator('.transcript-ocr-dialog__setup');
  const requirement = setup.locator('.capability-gate');
  await expect(requirement).toHaveAttribute('data-state', 'missing');
  await expect(requirement).toContainText('字幕 OCR 模型');
  await expect(requirement.getByRole('button', { name: '立即安装所需组件' })).toBeEnabled();
  await expect(setup.locator('code')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '开始识别' })).toBeDisabled();

  await chooseStudioOption(engine, 'api');
  await page.waitForTimeout(500);
  expect(previewInputs).toHaveLength(0);
  await dialog.getByRole('button', { name: '明确发送当前帧试识别' }).click();
  await expect.poll(() => previewInputs.length).toBe(1);
  expect(previewInputs[0]!.engine).toBe('api');
  await expect(dialog.getByText('Visual subtitle.')).toBeVisible();
});
