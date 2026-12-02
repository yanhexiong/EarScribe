import { importReadyMaterial } from '../fixtures/ready-material';
import { expect, test } from '@playwright/test';

async function importText(page: import('@playwright/test').Page, text: string, title: string) {
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: { title, format: 'text', text },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data as { materialId: string; revisionId: string };
}

async function materialStep(
  page: import('@playwright/test').Page,
  step: 'transcript' | 'cloze' | 'overview',
) {
  const label = { transcript: '文稿准备与校对', cloze: '制作挖空练习', overview: '总览与微调' }[
    step
  ];
  const button = page
    .getByRole('navigation', { name: '材料制作步骤' })
    .getByRole('button', { name: new RegExp(label) });
  if ((await button.textContent())?.includes('制作挖空练习') && (await button.isDisabled())) {
    await page.getByRole('button', { name: '完成校对，进入挖空', exact: true }).first().click();
  } else await button.click();
  await expect(button).toHaveAttribute('aria-current', 'step');
}

test('material conversion keeps sentence options local and restores the produced revision policy', async ({
  page,
}) => {
  const text = 'Today the weather is clear, clouds are thin, and winds are light.';
  const initial = (await (await page.request.get('/api/v1/text-processing')).json()).data;
  const one = await importText(page, text, '本次分句设置');
  const two = await importText(page, text, '另一份独立材料');
  await page.goto(`/materials/${one.materialId}/edit?step=transcript`);
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  const panel = page.getByRole('region', { name: '文字稿转听力素材' });
  await panel.getByLabel('长句阈值（词）', { exact: true }).fill('8');
  await panel.getByRole('button', { name: '预览本次分句', exact: true }).click();
  await expect(panel.getByText(/预览 · [2-9] 个正文片段/)).toBeVisible();
  const responsePromise = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/materials/${one.materialId}/process`) && r.request().method() === 'POST',
  );
  await panel.getByRole('button', { name: '按规则清洗与切分', exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON().processingOptions.maxSentenceWords).toBe(8);
  const { jobId } = (await response.json()).data;
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/jobs/' + jobId)).json()).data.status)
    .toBe('needs_review');
  const task = (await (await page.request.get('/api/v1/jobs/' + jobId)).json()).data;
  const options = (
    await (
      await page.request.get(
        `/api/v1/materials/${one.materialId}/processing-options?revision=${task.output.revisionId}`,
      )
    ).json()
  ).data;
  expect(options.maxSentenceWords).toBe(8);
  expect(
    (
      await (
        await page.request.get(`/api/v1/materials/${two.materialId}/processing-options`)
      ).json()
    ).data.maxSentenceWords,
  ).toBe(initial.maxSentenceWords ?? 25);
  expect((await (await page.request.get('/api/v1/text-processing')).json()).data).toEqual(initial);
  await page.goto(
    `/materials/${one.materialId}/edit?step=transcript&revision=${task.output.revisionId}`,
  );
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await expect(page.getByLabel('长句阈值（词）', { exact: true })).toHaveValue('8');
  await page.reload();
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await expect(page.getByLabel('长句阈值（词）', { exact: true })).toHaveValue('8');
});

test('sentence editor folds rows, navigates, and saves exact clicked word and phrase ranges', async ({
  page,
}) => {
  const text = '😊 We read books, and we read stories.\n\nThey look forward to reading.';
  const imported = await importReadyMaterial(page, '逐词点选与句子切换', text);
  await page.goto(`/materials/${imported.materialId}/edit?step=transcript`);
  const rows = page.locator('.review-sentence-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('We read books, and we read stories.');
  await expect(rows.nth(0).locator('button,textarea')).toHaveCount(0);
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /文稿准备与校对/ }),
  ).toHaveAttribute('aria-current', 'step');
  await materialStep(page, 'cloze');
  const picker = page.getByRole('group', { name: '逐词选择挖空' });
  await expect(picker).toContainText('We read books, and we read stories.');
  await picker.getByRole('button', { name: 'read', exact: true }).nth(1).click();
  await picker.getByRole('button', { name: 'stories', exact: true }).click();
  await expect(page.getByRole('button', { name: '合并为短语空', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: /所选词分别挖空/ }).click();
  await expect(picker.getByRole('button', { name: 'read', exact: true }).nth(0)).toBeEnabled();
  await expect(picker.getByRole('button', { name: 'read', exact: true }).nth(1)).toBeDisabled();
  await page
    .getByRole('group', { name: '逐句编辑导航', exact: true })
    .getByRole('button', { name: '下一句', exact: true })
    .click();
  await expect(picker).toContainText('They look forward to reading.');
  for (const word of ['look', 'forward', 'to'])
    await picker.getByRole('button', { name: word, exact: true }).click();
  await page.getByRole('button', { name: '合并为短语空', exact: true }).click();
  await expect(page.locator('.blank-edit-main strong')).toHaveText(['look forward to']);
  await expect(page.locator('.cloze-preview .blank-word-slots__line')).toHaveCount(3);
  await page.keyboard.press('Alt+ArrowUp');
  await expect(picker).toContainText('We read books');
  await expect(page.locator('.blank-edit-main strong')).toHaveText(['read', 'stories']);
  const savedPromise = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/exercises') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '保存为练习草稿', exact: true }).click();
  const response = await savedPromise;
  expect(response.ok()).toBeTruthy();
  const result = (await response.json()).data;
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /制作挖空练习/ }),
  ).toHaveAttribute('aria-current', 'step');
  const draft = (
    await (
      await page.request.get(
        '/api/v1/exercises/' + (result.exerciseVersionId ?? result.exerciseVersion.id),
      )
    ).json()
  ).data;
  expect(draft.blanks).toHaveLength(3);
  for (const blank of draft.blanks) {
    const segment = draft.segments.find((entry: { id: string }) => entry.id === blank.segmentId);
    expect(segment.text.slice(blank.startOffset, blank.endOffset)).toBe(blank.answer);
  }
  const repeated = draft.blanks.find((blank: { answer: string }) => blank.answer === 'read');
  expect(repeated.startOffset).toBe('😊 We read books, and we read stories.'.lastIndexOf('read'));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: '/tmp/listening-word-picker-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
  await materialStep(page, 'overview');
  await expect(page).toHaveURL(new RegExp(`/materials/${imported.materialId}\\?step=overview`));
  await expect(page.getByRole('heading', { name: '练习预览与问题定位' })).toBeVisible();
});
