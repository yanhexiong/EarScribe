import { importReadyMaterial } from '../fixtures/ready-material';
import { expect, test } from '@playwright/test';
import { reviewWorkspace } from './review-actions';

const transcript =
  'The curious children are looking forward to a picnic.\n\nThey packed fresh sandwiches in their baskets.';

async function importTextMaterial(page: import('@playwright/test').Page, title: string) {
  return importReadyMaterial(page, title, transcript);
}

function stageButton(page: import('@playwright/test').Page, title: string) {
  return page
    .getByRole('navigation', { name: '材料制作步骤' })
    .getByRole('button', { name: new RegExp(title) });
}

async function selectStage(page: import('@playwright/test').Page, title: string) {
  const button = stageButton(page, title);
  if ((await button.textContent())?.includes('制作挖空练习') && (await button.isDisabled())) {
    await reviewWorkspace(page)
      .getByRole('button', { name: '完成校对，进入挖空', exact: true })
      .click();
    const confirmation = page.getByRole('dialog', { name: '确认完成校对' });
    await confirmation.waitFor({ state: 'visible', timeout: 500 }).catch(() => {});
    if (await confirmation.isVisible())
      await confirmation.getByRole('button', { name: '仍要进入挖空' }).click();
  } else await button.click();
  await expect(button).toHaveAttribute('aria-current', 'step');
}

