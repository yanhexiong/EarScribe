import { expect, test, type Page, type Route } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';
import type { TaskRecord, TranscriptCapabilities } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import {
  configuredTranscriptCapabilities,
  mockTranscriptCapabilities,
  openAcquisition,
  openOcrDialog,
} from './transcript-workspace-fixtures';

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

const frame = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaGj4DwAFhAKAjM1mJgAAAABJRU5ErkJggg==',
  'base64',
);

async function ok(route: Route, data: unknown) {
  await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) });
}

async function createMaterial(page: Page) {
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '第 18 轮长操作测试',
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:04,000\nWe have two dogs.\n',
      audio: { name: 'round18.wav', mimeType: 'audio/wav', buffer: sampleAudio() },
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data.materialId as string;
}

function taskFixture(
  id: string,
  type: string,
  status: 'running' | 'succeeded' | 'cancelled',
  input: Record<string, unknown>,
): TaskRecord {
  const at = new Date(Date.now() - 1500).toISOString();
  return {
    id,
    type,
    status,
    stage: status === 'succeeded' ? '完成' : status === 'cancelled' ? '已取消' : '处理画面',
    input,
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    runId: 'round18-run-' + id,
    checkpoints: {},
    history: [],
    events: [],
    progress: {
      runId: 'round18-run-' + id,
      startedAt: at,
      updatedAt: at,
      currentStepKey: 'download',
      steps: [
        {
          key: 'download',
          label: '下载视频画面',
          status:
            status === 'succeeded' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'running',
          startedAt: at,
          updatedAt: at,
          ...(status === 'running'
            ? { detail: '已下载 1/3 个片段', completedUnits: 1, totalUnits: 3, unitLabel: '片段' }
            : {}),
        },
      ],
    },
  };
}

test('OCR preview reports elapsed time, aborts on cancel or input changes, and shows provider errors', async ({
  page,
}) => {
  const materialId = await createMaterial(page);
  let previewRequests = 0;
  const releasePreview: Array<() => void> = [];
  const capabilities: TranscriptCapabilities = {
    ...configuredTranscriptCapabilities,
    ocr: {
      local: {
        configured: false,
        reason: '本地 OCR 未安装。',
      },
      api: { configured: true, model: 'fixture-vision' },
      performance: null,
    },
  };
  await mockTranscriptCapabilities(page, capabilities);
  await page.route('**/api/v1/materials/' + materialId + '/video-source', (route) =>
    ok(route, {
      materialId,
      status: 'ready',
      reason: null,
      width: 1280,
      height: 720,
      durationMs: 8000,
      sourceUrl: 'https://www.bilibili.com/video/BV1round18',
      fetchJobId: null,
    }),
  );
  await page.route('**/api/v1/materials/' + materialId + '/video-source/frame**', (route) =>
    route.fulfill({ contentType: 'image/png', body: frame }),
  );
  await page.route('**/api/v1/jobs', (route) => ok(route, []));
  await page.route('**/api/v1/materials/' + materialId + '/subtitle-ocr/preview', async (route) => {
    previewRequests += 1;
    if (previewRequests === 2 || previewRequests === 3 || previewRequests === 4) {
      const response =
        previewRequests === 2
          ? {
              code: 'provider_timeout',
              message: '视觉模型请求超时，请缩小范围后重试。',
            }
          : previewRequests === 3
            ? {
                code: 'provider_unavailable',
                message: '视觉模型暂时不可用，请检查模型服务配置后重试。',
              }
            : {
                code: 'invalid_response',
                message: '视觉模型返回格式不正确，请确认模型支持图片并返回文本。',
              };
      await route.fulfill({
        status: previewRequests === 2 ? 504 : 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: response }),
      });
      return;
    }
    await new Promise<void>((resolve) => releasePreview.push(resolve));
    try {
      const input = route.request().postDataJSON();
      await ok(route, {
        engine: 'mock-vision',
        frames: input.timestampsMs.map((atMs: number) => ({ atMs, cropUrl: null, lines: [] })),
        warnings: [],
      });
    } catch {
      // The browser should abort this delayed response when the user cancels or changes inputs.
    }
  });

  await page.goto('/materials/' + materialId + '/edit?step=transcript');
  const dialog = await openOcrDialog(page);
  await chooseStudioOption(dialog.getByLabel('识别引擎'), 'api');
  await page.waitForTimeout(500);
  expect(previewRequests).toBe(0);

  const previewButton = dialog.getByRole('button', { name: '明确发送当前帧试识别' });
  await previewButton.click();
  await expect(dialog).toContainText('正在试识别，已等待 1 秒。', { timeout: 4000 });
  const cancelledRequest = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/subtitle-ocr/preview'),
  );
  await dialog.getByRole('button', { name: '取消试识别' }).click();
  await expect(dialog).toContainText('试识别已取消。');
  await cancelledRequest;
  releasePreview.shift()?.();

  await previewButton.click();
  await expect(dialog.getByRole('alert')).toContainText('视觉模型请求超时，请缩小范围后重试。');

  await previewButton.click();
  await expect(dialog.getByRole('alert')).toContainText(
    '视觉模型暂时不可用，请检查模型服务配置后重试。',
  );

  await previewButton.click();
  await expect(dialog.getByRole('alert')).toContainText(
    '视觉模型返回格式不正确，请确认模型支持图片并返回文本。',
  );

  await previewButton.click();
  await expect(dialog).toContainText('正在试识别');
  const changedInputRequest = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/subtitle-ocr/preview'),
  );
  await dialog.getByRole('button', { name: '底部单行' }).click();
  await changedInputRequest;
  await expect(previewButton).toBeEnabled();
  await expect(dialog.getByText('正在试识别，已等待', { exact: false })).toHaveCount(0);
  releasePreview.shift()?.();

  await previewButton.click();
  await expect(dialog).toContainText('正在试识别');
  const closedRequest = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/subtitle-ocr/preview'),
  );
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(dialog).toBeHidden();
  await closedRequest;
  releasePreview.shift()?.();
});

