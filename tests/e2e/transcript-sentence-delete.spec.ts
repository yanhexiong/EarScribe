import { expect, test, type Page } from '@playwright/test';
import { importReadyMaterial } from '../fixtures/ready-material';
import { reviewWorkspace } from './review-actions';
import { mockReviewMedia } from './transcript-review-fixtures';

/** Imported sentences come back confirmed; the confirm actions need pending ones. */
async function markSentencesPending(page: Page, materialId: string) {
  const detail = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  const updated = await page.request.patch(`/api/v1/revisions/${detail.revision.id}`, {
    data: {
      expectedVersion: detail.revision.version,
      correctedText: detail.revision.correctedText,
      status: 'needs_review',
      segments: detail.segments.map(
        (segment: {
          text: string;
          textStartOffset: number;
          textEndOffset: number;
          timeStartMs: number | null;
          timeEndMs: number | null;
        }) => ({
          text: segment.text,
          textStartOffset: segment.textStartOffset,
          textEndOffset: segment.textEndOffset,
          timeStartMs: segment.timeStartMs,
          timeEndMs: segment.timeEndMs,
          alignmentStatus: 'needs_review',
        }),
      ),
    },
  });
  expect(updated.ok()).toBeTruthy();
}

async function openWorkspace(
  page: Page,
  title: string,
  beforeOpen?: () => Promise<unknown>,
  options: { pending?: boolean } = {},
) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importReadyMaterial(
    page,
    title,
    'We have two dogs.\n\nThey listen carefully.\n\nThe third line stays.',
    false,
  );
  await mockReviewMedia(page, material.materialId);
  if (options.pending) await markSentencesPending(page, material.materialId);
  await beforeOpen?.();
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const workspace = reviewWorkspace(page);
  const rows = workspace
    .getByRole('region', { name: '文稿句子表', exact: true })
    .locator('[data-row-id]');
  await expect(rows).toHaveCount(3);
  return { workspace, rows };
}

