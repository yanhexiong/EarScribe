import { expect, test } from '@playwright/test';
import { acceptStudioConfirmation } from './studio-controls';
import type { TaskRecord, TaskSummary } from '@listening/contracts';
import { taskSummary } from './task-fixtures';

test('draft link task parameters can be edited and the draft deleted without starting network work', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const created = await page.request.post('/api/v1/jobs', {
    data: {
      type: 'url_import',
      input: {
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        kind: 'video',
        title: 'Original video title',
        language: 'en',
      },
    },
  });
  expect(created.status()).toBe(202);
  const createdBody = await created.json();
  const taskId = createdBody.data.jobId as string;

  await page.goto('/jobs');
  const row = page.locator('.task-row').filter({ hasText: 'Original video title' });
  await expect(row.locator('.task-status')).toHaveText('待开始');
  await row.getByRole('button', { name: '查看详情', exact: true }).click();
  await row.getByRole('button', { name: '修改参数' }).click();
  await page
    .locator('.task-editor')
    .getByLabel('来源网址')
    .fill('https://www.bilibili.com/video/BV1AqaE6kES6');
  await page.locator('.task-editor').getByLabel('材料标题').fill('Bilibili audio draft');
  await page.locator('.task-editor').getByRole('button', { name: '保存参数', exact: true }).click();

  const updated = await page.request.get('/api/v1/jobs/' + taskId);
  expect(updated.status()).toBe(200);
  expect((await updated.json()).data).toMatchObject({
    status: 'draft',
    inputVersion: 2,
    input: {
      url: 'https://www.bilibili.com/video/BV1AqaE6kES6',
      title: 'Bilibili audio draft',
    },
  });
  const updatedRow = page.locator('.task-row').filter({ hasText: 'Bilibili audio draft' });
  await expect(updatedRow.locator('.task-status')).toHaveText('待开始');
  await expect(updatedRow.getByRole('button', { name: '开始' })).toBeVisible();

  const confirmTrigger = updatedRow.getByRole('button', { name: '删除任务' });
  await confirmTrigger.click();
  await acceptStudioConfirmation(confirmTrigger);
  await expect(updatedRow).toHaveCount(0);
  const missing = await page.request.get('/api/v1/jobs/' + taskId);
  expect(missing.status()).toBe(404);
  expect(errors).toEqual([]);
});

test('successful source refresh summary links to that source and shows its candidate count', async ({
  page,
}) => {
  const task: TaskRecord = {
    id: 'refresh-bc',
    type: 'source_refresh',
    status: 'succeeded',
    stage: '处理完成',
    input: { sourceId: 'british_council_podcasts' },
    output: { sourceId: 'british_council_podcasts', count: 17 },
    createdAt: '2026-09-29T00:00:00.000Z',
    updatedAt: '2026-09-29T00:00:01.000Z',
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  await page.route('**/api/v1/jobs', async (route) => {
    await route.fulfill({ json: { data: [taskSummary(task)] } });
  });
  await page.goto('/jobs');
  const row = page.locator('.task-row').filter({ hasText: '刷新精选来源' });
  await expect(row).toContainText('已更新 17 个候选');
  await expect(row.getByRole('link', { name: '查看候选材料' })).toHaveAttribute(
    'href',
    '/discover?source=british_council_podcasts',
  );
});

test('every task type the backend runs has a readable name', async ({ page }) => {
  const types = ['video_fetch', 'subtitle_ocr', 'translate_segments', 'library_export'];
  const summaries: TaskSummary[] = types.map((type, index) => ({
    id: 'task-' + type,
    type,
    status: 'needs_review',
    stage: '处理完成',
    createdAt: `2026-10-20T00:00:0${index}.000Z`,
    updatedAt: `2026-10-20T00:00:0${index}.000Z`,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 0,
    inputSummary: {},
    outputSummary: { shape: 'object', byteLength: 2 },
    checkpointSummary: {},
  }));
  await page.route('**/api/v1/jobs', async (route) => {
    await route.fulfill({ json: { data: summaries } });
  });
  await page.goto('/jobs');
  for (const name of ['处理视频画面', '画面字幕识别', '逐句中文翻译', '导出讲义'])
    await expect(page.locator('.task-row').filter({ hasText: name })).toHaveCount(1);
  await expect(page.locator('.task-list, main').first()).not.toContainText(
    /video fetch|subtitle ocr|translate segments|library export/,
  );
});