test('link analysis reports elapsed time and cancels stale requests', async ({ page }) => {
  let previewRequests = 0;
  const releasePreview: Array<() => void> = [];
  await page.route('**/api/v1/imports/preview', async (route) => {
    previewRequests += 1;
    if (previewRequests === 3) {
      await ok(route, {
        url: route.request().postDataJSON().url,
        title: 'Preview C',
        text: 'A short reading sample.',
        textCharacters: 24,
        audioUrls: [],
        parser: 'plain-text',
        contentKind: 'transcript',
        warnings: [],
      });
      return;
    }
    await new Promise<void>((resolve) => releasePreview.push(resolve));
    try {
      await ok(route, {
        url: route.request().postDataJSON().url,
        title: 'Delayed preview',
        text: 'A delayed preview.',
        textCharacters: 18,
        audioUrls: [],
        parser: 'plain-text',
        contentKind: 'transcript',
        warnings: [],
      });
    } catch {
      // The browser aborts this request when the preview is cancelled or replaced.
    }
  });
  await page.goto('/discover?tab=url');
  const source = page.getByLabel('材料链接', { exact: true });
  const analyze = page.getByRole('button', { name: '分析链接', exact: true });
  await source.fill('https://example.com/a.txt');
  await analyze.click();
  await expect.poll(() => previewRequests).toBe(1);
  await expect(page.getByText('正在分析，已等待 1 秒。', { exact: true })).toBeVisible({
    timeout: 4000,
  });
  await expect(page.getByRole('button', { name: '取消分析' })).toBeVisible();
  const cancelledPreview = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/imports/preview'),
  );
  await page.getByRole('button', { name: '取消分析' }).click();
  await expect(page.getByText('链接分析已取消。', { exact: true })).toBeVisible();
  await cancelledPreview;
  releasePreview.shift()?.();

  await source.fill('https://example.com/b.txt');
  await analyze.click();
  await expect.poll(() => previewRequests).toBe(2);
  const replacedPreview = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/imports/preview'),
  );
  await source.fill('https://example.com/c.txt');
  await replacedPreview;
  releasePreview.shift()?.();
  await expect(page.getByRole('heading', { name: 'Delayed preview' })).toHaveCount(0);
  await analyze.click();
  await expect(page.getByRole('heading', { name: 'Preview C' })).toBeVisible();
});

