import { openSentenceCandidates } from './review-actions';
import {
  mockTranscriptCapabilities,
  openAcquisition,
  openSpeechDialog,
} from './transcript-workspace-fixtures';
import { expect, test, type Page } from '@playwright/test';
import { acceptStudioConfirmation, chooseStudioOption } from './studio-controls';
import type { LocalSpeechSettings, TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { configuredTranscriptCapabilities } from './transcript-workspace-fixtures';
import { routeFeatureReadiness } from './model-settings-fixtures';

const transcript = 'The travelers prepared to leave before dawn. The guide checked the map.';
const sentences = ['The travelers prepared to leave before dawn.', 'The guide checked the map.'];

function wav(seconds = 8) {
  const sampleRate = 8000;
  const sampleCount = sampleRate * seconds;
  const bytes = Buffer.alloc(44 + sampleCount * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(sampleCount * 2, 40);
  return bytes;
}

async function createStageOneMaterial(page: Page, title: string) {
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title,
      format: 'text',
      text: transcript,
      audio: { name: 'transcript-stage-asr.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(importedResponse.ok()).toBeTruthy();
  const imported = (await importedResponse.json()).data as {
    materialId: string;
    revisionId: string;
  };

  const revisionResponse = await page.request.post(
    '/api/v1/materials/' + imported.materialId + '/revisions',
    {
      data: {
        correctedText: transcript,
        transcriptKind: 'provided',
        status: 'needs_review',
        segments: sentences.map((text, index) => {
          const textStartOffset = transcript.indexOf(text);
          return {
            text,
            textStartOffset,
            textEndOffset: textStartOffset + text.length,
            timeStartMs: index === 0 ? 1200 : 4600,
            timeEndMs: index === 0 ? 3900 : 7000,
            alignmentStatus: 'manual',
          };
        }),
      },
    },
  );
  expect(revisionResponse.ok()).toBeTruthy();
  const revision = (await revisionResponse.json()).data as { id: string; version: number };
  const publishResponse = await page.request.post('/api/v1/revisions/' + revision.id + '/publish', {
    data: { expectedVersion: revision.version },
  });
  expect(publishResponse.ok()).toBeTruthy();

  const detailResponse = await page.request.get(
    '/api/v1/materials/' + imported.materialId + '?revisionId=' + revision.id,
  );
  expect(detailResponse.ok()).toBeTruthy();
  const detail = (await detailResponse.json()).data;
  expect(detail.segments.map((segment: { text: string }) => segment.text)).toEqual(sentences);
  return {
    materialId: imported.materialId,
    revisionId: revision.id,
    segmentIds: detail.segments.map((segment: { id: string }) => segment.id) as string[],
  };
}

async function mockConfiguredSpeech(page: Page) {
  await mockTranscriptCapabilities(page);
  await routeFeatureReadiness(page, { speech: 'fixture-whisper-large' });
}

function queuedTask(id: string, materialId: string, revisionId: string): TaskRecord {
  const at = new Date().toISOString();
  return {
    id,
    type: 'align',
    status: 'queued',
    stage: '等待工作进程',
    input: { materialId, materialRevisionId: revisionId, transcribe: true },
    createdAt: at,
    updatedAt: at,
    attempts: 0,
    runAttempt: 0,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
}

function localTask(
  id: string,
  type: 'local_model_download' | 'local_transcribe',
  input: Record<string, unknown>,
  status: TaskRecord['status'] = 'queued',
): TaskRecord {
  const at = new Date().toISOString();
  return {
    id,
    type,
    status,
    stage: status === 'queued' ? '等待本地 CPU 资源' : '任务已取消',
    input,
    createdAt: at,
    updatedAt: at,
    attempts: 0,
    runAttempt: 0,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
}

function localModelSettings(
  smallState: 'missing' | 'partial' | 'downloading' | 'ready',
  smallTaskId: string | null = null,
): LocalSpeechSettings {
  return {
    downloadSource: 'https://huggingface.co',
    pythonIndex: null,
    ffmpegSource: 'auto',
    runtime: { configured: true, reason: null },
    models: [
      {
        id: 'small.en',
        name: 'Whisper small.en',
        sizeBytes: 464 * 1024 * 1024,
        downloadedBytes: smallState === 'partial' ? 120 * 1024 * 1024 : 0,
        state: smallState,
        downloadJobId: smallTaskId,
        secondsPerAudioSecond: 0.19,
      },
      {
        id: 'large-v3-turbo',
        name: 'Whisper large-v3-turbo',
        sizeBytes: 1536 * 1024 * 1024,
        downloadedBytes: 0,
        state: 'missing',
        downloadJobId: null,
        secondsPerAudioSecond: 0.31,
      },
    ],
  };
}

test('local speech models require an explicit download and expose cancellable task progress', async ({
  page,
}) => {
  const material = await createStageOneMaterial(page, '本地语音模型下载入口');
  const settings = { ...localModelSettings('missing') };
  const modelTaskId = 'local-model-download-round26';
  let downloadCalls = 0;
  let currentTask = localTask(modelTaskId, 'local_model_download', { modelId: 'small.en' });
  const capabilities = {
    ...configuredTranscriptCapabilities,
    speech: {
      ...configuredTranscriptCapabilities.speech,
      configured: false,
      model: null,
      localConfigured: true,
      local: { configured: true, reason: null },
      reason: '云端语音服务尚未配置。',
    },
  };
  await mockTranscriptCapabilities(page, capabilities);
  await page.route('**/api/v1/local-speech', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: settings } });
    if (route.request().method() === 'PATCH') return route.fulfill({ json: { data: settings } });
    return route.fallback();
  });
  await page.route('**/api/v1/local-speech/models/small.en/download', async (route) => {
    downloadCalls += 1;
    Object.assign(settings, localModelSettings('downloading', modelTaskId));
    return route.fulfill({ json: { data: { jobId: modelTaskId } } });
  });
  await page.route(taskReadRoute(modelTaskId), (route) => {
    const summary = taskSummary(currentTask);
    return route.fulfill({ json: { data: summary } });
  });
  await page.route('**/api/v1/jobs/' + modelTaskId + '/stop', async (route) => {
    currentTask = localTask(
      modelTaskId,
      'local_model_download',
      { modelId: 'small.en' },
      'cancelled',
    );
    return route.fulfill({ json: { data: currentTask } });
  });

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const dialog = await openSpeechDialog(page);
  await expect(dialog.getByRole('radio', { name: /本地 · small.en（推荐）/ })).toBeChecked();
  const cloudEngine = dialog.getByRole('radio', { name: /云端 · 未配置/ });
  await expect(cloudEngine).toBeDisabled();
  await expect(dialog.getByText('本地模型尚未就绪')).toBeVisible();
  await expect(dialog.getByRole('link', { name: '配置云端转写' })).toHaveAttribute(
    'href',
    '/settings#models',
  );
  await expect(dialog.getByRole('button', { name: '下载模型' })).toHaveCount(0);
  const manage = dialog.getByRole('link', { name: '管理本地模型' });
  await expect(manage).toHaveAttribute('href', '/settings#components');
  const manageUrl = (await manage.getAttribute('href'))!;
  await page.goto(manageUrl);
  const components = page.locator('#components');
  const smallModel = components.locator('[data-model-id="small.en"]');
  await expect(smallModel).toContainText('下载约 464 MB');
  await expect(smallModel.getByRole('button', { name: '下载模型' })).toBeVisible();
  expect(downloadCalls).toBe(0);

  const request = page.waitForResponse(
    (response) =>
      response.url().endsWith('/local-speech/models/small.en/download') &&
      response.request().method() === 'POST',
  );
  await smallModel.getByRole('button', { name: '下载模型' }).click();
  expect((await request).ok()).toBeTruthy();
  expect(downloadCalls).toBe(1);
  const banner = components.locator('.transcript-task-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('排队中');
  await expect(banner.getByRole('progressbar')).toBeVisible();
  const cancelDownload = banner.getByRole('button', { name: '取消安装', exact: true });
  await expect(cancelDownload).toBeVisible();
  const bannerBounds = await banner.boundingBox();
  expect(bannerBounds).toBeTruthy();
  for (const control of [cancelDownload, banner.getByRole('link', { name: '查看任务' })]) {
    const bounds = await control.boundingBox();
    expect(bounds).toBeTruthy();
    expect(bounds!.x).toBeGreaterThanOrEqual(bannerBounds!.x);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(bannerBounds!.x + bannerBounds!.width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(bannerBounds!.y + bannerBounds!.height);
  }
  expect(await banner.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    await banner.evaluate((element) => element.clientWidth),
  );
  await cancelDownload.click();
  await expect(banner).toContainText('任务已取消');
});

test('local transcription submits a review task without requiring a cloud key', async ({
  page,
}) => {
  const material = await createStageOneMaterial(page, '本地语音转写工作流');
  const settings = localModelSettings('ready');
  settings.models = settings.models.map((model) => ({ ...model, state: 'ready' }));
  const capabilities = {
    ...configuredTranscriptCapabilities,
    speech: {
      ...configuredTranscriptCapabilities.speech,
      configured: false,
      model: null,
      localConfigured: true,
      local: { configured: true, reason: null },
      reason: '云端语音服务尚未配置。',
    },
  };
  await mockTranscriptCapabilities(page, capabilities);
  await page.route('**/api/v1/local-speech', (route) =>
    route.fulfill({ json: { data: settings } }),
  );
  await page.route('**/api/v1/components/capabilities', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'local-asr',
            title: '本地音频转写',
            status: 'ready',
            settingsPath: '/settings#components',
            dependencies: [
              { id: 'ffmpeg', title: 'FFmpeg / FFprobe', componentId: 'ffmpeg', status: 'ready' },
              {
                id: 'local-runtime',
                title: '本地推理环境',
                componentId: 'local-runtime',
                status: 'ready',
              },
              ...settings.models.map(({ id, name }) => ({
                id,
                title: name,
                componentId: id,
                status: 'ready',
              })),
            ],
          },
        ],
      },
    }),
  );
  const taskId = 'local-transcription-round26';
  let submittedInput: Record<string, unknown> | null = null;
  await page.route(
    '**/api/v1/materials/' + material.materialId + '/local-transcription',
    async (route) => {
      submittedInput = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: { data: { jobId: taskId } } });
    },
  );
  const task = localTask(taskId, 'local_transcribe', {
    materialId: material.materialId,
    modelId: 'small.en',
    startMs: 0,
    endMs: 8000,
    language: 'en',
  });
  await page.route(taskReadRoute(taskId), (route) =>
    route.fulfill({ json: { data: taskSummary(task) } }),
  );

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const dialog = await openSpeechDialog(page);
  await expect(dialog.getByRole('radio', { name: /云端 · 未配置/ })).toBeDisabled();
  await expect(dialog.getByRole('link', { name: '配置云端转写' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '开始转写', exact: true })).toBeEnabled();
  await dialog.getByRole('radio', { name: /large-v3-turbo/ }).check();
  const language = dialog.getByLabel('语言');
  await chooseStudioOption(language, 'zh');
  await dialog.getByRole('radio', { name: /small.en/ }).check();
  await expect(language).toHaveAttribute('value', 'en');
  await language.click();
  const languages = dialog.getByRole('listbox');
  await expect(languages).toBeVisible();
  await expect(languages.locator('[role="option"][data-value="zh"]')).toHaveCount(0);
  await language.press('Escape');

  const submit = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + material.materialId + '/local-transcription') &&
      response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: '开始转写', exact: true }).click();
  expect((await submit).ok()).toBeTruthy();
  expect(submittedInput).toMatchObject({
    baseRevisionId: material.revisionId,
    modelId: 'small.en',
    startMs: 0,
    endMs: 8000,
    language: 'en',
  });
  expect(submittedInput).not.toHaveProperty('materialId');
  const banner = page.locator('.transcript-task-banner').filter({ hasText: '语音转写' });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('排队中');
  await expect(banner.getByRole('link', { name: '查看任务' })).toHaveAttribute(
    'href',
    '/jobs?task=' + taskId,
  );
});

