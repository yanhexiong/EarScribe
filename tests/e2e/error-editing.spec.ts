import { expect, test } from '@playwright/test';
import { acceptStudioConfirmation } from './studio-controls';

const transcript = 'We have two dogs nearby.';
const srt = `1\n00:00:00,000 --> 00:00:04,000\n${transcript}\n`;

function wav(seconds = 4) {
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
  for (let index = 0; index < sampleCount; index += 1)
    bytes.writeInt16LE(
      Math.round(Math.sin((index / sampleRate) * 440 * 2 * Math.PI) * 1200),
      44 + index * 2,
    );
  return bytes;
}

test('reclassify a saved error more than once and remove it without changing the first score', async ({
  page,
}) => {
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: 'Editable error history',
      format: 'srt',
      text: srt,
      audio: { name: 'error-history.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(importedResponse.ok()).toBeTruthy();
  const imported = (await importedResponse.json()).data;
  const materialResponse = await page.request.get('/api/v1/materials/' + imported.materialId);
  const material = (await materialResponse.json()).data;
  const revisionResponse = await page.request.post(
    '/api/v1/revisions/' + imported.revisionId + '/publish',
    { data: { expectedVersion: material.revision.version } },
  );
  expect(revisionResponse.ok()).toBeTruthy();

  const segment = material.segments[0];
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: imported.materialId,
      materialRevisionId: imported.revisionId,
      title: 'Editable error history',
      segmentIds: [segment.id],
      blanks: [{ segmentId: segment.id, startOffset: 12, endOffset: 16 }],
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exercise = (await exerciseResponse.json()).data;
  const publishedResponse = await page.request.post(
    '/api/v1/exercises/' + exercise.exerciseVersion.id + '/publish',
    { data: { expectedVersion: exercise.exerciseVersion.version } },
  );
  expect(publishedResponse.ok()).toBeTruthy();
  const sessionResponse = await page.request.post('/api/v1/sessions', {
    data: { exerciseVersionId: exercise.exerciseVersion.id },
  });
  expect(sessionResponse.ok()).toBeTruthy();
  const session = (await sessionResponse.json()).data;
  const blankId = exercise.blanks[0].id;
  const attemptResponse = await page.request.post(
    '/api/v1/sessions/' + session.session.id + '/attempts',
    {
      data: {
        segmentId: segment.id,
        submissionId: 'error-editing-e2e-submit',
        answersByBlank: { [blankId]: 'dog' },
      },
    },
  );
  expect(attemptResponse.ok()).toBeTruthy();
  const submission = (await attemptResponse.json()).data;
  const attempt = submission.attempt;
  const observationId = submission.observations[0].id;

  await page.goto('/errors');
  const card = page.locator('.observation-card').filter({ hasText: transcript });
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  const pendingCauseFilter = page.locator('.pending-cause-filter button');
  await pendingCauseFilter.click();
  await expect(pendingCauseFilter).toHaveAttribute('aria-pressed', 'true');
  await expect(pendingCauseFilter).toContainText('显示全部原因');
  await expect(card).toBeVisible();
  await pendingCauseFilter.click();
  await expect(pendingCauseFilter).toHaveAttribute('aria-pressed', 'false');
  await card.locator('.observation-summary').click();
  await expect(card.getByLabel('拼写差异候选', { exact: true })).toBeVisible();
  await expect(card.getByLabel('名词复数遗漏', { exact: true })).toHaveCSS('font-size', '14px');

  const plural = card.getByLabel('名词复数遗漏', { exact: true });
  if (await plural.isChecked()) await plural.uncheck();
  await card.getByLabel('拼写差异候选', { exact: true }).check();
  await card.getByLabel('拼写还没掌握', { exact: true }).check();
  await card.getByRole('button', { name: '保存归纳', exact: true }).click();
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/errors?attemptId=' + attempt.id);
      return (await response.json()).data[0].analysis.formLabels.map(
        (label: { tag: string }) => label.tag,
      );
    })
    .toContain('spelling_difference_candidate');

  await pendingCauseFilter.click();
  await expect(pendingCauseFilter).toHaveAttribute('aria-pressed', 'true');
  await expect(card).toHaveCount(0);
  await pendingCauseFilter.click();
  await expect(pendingCauseFilter).toHaveAttribute('aria-pressed', 'false');
  await expect(card).toBeVisible();

  await card.getByLabel('拼写差异候选', { exact: true }).uncheck();
  await card.getByLabel('写成其他词', { exact: true }).check();
  await card.getByRole('button', { name: '保存归纳', exact: true }).click();
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/errors?attemptId=' + attempt.id);
      return (await response.json()).data[0].analysis.formLabels.map(
        (label: { tag: string }) => label.tag,
      );
    })
    .toContain('wrong_word');

  const confirmTrigger = card.getByRole('button', { name: '删除错词记录', exact: true });
  await confirmTrigger.click();
  await acceptStudioConfirmation(confirmTrigger);
  await expect(card).toHaveCount(0);
  expect(
    (await (await page.request.get('/api/v1/errors')).json()).data.filter(
      (entry: { observation: { id: string } }) => entry.observation.id === observationId,
    ),
  ).toHaveLength(0);
  expect(
    (await (await page.request.get('/api/v1/error-groups')).json()).data.filter(
      (group: { observationIds: string[] }) => group.observationIds.includes(observationId),
    ),
  ).toHaveLength(0);
  const dueReviews = (await (await page.request.get('/api/v1/reviews/due?limit=100')).json()).data;
  expect(
    dueReviews.filter(
      (item: { materialTitle: string }) => item.materialTitle === 'Editable error history',
    ),
  ).toHaveLength(0);

  const unchangedSession = (
    await (await page.request.get('/api/v1/sessions/' + session.session.id)).json()
  ).data;
  expect(unchangedSession.attempts[0]).toMatchObject({ wrongBlankCount: 1 });
  expect(unchangedSession.attempts[0].outcomes[0].answer).toBe('dog');
});