test('platform subtitle probing can be cancelled', async ({ page }) => {
  const url = 'https://www.bilibili.com/video/BV1AqaE6kES6';
  await page.route('**/api/v1/components/capabilities', (route) =>
    ok(route, [{ id: 'video-import', status: 'ready', dependencies: [] }]),
  );
  await page.route('**/api/v1/imports/detect', (route) =>
    ok(route, { url, channel: 'bilibili', kind: 'video', ruleId: 'bilibili' }),
  );
  let releaseCaption!: () => void;
  await page.route('**/api/v1/imports/video-captions', async (route) => {
    await new Promise<void>((resolve) => {
      releaseCaption = resolve;
    });
    try {
      await ok(route, { status: 'no_captions', diagnostic: '没有可用字幕', inventory: [] });
    } catch {
      // The browser aborts the probe when cancelled.
    }
  });
  await page.goto('/discover?tab=url');
  await page.getByLabel('材料链接', { exact: true }).fill(url);
  const captionPanel = page.getByRole('region', { name: '视频字幕检查' });
  await captionPanel.getByRole('button', { name: '检查视频字幕' }).click();
  await expect(captionPanel).toContainText('正在检查，已等待 1 秒。', { timeout: 4000 });
  const cancelledCaption = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/imports/video-captions'),
  );
  await captionPanel.getByRole('button', { name: '取消检查' }).click();
  await expect(captionPanel).toContainText('视频字幕检查已取消。');
  await cancelledCaption;
  releaseCaption();
});

test('video upload exposes elapsed time and aborts on cancel', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-01T00:00:00Z') });
  const materialId = await createMaterial(page);
  await mockTranscriptCapabilities(page);
  let releaseUpload!: () => void;
  let markUploadStarted!: () => void;
  const uploadStarted = new Promise<void>((resolve) => {
    markUploadStarted = resolve;
  });
  await page.route('**/api/v1/materials/' + materialId + '/video-source', (route) =>
    ok(route, {
      materialId,
      status: 'upload_required',
      reason: '请选择视频文件。',
      width: null,
      height: null,
      durationMs: null,
      sourceUrl: null,
      fetchJobId: null,
    }),
  );
  await page.route('**/api/v1/jobs', (route) => ok(route, []));
  await page.route('**/api/v1/materials/' + materialId + '/video-source/upload', async (route) => {
    markUploadStarted();
    await new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    try {
      await ok(route, {
        materialId,
        status: 'ready',
        reason: null,
        width: 1280,
        height: 720,
        durationMs: 8000,
        sourceUrl: null,
        fetchJobId: null,
      });
    } catch {
      // The browser aborts the upload request when cancelled.
    }
  });

  await page.goto('/materials/' + materialId + '/edit?step=transcript');
  await openAcquisition(page);
  const acquisition = page.locator('.transcript-acquisition-menu');
  await acquisition.getByRole('button', { name: /重新识别画面字幕/ }).click();
  const videoSource = page.locator('.transcript-video-source');
  await expect(videoSource.locator('input[type=file]')).toBeAttached();
  await page.clock.pauseAt(new Date('2026-11-02T00:00:00Z'));
  await videoSource.locator('input[type=file]').setInputFiles({
    name: 'sample.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from('synthetic video fixture'),
  });
  await uploadStarted;
  await page.clock.runFor(1000);
  await expect(videoSource).toContainText('视频文件处理中，已等待 1 秒。', { timeout: 4000 });
  const cancelledUpload = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/video-source/upload'),
  );
  await videoSource.getByRole('button', { name: '取消上传' }).click();
  await expect(videoSource).toContainText('视频上传已取消。');
  await cancelledUpload;
  releaseUpload();
});

test('video upload waits for its queued preparation task before opening OCR', async ({ page }) => {
  const materialId = await createMaterial(page);
  await mockTranscriptCapabilities(page);
  const taskId = 'video-upload-prepare';
  let uploaded = false;
  let taskReads = 0;
  await page.route('**/api/v1/materials/' + materialId + '/video-source', (route) => {
    return ok(
      route,
      uploaded
        ? taskReads < 2
          ? {
              materialId,
              status: 'downloading',
              reason: null,
              width: null,
              height: null,
              durationMs: null,
              sourceUrl: null,
              fetchJobId: taskId,
            }
          : {
              materialId,
              status: 'ready',
              reason: null,
              width: 1280,
              height: 720,
              durationMs: 8000,
              sourceUrl: null,
              fetchJobId: taskId,
            }
        : {
            materialId,
            status: 'upload_required',
            reason: '请选择视频文件。',
            width: null,
            height: null,
            durationMs: null,
            sourceUrl: null,
            fetchJobId: null,
          },
    );
  });
  await page.route('**/api/v1/jobs', (route) => ok(route, []));
  await page.route('**/api/v1/jobs/' + taskId + '**', (route) => {
    taskReads += 1;
    const status = taskReads < 2 ? 'running' : 'succeeded';
    return ok(route, taskSummary(taskFixture(taskId, 'video_fetch', status, { materialId })));
  });
  await page.route('**/api/v1/materials/' + materialId + '/video-source/upload', async (route) => {
    uploaded = true;
    await ok(route, {
      materialId,
      status: 'downloading',
      reason: null,
      width: null,
      height: null,
      durationMs: null,
      sourceUrl: null,
      fetchJobId: taskId,
    });
  });

  await page.goto('/materials/' + materialId + '/edit?step=transcript');
  await openAcquisition(page);
  const acquisition = page.locator('.transcript-acquisition-menu');
  await acquisition.getByRole('button', { name: /重新识别画面字幕/ }).click();
  const videoSource = page.locator('.transcript-video-source');
  await videoSource.locator('input[type=file]').setInputFiles({
    name: 'sample.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from('synthetic video fixture'),
  });

  await expect(videoSource).toContainText('画面下载任务处理中，可离开本页。');
  const taskBanner = page.locator('.transcript-task-slot .transcript-task-banner');
  await expect(taskBanner).toHaveAttribute('data-status', 'running');
  await expect(page.getByRole('dialog', { name: '识别画面字幕' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '识别画面字幕' })).toBeVisible({ timeout: 8000 });
  await expect(taskBanner).toHaveAttribute('data-status', 'succeeded');
});