test('settings let the learner change the download source and remove an installed model', async ({
  page,
}) => {
  let settings = localModelSettings('ready');
  await page.route('**/api/v1/local-speech', async (route) => {
    if (route.request().method() === 'PATCH') {
      const { downloadSource } = route.request().postDataJSON() as { downloadSource: string };
      settings = { ...settings, downloadSource };
    }
    return route.fulfill({ json: { data: settings } });
  });
  await page.route('**/api/v1/local-speech/models/small.en', async (route) => {
    settings = {
      ...settings,
      models: settings.models.map((model) =>
        model.id === 'small.en'
          ? { ...model, state: 'missing', downloadedBytes: 0, downloadJobId: null }
          : model,
      ),
    };
    return route.fulfill({ json: { data: settings } });
  });

  await page.goto('/settings#components');
  const models = page.locator('.settings-local-speech');
  await expect(models.getByRole('heading', { name: '本地 AI 推理套件' })).toBeVisible();
  await expect(models.locator('[data-model-id="small.en"]')).toContainText('已下载');
  await models.getByText('Python 包镜像源与模型下载源', { exact: true }).click();
  const source = models.getByRole('group', { name: /模型下载源/u });
  await expect(source.getByRole('radio', { name: /Hugging Face 官方/u })).toBeChecked();
  const patched = () =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/local-speech') && response.request().method() === 'PATCH',
    );
  // A preset saves as soon as it is picked.
  let saved = patched();
  await source.getByRole('radio', { name: /hf-mirror 镜像/u }).check();
  expect((await saved).request().postDataJSON()).toEqual({
    downloadSource: 'https://hf-mirror.com',
  });
  await expect(source.getByRole('status')).toHaveText('已保存');
  await expect(source.getByRole('radio', { name: /hf-mirror 镜像/u })).toBeChecked();

  // Any other address is typed and saved explicitly.
  await source.getByRole('radio', { name: /自定义地址/u }).check();
  const address = source.getByLabel('模型下载源地址');
  await address.fill('mirror.example');
  await expect(source).toContainText('请填写以 http:// 或 https:// 开头的地址。');
  await expect(source.getByRole('button', { name: '使用此地址' })).toBeDisabled();
  await address.fill('https://mirror.example/hf');
  saved = patched();
  await source.getByRole('button', { name: '使用此地址' }).click();
  expect((await saved).request().postDataJSON()).toEqual({
    downloadSource: 'https://mirror.example/hf',
  });
  await expect(source.getByRole('radio', { name: /自定义地址/u })).toBeChecked();
  await expect(address).toHaveValue('https://mirror.example/hf');

  const deleted = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/local-speech/models/small.en') &&
      response.request().method() === 'DELETE',
  );
  const deleteModel = models
    .locator('[data-model-id="small.en"]')
    .getByRole('button', { name: '删除模型' });
  await deleteModel.click();
  await acceptStudioConfirmation(deleteModel);
  expect((await deleted).ok()).toBeTruthy();
  await expect(
    models.locator('[data-model-id="small.en"]').getByRole('button', { name: '下载模型' }),
  ).toBeVisible();
});

