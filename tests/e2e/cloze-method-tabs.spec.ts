import { importReadyMaterial } from '../fixtures/ready-material';
import { expect, test } from '@playwright/test';
import { routeFeatureReadiness } from './model-settings-fixtures';

const transcript = 'The children carried bright books beside the river.';

test('cloze method tabs retain manual edits, automatic settings, keyboard navigation, and editor location', async ({
  page,
}) => {
  const material = await importReadyMaterial(page, '挖空方式标签状态', transcript);
  const materialDetail = (
    await (await page.request.get('/api/v1/materials/' + material.materialId)).json()
  ).data;
  const segment = materialDetail.segments[0];
  expect(segment.text).toBe(transcript);

  const existingAnswer = 'children';
  const existingStart = transcript.indexOf(existingAnswer);
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: material.materialId,
      materialRevisionId: material.revisionId,
      title: '手动草稿状态保留',
      mode: 'comprehensive',
      segmentIds: [segment.id],
      blanks: [
        {
          segmentId: segment.id,
          startOffset: existingStart,
          endOffset: existingStart + existingAnswer.length,
          answer: existingAnswer,
          acceptedAnswers: [],
          metadataSource: 'user',
        },
      ],
      generationSettings: { source: 'manual_selection' },
      status: 'draft',
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exercise = (await exerciseResponse.json()).data as { exerciseVersionId: string };

  let textConfigured = false;
  await routeFeatureReadiness(page, () => ({ cloze: textConfigured }));

  await page.goto(
    `/materials/${material.materialId}/edit?step=cloze&revision=${material.revisionId}&exercise=${exercise.exerciseVersionId}&segment=${segment.id}`,
  );
  const workspace = page.getByRole('region', { name: '挖空工作区' });
  const tablist = workspace.getByRole('tablist', { name: '挖空方式' });
  const manualTab = tablist.getByRole('tab', { name: '手动挖空' });
  const automaticTab = tablist.getByRole('tab', { name: '自动 / AI 挖空' });
  const panels = workspace.locator('[role="tabpanel"]');
  const manualPanel = workspace.locator('#cloze-panel-manual');
  const automaticPanel = workspace.locator('#cloze-panel-automatic');

  await expect(manualTab).toHaveAttribute('aria-selected', 'true');
  await expect(automaticTab).toHaveAttribute('aria-selected', 'false');
  await expect(panels).toHaveCount(2);
  await expect(workspace.getByRole('tabpanel')).toHaveCount(1);
  await expect(manualPanel).toBeVisible();
  await expect(automaticPanel).toBeHidden();
  const picker = manualPanel.getByRole('group', { name: '逐词选择挖空' });
  await expect(picker).toContainText(transcript);
  await expect(manualPanel.locator('.blank-edit-row')).toHaveCount(1);
  await expect(manualPanel.locator('.blank-edit-row').first()).toContainText(existingAnswer);

  await picker.getByRole('button', { name: 'river', exact: true }).click();
  await manualPanel.getByRole('button', { name: /所选词分别挖空/ }).click();
  const riverBlank = manualPanel.locator('.blank-edit-row').filter({ hasText: 'river' });
  await riverBlank.getByLabel('可接受答案变体').fill('stream');
  await riverBlank.getByRole('button', { name: '添加变体' }).click();
  await expect(riverBlank.locator('.variant-list')).toContainText('stream');
  await expect(manualPanel.locator('.blank-edit-row')).toHaveCount(2);

  await page.screenshot({ path: '/tmp/listening-cloze-tabs-manual-desktop.png', fullPage: true });

  await manualTab.press('ArrowRight');
  await expect(automaticTab).toHaveAttribute('aria-selected', 'true');
  await expect(panels).toHaveCount(2);
  await expect(workspace.getByRole('tabpanel')).toHaveCount(1);
  await expect(manualPanel).toBeHidden();
  await expect(automaticPanel).toBeVisible();
  const ratio = automaticPanel.getByRole('slider', { name: '隐藏词比例' });
  await ratio.press('End');
  await expect(ratio).toHaveValue('60');
  await expect(automaticPanel.getByRole('button', { name: 'AI 辅助', exact: true })).toBeDisabled();

  await automaticTab.press('ArrowLeft');
  await expect(manualTab).toHaveAttribute('aria-selected', 'true');
  await expect(workspace.getByRole('tabpanel')).toHaveCount(1);
  await expect(manualPanel).toBeVisible();
  await expect(manualPanel.locator('.blank-edit-row')).toHaveCount(2);
  await expect(riverBlank.locator('.variant-list')).toContainText('stream');

  await manualTab.press('ArrowRight');
  await expect(automaticTab).toHaveAttribute('aria-selected', 'true');
  await expect(ratio).toHaveValue('60');
  await automaticTab.press('Home');
  await expect(manualTab).toHaveAttribute('aria-selected', 'true');
  await manualTab.press('End');
  await expect(automaticTab).toHaveAttribute('aria-selected', 'true');
  await expect(workspace.getByRole('tabpanel')).toHaveCount(1);
  await expect(ratio).toHaveValue('60');

  await page.screenshot({
    path: '/tmp/listening-cloze-tabs-automatic-desktop.png',
    fullPage: true,
  });

  const editorUrl = page.url();
  await expect(page.locator('.topbar-actions').getByRole('link', { name: /模型服务/ })).toHaveCount(
    0,
  );
  const settingsPopupPromise = page.waitForEvent('popup');
  await automaticPanel.getByRole('link', { name: '更换模型', exact: true }).click();
  const settingsPage = await settingsPopupPromise;
  await expect(settingsPage).toHaveURL(/\/settings#models$/);
  await expect(page).toHaveURL(editorUrl);
  textConfigured = true;
  await settingsPage.close();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(automaticPanel.getByRole('button', { name: 'AI 辅助', exact: true })).toBeEnabled();
  await expect(page).toHaveURL(editorUrl);
  await expect(ratio).toHaveValue('60');

  await automaticTab.press('ArrowLeft');
  await expect(manualTab).toHaveAttribute('aria-selected', 'true');
  await expect(manualPanel.locator('.blank-edit-row')).toHaveCount(2);
  await expect(riverBlank.locator('.variant-list')).toContainText('stream');
  await manualTab.press('ArrowRight');
  await expect(automaticTab).toHaveAttribute('aria-selected', 'true');
  await expect(ratio).toHaveValue('60');
  const shortcutPagePromise = page.context().waitForEvent('page');
  await page.keyboard.press('Control+,');
  const shortcutPage = await shortcutPagePromise;
  await expect(shortcutPage).toHaveURL(/\/settings#models$/);
  await expect(
    shortcutPage.getByRole('heading', { name: 'AI 与文档服务', exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      shortcutPage.locator('#models').evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        return bounds.top >= 0 && bounds.top < innerHeight;
      }),
    )
    .toBe(true);
  await shortcutPage.close();
  await expect(page).toHaveURL(editorUrl);
  await expect(ratio).toHaveValue('60');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
    await manualTab.click();
    await expect(riverBlank.locator('.variant-list')).toContainText('stream');
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
    await automaticTab.click();
  }
});