test('network proxy connection tests show elapsed time and cancel cleanly', async ({ page }) => {
  await page.route('**/api/v1/network-proxy', (route) =>
    route.fulfill({
      json: {
        data: {
          enabled: true,
          url: 'http://127.0.0.1:8888',
          username: '',
          authConfigured: false,
          status: 'not_tested',
          diagnostic: null,
          version: 1,
        },
      },
    }),
  );
  await page.route('**/api/v1/network-proxy/test', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    try {
      await ok(route, { status: 'success', diagnostic: '连接成功' });
    } catch {
      // The browser aborts the proxy test when cancelled.
    }
  });

  await page.goto('/settings#network');
  const proxySection = page.locator('#network');
  await proxySection.getByRole('button', { name: '测试 YouTube 连接' }).click();
  await expect(proxySection).toContainText('正在测试连接，已等待 1 秒。', { timeout: 4000 });
  const cancelledProxy = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/network-proxy/test'),
  );
  await proxySection.getByRole('button', { name: '取消测试' }).click();
  await expect(page.getByText('代理测试已取消。')).toBeVisible();
  await cancelledProxy;
});

test('video fetch is a recoverable task with progress, a task link, and cancellation', async ({
  page,
}) => {
  const materialId = await createMaterial(page);
  let sourceStatus = 'downloadable';
  let fetchJobId: string | null = null;
  let videoTask = taskFixture('round18-video', 'video_fetch', 'running', { materialId });
  await page.route('**/api/v1/materials/' + materialId + '/video-source', (route) =>
    ok(route, {
      materialId,
      status: sourceStatus,
      reason: null,
      width: sourceStatus === 'ready' ? 1280 : null,
      height: sourceStatus === 'ready' ? 720 : null,
      durationMs: 8000,
      sourceUrl: 'https://www.bilibili.com/video/BV1round18',
      fetchJobId,
    }),
  );
  await page.route('**/api/v1/materials/' + materialId + '/video-source/fetch', async (route) => {
    sourceStatus = 'downloading';
    fetchJobId = 'round18-video';
    await ok(route, videoTask);
  });
  await page.route('**/api/v1/jobs', (route) => ok(route, [taskSummary(videoTask)]));
  await page.route(taskReadRoute('round18-video'), (route) =>
    ok(
      route,
      new URL(route.request().url()).searchParams.get('view') === 'summary'
        ? taskSummary(videoTask)
        : videoTask,
    ),
  );
  await page.route('**/api/v1/jobs/round18-video/stop', async (route) => {
    videoTask = taskFixture('round18-video', 'video_fetch', 'cancelled', { materialId });
    sourceStatus = 'downloadable';
    fetchJobId = null;
    await ok(route, videoTask);
  });

  const editPath = '/materials/' + materialId + '/edit?step=transcript';
  await page.goto(editPath);
  await openAcquisition(page);
  const acquisition = page.locator('.transcript-acquisition-menu');
  await acquisition.getByRole('button', { name: /重新识别画面字幕/ }).click();
  const panel = page.locator('.transcript-video-source');
  await panel.getByRole('button', { name: '下载视频画面' }).click();
  await expect(panel).toContainText('画面下载任务处理中，可离开本页。');
  // The acquisition popover owns the download controls; close it before using the page banner.
  await acquisition.locator('details.transcript-acquisition-menu__details > summary').click();
  const taskBanner = page.locator('.transcript-task-banner');
  await expect(taskBanner).toContainText('片段 1/3');
  const taskLink = taskBanner.getByRole('link', { name: '查看任务' });
  await expect(taskLink).toHaveAttribute('href', '/jobs?task=round18-video');
  await taskLink.click();
  await expect(page).toHaveURL(/\/jobs\?task=round18-video$/);

  await page.goto(editPath);
  await openAcquisition(page);
  await page
    .locator('.transcript-acquisition-menu')
    .getByRole('button', { name: /重新识别画面字幕/ })
    .click();
  await acquisition.locator('details.transcript-acquisition-menu__details > summary').click();
  const resumedBanner = page.locator('.transcript-task-banner');
  await expect(resumedBanner).toContainText('片段 1/3');
  await resumedBanner.getByRole('button', { name: '取消' }).click();
  await expect(resumedBanner).toContainText('任务已取消');
});