test('stage one prominently offers explicit full-audio transcription when source text already exists', async ({
  page,
}) => {
  const material = await createStageOneMaterial(page, '阶段一整段 AI 转写入口');
  await mockConfiguredSpeech(page);
  const taskId = 'stage-one-full-transcription';
  const requests: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/materials/' + material.materialId + '/align', async (route) => {
    requests.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: { data: { jobId: taskId } } });
  });
  await page.route(taskReadRoute(taskId), (route) => {
    const task = queuedTask(taskId, material.materialId, material.revisionId);
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    return route.fulfill({ json: { data: isSummary ? taskSummary(task) : task } });
  });

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const dialog = await openSpeechDialog(page);
  await expect(dialog).toContainText('fixture-whisper-large');
  await dialog.getByRole('radio', { name: /云端 · fixture-whisper-large/ }).check();
  const regenerate = dialog.getByRole('button', { name: '开始转写', exact: true });
  await expect(regenerate).toBeEnabled();
  expect(requests).toHaveLength(0);

  const submit = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + material.materialId + '/align') &&
      response.request().method() === 'POST',
  );
  await regenerate.click();
  expect((await submit).ok()).toBeTruthy();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    materialRevisionId: material.revisionId,
    transcribe: true,
  });
  await expect(
    page.locator('.transcript-task-banner').filter({ hasText: '语音转写' }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/materials/${material.materialId}/edit`));
});

test('stage one exposes sentence-level ASR in the regular editor and applies a mocked result only when requested', async ({
  page,
}) => {
  const material = await createStageOneMaterial(page, '阶段一逐句 AI 重识别');
  await mockConfiguredSpeech(page);
  const taskId = 'stage-one-sentence-recognition';
  const recognizedText = 'The travelers were ready to leave before dawn.';
  const previewRequests: Array<Record<string, unknown>> = [];
  await page.route(
    '**/api/v1/materials/' + material.materialId + '/transcription-preview',
    async (route) => {
      previewRequests.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { data: { jobId: taskId } } });
    },
  );
  const at = new Date().toISOString();
  const completedTask: TaskRecord = {
    id: taskId,
    type: 'transcribe_excerpt',
    status: 'succeeded',
    stage: '识别完成',
    input: {
      materialId: material.materialId,
      materialRevisionId: material.revisionId,
      segmentIds: [material.segmentIds[0]],
      startMs: 1200,
      endMs: 3900,
    },
    output: { text: recognizedText },
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  await page.route(taskReadRoute(taskId), (route) => {
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    return route.fulfill({
      json: { data: isSummary ? taskSummary(completedTask) : completedTask },
    });
  });

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  await expect(page.getByText('获取文稿', { exact: true }).first()).toBeVisible();
  const original = page.getByLabel('本句原文', { exact: true });
  await expect(original).toHaveValue(sentences[0]!);
  const currentSentence = await openSentenceCandidates(page);
  const recognition = currentSentence.getByRole('region', { name: '语音模型识别' });
  await expect(recognition).toBeVisible();
  await expect(recognition).toContainText('fixture-whisper-large');
  await expect(recognition).toContainText('识别范围：0:01.200 → 0:03.900');

  const submit = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + material.materialId + '/transcription-preview') &&
      response.request().method() === 'POST',
  );
  let revisionWrites = 0;
  page.on('request', (request) => {
    if (
      request.url().includes('/api/v1/materials/' + material.materialId + '/revisions') &&
      request.method() === 'POST'
    )
      revisionWrites += 1;
  });
  await recognition.getByRole('button', { name: '用语音模型识别此范围', exact: true }).click();
  expect((await submit).ok()).toBeTruthy();
  expect(previewRequests).toEqual([
    {
      materialRevisionId: material.revisionId,
      segmentIds: [material.segmentIds[0]],
      startMs: 1200,
      endMs: 3900,
    },
  ]);
  await expect(recognition.getByLabel('识别结果')).toHaveValue(recognizedText);
  await expect(original).toHaveValue(sentences[0]!);

  await recognition.getByRole('button', { name: '采用识别文字', exact: true }).click();
  await expect(original).toHaveValue(recognizedText);
  await expect(currentSentence).toBeHidden();
  expect(previewRequests).toHaveLength(1);
  expect(revisionWrites).toBe(0);
  await page.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp('revision=' + material.revisionId));
  const revisionId = new URL(page.url()).searchParams.get('revision');
  const saved = (
    await (
      await page.request.get(
        '/api/v1/materials/' + material.materialId + '?revisionId=' + revisionId,
      )
    ).json()
  ).data;
  expect(saved.segments[0].text).toBe(recognizedText);
  expect(saved.revision.status).toBe('needs_review');
  const originalDetail = (
    await (
      await page.request.get(
        '/api/v1/materials/' + material.materialId + '?revisionId=' + material.revisionId,
      )
    ).json()
  ).data;
  expect(originalDetail.segments[0].text).toBe(sentences[0]);
  expect(originalDetail.revision.status).toBe('ready');
});

test('stage one explains that audio is required before full transcription can start', async ({
  page,
}) => {
  const importResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '没有音频时的转写入口',
      format: 'text',
      text: transcript,
    },
  });
  expect(importResponse.ok()).toBeTruthy();
  const material = (await importResponse.json()).data as {
    materialId: string;
    revisionId: string;
  };
  await mockConfiguredSpeech(page);
  let alignRequests = 0;
  await page.route('**/api/v1/materials/' + material.materialId + '/align', async (route) => {
    alignRequests += 1;
    await route.fulfill({ json: { data: { jobId: 'unexpected-transcription' } } });
  });

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  await expect(page.locator('.transcript-acquisition-menu')).toBeVisible();
  await openAcquisition(page);
  const menu = page.locator('.transcript-acquisition-menu');
  await menu.getByRole('button', { name: /重新语音转写/ }).click();
  await expect(menu.getByRole('alert')).toContainText('请先在处理设置中导入音频。');
  expect(alignRequests).toBe(0);
});

test('stage one can generate the first transcript from audio alone', async ({ page }) => {
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '仅音频生成首份文稿',
      audio: { name: 'audio-only.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(response.ok()).toBeTruthy();
  const material = (await response.json()).data;
  await mockConfiguredSpeech(page);
  const requests: Array<Record<string, unknown>> = [];
  const taskId = 'stage-one-first-transcription';
  await page.route('**/api/v1/materials/' + material.materialId + '/align', async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: { jobId: taskId } } });
  });
  await page.route(taskReadRoute(taskId), (route) => {
    const task = queuedTask(taskId, material.materialId, '');
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    return route.fulfill({ json: { data: isSummary ? taskSummary(task) : task } });
  });
  await page.goto(`/materials/${material.materialId}/edit?step=transcript`);
  const dialog = await openSpeechDialog(page);
  await dialog.getByRole('radio', { name: /云端 · fixture-whisper-large/ }).check();
  const generate = dialog.getByRole('button', { name: '开始转写', exact: true });
  await expect(generate).toBeEnabled();
  expect(requests).toHaveLength(0);
  await generate.click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator('.transcript-task-banner').filter({ hasText: '语音转写' }),
  ).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ transcribe: true });
});
const CHINESE_SRT = '1\n00:00:00,200 --> 00:00:03,000\n旅行者们在黎明前准备出发。\n';

test('a new transcript keeps its translations and takes Chinese from a subtitle file', async ({
  page,
}) => {
  const material = await createStageOneMaterial(page, '转写另配译文');
  await mockTranscriptCapabilities(page, {
    ...configuredTranscriptCapabilities,
    speech: {
      ...configuredTranscriptCapabilities.speech,
      configured: false,
      model: null,
      localConfigured: true,
      local: { configured: true, reason: null },
      reason: '云端语音服务尚未配置。',
    },
  });
  await page.route('**/api/v1/local-speech', (route) =>
    route.fulfill({ json: { data: localModelSettings('ready') } }),
  );
  const taskId = 'local-transcription-translation';
  let submittedInput: Record<string, unknown> | null = null;
  await page.route(
    '**/api/v1/materials/' + material.materialId + '/local-transcription',
    async (route) => {
      submittedInput = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: { data: { jobId: taskId } } });
    },
  );
  // The transcript was saved; the separate translation step failed (FE-55 needs_review).
  const done: TaskRecord = {
    ...localTask(taskId, 'local_transcribe', { materialId: material.materialId }, 'needs_review'),
    stage: '需要复核',
    output: {
      revisionId: material.revisionId,
      segmentCount: 2,
      translationCarriedCount: 2,
      translationDroppedCount: 1,
      translationImportError: '平台字幕下载失败',
      warnings: ['平台字幕下载失败'],
    },
  };
  let fullTaskDetailReads = 0;
  await page.route(taskReadRoute(taskId), (route) => {
    const summary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    if (!summary) fullTaskDetailReads += 1;
    return route.fulfill({ json: { data: summary ? taskSummary(done) : done } });
  });

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const dialog = await openSpeechDialog(page);
  const start = dialog.getByRole('button', { name: '开始转写', exact: true });
  const section = dialog.locator('.acquisition-translation');
  await expect(section.locator('summary')).toContainText('保留现有译文 · 不另外导入');
  await section.locator('summary').click();
  await expect(section.getByRole('radio', { name: /视频平台的中文字幕/u })).toBeDisabled();

  await section.getByRole('radio', { name: /中文或双语字幕文件/u }).check();
  await expect(section).toContainText('选好字幕文件或字幕轨后才能开始');
  await expect(start).toBeDisabled();
  await section.getByLabel('选择字幕文件').setInputFiles({
    name: 'lesson.zh.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(CHINESE_SRT),
  });
  await expect(start).toBeEnabled();
  await expect(section.locator('summary')).toContainText('保留现有译文 · 另导入：字幕文件');

  // Without inherited translations there is nothing for the new source to override.
  const keep = section.getByRole('checkbox', { name: /保留现有译文/u });
  const override = section.getByRole('checkbox', { name: /新来源覆盖带过来的字幕和 AI 译文/u });
  await keep.uncheck();
  await expect(override).toHaveCount(0);
  await keep.check();
  await override.check();

  await start.click();
  await expect.poll(() => submittedInput).not.toBeNull();
  expect(submittedInput).toMatchObject({
    baseRevisionId: material.revisionId,
    modelId: 'small.en',
    keepTranslations: true,
    translation: {
      overwrite: 'replace_subtitle_and_model',
      source: { kind: 'subtitle_file', fileName: 'lesson.zh.srt', text: CHINESE_SRT },
    },
  });

  const result = page
    .locator('.transcript-task-banner')
    .filter({ hasText: '语音转写' })
    .getByRole('region', { name: '译文结果' });
  await expect(result).toContainText('从上一版带过来 2 句译文');
  await expect(result).toContainText('1 条旧译文没能放进新句子（上一版里仍在）');
  await expect(result.getByRole('alert')).toContainText(
    '译文没有导入：平台字幕下载失败。原文已经保存。',
  );
  await expect(result).not.toContainText('填入 0 句');
  expect(fullTaskDetailReads).toBe(0);
});
