import { expect, test } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskSummary } from './task-fixtures';

test('reports measured chunks and freezes a failed stage without inventing a percentage', async ({
  page,
}) => {
  const at = new Date(Date.now() - 4000).toISOString();
  const task: TaskRecord = {
    id: 'progress-example',
    type: 'align',
    status: 'running',
    stage: '转写音频',
    input: {},
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    runId: 'run-1',
    checkpoints: {},
    history: [],
    events: [],
    progress: {
      runId: 'run-1',
      startedAt: at,
      updatedAt: at,
      currentStepKey: 'transcribe',
      steps: [
        {
          key: 'transcribe',
          label: '分块转写',
          status: 'running',
          startedAt: at,
          updatedAt: at,
          completedUnits: 1,
          totalUnits: 3,
          unitLabel: '分块',
        },
      ],
    },
  };
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [taskSummary(task)] } }),
  );
  await page.goto('/jobs');
  const panel = page.getByRole('region', { name: '详细处理进度' });
  await expect(panel.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '33');
  await expect(panel).toContainText('1/3');
  task.progress!.steps[0] = {
    key: 'transcribe',
    label: '声学计算',
    status: 'running',
    startedAt: at,
    updatedAt: at,
  };
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(panel.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
  await expect(panel.locator('.is-indeterminate')).toHaveCount(1);
  task.status = 'failed';
  task.error = '音频处理超时';
  task.progress!.steps[0].status = 'failed';
  task.progress!.steps[0].finishedAt = at;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(panel.locator('.is-indeterminate')).toHaveCount(0);
  await expect(panel).toContainText('失败');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await page.screenshot({
    path: '/tmp/listening-task-progress-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
});
