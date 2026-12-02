import { expect, test } from '@playwright/test';
import { importReadyMaterial } from '../fixtures/ready-material';
import { mockReviewMedia } from './transcript-review-fixtures';
import { reviewWorkspace } from './review-actions';

test('saving a transcript edit sends and retains the existing segment identity', async ({
  page,
}) => {
  const material = await importReadyMaterial(page, '稳定句子标识', 'A sentence to edit.', false);
  const before = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data as { revision: { version: number }; segments: Array<{ id: string; text: string }> };
  const originalIds = before.segments.map((segment) => segment.id);

  await mockReviewMedia(page, material.materialId);
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const workspace = reviewWorkspace(page);
  await workspace.getByLabel('本句原文', { exact: true }).fill('A sentence to edits.');

  const patchRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith(`/api/v1/revisions/${material.revisionId}`) &&
      request.method() === 'PATCH',
  );
  await workspace.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  const request = await patchRequest;
  expect(request.postDataJSON().segments.map((segment: { id?: string }) => segment.id)).toEqual(
    originalIds,
  );

  await expect
    .poll(async () => {
      const detail = (
        await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json()
      ).data;
      return detail.segments.map((segment: { id: string }) => segment.id);
    })
    .toEqual(originalIds);
});
