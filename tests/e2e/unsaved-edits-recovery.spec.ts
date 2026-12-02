import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fixtureWav } from '../fixtures/ready-material';
import { reviewWorkspace } from './review-actions';
import { mockReviewMedia } from './transcript-review-fixtures';

const TEXT = 'We have two dogs.\n\nThey listen carefully.\n\nThe third line stays.';

async function importUntimed(page: Page, title: string) {
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title,
      format: 'text',
      text: TEXT,
      audio: { name: 'untimed.wav', mimeType: 'audio/wav', buffer: fixtureWav(8) },
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data as { materialId: string; revisionId: string };
}

async function savedSegments(request: APIRequestContext, materialId: string) {
  const detail = (await (await request.get(`/api/v1/materials/${materialId}`)).json()).data;
  return detail.segments as {
    text: string;
    timeStartMs: number | null;
    timeEndMs: number | null;
  }[];
}

async function open(page: Page, materialId: string, revisionId: string, timing = false) {
  await mockReviewMedia(page, materialId);
  await page.goto(
    `/materials/${materialId}/edit?step=transcript&revision=${revisionId}` +
      (timing ? '&timing=manual' : ''),
  );
  const workspace = reviewWorkspace(page);
  await expect(workspace.locator('[data-row-id]')).toHaveCount(3);
  return workspace;
}

test('edits that never reached the server come back after the tab closes', async ({
  context,
  page,
}) => {
  // The connection is gone for this page: autosave and the save sent on closing both fail.
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) =>
      String(input instanceof Request ? input.url : input).includes('/autosave')
        ? Promise.reject(new TypeError('Failed to fetch'))
        : send(input, init);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importUntimed(page, '关页恢复');
  const workspace = await open(page, material.materialId, material.revisionId);
  await workspace.locator('[data-row-id]').nth(1).click();
  await workspace.getByLabel('本句原文', { exact: true }).fill('They listen very carefully.');
  await expect(workspace.locator('.review-autosave[data-state="failed"]')).toBeVisible();
  await page.close({ runBeforeUnload: true });
  expect((await savedSegments(context.request, material.materialId))[1]!.text).toBe(
    'They listen carefully.',
  );

  const again = await context.newPage();
  await again.setViewportSize({ width: 1440, height: 900 });
  const reopened = await open(again, material.materialId, material.revisionId);
  await expect(again.getByText('已恢复上次没来得及保存的改动（1 句）。')).toBeVisible();
  await expect(reopened.locator('[data-row-id]').nth(1)).toContainText(
    'They listen very carefully.',
  );
  await expect(reopened.locator('.review-autosave[data-state="saved"]')).toBeVisible();
  expect((await savedSegments(context.request, material.materialId))[1]!.text).toBe(
    'They listen very carefully.',
  );
  // Saved: the copy is gone, a further reload restores nothing.
  await again.reload();
  await expect(reopened.locator('[data-row-id]')).toHaveCount(3);
  await again.waitForTimeout(500);
  await expect(again.getByText(/已恢复上次没来得及保存的改动/u)).toHaveCount(0);
});

test('closing the tab mid-pause sends the pending save at once', async ({ context, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importUntimed(page, '关页立即保存');
  const workspace = await open(page, material.materialId, material.revisionId);
  await workspace.locator('[data-row-id]').nth(0).click();
  await workspace.getByLabel('本句原文', { exact: true }).fill('We have three dogs.');
  await expect(workspace.locator('.review-autosave[data-state="pending"]')).toBeVisible();
  // Well inside the autosave pause: only the page-hide save can have written this.
  await page.close({ runBeforeUnload: true });
  await expect
    .poll(async () => (await savedSegments(context.request, material.materialId))[0]!.text)
    .toBe('We have three dogs.');
});

test('a copy made before the revision changed elsewhere waits for the learner', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importUntimed(page, '本地副本冲突');
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) =>
      String(input instanceof Request ? input.url : input).includes('/autosave')
        ? Promise.reject(new TypeError('Failed to fetch'))
        : send(input, init);
  });
  const workspace = await open(page, material.materialId, material.revisionId);
  await workspace.locator('[data-row-id]').nth(2).click();
  await workspace.getByLabel('本句原文', { exact: true }).fill('The third line moves.');
  await expect(workspace.locator('.review-autosave[data-state="failed"]')).toBeVisible();
  await page.close({ runBeforeUnload: true });

  // Another window saves a different change on the same revision.
  const detail = (
    await (await context.request.get(`/api/v1/materials/${material.materialId}`)).json()
  ).data;
  const texts = ['We have two dogs.', 'They listen carefully.', 'The third line changed.'];
  let offset = 0;
  const current = detail.segments as { timeStartMs: number | null; timeEndMs: number | null }[];
  const segments = texts.map((text, index) => {
    const entry = {
      text,
      textStartOffset: offset,
      textEndOffset: offset + text.length,
      timeStartMs: current[index]!.timeStartMs,
      timeEndMs: current[index]!.timeEndMs,
      alignmentStatus: 'needs_review',
    };
    offset += text.length + 1;
    return entry;
  });
  const changed = await context.request.post(`/api/v1/revisions/${material.revisionId}/autosave`, {
    data: { expectedVersion: detail.revision.version, correctedText: texts.join('\n'), segments },
  });
  expect(changed.ok(), await changed.text()).toBeTruthy();

  const again = await context.newPage();
  await again.setViewportSize({ width: 1440, height: 900 });
  const reopened = await open(again, material.materialId, material.revisionId);
  const bar = again.getByRole('alert').filter({ hasText: '没来得及保存的改动' });
  await expect(bar).toContainText('（1 句与现在不同）');
  await expect(reopened.locator('[data-row-id]').nth(2)).toContainText('The third line changed.');
  await bar.getByRole('button', { name: '用本地改动' }).click();
  await expect(bar).toBeHidden();
  await expect(reopened.locator('[data-row-id]').nth(2)).toContainText('The third line moves.');
  await expect(reopened.locator('.review-autosave[data-state="saved"]')).toBeVisible();
  expect((await savedSegments(context.request, material.materialId))[2]!.text).toBe(
    'The third line moves.',
  );
});

test('manual timing picks up at the first sentence without an end', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('listening.review-timing', JSON.stringify({ mode: 'hold', latencyMs: 0 })),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importUntimed(page, '打轴续打');
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const timed = await page.request.post(`/api/v1/revisions/${material.revisionId}/autosave`, {
    data: {
      expectedVersion: detail.revision.version,
      correctedText: detail.revision.correctedText,
      segments: detail.segments.map(
        (
          segment: { text: string; textStartOffset: number; textEndOffset: number },
          index: number,
        ) => ({
          text: segment.text,
          textStartOffset: segment.textStartOffset,
          textEndOffset: segment.textEndOffset,
          timeStartMs: index === 0 ? 400 : null,
          timeEndMs: index === 0 ? 1800 : null,
          alignmentStatus: index === 0 ? 'manual' : 'needs_review',
        }),
      ),
    },
  });
  expect(timed.ok()).toBeTruthy();
  const workspace = await open(page, material.materialId, material.revisionId, true);
  const panel = workspace.getByRole('region', { name: '手动打轴', exact: true });
  await expect(panel.getByTestId('review-timing-current')).toContainText('They listen carefully.');
  await expect(
    page.getByText('从第 2 句接着打，前面已有 1 句有时间。', { exact: false }),
  ).toBeVisible();
  const head = workspace.getByRole('slider', { name: '播放头', exact: true });
  await expect(head).toHaveAttribute('aria-valuenow', '300');
});
