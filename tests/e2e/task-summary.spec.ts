import { expect, test } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';

const startedAt = '2026-10-29T10:00:00.000Z';
const progressUpdatedAt = '2026-10-29T10:00:05.000Z';
const finishedAt = '2026-10-29T10:00:10.000Z';
const fullInputMarker = 'FULL_TASK_INPUT_PAYLOAD';
const fullOutputMarker = 'FULL_TASK_OUTPUT_PAYLOAD';
const fullHistoryMarker = 'FULL_TASK_HISTORY_PAYLOAD';
const fullCheckpointMarker = 'FULL_TASK_CHECKPOINT_PAYLOAD';

function taskDetail(status: TaskRecord['status'], updatedAt: string): TaskRecord {
  return {
    id: 'task-summary-contract',
    type: 'transcribe_excerpt',
    status,
    stage:
      status === 'succeeded'
        ? '识别完成'
        : updatedAt === startedAt
          ? '等待音频片段'
          : '识别音频片段',
    input: {
      materialId: 'material-summary-contract',
      materialRevisionId: 'revision-summary-contract',
      segmentIds: ['segment-summary-contract'],
      startMs: 1200,
      endMs: 6400,
      privateNotes: fullInputMarker,
    },
    ...(status === 'succeeded'
      ? { output: { text: fullOutputMarker, model: 'fixture-whisper-large' } }
      : {}),
    createdAt: startedAt,
    updatedAt,
    attempts: 2,
    runAttempt: 1,
    inputVersion: 3,
    runId: 'task-summary-run',
    checkpoints: { privatePayload: fullCheckpointMarker, ocrRetries: [{ attempt: 1 }] },
    history: [
      {
        runId: 'task-summary-prior-run',
        attempt: 1,
        input: { privateHistoryInput: fullHistoryMarker },
        status: 'failed',
        stage: '音频片段转写',
        error: '第一次识别超时',
        startedAt,
        updatedAt: progressUpdatedAt,
        finishedAt: progressUpdatedAt,
      },
    ],
    events: [],
    ...(status === 'running'
      ? {
          progress: {
            runId: 'task-summary-run',
            startedAt,
            updatedAt,
            currentStepKey: 'transcribe_excerpt',
            steps: [
              {
                key: 'transcribe_excerpt',
                label: '识别音频片段',
                status: 'running',
                startedAt,
                updatedAt,
                completedUnits: updatedAt === startedAt ? 0 : 1,
                totalUnits: 2,
                unitLabel: '句',
              },
            ],
          },
        }
      : {}),
  };
}

test('job lists poll small summaries and fetch one full terminal detail only when selected', async ({
  page,
}) => {
  let current = taskDetail('running', startedAt);
  let listReads = 0;
  let advanceToTerminal = false;
  let detailReads = 0;
  const serializedSummaries: string[] = [];

  await page.route('**/api/v1/jobs', async (route) => {
    listReads += 1;
    if (advanceToTerminal) {
      current = taskDetail('succeeded', finishedAt);
      advanceToTerminal = false;
    } else if (listReads > 1 && current.status === 'running') {
      current = taskDetail('running', progressUpdatedAt);
    }
    const summary = taskSummary(current);
    serializedSummaries.push(JSON.stringify(summary));
    await route.fulfill({ json: { data: [summary] } });
  });
  await page.route(taskReadRoute('task-summary-contract'), async (route) => {
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    if (!isSummary) detailReads += 1;
    await route.fulfill({ json: { data: isSummary ? taskSummary(current) : current } });
  });

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/jobs');
  const row = page.locator('.task-row[data-task-id="task-summary-contract"]');
  await expect(row.locator('.task-status')).toHaveText('处理中');
  await expect(row.locator('.task-stage')).toContainText('等待音频片段');
  await expect(row.getByRole('region', { name: '详细处理进度' })).toContainText('0/2');
  await expect(page.getByText(new RegExp(fullInputMarker + '|' + fullOutputMarker))).toHaveCount(0);
  expect(detailReads).toBe(0);

  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(row.locator('.task-stage')).toContainText('识别音频片段');
  await expect(row.getByRole('region', { name: '详细处理进度' })).toContainText('1/2');
  expect(detailReads).toBe(0);
  advanceToTerminal = true;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(row.locator('.task-status')).toHaveText('已完成');
  expect(detailReads).toBe(0);

  await row.getByRole('button', { name: '查看详情', exact: true }).click();
  await expect(row.getByRole('button', { name: '收起详情', exact: true })).toBeVisible();
  await expect.poll(() => detailReads).toBe(1);
  await row.getByText(/识别文字 · fixture-whisper-large/).click();
  await expect(row).toContainText(fullOutputMarker);
  await row.getByText(/运行记录（1）/).click();
  await expect(row).toContainText('第一次识别超时');
  await expect(row).not.toContainText(fullHistoryMarker);
  await expect(row).not.toContainText(fullCheckpointMarker);

  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await page.screenshot({ path: '/tmp/listening-task-summary-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(row.locator('.task-status')).toHaveText('已完成');
  expect(detailReads).toBe(1);
  await page.screenshot({ path: '/tmp/listening-task-summary-mobile.png', fullPage: true });

  for (const response of serializedSummaries) {
    expect(response).not.toContain(fullInputMarker);
    expect(response).not.toContain(fullOutputMarker);
    expect(response).not.toContain(fullHistoryMarker);
    expect(response).not.toContain(fullCheckpointMarker);
    const parsed: unknown = JSON.parse(response);
    expect(parsed).not.toHaveProperty('input');
    expect(parsed).not.toHaveProperty('output');
    expect(parsed).not.toHaveProperty('history');
    expect(parsed).not.toHaveProperty('checkpoints');
    expect(parsed).toHaveProperty('checkpointSummary.retryCount', 1);
  }
});

test('fractional measured seconds remain visible in mobile task summaries', async ({ page }) => {
  const detail = taskDetail('running', progressUpdatedAt);
  if (!detail.progress) throw new Error('Fixture must include measured progress');
  detail.progress.steps[0] = {
    ...detail.progress.steps[0],
    completedUnits: 2.625,
    totalUnits: 9.5,
    unitLabel: '秒',
  };
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [taskSummary(detail)] } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/jobs');
  const progress = page.getByRole('region', { name: '详细处理进度' });
  await expect(progress).toContainText('2.625/9.5 秒');
  await expect(progress.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '28');
});