test('backup jobs are linked and cancellable; restore validation can be aborted', async ({
  page,
}) => {
  let createCount = 0;
  let backupTask = taskFixture('round18-backup-1', 'backup', 'running', {});
  let secondPoll = 0;
  let backupCancelled = false;
  let backups: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/jobs', (route) => ok(route, []));
  await page.route('**/api/v1/backups', async (route) => {
    if (route.request().method() === 'POST') {
      createCount += 1;
      await ok(route, { jobId: 'round18-backup-' + createCount });
      return;
    }
    await ok(route, backups);
  });
  await page.route('**/api/v1/jobs/round18-backup-*/cancel', async (route) => {
    backupCancelled = true;
    backupTask = taskFixture('round18-backup-1', 'backup', 'cancelled', {});
    await ok(route, backupTask);
  });
  await page.route(
    (url) =>
      /^\/api\/v1\/jobs\/round18-backup-[^/]+$/.test(url.pathname) &&
      (url.search === '' || url.search === '?view=summary'),
    async (route) => {
      const id = new URL(route.request().url()).pathname.split('/').pop()!;
      if (id === 'round18-backup-1') {
        if (!backupCancelled) {
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: { message: '任务状态暂时读取失败' } }),
          });
          return;
        }
        const summary = new URL(route.request().url()).searchParams.get('view') === 'summary';
        await ok(route, summary ? taskSummary(backupTask) : backupTask);
        return;
      }
      secondPoll += 1;
      backupTask = taskFixture(id, 'backup', secondPoll > 1 ? 'succeeded' : 'running', {});
      if (backupTask.status === 'succeeded')
        backups = [
          { id: 'backup-complete', createdAt: new Date().toISOString(), status: 'succeeded' },
        ];
      const summary = new URL(route.request().url()).searchParams.get('view') === 'summary';
      await ok(route, summary ? taskSummary(backupTask) : backupTask);
    },
  );
  await page.route('**/api/v1/restores/validate', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    try {
      await ok(route, { restoreId: 'restore-round18', valid: true });
    } catch {
      // The user cancelled validation before this delayed response completed.
    }
  });

  await page.goto('/settings#backups');
  const backupsSection = page.getByRole('region', { name: '数据备份与恢复' });
  await backupsSection.getByRole('button', { name: '创建完整备份' }).click();
  await expect(backupsSection).toContainText('已加入处理任务，可离开本页');
  await expect(backupsSection.getByRole('link', { name: '查看处理任务' })).toHaveAttribute(
    'href',
    '/jobs?task=round18-backup-1',
  );
  await expect(backupsSection).toContainText('任务状态暂时无法读取：任务状态暂时读取失败');
  await backupsSection.getByRole('button', { name: '取消备份' }).click();
  await expect(backupsSection).toContainText('备份任务已取消');

  await backupsSection.getByRole('button', { name: '创建完整备份' }).click();
  await expect(backupsSection.getByRole('link', { name: '下载备份' })).toBeVisible({
    timeout: 8000,
  });

  const restoreFile = backupsSection.locator('input[type=file]');
  await restoreFile.setInputFiles({
    name: 'round18.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('synthetic backup fixture'),
  });
  await expect(backupsSection).toContainText('正在校验备份，已等待');
  const validationRequest = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/restores/validate'),
  );
  await backupsSection.getByRole('button', { name: '取消校验' }).click();
  await expect(page.getByText('备份校验已取消。')).toBeVisible();
  await validationRequest;
});
