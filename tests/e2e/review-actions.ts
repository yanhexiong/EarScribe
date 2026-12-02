import { expect, type Page } from '@playwright/test';

export const reviewWorkspace = (page: Page) =>
  page.getByRole('region', { name: '文稿校对工作区', exact: true });

export async function openSentenceCandidates(page: Page) {
  await reviewWorkspace(page).getByLabel('更多句子操作', { exact: true }).click();
  await page.getByRole('menuitem', { name: '重新识别此句…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '重新识别此句', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}
