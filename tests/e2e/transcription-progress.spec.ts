import { openSentenceCandidates } from './review-actions';
import { mockTranscriptCapabilities, openSpeechDialog } from './transcript-workspace-fixtures';
import { expect, test, type Page } from '@playwright/test';
import type { TaskProgress, TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { routeFeatureReadiness } from './model-settings-fixtures';

const transcript = 'The travelers prepared to leave before dawn.';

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

function progressFixture(runId: string, currentStepKey: string, label: string): TaskProgress {
  const at = new Date(Date.now() - 1500).toISOString();
  return {
    runId,
    startedAt: at,
    updatedAt: at,
    currentStepKey,
    steps: [
      {
        key: currentStepKey,
        label,
        status: 'running',
        startedAt: at,
        updatedAt: at,
        detail: '已识别 1/3 个音频块',
        completedUnits: 1,
        totalUnits: 3,
        unitLabel: '音频块',
      },
    ],
  };
}

function excerptProgressFixture(runId: string): TaskProgress {
  const at = new Date(Date.now() - 1500).toISOString();
  return {
    runId,
    startedAt: at,
    updatedAt: at,
    currentStepKey: 'transcribe_excerpt',
    steps: [
      {
        key: 'transcribe_excerpt',
        label: '识别音频片段',
        status: 'running',
        startedAt: at,
        updatedAt: at,
      },
    ],
  };
}

function excerptTask(
  id: string,
  materialId: string,
  revisionId: string,
  status: 'queued' | 'running' | 'succeeded',
  options: { progress?: TaskProgress; text?: string } = {},
): TaskRecord {
  const at = new Date().toISOString();
  const runId = options.progress?.runId;
  return {
    id,
    type: 'transcribe_excerpt',
    status,
    stage:
      status === 'queued' ? '等待工作进程' : status === 'running' ? '转写音频片段' : '识别完成',
    input: {
      materialId,
      materialRevisionId: revisionId,
      segmentIds: ['segment-excerpt'],
      startMs: 1000,
      endMs: 7000,
    },
    ...(options.text ? { output: { text: options.text } } : {}),
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    ...(runId ? { runId } : {}),
    checkpoints: {},
    history: [],
    events: [],
    ...(options.progress ? { progress: options.progress } : {}),
  };
}

function fullTranscriptionTask(id: string, materialId: string, revisionId: string): TaskRecord {
  const at = new Date().toISOString();
  const runId = 'full-transcription-run';
  return {
    id,
    type: 'align',
    status: 'running',
    stage: '转写音频',
    input: { materialId, materialRevisionId: revisionId, transcribe: true },
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    runId,
    checkpoints: {},
    history: [],
    events: [],
    progress: progressFixture(runId, 'transcribe', '整段语音转写'),
  };
}

async function createTimedMaterial(page: Page, title: string) {
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title,
      format: 'text',
      text: transcript,
      audio: { name: 'transcription-progress.wav', mimeType: 'audio/wav', buffer: wav() },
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
        segments: [
          {
            text: transcript,
            textStartOffset: 0,
            textEndOffset: transcript.length,
            timeStartMs: 1000,
            timeEndMs: 7000,
            alignmentStatus: 'manual',
          },
        ],
      },
    },
  );
  expect(revisionResponse.ok()).toBeTruthy();
  const revision = (await revisionResponse.json()).data as { id: string; version: number };
  const publishResponse = await page.request.post('/api/v1/revisions/' + revision.id + '/publish', {
    data: { expectedVersion: revision.version },
  });
  expect(publishResponse.ok()).toBeTruthy();
  return { materialId: imported.materialId, revisionId: revision.id };
}

async function mockConfiguredSpeech(page: Page) {
  await mockTranscriptCapabilities(page);
  await routeFeatureReadiness(page, { speech: 'fixture-whisper-large' });
}

test('the idle task queue discovers a new excerpt transcription and renders its waiting progress without refresh', async ({
  page,
}) => {
  const taskId = 'new-excerpt-after-empty-queue';
  const runId = 'excerpt-poll-run';
  const progress = excerptProgressFixture(runId);
  let listReads = 0;
  await page.route('**/api/v1/jobs', (route) => {
    listReads += 1;
    if (listReads === 1) return route.fulfill({ json: { data: [] } });
    const task =
      listReads === 2
        ? excerptTask(taskId, 'material-excerpt-poll', 'revision-excerpt-poll', 'queued')
        : excerptTask(taskId, 'material-excerpt-poll', 'revision-excerpt-poll', 'running', {
            progress,
          });
    return route.fulfill({ json: { data: [taskSummary(task)] } });
  });

  await page.goto('/jobs');
  await expect(page.getByText('当前没有处理任务', { exact: true })).toBeVisible();
  const row = page.locator('.task-row').filter({ hasText: '所选音频语音识别' });
  await expect(row).toBeVisible({ timeout: 15000 });
  await expect(row.locator('.task-status')).toHaveText('处理中');
  await expect(row.locator('.task-stage')).toContainText('转写音频片段');
  const progressPanel = row.getByRole('region', { name: '详细处理进度' });
  await expect(progressPanel).toBeVisible();
  const progressBar = progressPanel.getByRole('progressbar');
  await expect(progressBar).not.toHaveAttribute('aria-valuenow');
  await expect(progressBar).toHaveAttribute('aria-valuetext', /无法估计进度/);
  await expect(progressPanel).toContainText('已耗时');
  expect(listReads).toBeGreaterThanOrEqual(3);
});

