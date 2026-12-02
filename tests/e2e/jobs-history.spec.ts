import { expect, test } from '@playwright/test';
import type { TaskSummary } from '@listening/contracts';

function completedTask(id: number): TaskSummary {
  const timestamp = '2026-11-27T08:00:00.000Z';
  return {
    id: 'completed-task-' + id,
    type: 'generate',
    status: 'succeeded',
    stage: '已完成',
    createdAt: timestamp,
    updatedAt: timestamp,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 1,
    inputSummary: { title: '历史练习 ' + id },
    checkpointSummary: {},
  };
}

test('completed task history is shortened by default and can be expanded', async ({ page }) => {
  const active = { ...completedTask(12), status: 'running', stage: '正在运行' };
  const failed = { ...completedTask(13), status: 'failed', stage: '未能完成' };
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({
      json: {
        data: [
          ...Array.from({ length: 11 }, (_, index) => completedTask(index + 1)),
          active,
          failed,
        ],
      },
    }),
  );
  await page.route('**/api/v1/materials', (route) => route.fulfill({ json: { data: [] } }));
  await page.goto('/jobs');

  await expect(page.getByRole('heading', { name: '处理任务', exact: true })).toBeVisible();
  const rows = page.locator('.task-row');
  await expect(rows).toHaveCount(10);
  await page.getByRole('button', { name: /^进行中\s*1$/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('历史练习 12');
  await page.getByRole('button', { name: /^失败\s*1$/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('历史练习 13');
  await page.getByRole('button', { name: /^已完成\s*11$/ }).click();
  await expect(rows).toHaveCount(8);
  const expand = page.getByRole('button', { name: '显示其余 3 项已结束任务', exact: true });
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(rows).toHaveCount(11);
  const collapse = page.getByRole('button', { name: '收起较早的已结束任务', exact: true });
  await expect(collapse).toBeVisible();
  await collapse.click();
  await expect(rows).toHaveCount(8);
});
