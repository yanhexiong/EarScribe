import { expect, test, type Page } from '@playwright/test';
import { importReadyMaterial } from '../fixtures/ready-material';
import { reviewWorkspace } from './review-actions';
import { mockReviewMedia } from './transcript-review-fixtures';

const TEXT = 'We have two dogs.\n\nThey listen carefully.\n\nThe third line stays.';
// Sentences sit at 0–2.67 s, 2.67–5.33 s and 5.33–8 s. The last cue overlaps none of them.
const SRT = [
  '1\n00:00:00,200 --> 00:00:02,000\n我们有两只狗。\n',
  '2\n00:00:03,000 --> 00:00:05,000\nThey listen carefully.\n它们认真听。\n',
  '3\n00:00:08,500 --> 00:00:09,000\n片尾\n',
].join('\n');

async function open(page: Page, title: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importReadyMaterial(page, title, TEXT, false);
  await mockReviewMedia(page, material.materialId);
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const workspace = reviewWorkspace(page);
  const rows = workspace
    .getByRole('region', { name: '文稿句子表', exact: true })
    .locator('[data-row-id]');
  await expect(rows).toHaveCount(3);
  return { material, workspace, rows };
}

async function importFile(page: Page, overwrite?: string) {
  await reviewWorkspace(page).getByRole('button', { name: '导入译文…' }).click();
  const dialog = page.getByRole('dialog', { name: '导入译文', exact: true });
  await expect(dialog.getByRole('radio', { name: /视频平台的中文字幕/u })).toBeDisabled();
  await dialog.getByLabel('选择字幕文件').setInputFiles({
    name: 'lesson.zh.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(SRT),
  });
  if (overwrite) await dialog.getByRole('radio', { name: new RegExp(overwrite, 'u') }).check();
  await dialog.getByRole('button', { name: '开始导入' }).click();
  await expect(dialog.getByRole('region', { name: '导入结果' })).toBeVisible();
  return dialog;
}

test('Chinese subtitles become the translation of a transcript from another source', async ({
  page,
}) => {
  const { workspace, rows } = await open(page, '独立导入译文');
  const dialog = await importFile(page);
  const result = dialog.getByRole('region', { name: '导入结果' });
  await expect(result).toContainText('填入 2 句原本没有译文的句子');
  await expect(result).toContainText('1 句没有对上字幕，仍是原样');
  await expect(result).toContainText('1 条字幕没对上任何句子');
  await expect(result.getByRole('listitem').filter({ hasText: '片尾' })).toContainText('0:08');
  await dialog.getByRole('button', { name: '完成' }).click();
  await expect(dialog).toBeHidden();

  await expect(rows.nth(0)).toContainText('我们有两只狗。');
  await expect(rows.nth(0).locator('.review-sentence-row__translation-origin')).toHaveText(
    '字幕文件',
  );
  await expect(rows.nth(1)).toContainText('它们认真听。');
  // The English source is untouched, and its label still says where it came from.
  await expect(rows.nth(1)).toContainText('They listen carefully.');
  await expect(rows.nth(1).locator('.review-sentence-row__source')).not.toHaveText('字幕');
  await expect(rows.nth(0)).toContainText('译文待复核');

  await rows.nth(0).click();
  await expect(workspace.getByLabel('本句中文译文', { exact: true })).toHaveValue('我们有两只狗。');
  await expect(workspace.getByText('已保存 · 字幕文件 lesson.zh.srt')).toBeVisible();
});

test('a translation the learner wrote survives a replace of subtitle and AI translations', async ({
  page,
}) => {
  const { material, rows } = await open(page, '导入译文保留手动');
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const first = detail.segments[0].id as string;
  const saved = await page.request.put(
    `/api/v1/revisions/${material.revisionId}/translations/${first}`,
    { data: { text: '我自己写的译文。', expectedVersion: null } },
  );
  expect(saved.ok()).toBeTruthy();
  await page.reload();
  await expect(rows.nth(0)).toContainText('我自己写的译文。');

  const dialog = await importFile(page, '替换字幕和 AI 译文');
  const result = dialog.getByRole('region', { name: '导入结果' });
  await expect(result).toContainText('填入 1 句原本没有译文的句子');
  await expect(result).toContainText('1 句按覆盖范围保留了原译文');
  await dialog.getByRole('button', { name: '完成' }).click();
  await expect(rows.nth(0)).toContainText('我自己写的译文。');
  await expect(rows.nth(0).locator('.review-sentence-row__translation-origin')).toHaveText('手动');
  await expect(rows.nth(1)).toContainText('它们认真听。');
});

test('the import waits while the transcript has unsaved edits', async ({ page }) => {
  const { workspace, rows } = await open(page, '导入译文等保存');
  await page.route('**/api/v1/revisions/*/autosave', () => {});
  await rows.nth(0).click();
  await workspace.getByLabel('本句原文', { exact: true }).fill('We have three dogs.');
  await workspace.getByRole('button', { name: '导入译文…' }).click();
  const dialog = page.getByRole('dialog', { name: '导入译文', exact: true });
  await expect(dialog).toContainText('文稿还有没保存的改动');
  await dialog.getByLabel('选择字幕文件').setInputFiles({
    name: 'lesson.zh.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(SRT),
  });
  await expect(dialog.getByRole('button', { name: '开始导入' })).toBeDisabled();
});
