import { expect, test } from '@playwright/test';

const originalText = 'The teacher placed the notebook on a desk.';
const editedText = 'The teacher placed the blue notebook on a desk.';
const answer = 'notebook';

function wav(seconds = 7) {
  const sampleRate = 8000;
  const sampleCount = sampleRate * seconds;
  const bytes = Buffer.alloc(44 + sampleCount * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    bytes.writeInt16LE(
      Math.round(Math.sin((index / sampleRate) * 440 * 2 * Math.PI) * 1200),
      44 + index * 2,
    );
  }
  return bytes;
}

test('editing a published exercise from overview forks a draft and preserves the published history', async ({
  page,
}) => {
  const subtitle = '1\n00:00:00,000 --> 00:00:06,500\n' + originalText + '\n';
  const importResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '已发布练习的文稿修改',
      audio: { name: 'published-edit.wav', mimeType: 'audio/wav', buffer: wav() },
      document: {
        name: 'published-edit.srt',
        mimeType: 'application/x-subrip',
        buffer: Buffer.from(subtitle),
      },
    },
  });
  expect(importResponse.ok()).toBeTruthy();
  const imported = (await importResponse.json()).data as {
    materialId: string;
    revisionId: string;
  };
  const materialId = imported.materialId;
  const materialUrl = '/api/v1/materials/' + materialId;
  const initial = (await (await page.request.get(materialUrl)).json()).data;
  expect(initial.revision.id).toBe(imported.revisionId);
  expect(initial.segments).toHaveLength(1);
  expect(initial.segments[0].text).toBe(originalText);

  const publishedRevisionResponse = await page.request.post(
    '/api/v1/revisions/' + initial.revision.id + '/publish',
    { data: { expectedVersion: initial.revision.version } },
  );
  expect(publishedRevisionResponse.ok()).toBeTruthy();
  const publishedRevision = (await publishedRevisionResponse.json()).data.revision;
  expect(publishedRevision.status).toBe('ready');

  const sourceSegment = initial.segments[0];
  const originalStart = originalText.indexOf(answer);
  const exerciseCreateResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId,
      materialRevisionId: publishedRevision.id,
      title: '原始听写练习',
      mode: 'comprehensive',
      segmentIds: [sourceSegment.id],
      blanks: [
        {
          segmentId: sourceSegment.id,
          startOffset: originalStart,
          endOffset: originalStart + answer.length,
          answer,
          acceptedAnswers: [],
          metadataSource: 'user',
        },
      ],
      generationSettings: { source: 'manual_selection' },
      status: 'draft',
    },
  });
  expect(exerciseCreateResponse.ok()).toBeTruthy();
  const createdExercise = (await exerciseCreateResponse.json()).data as {
    exerciseVersionId: string;
    exerciseVersion: { id: string; version: number };
  };
  const publishedExerciseId = createdExercise.exerciseVersionId;
  const publishExerciseResponse = await page.request.post(
    '/api/v1/exercises/' + publishedExerciseId + '/publish',
    { data: { expectedVersion: createdExercise.exerciseVersion.version } },
  );
  expect(publishExerciseResponse.ok()).toBeTruthy();

  const originalRevisionDetail = (
    await (
      await page.request.get(
        materialUrl + '?revisionId=' + encodeURIComponent(publishedRevision.id),
      )
    ).json()
  ).data;
  const originalExerciseDetail = (
    await (await page.request.get('/api/v1/exercises/' + publishedExerciseId)).json()
  ).data;
  expect(originalExerciseDetail.exerciseVersion.status).toBe('ready');
  const originalBlank = originalExerciseDetail.blanks[0];
  expect(originalBlank.answer).toBe(answer);
  expect(originalBlank.startOffset).toBe(originalStart);
  expect(
    originalExerciseDetail.segments[0].text.slice(
      originalBlank.startOffset,
      originalBlank.endOffset,
    ),
  ).toBe(answer);

  await page.goto('/materials/' + materialId + '?step=overview');
  const overviewCard = page.locator('.material-overview-exercise');
  await expect(overviewCard).toContainText('1 空');
  await expect(page.getByTestId('material-overview-sentence')).toHaveCount(0);
  await overviewCard.getByRole('button', { name: '预览与微调', exact: true }).click();
  const reviewDialog = page.getByRole('dialog', { name: '挖空预览与微调' });
  await expect(reviewDialog.getByRole('group', { name: '逐词选择挖空' })).toContainText(
    originalText,
  );
  const selectedSegmentId = originalExerciseDetail.segments[0].id as string;
  await expect(reviewDialog.getByLabel('选择句子')).toHaveAttribute('value', selectedSegmentId);
  await reviewDialog.getByRole('link', { name: '修改文稿／定位', exact: true }).click();
  await expect(page).toHaveURL(/step=transcript/);
  await expect(page).toHaveURL(new RegExp('exercise=' + publishedExerciseId));
  await expect(page).toHaveURL(new RegExp('revision=' + publishedRevision.id));
  await expect(page).toHaveURL(new RegExp('segment=' + selectedSegmentId));
  await expect(page.getByLabel('本句原文')).toHaveValue(originalText);
  await page.getByLabel('本句原文').fill(editedText);

  await page.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.getByText(/原文草稿已保存/)).toBeVisible();
  const revisionParam = new URL(page.url()).searchParams.get('revision');
  expect(revisionParam).toBeTruthy();
  expect(revisionParam).not.toBe(publishedRevision.id);
  await page.getByRole('button', { name: '完成校对，进入挖空', exact: true }).first().click();
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /制作挖空练习/ }),
  ).toHaveAttribute('aria-current', 'step');
  const editorUrl = new URL(page.url());
  const draftExerciseId = editorUrl.searchParams.get('exercise');
  const newRevisionId = editorUrl.searchParams.get('revision');
  const newSegmentId = editorUrl.searchParams.get('segment');
  expect(draftExerciseId).toBeTruthy();
  expect(draftExerciseId).not.toBe(publishedExerciseId);
  expect(newRevisionId).toBe(revisionParam);
  expect(newSegmentId).toBeTruthy();

  const draftExerciseDetail = (
    await (await page.request.get('/api/v1/exercises/' + draftExerciseId)).json()
  ).data;
  expect(draftExerciseDetail.exerciseVersion.status).toBe('draft');
  expect(draftExerciseDetail.exerciseVersion.materialRevisionId).toBe(newRevisionId);
  expect(draftExerciseDetail.segments[0].text).toBe(editedText);
  expect(draftExerciseDetail.blanks).toHaveLength(1);
  const newBlank = draftExerciseDetail.blanks[0];
  expect(newBlank.answer).toBe(answer);
  expect(newBlank.startOffset).toBe(editedText.indexOf(answer));
  expect(draftExerciseDetail.segments[0].text.slice(newBlank.startOffset, newBlank.endOffset)).toBe(
    answer,
  );

  const oldExerciseAfter = (
    await (await page.request.get('/api/v1/exercises/' + publishedExerciseId)).json()
  ).data;
  expect(oldExerciseAfter.exerciseVersion.status).toBe('ready');
  expect(oldExerciseAfter.exerciseVersion.materialRevisionId).toBe(publishedRevision.id);
  expect(oldExerciseAfter.blanks[0]).toMatchObject({
    answer: originalBlank.answer,
    startOffset: originalBlank.startOffset,
    endOffset: originalBlank.endOffset,
  });
  expect(oldExerciseAfter.segments[0].text).toBe(originalText);

  const oldRevisionAfter = (
    await (
      await page.request.get(
        materialUrl + '?revisionId=' + encodeURIComponent(publishedRevision.id),
      )
    ).json()
  ).data;
  expect(oldRevisionAfter.revision).toMatchObject({ id: publishedRevision.id, status: 'ready' });
  expect(oldRevisionAfter.revision.correctedText).toBe(
    originalRevisionDetail.revision.correctedText,
  );
  expect(oldRevisionAfter.revision.correctedText).toBe(originalText);

  const newRevisionDetail = (
    await (
      await page.request.get(materialUrl + '?revisionId=' + encodeURIComponent(newRevisionId!))
    ).json()
  ).data;
  expect(newRevisionDetail.revision.correctedText).toBe(editedText);
  expect(newRevisionDetail.revision.status).toBe('ready');

  await expect(page.getByRole('group', { name: '逐词选择挖空' })).toContainText(editedText);
  await expect(
    page
      .getByRole('group', { name: '逐词选择挖空' })
      .getByRole('button', { name: answer, exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /制作挖空练习/ }),
  ).toHaveAttribute('aria-current', 'step');
  await expect(page).toHaveURL(new RegExp('exercise=' + draftExerciseId));
  await expect(page).toHaveURL(new RegExp('revision=' + newRevisionId));
  await expect(page).toHaveURL(new RegExp('segment=' + newSegmentId));
  await expect(page.getByRole('group', { name: '逐词选择挖空' })).toContainText(editedText);
  await expect(
    page
      .getByRole('group', { name: '逐词选择挖空' })
      .getByRole('button', { name: answer, exact: true }),
  ).toBeDisabled();

  await page.getByRole('button', { name: '返回总览', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/materials/' + materialId + '\\?step=overview'));
  const draftCard = page.locator('.material-overview-exercise').filter({ hasText: '1 空' });
  await expect(draftCard).toBeVisible();
  await expect(page.getByTestId('material-overview-sentence')).toHaveCount(0);
  await draftCard.getByRole('button', { name: '预览与微调', exact: true }).click();
  const draftReviewDialog = page.getByRole('dialog', { name: '挖空预览与微调' });
  await expect(draftReviewDialog.getByRole('group', { name: '逐词选择挖空' })).toContainText(
    editedText,
  );
  await expect(draftReviewDialog.getByLabel('选择句子')).toHaveAttribute('value', newSegmentId!);
  await expect(draftReviewDialog).toContainText(answer);
  await draftReviewDialog.getByRole('button', { name: '关闭预览', exact: true }).click();
  const otherVersions = page.getByRole('button', { name: '查看其他方案（1）', exact: true });
  await expect(otherVersions).toBeVisible();
  await otherVersions.click();
  const publishedCard = page
    .locator('.material-overview-exercise')
    .filter({ has: page.locator('.status-tag--ready') });
  await expect(publishedCard).toHaveCount(1);
  await expect(publishedCard).toContainText('1 空');
});
