import { expect, test } from '@playwright/test';
import { importReadyMaterial } from '../fixtures/ready-material';

test('cloze authoring stays within one desktop viewport and stacks on narrow windows', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const material = await importReadyMaterial(
    page,
    'Round 29 cloze viewport',
    'The HomeView display is brighter at night.\n\nIt also keeps the same quiet controls.',
  );
  await page.goto(
    `/materials/${material.materialId}/edit?step=cloze&revision=${encodeURIComponent(material.revisionId)}`,
  );

  const stage = page.locator('.page-stack[data-material-stage="cloze"]');
  const workspace = stage.locator('.material-authoring-controls');
  const picker = stage.getByRole('group', { name: '逐词选择挖空' });
  const word = picker.getByRole('button', { name: 'HomeView', exact: true });
  const submitSelected = workspace.getByRole('button', { name: /所选词分别挖空/ });
  const save = workspace.getByRole('button', { name: '保存为练习草稿', exact: true });

  await expect(stage).toBeVisible();
  await word.click();
  await submitSelected.click();
  await expect(save).toBeEnabled();
  await expect(save).toBeInViewport();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
    .toBeLessThanOrEqual(900);
  await page.screenshot({ path: testInfo.outputPath('cloze-desktop.png'), animations: 'disabled' });

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect
    .poll(() =>
      stage
        .locator('.editor-workspace--cloze')
        .evaluate(
          (element) => getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/u).length,
        ),
    )
    .toBe(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});