test('a sentence is deleted from its right-click menu, the keyboard or the more menu, and undo restores it', async ({
  page,
}) => {
  const { workspace, rows } = await openWorkspace(page, '删除句子');

  await rows.nth(1).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '第 2 句操作', exact: true });
  await expect(menu.getByRole('menuitem', { name: /从这句开始播放/u })).toBeFocused();
  await expect(menu.getByRole('menuitem', { name: /合并上一句/u })).toBeEnabled();
  await menu.getByRole('menuitem', { name: /删除句子/u }).click();
  await expect(menu).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('The third line stays.');
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(workspace.getByRole('status').filter({ hasText: '已删除这句' })).toBeVisible();

  await workspace.focus();
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText('They listen carefully.');

  // Keyboard: Shift+F10 opens the same menu on the focused row; Escape closes it.
  await rows.first().focus();
  await page.keyboard.press('Shift+F10');
  const firstMenu = page.getByRole('menu', { name: '第 1 句操作', exact: true });
  await expect(firstMenu.getByRole('menuitem', { name: /合并上一句/u })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(firstMenu).toHaveCount(0);
  await expect(workspace).toBeFocused();

  // Delete removes the current sentence; typing in the text box never does.
  await rows.first().click();
  await workspace.getByLabel('本句原文', { exact: true }).press('Delete');
  await expect(rows).toHaveCount(3);
  await rows.first().click();
  await page.keyboard.press('Delete');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('They listen carefully.');

  await workspace.getByLabel('更多句子操作', { exact: true }).click();
  await page.getByRole('menuitem', { name: '删除句子', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await workspace.getByLabel('更多句子操作', { exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '删除句子', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');

  const saved = page.waitForResponse(
    (response) =>
      /\/revisions(\/[^/]+)?$/u.test(new URL(response.url()).pathname) &&
      ['POST', 'PATCH'].includes(response.request().method()),
  );
  await workspace.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await page.reload();
  const reloadedRows = reviewWorkspace(page)
    .getByRole('region', { name: '文稿句子表', exact: true })
    .locator('[data-row-id]');
  await expect(reloadedRows).toHaveCount(1);
  await expect(reloadedRows.first()).toContainText('The third line stays.');
});

test('a sentence block on the timeline opens the same menu on right click', async ({ page }) => {
  const { rows } = await openWorkspace(page, '时间轴右键');
  const block = page.locator('.review-timeline [part~="region"]').nth(2);
  await expect(block).toBeVisible();
  await block.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '第 3 句操作', exact: true });
  await expect(menu.getByRole('menuitem', { name: /合并下一句/u })).toBeDisabled();
  await menu.getByRole('menuitem', { name: /排除句子/u }).click();
  await expect(rows.nth(2)).toContainText('已排除');
  await rows.nth(2).click({ button: 'right' });
  await expect(
    page.getByRole('menu', { name: '第 3 句操作' }).getByRole('menuitem', { name: /恢复句子/u }),
  ).toBeVisible();
});

test('the video keeps its size while the timeline loads its waveform', async ({ page }) => {
  let releaseWaveform!: () => void;
  const waveformHeld = new Promise<void>((resolve) => (releaseWaveform = resolve));
  const { workspace } = await openWorkspace(page, '布局不跳', () =>
    // Registered after the fixture, so it runs first and hands over once released.
    page.route('**/api/v1/media/*/waveform', async (route) => {
      await waveformHeld;
      await route.fallback();
    }),
  );
  const left = workspace.locator('.transcript-review-workspace__left');
  const measurePreview = () =>
    left.evaluate(async (element) => {
      await document.fonts.ready;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    });
  await expect(workspace.locator('.alignment-navigator.is-pending')).toBeVisible();
  // Let the independent translation request finish so this measures waveform loading.
  await expect(workspace.getByRole('region', { name: '译文任务' })).toContainText('0 / 3 句');
  const before = await measurePreview();
  releaseWaveform();
  await expect(workspace.getByTestId('timeline-navigator')).toBeVisible();
  await expect(workspace.locator('.alignment-navigator.is-pending')).toHaveCount(0);
  expect(await measurePreview()).toEqual(before);
});

test('rows picked with Ctrl and Shift click are excluded, restored, deleted and confirmed together', async ({
  page,
}) => {
  const { workspace, rows } = await openWorkspace(page, '批量处理', undefined, {
    pending: true,
  });
  const footer = workspace.locator('.review-sentence-table__footer');

  await rows.nth(0).click();
  await rows.nth(2).click({ modifiers: ['ControlOrMeta'] });
  await expect(footer).toContainText('已选中 2 句');
  await expect(rows.nth(0)).toHaveAttribute('aria-checked', 'true');
  await expect(rows.nth(1)).toHaveAttribute('aria-checked', 'false');

  await rows.nth(2).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '选中的 2 句操作', exact: true });
  await menu.getByRole('menuitem', { name: /排除选中的 2 句/u }).click();
  await expect(rows.nth(0)).toContainText('已排除');
  await expect(rows.nth(1)).not.toContainText('已排除');
  await expect(rows.nth(2)).toContainText('已排除');
  await rows.nth(0).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: /恢复选中的 2 句/u }).click();
  await expect(rows.nth(0)).not.toContainText('已排除');
  await expect(rows.nth(2)).not.toContainText('已排除');

  // Right click outside the selection acts on that row alone.
  await rows.nth(1).click({ button: 'right' });
  await expect(page.getByRole('menu', { name: '第 2 句操作', exact: true })).toBeVisible();
  await expect(footer).not.toContainText('已选中');
  await page.keyboard.press('Escape');

  await rows.nth(1).click();
  await rows.nth(2).click({ modifiers: ['Shift'] });
  await expect(footer).toContainText('已选中 2 句');
  await page.keyboard.press('Escape');
  await expect(footer).not.toContainText('已选中');
  await rows.nth(2).click({ modifiers: ['Shift'] });
  await expect(footer).toContainText('已选中 2 句');
  await page.keyboard.press('Delete');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('We have two dogs.');
  await expect(workspace.getByRole('status').filter({ hasText: '已删除 2 句' })).toBeVisible();
  await workspace.focus();
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(3);

  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ['Shift'] });
  await rows.nth(1).click({ button: 'right' });
  const saved = page.waitForResponse(
    (response) =>
      /\/revisions(\/[^/]+)?$/u.test(new URL(response.url()).pathname) &&
      ['POST', 'PATCH'].includes(response.request().method()),
  );
  await menu.getByRole('menuitem', { name: /确认选中的 2 句/u }).click();
  expect((await saved).ok()).toBe(true);
  await expect(rows.nth(0)).toContainText('已确认');
  await expect(rows.nth(1)).toContainText('已确认');
  await expect(rows.nth(2)).toContainText('待确认');
});

