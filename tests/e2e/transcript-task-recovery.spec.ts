import { expect, test } from '@playwright/test';
import type { TaskSummary } from '@listening/contracts';
import { fixtureWav } from '../fixtures/ready-material';
import { mockTranscriptCapabilities } from './transcript-workspace-fixtures';

test('a completed transcript result survives reload until dismissed', async ({ page }) => {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '任务结果恢复',
      audio: {
        name: 'recovery-fixture.wav',
        mimeType: 'audio/wav',
        buffer: fixtureWav(8),
      },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data as { materialId: string };
  const resultTask: TaskSummary = {
    id: 'ocr-result-recovery',
    type: 'subtitle_ocr',
    status: 'needs_review',
    stage: '识别完成',
    createdAt: '2026-10-31T10:00:00.000Z',
    updatedAt: '2026-10-31T10:01:00.000Z',
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 1,
    inputSummary: { materialId },
    outputSummary: {
      shape: 'object',
      byteLength: 0,
      fields: { materialId, revisionId: 'ocr-result-revision' },
    },
    checkpointSummary: {},
  };
  let listedTasks: TaskSummary[] = [];
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: listedTasks, requestId: 'recovery-test' } }),
  );
  await page.route('**/api/v1/jobs/' + resultTask.id + '?view=summary', (route) =>
    route.fulfill({ json: { data: resultTask, requestId: 'recovery-test' } }),
  );
  await mockTranscriptCapabilities(page);
  await page.goto('/materials/' + materialId + '/edit?step=transcript');
  await expect(page.locator('.transcript-task-banner')).toHaveCount(0);
  listedTasks = [resultTask];
  await page.reload();

  const banner = page.locator('.transcript-task-banner');
  await expect(banner).toContainText('识别已完成');
  const resultLink = banner.getByRole('link', { name: '查看新版本', exact: true });
  await expect(resultLink).toHaveAttribute(
    'href',
    '/materials/' + materialId + '/edit?step=transcript&revision=ocr-result-revision',
  );
  expect(new URL(page.url()).searchParams.has('revision')).toBe(false);

  await banner.getByRole('button', { name: '关闭处理结果' }).click();
  await expect(banner).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.transcript-task-banner')).toHaveCount(0);

  const activeTask: TaskSummary = {
    ...resultTask,
    id: 'queued-speech-recovery',
    type: 'local_transcribe',
    status: 'queued',
    stage: '排队中',
    outputSummary: undefined,
  };
  listedTasks = [resultTask, activeTask];
  await page.route('**/api/v1/jobs/' + activeTask.id + '?view=summary', (route) =>
    route.fulfill({ json: { data: activeTask, requestId: 'recovery-test' } }),
  );
  await page.reload();
  await expect(page.locator('.transcript-task-banner')).toHaveAttribute('data-status', 'queued');
  await expect(page.locator('.transcript-task-banner')).toContainText('语音转写');
  await expect(page.getByRole('link', { name: '查看新版本', exact: true })).toHaveCount(0);
});
