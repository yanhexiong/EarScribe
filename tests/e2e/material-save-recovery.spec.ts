import { importReadyMaterial } from '../fixtures/ready-material';
import { expect, test } from '@playwright/test';

test('a failed refresh after saving a revision keeps the stage and retries without duplicating the revision', async ({
  page,
}) => {
  const original = 'They packed fresh fruit in large baskets.';
  const { materialId } = await importReadyMaterial(page, '保存后读取失败恢复', original);
  const detail = (await (await page.request.get('/api/v1/materials/' + materialId)).json()).data;
  const segment = detail.segments[0];
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId,
      materialRevisionId: detail.revision.id,
      title: '恢复验证练习',
      mode: 'comprehensive',
      status: 'draft',
      segmentIds: [segment.id],
      blanks: [
        {
          segmentId: segment.id,
          startOffset: original.indexOf('large'),
          endOffset: original.indexOf('large') + 5,
          answer: 'large',
          acceptedAnswers: [],
          metadataSource: 'user',
        },
      ],
      generationSettings: { source: 'manual_selection' },
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exerciseId = (await exerciseResponse.json()).data.exerciseVersion.id;
  await page.goto(
    `/materials/${materialId}/edit?step=transcript&revision=${detail.revision.id}&exercise=${exerciseId}&segment=${segment.id}`,
  );
  const text = page.getByLabel('本句原文');
  await text.fill('They packed very fresh fruit in large baskets.');
  let revisionWrites = 0;
  let failRead = true;
  await page.route(`**/api/v1/materials/${materialId}/revisions`, async (route) => {
    if (route.request().method() === 'POST') revisionWrites += 1;
    await route.continue();
  });
  await page.route(`**/api/v1/materials/${materialId}?revisionId=*`, async (route) => {
    if (failRead && revisionWrites > 0) {
      failRead = false;
      await route.fulfill({ status: 503, json: { error: { message: '模拟保存后读取暂时失败' } } });
    } else await route.continue();
  });
  const stage = page.getByRole('navigation', { name: '材料制作步骤' });
  await page.getByRole('button', { name: '完成校对，进入挖空', exact: true }).first().click();
  const confirmation = page.getByRole('dialog', { name: '确认完成校对' });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: '仍要进入挖空', exact: true }).click();
  await expect(stage.getByRole('button', { name: /文稿准备与校对/ })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await expect(page.getByText('模拟保存后读取暂时失败', { exact: true })).toBeVisible();
  await expect(text).toHaveValue('They packed very fresh fruit in large baskets.');
  expect(revisionWrites).toBe(1);
  await page.getByRole('button', { name: '完成校对，进入挖空', exact: true }).first().click();
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: '仍要进入挖空', exact: true }).click();
  await expect(stage.getByRole('button', { name: /制作挖空练习/ })).toHaveAttribute(
    'aria-current',
    'step',
  );
  expect(revisionWrites).toBe(1);
  const picker = page.getByRole('group', { name: '逐词选择挖空' });
  await expect(picker).toContainText('very fresh fruit');
  await expect(picker.getByRole('button', { name: 'large', exact: true })).toBeDisabled();
  await page.reload();
  await expect(picker).toContainText('very fresh fruit');
  await expect(picker.getByRole('button', { name: 'large', exact: true })).toBeDisabled();
  const stored = (await (await page.request.get('/api/v1/exercises/' + exerciseId)).json()).data;
  expect(stored.blanks[0].answer).toBe('large');
  expect(
    stored.segments[0].text.slice(stored.blanks[0].startOffset, stored.blanks[0].endOffset),
  ).toBe('large');
});