test('in a filtered list a sentence is confirmed from its menu and located among all sentences', async ({
  page,
}) => {
  const { workspace, rows } = await openWorkspace(page, '筛选后定位', undefined, {
    pending: true,
  });
  const filters = workspace.getByRole('group', { name: '筛选文稿句子' });
  await filters.getByRole('button', { name: /待确认/u }).click();
  await expect(rows).toHaveCount(3);

  await rows.nth(0).click({ button: 'right' });
  const first = page.getByRole('menu', { name: '第 1 句操作', exact: true });
  await first.getByRole('menuitem', { name: /确认这句/u }).click();
  await expect(rows).toHaveCount(2);

  await rows.nth(1).click({ button: 'right' });
  await page
    .getByRole('menu', { name: '第 3 句操作', exact: true })
    .getByRole('menuitem', { name: /在全部句子中定位/u })
    .click();
  await expect(filters.getByRole('button', { name: /全部/u })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(rows.nth(0)).toContainText('已确认');
});

test('a long sentence scrolls inside the editor instead of shrinking the video, in short windows too', async ({
  page,
}) => {
  const long =
    Array.from({ length: 24 }, (_, index) => `clause number ${index + 1}`).join(', ') + '.';
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1366, height: 650 },
  ]) {
    await page.setViewportSize(size);
    const material = await importReadyMaterial(
      page,
      `长句不跳 ${size.height}`,
      `Short one.\n\n${long}\n\nShort again.`,
      false,
    );
    await mockReviewMedia(page, material.materialId);
    await page.goto(
      `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
    );
    const workspace = reviewWorkspace(page);
    const rows = workspace
      .getByRole('region', { name: '文稿句子表', exact: true })
      .locator('[data-row-id]');
    await expect(rows).toHaveCount(3);
    await expect(workspace.getByTestId('timeline-navigator')).toBeVisible();
    // Short windows keep the pinned layout: no page scrolling.
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(size.height);
    const left = workspace.locator('.transcript-review-workspace__left');
    const before = await left.boundingBox();
    await rows.nth(1).click();
    await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(long);
    expect(await left.boundingBox()).toEqual(before);
    await rows.nth(2).click();
    expect(await left.boundingBox()).toEqual(before);
  }
});

test('Chinese leaked into the English source is flagged and cleaned into the translation, undoably', async ({
  page,
}) => {
  const { workspace, rows } = await openWorkspace(page, '原文混入中文');
  const source = workspace.getByLabel('本句原文', { exact: true });
  await rows.nth(0).click();
  await source.fill('We have two dogs.对。');
  await rows.nth(2).click();
  await source.fill('只有中文的一行。');
  await expect(rows.nth(0)).toContainText('原文含中文');
  await expect(rows.nth(2)).toContainText('原文含中文');

  // One sentence from its menu.
  await rows.nth(0).click({ button: 'right' });
  await page
    .getByRole('menu', { name: '第 1 句操作', exact: true })
    .getByRole('menuitem', { name: /把中文移出原文/u })
    .click();
  await expect(rows.nth(0)).toContainText('We have two dogs.');
  await expect(rows.nth(0)).not.toContainText('原文含中文');
  await workspace.focus();
  await page.keyboard.press('Control+z');
  await expect(rows.nth(0)).toContainText('原文含中文');

  // Everything from the toolbar.
  await workspace.getByRole('button', { name: /清理原文中的中文（2 句）/u }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).not.toContainText('原文含中文');
  await expect(
    workspace.getByRole('status').filter({ hasText: '已清理原文中的中文' }),
  ).toContainText('删除了 1 句只有中文的句子');
  await expect(workspace.getByRole('button', { name: /清理原文中的中文/u })).toHaveCount(0);
  await rows.nth(0).click();
  await expect(source).toHaveValue('We have two dogs.');
});
