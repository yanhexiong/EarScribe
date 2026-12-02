import { expect, test } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';
import type { TaskDetail } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import {
  configuredTranscriptCapabilities,
  mockTranscriptCapabilities,
  openAcquisition,
  openSpeechDialog,
} from './transcript-workspace-fixtures';
import { routeFeatureReadiness } from './model-settings-fixtures';

function wav() {
  const bytes = Buffer.alloc(44 + 8000 * 2 * 12);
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

test('ASR shares the settings shell, keeps progress on return, cancels and guides failure recovery', async ({
  page,
}) => {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: 'R23 范围转写与后台任务',
      audio: { name: 'range.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data;
  await mockTranscriptCapabilities(page);
  await routeFeatureReadiness(page, { speech: 'fixture-whisper-large' });
  let task: TaskDetail = {
    id: 'r23-asr',
    type: 'align',
    status: 'running',
    stage: '转写音频分块',
    input: { materialId, transcribe: true },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
    progress: {
      runId: 'r23-run',
      startedAt: new Date(Date.now() - 10000).toISOString(),
      updatedAt: new Date().toISOString(),
      currentStepKey: 'transcription-0',
      steps: [
        {
          key: 'transcription-0',
          label: '转写音频分块',
          status: 'running',
          startedAt: new Date(Date.now() - 10000).toISOString(),
          updatedAt: new Date().toISOString(),
          completedUnits: 1,
          totalUnits: 4,
          unitLabel: '分块',
        },
      ],
    },
  };
  let submitted: unknown;
  await page.route('**/api/v1/materials/' + materialId + '/align', async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ json: { data: { jobId: task.id } } });
  });
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: submitted ? [taskSummary(task)] : [] } }),
  );
  await page.route(taskReadRoute(task.id), (route) =>
    route.fulfill({
      json: {
        data: new URL(route.request().url()).searchParams.has('view') ? taskSummary(task) : task,
      },
    }),
  );
  let stops = 0;
  await page.route('**/api/v1/jobs/' + task.id + '/stop', async (route) => {
    stops++;
    task = { ...task, status: 'cancelled', stage: '任务已取消' };
    await route.fulfill({ json: { data: task } });
  });
  const url = '/materials/' + materialId + '/edit';
  await page.goto(url);
  const dialog = await openSpeechDialog(page);
  await dialog.getByRole('radio', { name: /云端 ·/ }).check();
  await expect(dialog.locator('details.speech-step__advanced')).not.toHaveAttribute('open', '');
  await expect(dialog.getByText('预计约 2 秒')).toBeVisible();
  await chooseStudioOption(dialog.getByRole('combobox', { name: '语言', exact: true }), 'en');
  await dialog.getByLabel('开始（秒）').fill('2');
  await dialog.getByLabel('结束（秒）').fill('10');
  await dialog.locator('summary').filter({ hasText: '高级' }).click();
  await dialog.getByRole('slider', { name: /分段长度/ }).fill('30');
  await dialog.getByRole('button', { name: '开始转写', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(submitted).toMatchObject({
    transcribe: true,
    startMs: 2000,
    endMs: 10000,
    language: 'en',
    chunkSeconds: 30,
  });
  const banner = page.locator('.transcript-task-banner').filter({ hasText: '语音转写' });
  await expect(banner).toContainText('剩余约');
  await expect(banner).not.toContainText('个已记录阶段');
  expect((await banner.innerText()).match(/1\/4/g)).toHaveLength(1);
  const line = await banner.evaluate((element) => {
    const selectors = [
      '.transcript-task-banner__heading',
      '.transcript-task-banner__track',
      '.transcript-task-banner__timing',
      '.transcript-task-banner__actions',
    ];
    return selectors.map((selector) => {
      const node = element.querySelector(selector)!;
      const rect = node.getBoundingClientRect();
      return rect.y + rect.height / 2;
    });
  });
  expect(Math.max(...line) - Math.min(...line)).toBeLessThan(2);
  await page.goto('/materials');
  await page.goto(url);
  await expect(banner).toContainText('转写音频分块');
  await banner.getByRole('button', { name: '取消', exact: true }).click();
  await expect(banner).toContainText('任务已取消');
  expect(stops).toBe(1);
  // A later failed run discovered after a reload must expose an actionable Chinese failure.
  task = {
    ...task,
    id: 'r23-asr-failed',
    status: 'failed',
    stage: '转写失败',
    error: '语音模型不可用，请检查服务连接。',
  };
  await page.route(taskReadRoute(task.id), (route) =>
    route.fulfill({ json: { data: taskSummary(task) } }),
  );
  await page.reload();
  // Start a second task so the failure is associated with this workspace action.
  const retryDialog = await openSpeechDialog(page);
  await retryDialog.getByRole('radio', { name: /云端 ·/ }).check();
  await retryDialog.getByRole('button', { name: '开始转写', exact: true }).click();
  await expect(banner).toContainText('语音模型不可用');
  await expect(banner.getByRole('link', { name: /设置/ })).toBeVisible();
  await banner.getByRole('button', { name: '关闭处理结果' }).click();
  await expect(banner).toHaveCount(0);
});

