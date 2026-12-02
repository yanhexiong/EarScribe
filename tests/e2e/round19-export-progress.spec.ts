import { expect, test } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskSummary } from './task-fixtures';

test('a completed export closes every sequential stage after returning to the task page', async ({
  page,
}) => {
  const at = '2026-10-23T12:00:00.000Z';
  const task: TaskRecord = {
    id: 'round19-export-progress',
    type: 'library_export',
    status: 'succeeded',
    stage: '处理完成',
    input: { exportId: 'round19-export', title: 'LTT讲义阶段复验' },
    output: { exportId: 'round19-export', partCount: 1, warnings: [] },
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    runId: 'round19-export-run',
    checkpoints: {},
    history: [],
    events: [],
    progress: {
      runId: 'round19-export-run',
      startedAt: at,
      updatedAt: at,
      currentStepKey: 'package',
      steps: (
        [
          ['audio', '切割音频'],
          ['document', '生成讲义与答案'],
          ['package', '打包下载文件'],
        ] as const
      ).map(([key, label]) => ({
        key,
        label,
        status: 'completed' as const,
        startedAt: at,
        updatedAt: at,
        finishedAt: at,
      })),
    },
  };
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [taskSummary(task)] } }),
  );
  await page.goto('/jobs');
  const panel = page.getByRole('region', { name: '详细处理进度' });
  await expect(panel).toContainText('已结束 3/3 个阶段');
  await expect(panel.locator('.task-progress-step--running')).toHaveCount(0);
  await expect(panel.locator('.task-progress-step--completed')).toHaveCount(3);
  await page.goto('/materials');
  await page.goto('/jobs');
  await expect(panel).toContainText('已结束 3/3 个阶段');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
});
