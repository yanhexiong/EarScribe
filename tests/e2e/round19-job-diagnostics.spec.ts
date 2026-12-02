import { expect, test } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskSummary } from './task-fixtures';

test('video source failure remains actionable after navigation and retries only on request', async ({
  page,
}) => {
  const task: TaskRecord = {
    id: 'round19-source-failure',
    type: 'url_import',
    status: 'failed',
    stage: '处理失败',
    input: {
      kind: 'video',
      url: 'https://www.youtube.com/watch?v=GdQ5bClEgHg',
      title: 'LTT 来源诊断',
      language: 'en',
    },
    error:
      'YouTube 当前要求登录验证，自动读取未能继续。请确认视频可公开播放；仍受限时，可改用 B 站链接或本地音视频文件。听写间不会读取浏览器 Cookie',
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    createdAt: '2026-10-23T08:00:00.000Z',
    updatedAt: '2026-10-23T08:00:01.000Z',
    checkpoints: {},
    history: [],
    events: [],
  };
  let retries = 0;
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [taskSummary(task)] } }),
  );
  await page.route('**/api/v1/jobs/' + task.id + '/retry', async (route) => {
    expect(route.request().method()).toBe('POST');
    retries += 1;
    task.status = 'queued';
    task.stage = '排队中';
    task.error = undefined;
    await route.fulfill({ json: { data: task } });
  });
  await page.goto('/jobs');
  const row = page.locator('.task-row').filter({ hasText: 'LTT 来源诊断' });
  await expect(row).toContainText('YouTube 当前要求登录验证');
  await expect(row).toContainText('可改用 B 站链接或本地音视频文件');
  await expect(row).not.toContainText('Sign in to confirm');
  expect(retries).toBe(0);
  await page.goto('/materials');
  await page.goto('/jobs');
  await expect(row).toContainText('YouTube 当前要求登录验证');
  expect(retries).toBe(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await row.getByRole('button', { name: '从原检查点重试', exact: true }).click();
  await expect(row.locator('.task-status')).toHaveText('排队中');
  expect(retries).toBe(1);
});