test('missing engines remain discoverable with settings instructions and no accidental calls', async ({
  page,
}) => {
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: 'R23 未配置引擎',
      audio: { name: 'no-key.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  const { materialId } = (await response.json()).data;
  await mockTranscriptCapabilities(page, {
    ...configuredTranscriptCapabilities,
    ocr: {
      ...configuredTranscriptCapabilities.ocr,
      local: { configured: false, reason: '请先安装本地 OCR。' },
      api: { configured: false, model: null },
    },
    speech: { ...configuredTranscriptCapabilities.speech, configured: false, model: null },
  });
  let modelCalls = 0;
  await page.route('**/api/v1/materials/*/subtitle-ocr/preview', async (route) => {
    modelCalls++;
    await route.abort();
  });
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/materials/' + materialId + '/edit');
    await expect(page.getByRole('radio', { name: /识别画面字幕/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: /语音转写/ })).toBeVisible();
    await expect(page.getByText('未配置 · 去设置', { exact: false }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  expect(modelCalls).toBe(0);
});

test('OCR saves the current draft before enqueue and preserves edits made while recognition runs', async ({
  page,
}) => {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: 'R23 OCR改稿保护',
      format: 'srt',
      text: '1\n00:00:00,000 --> 00:00:12,000\nOriginal sentence.\n',
      audio: { name: 'draft.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId, revisionId } = (await imported.json()).data;
  const originalDetail = (
    await (
      await page.request.get('/api/v1/materials/' + materialId + '?revisionId=' + revisionId)
    ).json()
  ).data;
  const published = await page.request.post('/api/v1/revisions/' + revisionId + '/publish', {
    data: { expectedVersion: originalDetail.revision.version },
  });
  expect(published.ok()).toBeTruthy();

  const outputResponse = await page.request.post('/api/v1/materials/' + materialId + '/revisions', {
    data: {
      correctedText: 'Recognized version.',
      transcriptKind: 'provided',
      status: 'needs_review',
      segments: [
        {
          text: 'Recognized version.',
          textStartOffset: 0,
          textEndOffset: 19,
          timeStartMs: 0,
          timeEndMs: 12000,
          alignmentStatus: 'manual',
        },
      ],
    },
  });
  expect(outputResponse.ok()).toBeTruthy();
  const outputRevision = (await outputResponse.json()).data;
  await mockTranscriptCapabilities(page);
  await page.route('**/api/v1/materials/' + materialId + '/video-source', (route) =>
    route.fulfill({
      json: {
        data: {
          materialId,
          status: 'ready',
          width: 1280,
          height: 720,
          durationMs: 12000,
          reason: null,
          sourceUrl: null,
          fetchJobId: null,
        },
      },
    }),
  );
  const frame = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaGj4DwAFhAKAjM1mJgAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.route('**/api/v1/materials/' + materialId + '/video-source/frame**', (route) =>
    route.fulfill({ contentType: 'image/png', body: frame }),
  );
  await page.route('**/api/v1/materials/' + materialId + '/subtitle-ocr/preview', (route) =>
    route.fulfill({
      json: {
        data: {
          engine: 'local_bilingual',
          warnings: [],
          frames: route
            .request()
            .postDataJSON()
            .timestampsMs.map((atMs: number) => ({ atMs, cropUrl: null, lines: [] })),
        },
      },
    }),
  );
  const startedRevisionIds: string[] = [];
  let task: TaskDetail = {
    id: 'r23-ocr-draft',
    type: 'subtitle_ocr',
    status: 'running',
    stage: '逐帧识别',
    input: { materialId },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  await page.route('**/api/v1/materials/' + materialId + '/subtitle-ocr', (route) => {
    const input = route.request().postDataJSON();
    if (typeof input.baseRevisionId !== 'string') throw new Error('OCR缺少已保存的原文版本');
    startedRevisionIds.push(input.baseRevisionId);
    return route.fulfill({ json: { data: task } });
  });
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: startedRevisionIds.length ? [taskSummary(task)] : [] } }),
  );
  await page.route(taskReadRoute(task.id), (route) =>
    route.fulfill({ json: { data: taskSummary(task) } }),
  );
  await page.goto('/materials/' + materialId + '/edit?step=transcript&revision=' + revisionId);
  const text = page.getByRole('textbox', { name: '本句原文', exact: true });
  await text.fill('Saved before OCR.');
  const { openOcrDialog } = await import('./transcript-workspace-fixtures');
  const dialog = await openOcrDialog(page);
  await dialog.getByRole('button', { name: '开始识别', exact: true }).click();
  await expect(dialog).toBeHidden();
  const captured = startedRevisionIds[0];
  expect(captured).toBeTruthy();
  expect(captured).not.toBe(revisionId);
  const saved = (
    await (
      await page.request.get('/api/v1/materials/' + materialId + '?revisionId=' + captured)
    ).json()
  ).data;
  expect(saved.revision.correctedText).toContain('Saved before OCR.');
  await text.fill('Edited while OCR runs.');
  await expect(page.locator('.review-autosave[data-state="saved"]')).toBeVisible();
  task = {
    ...task,
    status: 'needs_review',
    stage: '识别完成',
    output: { revisionId: outputRevision.id, segmentCount: 1, lowConfidenceCount: 0 },
  };
  await expect(
    page.getByText('识别已完成；识别期间的改稿已自动保存', { exact: false }),
  ).toBeVisible();
  await expect(text).toHaveValue('Edited while OCR runs.');
  expect(new URL(page.url()).searchParams.get('revision')).not.toBe(outputRevision.id);
  await expect(page.getByRole('link', { name: '查看新版本', exact: true })).toHaveAttribute(
    'href',
    '/materials/' + materialId + '/edit?step=transcript&revision=' + outputRevision.id,
  );
});
