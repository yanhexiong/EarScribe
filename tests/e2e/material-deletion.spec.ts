import { expect, test } from '@playwright/test';

test('delete a material from its library row, cancel safely, and retain the stored record', async ({
  page,
}) => {
  const title = '材料删除确认与列表更新';
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: { title, format: 'text', text: 'A new lesson stays in its original history.' },
  });
  expect(response.ok()).toBeTruthy();
  const { materialId } = (await response.json()).data;
  await page.goto('/materials');
  await page.getByLabel('搜索材料', { exact: true }).fill(title);
  const row = page.locator('.material-list-entry').filter({ hasText: title });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '删除材料：' + title, exact: true }).click();
  const modal = page.getByRole('dialog', { name: '删除这份材料？' });
  await expect(modal).toContainText('原音频、已提交答卷、首次分数和错词历史会保留');
  await modal.getByRole('button', { name: '取消', exact: true }).click();
  await expect(modal).toHaveCount(0);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '删除材料：' + title, exact: true }).click();
  await modal.getByRole('button', { name: '确认删除材料', exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('材料已从材料库删除');
  await page.reload();
  expect(
    (await (await page.request.get('/api/v1/materials')).json()).data.some(
      (entry: { id: string }) => entry.id === materialId,
    ),
  ).toBe(false);
  const impact = (
    await (await page.request.get(`/api/v1/materials/${materialId}/deletion-impact`)).json()
  ).data;
  expect(impact.alreadyDeleted).toBe(true);
  expect((await page.request.delete(`/api/v1/materials/${materialId}`)).ok()).toBe(true);
});
