import { test, expect } from '@playwright/test';
import { acceptStudioConfirmation } from './studio-controls';
test('local files create a draft task that can be edited, parsed, and deleted without deleting its material', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto('/materials/import');
  await page.getByLabel('材料标题', { exact: true }).fill('本地字幕解析流程');
  await page.getByRole('button', { name: '字幕文件', exact: true }).click();
  await expect(page.getByLabel('选择字幕文件')).toHaveAttribute('accept', '.srt,.vtt,.ass,.ssa');
  await page.getByLabel('选择字幕文件').setInputFiles({
    name: 'wrong.docx',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('bad'),
  });
  await expect(page.getByText('字幕支持 SRT、VTT、ASS、SSA 格式。', { exact: true })).toBeVisible();
  await page.getByLabel('选择字幕文件').setInputFiles({
    name: 'lesson.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from('1\n00:00:00,000 --> 00:00:02,000\nWe read together.\n'),
  });
  await page.getByRole('checkbox', { name: '创建后立即开始解析' }).uncheck();
  await page.getByRole('button', { name: '保存为待开始任务', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\?task=/);
  const taskId = new URL(page.url()).searchParams.get('task')!;
  const row = page.locator('.task-row').filter({ hasText: '本地字幕解析流程' });
  await expect(row).toContainText('待开始');
  await row.getByRole('button', { name: '修改参数', exact: true }).click();
  await row.getByRole('link', { name: '更换上传文件', exact: true }).click();
  await expect(page.getByRole('heading', { name: '修改解析任务', exact: true })).toBeVisible();
  await expect(page.getByText('lesson.srt', { exact: true }).first()).toBeVisible();
  await page.getByLabel('材料标题', { exact: true }).fill('更换文件后的解析流程');
  await page.getByLabel('选择字幕文件').setInputFiles({
    name: 'corrected.vtt',
    mimeType: 'text/vtt',
    buffer: Buffer.from('WEBVTT\n\n00:00.000 --> 00:02.000\nA complete new sentence.\n'),
  });
  await page.getByRole('button', { name: '保存并重新解析', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/jobs\\?task=' + taskId));
  const done = page.locator('.task-row').filter({ hasText: '更换文件后的解析流程' });
  await expect(done).toContainText('待校对');
  await done.getByRole('link', { name: '打开材料', exact: true }).click();
  const materialTitle = page.getByRole('main').getByText('更换文件后的解析流程', { exact: true });
  await expect(materialTitle).toBeVisible();
  const materialUrl = page.url();
  await page.goto('/jobs');
  const confirmTrigger = done.getByRole('button', { name: '删除任务', exact: true });
  await confirmTrigger.click();
  await acceptStudioConfirmation(confirmTrigger);
  await expect(done).toHaveCount(0);
  expect((await page.request.get('/api/v1/jobs/' + taskId)).status()).toBe(404);
  await page.goto(materialUrl);
  await expect(materialTitle).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('the former parser-library link opens structured import rules on mobile', async ({ page }) => {
  await page.goto('/discover?tab=rules');
  await expect(page).toHaveURL(/\/import-rules$/);
  const rules = page.getByRole('region', { name: '导入规则库' });
  await expect(
    rules.getByRole('heading', { name: '本地媒体、字幕和文档', exact: true }),
  ).toBeVisible();
  await expect(rules.getByRole('heading', { name: '本地视频画面字幕', exact: true })).toBeVisible();
  await expect(rules.getByRole('heading', { name: '本地音频与原文', exact: true })).toBeVisible();
  await expect(rules.getByRole('heading', { name: '本地双语字幕', exact: true })).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
  }
  const search = rules.getByRole('searchbox', { name: '搜索规则' });
  await search.fill('YouTube');
  await expect(
    rules.getByRole('heading', { name: 'YouTube 英语视频（优先字幕）', exact: true }),
  ).toBeVisible();
  await expect(rules.getByRole('heading', { name: '本地媒体、字幕和文档' })).toHaveCount(0);
});
