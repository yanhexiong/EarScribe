import { expect, test, type Page } from '@playwright/test';
import { fixtureWav } from '../fixtures/ready-material';
import { reviewWorkspace } from './review-actions';
import { mockReviewMedia } from './transcript-review-fixtures';
import { openAcquisition } from './transcript-workspace-fixtures';

const TEXT = 'We have two dogs.\n\nThey listen carefully.\n\nThe third line stays.';

interface SavedSegment {
  text: string;
  timeStartMs: number | null;
  timeEndMs: number | null;
}

/** Text and audio, no times: what a learner has before timing by hand. */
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

async function savedSegments(page: Page, materialId: string) {
  const detail = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  return detail.segments as SavedSegment[];
}

async function openTiming(page: Page, title: string, mode: 'hold' | 'tap') {
  await page.addInitScript(
    (preferences) => localStorage.setItem('listening.review-timing', preferences),
    JSON.stringify({ mode, latencyMs: 0 }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importUntimed(page, title);
  await mockReviewMedia(page, material.materialId);
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&revision=${material.revisionId}`,
  );
  const workspace = reviewWorkspace(page);
  await expect(workspace.locator('[data-row-id]')).toHaveCount(3);
  await expect(workspace.getByRole('slider', { name: '播放头', exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: '手动打轴', exact: true }).click();
  const panel = workspace.getByRole('region', { name: '手动打轴', exact: true });
  await expect(panel).toBeFocused();
  return { material, workspace, panel, current: panel.getByTestId('review-timing-current') };
}

async function play(page: Page, panel: ReturnType<Page['locator']>) {
  await page.keyboard.press('Space');
  await expect(panel.getByRole('button', { name: '暂停', exact: true })).toBeVisible();
}

test('holding J times each sentence, moves on, and the times save themselves', async ({ page }) => {
  const { material, workspace, panel, current } = await openTiming(page, '手动打轴按住', 'hold');
  await expect(panel).toContainText('第 1 / 3 句 · 已有时间 0 句');
  await expect(current).toContainText('We have two dogs.');
  await expect(current).toContainText('未打时间');
  // No guessing while the audio is paused.
  await page.keyboard.press('j');
  await expect(page.getByRole('status').filter({ hasText: '先按 Space 播放' })).toBeVisible();

  await play(page, panel);
  await page.waitForTimeout(300);
  await page.keyboard.down('j');
  await expect(current).toContainText('计时中');
  await page.waitForTimeout(700);
  await page.keyboard.up('j');
  await expect(current).toContainText('They listen carefully.');
  await page.waitForTimeout(200);
  await page.keyboard.down('j');
  await page.waitForTimeout(500);
  await page.keyboard.up('j');
  await expect(current).toContainText('The third line stays.');
  await expect(panel).toContainText('已有时间 2 句');

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(workspace.getByRole('region', { name: '当前句编辑', exact: true })).toBeVisible();
  await expect(new URL(page.url()).searchParams.get('timing')).toBeNull();
  await expect(workspace.locator('.review-autosave[data-state="saved"]')).toBeVisible();

  const [first, second, third] = await savedSegments(page, material.materialId);
  expect(first!.timeStartMs).not.toBeNull();
  expect(first!.timeEndMs! - first!.timeStartMs!).toBeGreaterThanOrEqual(600);
  expect(second!.timeStartMs!).toBeGreaterThanOrEqual(first!.timeEndMs!);
  expect(second!.timeEndMs! - second!.timeStartMs!).toBeGreaterThanOrEqual(400);
  // Saving gives an untimed sentence the previous end as its start; its end stays open.
  expect(third!.timeEndMs).toBeNull();
});

test('tapping J chains sentences, K leaves a pause, Backspace re-times and Ctrl+Z undoes', async ({
  page,
}) => {
  const { material, workspace, panel, current } = await openTiming(page, '手动打轴点按', 'tap');
  await expect(panel.getByRole('radio', { name: '点按 J' })).toBeChecked();
  await play(page, panel);
  await page.waitForTimeout(300);
  await page.keyboard.press('j');
  await expect(current).toContainText('They listen carefully.');
  await page.waitForTimeout(600);
  await page.keyboard.press('j');
  await expect(current).toContainText('The third line stays.');
  await page.waitForTimeout(500);
  await page.keyboard.press('k');
  await page.waitForTimeout(400);
  await page.keyboard.press('j');
  await expect(page.getByRole('status').filter({ hasText: '已打到最后一句' })).toBeVisible();
  await page.waitForTimeout(400);
  await page.keyboard.press('k');
  await expect(panel).toContainText('已有时间 3 句');
  await expect(workspace.locator('.review-autosave[data-state="saved"]')).toBeVisible();

  let [first, second, third] = await savedSegments(page, material.materialId);
  expect(first!.timeEndMs).toBe(second!.timeStartMs);
  expect(third!.timeStartMs! - second!.timeEndMs!).toBeGreaterThanOrEqual(300);
  expect(third!.timeEndMs! - third!.timeStartMs!).toBeGreaterThanOrEqual(300);

  // Backspace goes to the sentence before and replays from just ahead of it.
  await page.keyboard.press('Backspace');
  await expect(current).toContainText('They listen carefully.');
  const head = workspace.getByRole('slider', { name: '播放头', exact: true });
  const headMs = Number(await head.getAttribute('aria-valuenow'));
  expect(headMs).toBeLessThan(second!.timeStartMs!);

  // The last K is one undoable edit.
  await page.keyboard.press('Space');
  await page.keyboard.press('Control+z');
  await expect(workspace.locator('.review-autosave[data-state="saved"]')).toBeVisible();
  await expect
    .poll(async () => (await savedSegments(page, material.materialId))[2]!.timeEndMs)
    .toBeNull();
  [first, second, third] = await savedSegments(page, material.materialId);
  expect(third!.timeStartMs).not.toBeNull();
});

test('the import dialog can go straight to manual timing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importUntimed(page, '导入后打轴');
  await mockReviewMedia(page, material.materialId);
  await page.goto(`/materials/${material.materialId}/edit?step=transcript`);
  await openAcquisition(page);
  await page.getByRole('button', { name: /^导入原文或字幕/ }).click();
  const dialog = page.getByRole('dialog', { name: '导入原文或字幕', exact: true });
  await dialog.getByLabel('或粘贴原文／SRT／VTT').fill('One new line.\n\nAnother new line.');
  await dialog.getByRole('button', { name: '导入后自己打时间轴' }).click();
  await expect(page).toHaveURL(/timing=manual/u);
  const panel = reviewWorkspace(page).getByRole('region', { name: '手动打轴', exact: true });
  await expect(panel.getByTestId('review-timing-current')).toContainText('One new line.');
  await expect(
    reviewWorkspace(page).getByRole('button', { name: '手动打轴', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
});