test('excerpt recognition retries a failed initial task read, reports structured progress, and loads the result automatically', async ({
  page,
}) => {
  const material = await createTimedMaterial(page, '节选识别进度恢复');
  await mockConfiguredSpeech(page);
  const taskId = 'excerpt-task-read-recovers';
  const runId = 'excerpt-task-run';
  const recognizedText = 'The travelers were ready to leave before dawn.';
  await page.route(
    '**/api/v1/materials/' + material.materialId + '/transcription-preview',
    (route) => route.fulfill({ json: { data: { jobId: taskId } } }),
  );

  let taskReads = 0;
  let detailReads = 0;
  await page.route(taskReadRoute(taskId), async (route) => {
    if (new URL(route.request().url()).searchParams.get('view') !== 'summary') {
      detailReads += 1;
      const complete: TaskRecord = {
        ...excerptTask(taskId, material.materialId, material.revisionId, 'succeeded', {
          text: recognizedText,
        }),
        runId,
      };
      await route.fulfill({ json: { data: complete } });
      return;
    }
    taskReads += 1;
    if (taskReads === 1) {
      await route.fulfill({
        status: 503,
        json: { error: { code: 'temporarily_unavailable', message: '模拟首次任务读取失败' } },
      });
      return;
    }
    if (taskReads === 2) {
      await route.fulfill({
        json: {
          data: taskSummary(
            excerptTask(taskId, material.materialId, material.revisionId, 'running', {
              progress: excerptProgressFixture(runId),
            }),
          ),
        },
      });
      return;
    }
    if (taskReads === 3) await new Promise((resolve) => setTimeout(resolve, 1800));
    await route.fulfill({
      json: {
        data: taskSummary(
          excerptTask(taskId, material.materialId, material.revisionId, 'succeeded', {
            text: recognizedText,
          }),
        ),
      },
    });
  });

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const currentSentence = await openSentenceCandidates(page);
  const recognition = currentSentence.getByRole('region', { name: '语音模型识别' });
  await expect(recognition).toBeVisible();
  const submit = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + material.materialId + '/transcription-preview') &&
      response.request().method() === 'POST',
  );
  await recognition.getByRole('button', { name: '用语音模型识别此范围', exact: true }).click();
  expect((await submit).ok()).toBeTruthy();

  const progressPanel = recognition.getByRole('region', { name: '详细处理进度' });
  await expect(progressPanel).toBeVisible({ timeout: 12000 });
  await expect(progressPanel).toContainText('识别音频片段');
  const progressBar = progressPanel.getByRole('progressbar');
  await expect(progressBar).not.toHaveAttribute('aria-valuenow');
  await expect(progressBar).toHaveAttribute('aria-valuetext', /无法估计进度/);
  await expect(progressPanel).toContainText('已耗时');
  await expect(recognition.getByLabel('识别结果')).toHaveValue(recognizedText, {
    timeout: 15000,
  });
  expect(taskReads).toBeGreaterThanOrEqual(3);
  expect(detailReads).toBe(1);
  await expect(
    recognition.getByRole('button', { name: '采用识别文字', exact: true }),
  ).toBeVisible();
});

test('full-audio transcription exposes its submission status while the mocked task request is pending', async ({
  page,
}) => {
  const material = await createTimedMaterial(page, '整段转写提交状态');
  await mockConfiguredSpeech(page);
  const taskId = 'full-transcription-pending-response';
  const task = fullTranscriptionTask(taskId, material.materialId, material.revisionId);
  const requestBodies: Array<Record<string, unknown>> = [];
  let releaseResponse!: () => void;
  const responseGate = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  await page.route('**/api/v1/materials/' + material.materialId + '/align', async (route) => {
    requestBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await responseGate;
    await route.fulfill({ json: { data: { jobId: taskId } } });
  });
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [taskSummary(task)] } }),
  );
  await page.route(taskReadRoute(taskId), (route) => {
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    return route.fulfill({ json: { data: isSummary ? taskSummary(task) : task } });
  });

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const panel = await openSpeechDialog(page);
  await panel.getByRole('radio', { name: /云端 ·/ }).check();
  const submitButton = panel.getByRole('button', { name: '开始转写', exact: true });
  await expect(submitButton).toBeEnabled();

  const click = submitButton.click();
  try {
    await expect(submitButton).toBeDisabled({
      timeout: 5000,
    });
    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0]).toMatchObject({
      materialRevisionId: material.revisionId,
      transcribe: true,
    });
  } finally {
    releaseResponse();
  }
  await click;
  await expect(panel).toBeHidden();
  await expect(
    page.locator('.transcript-task-banner').filter({ hasText: '语音转写' }),
  ).toBeVisible();
  const taskLink = page.getByRole('link', { name: '查看任务', exact: true });
  await expect(taskLink).toHaveAttribute('href', '/jobs?task=' + taskId);
  await taskLink.click();
  await expect(page).toHaveURL(new RegExp('/jobs\\?task=' + taskId));
  const row = page.locator('.task-row').filter({ hasText: '转写音频' });
  await expect(row).toBeVisible();
  await expect(row.getByRole('region', { name: '详细处理进度' })).toContainText('整段语音转写');
});
