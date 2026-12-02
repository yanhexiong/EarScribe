import { expect, test, type Page, type Request } from '@playwright/test';
import { importReadyMaterial } from '../fixtures/ready-material';
import { reviewWorkspace } from './review-actions';
import { mockReviewMedia } from './transcript-review-fixtures';

const TEXT = 'We have two dogs.\n\nThey listen carefully.\n\nThe third line stays.';

async function openWorkspace(page: Page, title: string, published: boolean) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importReadyMaterial(page, title, TEXT, published);
  await mockReviewMedia(page, material.materialId);
  const autosaves: Request[] = [];
  const revisionWrites: Request[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/autosave')) autosaves.push(request);
    else if (
      (request.method() === 'POST' && path.endsWith('/revisions')) ||
      (request.method() === 'PATCH' && /\/revisions\/[^/]+$/u.test(path))
    )
      revisionWrites.push(request);
  });
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const workspace = reviewWorkspace(page);
  const rows = workspace
    .getByRole('region', { name: '文稿句子表', exact: true })
    .locator('[data-row-id]');
  await expect(rows).toHaveCount(3);
  return {
    material,
    workspace,
    rows,
    source: workspace.getByLabel('本句原文', { exact: true }),
    saved: workspace.locator('.review-autosave[data-state="saved"]'),
    autosaves,
    revisionWrites,
  };
}

test('an edit saves itself in place and an edit made during the request is not lost', async ({
  page,
}) => {
  const { material, workspace, rows, source, saved, autosaves, revisionWrites } =
    await openWorkspace(page, '自动保存草稿', false);

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let holdFirst = true;
  await page.route('**/api/v1/revisions/*/autosave', async (route) => {
    if (holdFirst) {
      holdFirst = false;
      await held;
    }
    await route.continue();
  });

  await rows.nth(0).click();
  await source.fill('We have three dogs.');
  await expect(workspace.locator('.review-autosave[data-state="pending"]')).toContainText(
    '稍后自动保存',
  );
  await expect(workspace.locator('.review-autosave[data-state="saving"]')).toBeVisible();
  // Typed while the first save is still on the wire.
  await rows.nth(1).click();
  await source.fill('They listen very carefully.');
  release();

  await expect(saved).toContainText(/已自动保存 \d{2}:\d{2}/u);
  await expect.poll(() => autosaves.length).toBe(2);
  await expect(saved).toBeVisible();
  expect(revisionWrites).toHaveLength(0);
  expect(autosaves[0]!.postDataJSON()).not.toHaveProperty('status');
  expect(new URL(page.url()).searchParams.get('revision')).toBe(material.revisionId);

  await page.reload();
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('We have three dogs.');
  await expect(rows.nth(1)).toContainText('They listen very carefully.');
});

test('the first edit of a published transcript forks one working draft and undo keeps working', async ({
  page,
}) => {
  const { material, workspace, rows, source, saved, autosaves } = await openWorkspace(
    page,
    '自动保存已发布文稿',
    true,
  );

  await rows.nth(2).click();
  await source.fill('The third line moves.');
  await expect(saved).toBeVisible();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('revision'))
    .not.toBe(material.revisionId);
  const working = new URL(page.url()).searchParams.get('revision');

  // Undo crosses the fork: the restored sentence carries the draft's new id.
  await workspace.focus();
  await page.keyboard.press('Control+z');
  await expect(rows.nth(2)).toContainText('The third line stays.');
  await expect.poll(() => autosaves.length).toBe(2);
  await expect(saved).toBeVisible();
  expect(new URL(autosaves[1]!.url()).pathname).toContain(`/revisions/${working}/autosave`);
  expect(new URL(page.url()).searchParams.get('revision')).toBe(working);

  await page.reload();
  await expect(rows.nth(2)).toContainText('The third line stays.');
});

test('a version conflict pauses autosave instead of overwriting', async ({ page }) => {
  const { workspace, rows, source, autosaves } = await openWorkspace(page, '自动保存冲突', false);
  await page.route('**/api/v1/revisions/*/autosave', (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: {
          code: 'conflict',
          message: 'Material revision version changed',
          details: { currentVersion: 9 },
        },
      },
    }),
  );
  await rows.nth(0).click();
  await source.fill('We have four dogs.');
  const paused = workspace.locator('.review-autosave[data-state="paused"]');
  await expect(paused).toContainText('自动保存已暂停：文稿已在别处更新');
  await source.fill('We have five dogs.');
  await page.waitForTimeout(2000);
  expect(autosaves).toHaveLength(1);
});

test('Chinese in the source waits for the learner to clean it before autosaving', async ({
  page,
}) => {
  const { workspace, rows, source, saved, autosaves } = await openWorkspace(
    page,
    '自动保存等待中文清理',
    false,
  );
  await rows.nth(0).click();
  await source.fill('We have three dogs.对。');
  await expect(workspace.locator('.review-autosave[data-state="manual"]')).toContainText(
    '原文里有中文，清理后继续自动保存',
  );
  expect(autosaves).toHaveLength(0);

  await workspace.getByRole('button', { name: /清理原文中的中文（1 句）/u }).click();
  await expect(saved).toBeVisible();
  expect(autosaves).toHaveLength(1);
  await page.reload();
  await expect(rows.nth(0)).toContainText('We have three dogs.');
  await expect(rows.nth(0)).not.toContainText('对');
});

test('moving a sentence boundary saves itself like a text edit', async ({ page }) => {
  const { material, workspace, rows, saved } = await openWorkspace(page, '自动保存时间', false);
  const before = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data.segments[0].timeEndMs as number;
  await rows.nth(0).click();
  const earlier = workspace.getByRole('button', { name: '结束时间减 0.1 秒' });
  await earlier.click();
  await earlier.click();
  await expect(saved).toBeVisible();
  const after = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data.segments[0];
  expect(after.timeEndMs).toBe(before - 200);
  expect(after.alignmentStatus).toBe('manual');
});