test('material workflow keeps the selected sentence across stages and supports overview correction', async ({
  page,
}) => {
  const imported = await importTextMaterial(page, '三阶段材料流程');
  const materialPath = '/materials/' + imported.materialId;
  await page.goto(materialPath + '/edit?step=transcript');

  await expect(stageButton(page, '文稿准备与校对')).toHaveAttribute('aria-current', 'step');
  await expect(page.locator('.editor-side')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '处理设置', exact: true })).toBeVisible();
  await page.screenshot({
    path: '/tmp/listening-stage-transcript.png',
    fullPage: true,
    animations: 'disabled',
  });

  await page.getByRole('option', { name: '选择第 2 句', exact: true }).click();
  const secondText = page.getByLabel('本句原文', { exact: true });
  await secondText.fill('They packed fresh sandwiches in their large baskets.');
  await selectStage(page, '制作挖空练习');
  await expect(page).toHaveURL(
    new RegExp('/materials/' + imported.materialId + '/edit\\?.*step=cloze'),
  );
  await expect(page).toHaveURL(/revision=[^&]+/);
  await expect(page).toHaveURL(/segment=[^&]+/);

  const picker = page.getByRole('group', { name: '逐词选择挖空' });
  await expect(picker).toContainText('They packed fresh sandwiches in their large baskets.');
  await expect(page.getByRole('region', { name: '文稿校对进度' })).toHaveCount(0);
  await page.screenshot({
    path: '/tmp/listening-stage-cloze.png',
    fullPage: true,
    animations: 'disabled',
  });

  await picker.getByRole('button', { name: 'large', exact: true }).click();
  await page.getByRole('button', { name: /所选词分别挖空/ }).click();
  const saveExercise = page.getByRole('button', { name: '保存为练习草稿', exact: true });
  const savedExerciseResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/exercises') && response.request().method() === 'POST',
  );
  await saveExercise.click();
  const exerciseResponse = await savedExerciseResponse;
  expect(exerciseResponse.ok()).toBeTruthy();
  const savedExercise = (await exerciseResponse.json()).data as {
    exerciseVersionId?: string;
    exerciseVersion?: { id: string };
  };
  const exerciseId = savedExercise.exerciseVersionId ?? savedExercise.exerciseVersion?.id;
  expect(exerciseId).toBeTruthy();
  const savedExerciseDetail = (
    await (await page.request.get('/api/v1/exercises/' + exerciseId)).json()
  ).data;
  expect(savedExerciseDetail.exerciseVersion.materialRevisionId).toBe(
    new URL(page.url()).searchParams.get('revision'),
  );
  expect(savedExerciseDetail.segments).toHaveLength(1);
  const exercisedSegment = savedExerciseDetail.segments[0] as { id: string; text: string };
  expect(exercisedSegment.text).toBe('They packed fresh sandwiches in their large baskets.');
  await expect(page.getByRole('button', { name: '发布这份听写练习', exact: true })).toHaveCount(0);

  await selectStage(page, '总览与微调');
  await expect(page).toHaveURL(new RegExp(materialPath + '\\?step=overview'));
  const overviewCard = page.locator('.material-overview-exercise');
  await expect(overviewCard).toContainText('1 句 · 1 空');
  await expect(page.getByTestId('material-overview-sentence')).toHaveCount(0);
  await overviewCard.getByRole('button', { name: '预览与微调', exact: true }).click();
  const exerciseDialog = page.getByRole('dialog', { name: '挖空预览与微调' });
  const sentencePicker = exerciseDialog.getByRole('group', { name: '逐词选择挖空' });
  await expect(sentencePicker).toContainText(exercisedSegment.text);
  await expect(exerciseDialog.getByLabel('选择句子')).toHaveAttribute('value', exercisedSegment.id);
  await exerciseDialog.getByRole('link', { name: '修改挖空', exact: true }).click();
  await expect(page).toHaveURL(/step=cloze/);
  await expect(page).toHaveURL(new RegExp('exercise=' + exerciseId));
  await expect(page).toHaveURL(
    new RegExp('revision=' + savedExerciseDetail.exerciseVersion.materialRevisionId),
  );
  await expect(page).toHaveURL(new RegExp('segment=' + exercisedSegment.id));
  await expect(
    page
      .getByRole('group', { name: '逐词选择挖空' })
      .getByRole('button', { name: 'large', exact: true }),
  ).toBeDisabled();

  await page.getByRole('button', { name: '返回总览', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(materialPath + '\\?step=overview'));
  await page.getByRole('button', { name: '预览原文与时间', exact: true }).click();
  const transcriptDialog = page.getByRole('dialog', { name: '原文与时间预览' });
  await expect(transcriptDialog).toContainText(exercisedSegment.text);
  await transcriptDialog.getByRole('button', { name: '定位并修改第 2 句', exact: true }).click();
  await expect(page).toHaveURL(/step=transcript/);
  await expect(page).toHaveURL(new RegExp('exercise=' + exerciseId));
  await expect(page).toHaveURL(
    new RegExp('revision=' + savedExerciseDetail.exerciseVersion.materialRevisionId),
  );
  await expect(page).toHaveURL(new RegExp('segment=' + exercisedSegment.id));
  const correction = page.getByLabel('本句原文', { exact: true });
  await expect(correction).toHaveValue('They packed fresh sandwiches in their large baskets.');
  await correction.fill('They packed very fresh sandwiches in their large baskets.');
  await selectStage(page, '制作挖空练习');
  await expect(page).toHaveURL(new RegExp('exercise=' + exerciseId));
  const editedSegmentId = new URL(page.url()).searchParams.get('segment');
  const editedRevisionId = new URL(page.url()).searchParams.get('revision');
  expect(editedSegmentId).toBeTruthy();
  expect(editedRevisionId).toBeTruthy();
  await expect(picker).toContainText('They packed very fresh sandwiches in their large baskets.');
  await expect(picker.getByRole('button', { name: 'large', exact: true })).toBeDisabled();

  await page.reload();
  await expect(stageButton(page, '制作挖空练习')).toHaveAttribute('aria-current', 'step');
  await expect(page).toHaveURL(new RegExp('exercise=' + exerciseId));
  await expect(page).toHaveURL(new RegExp('revision=' + editedRevisionId));
  await expect(page).toHaveURL(new RegExp('segment=' + editedSegmentId));
  await expect(page.getByRole('group', { name: '逐词选择挖空' })).toContainText(
    'They packed very fresh sandwiches in their large baskets.',
  );
  await expect(
    page
      .getByRole('group', { name: '逐词选择挖空' })
      .getByRole('button', { name: 'large', exact: true }),
  ).toBeDisabled();

  await selectStage(page, '总览与微调');
  await expect(page).toHaveURL(new RegExp(materialPath + '\\?step=overview'));
  await expect(page.locator('.material-overview-exercise')).toContainText('1 空');
  await expect(page.getByTestId('material-overview-sentence')).toHaveCount(0);
  await page.getByRole('button', { name: '预览原文与时间', exact: true }).click();
  const correctedTranscriptDialog = page.getByRole('dialog', { name: '原文与时间预览' });
  await expect(correctedTranscriptDialog).toContainText(
    'They packed very fresh sandwiches in their large baskets.',
  );
  await correctedTranscriptDialog.getByRole('button', { name: '关闭预览' }).click();
  await page.screenshot({
    path: '/tmp/listening-stage-overview.png',
    fullPage: true,
    animations: 'disabled',
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
  }
});
