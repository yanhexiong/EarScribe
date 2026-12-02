import { expect, test, type Page } from '@playwright/test';
import { reviewWorkspace } from './review-actions';

const sentences = ['We begin here.', 'They planted seeds.', 'Tomorrow we return.'];
const transcript = sentences.join(' ');

function wav(seconds = 8) {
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
  return bytes;
}

async function createMisalignedMaterial(page: Page) {
  const importResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '音频句子定位校对',
      format: 'text',
      text: transcript,
      audio: { name: 'alignment-repair.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(importResponse.ok()).toBeTruthy();
  const imported = (await importResponse.json()).data as {
    materialId: string;
    revisionId: string;
  };

  const confirmedSegments = sentences.map((text, index) => {
    const textStartOffset = transcript.indexOf(text);
    return {
      text,
      textStartOffset,
      textEndOffset: textStartOffset + text.length,
      timeStartMs: index === 0 ? 0 : index === 1 ? 1600 : 4200,
      timeEndMs: index === 0 ? 1500 : index === 1 ? 3500 : 5600,
      alignmentStatus: 'manual',
    };
  });
  const confirmedRevisionResponse = await page.request.post(
    '/api/v1/materials/' + imported.materialId + '/revisions',
    {
      data: {
        correctedText: transcript,
        transcriptKind: 'provided',
        status: 'needs_review',
        segments: confirmedSegments,
      },
    },
  );
  expect(confirmedRevisionResponse.ok()).toBeTruthy();
  const draftConfirmedRevision = (await confirmedRevisionResponse.json()).data as {
    id: string;
    version: number;
  };
  const publishResponse = await page.request.post(
    `/api/v1/revisions/${draftConfirmedRevision.id}/publish`,
    { data: { expectedVersion: draftConfirmedRevision.version } },
  );
  expect(publishResponse.ok()).toBeTruthy();
  const confirmedRevision = (await publishResponse.json()).data.revision as {
    id: string;
  };

  const materialResponse = await page.request.get(
    '/api/v1/materials/' + imported.materialId + '?revisionId=' + confirmedRevision.id,
  );
  const material = (await materialResponse.json()).data;
  const confirmedSegmentsDetail = material.segments as Array<{ id: string; text: string }>;
  expect(confirmedSegmentsDetail.map((segment) => segment.text)).toEqual(sentences);

  const answers = ['begin', 'seeds', 'return'];
  const blanks = confirmedSegmentsDetail.map((segment, index) => {
    const startOffset = segment.text.indexOf(answers[index]!);
    return {
      segmentId: segment.id,
      startOffset,
      endOffset: startOffset + answers[index]!.length,
      answer: answers[index],
      acceptedAnswers: [],
      metadataSource: 'user',
    };
  });
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: imported.materialId,
      materialRevisionId: confirmedRevision.id,
      title: '音频句子定位校对练习',
      mode: 'manual',
      segmentIds: confirmedSegmentsDetail.map((segment) => segment.id),
      blanks,
      generationSettings: { source: 'manual_selection' },
      status: 'draft',
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exercise = (await exerciseResponse.json()).data as {
    exerciseVersionId: string;
    exerciseVersion: { id: string; version: number };
  };

  const sourceSegments = sentences.map((text, index) => {
    const textStartOffset = transcript.indexOf(text);
    return {
      text,
      textStartOffset,
      textEndOffset: textStartOffset + text.length,
      timeStartMs: index === 0 ? 0 : index === 1 ? 1600 : 4200,
      timeEndMs: index === 1 ? null : index === 0 ? 1500 : 5600,
      alignmentStatus: index === 0 ? 'aligned' : 'needs_review',
    };
  });
  const revisionResponse = await page.request.post(
    '/api/v1/materials/' + imported.materialId + '/revisions',
    {
      data: {
        correctedText: transcript,
        transcriptKind: 'provided',
        status: 'needs_review',
        segments: sourceSegments,
      },
    },
  );
  expect(revisionResponse.ok()).toBeTruthy();
  const targetRevision = (await revisionResponse.json()).data as { id: string };
  const targetResponse = await page.request.get(
    '/api/v1/materials/' + imported.materialId + '?revisionId=' + targetRevision.id,
  );
  expect(targetResponse.ok()).toBeTruthy();
  const targetDetail = (await targetResponse.json()).data;
  const segments = targetDetail.segments as Array<{ id: string; text: string }>;
  expect(segments.map((segment) => segment.text)).toEqual(sentences);
  const exerciseId = exercise.exerciseVersionId ?? exercise.exerciseVersion.id;
  const rebaseResponse = await page.request.post('/api/v1/exercises/' + exerciseId + '/rebase', {
    data: {
      expectedVersion: exercise.exerciseVersion.version,
      materialRevisionId: targetRevision.id,
      title: '音频句子定位校对练习',
      mode: 'manual',
      segmentIds: segments.map((segment) => segment.id),
      blanks: blanks.map((blank, index) => ({ ...blank, segmentId: segments[index]!.id })),
      generationSettings: { source: 'manual_selection' },
      status: 'draft',
    },
  });
  expect(rebaseResponse.ok()).toBeTruthy();

  return {
    ...imported,
    revisionId: targetRevision.id,
    exerciseId,
    segmentIds: segments.map((segment) => segment.id),
    blanks,
  };
}

test('overview repairs each audio sentence explicitly and preserves the cloze plan', async ({
  page,
}) => {
  // Without server peaks the editor decodes the file; failing both forces the native fallback.
  await page.route('**/api/v1/media/*/waveform', (route) => route.fulfill({ status: 503 }));
  await page.addInitScript(() => {
    AudioContext.prototype.decodeAudioData = () =>
      Promise.reject(new DOMException('Synthetic decoder failure', 'EncodingError'));
  });
  const material = await createMisalignedMaterial(page);
  const audioUrlRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/media/')) audioUrlRequests.push(request.url());
  });
  const originalRevision = (
    await (
      await page.request.get(
        '/api/v1/materials/' + material.materialId + '?revisionId=' + material.revisionId,
      )
    ).json()
  ).data;
  const originalExercise = (
    await (await page.request.get('/api/v1/exercises/' + material.exerciseId)).json()
  ).data;
  const originalAnswers = originalExercise.blanks.map((blank: { answer: string }) => blank.answer);
  expect(originalAnswers).toEqual(['begin', 'seeds', 'return']);

  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&review=alignment&revision=${material.revisionId}&exercise=${material.exerciseId}&segment=${material.segmentIds[1]}`,
  );

  await expect(page).toHaveURL(/review=alignment/);
  await expect(page).toHaveURL(/step=transcript/);
  await expect(page).toHaveURL(new RegExp('segment=' + material.segmentIds[1]));
  await expect(page.getByRole('heading', { name: '文字稿转听力素材' })).toHaveCount(0);

  const workspace = reviewWorkspace(page);
  const sentenceTable = workspace.getByRole('region', { name: '文稿句子表', exact: true });
  const currentSentence = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  const secondSentence = sentenceTable.getByRole('option', {
    name: '选择第 2 句',
    exact: true,
  });
  await expect(workspace).toBeVisible();
  await expect(secondSentence).toHaveAttribute('aria-selected', 'true');
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(
    'They planted seeds.',
  );
  await expect(currentSentence).toContainText('时间范围无效或不完整');
  const start = workspace.getByLabel('本句开始时间', { exact: true });
  const end = workspace.getByLabel('本句结束时间', { exact: true });
  await expect(start).toHaveValue('0:01.600');
  await expect(end).toHaveValue('');

  await end.fill('1.0');
  await end.press('Tab');
  await expect(end).toHaveValue('0:01.000');
  await expect(currentSentence).toContainText('时间范围无效或不完整');
  await expect(
    workspace.getByRole('button', { name: '完成校对，进入挖空', exact: true }),
  ).toBeDisabled();
  await expect(secondSentence).toHaveAttribute('aria-selected', 'true');

  await end.fill('3.5');
  await end.press('Tab');
  await expect(end).toHaveValue('0:03.500');
  const timeline = page.locator('.audio-alignment-editor');
  const audition = timeline.getByRole('button', { name: '试听当前句', exact: true });
  await expect(audition).toBeEnabled();
  await audition.click();
  const alignmentAudio = page.locator('.audio-alignment-editor audio.segment-audio-native');
  await expect(page.getByRole('group', { name: '音频控制', exact: true })).toBeVisible();
  await expect
    .poll(() => alignmentAudio.evaluate((audio) => (audio as HTMLAudioElement).readyState))
    .toBeGreaterThan(0);
  await expect
    .poll(() => alignmentAudio.evaluate((audio) => !(audio as HTMLAudioElement).paused))
    .toBe(true);
  await expect(secondSentence).toHaveAttribute('aria-selected', 'true');
  await expect
    .poll(() => alignmentAudio.evaluate((audio) => (audio as HTMLAudioElement).currentTime))
    .toBeGreaterThan(0);
  expect(audioUrlRequests.length).toBeGreaterThan(0);

  await workspace.getByRole('button', { name: '确认并下一句', exact: true }).click();
  const thirdSentence = sentenceTable.getByRole('option', {
    name: '选择第 3 句',
    exact: true,
  });
  await expect(thirdSentence).toHaveAttribute('aria-selected', 'true');
  await expect(currentSentence).toContainText('时间范围待试听确认');
  await expect(start).toHaveValue('0:04.200');
  await expect(end).toHaveValue('0:05.600');

  await workspace.getByRole('button', { name: '确认并下一句', exact: true }).click();
  await expect(
    workspace.getByRole('button', { name: '完成校对，进入挖空', exact: true }),
  ).toBeEnabled();
  const repairedThirdId = new URL(page.url()).searchParams.get('segment');
  expect(repairedThirdId).toBeTruthy();
  expect(repairedThirdId).not.toBe(material.segmentIds[2]);
  const finalRevisionId = new URL(page.url()).searchParams.get('revision');
  await workspace.getByRole('button', { name: '完成校对，进入挖空', exact: true }).click();
  await expect(page).toHaveURL(/step=cloze/);
  await page
    .getByRole('navigation', { name: '材料制作步骤' })
    .getByRole('button', { name: /总览与微调/ })
    .click();
  await expect(page).toHaveURL(/step=overview/);
  await expect(page).not.toHaveURL(/review=alignment/);

  const currentUrl = new URL(page.url());
  const mappedExerciseId = currentUrl.searchParams.get('exercise');
  const mappedRevisionId = finalRevisionId;
  expect(mappedExerciseId).toBeTruthy();
  expect(mappedRevisionId).toBeTruthy();
  const mappedExercise = (
    await (await page.request.get('/api/v1/exercises/' + mappedExerciseId)).json()
  ).data;
  expect(mappedExercise.exerciseVersion.materialRevisionId).toBe(mappedRevisionId);
  expect(mappedExercise.blanks.map((blank: { answer: string }) => blank.answer)).toEqual(
    originalAnswers,
  );
  const mappedSegments = mappedExercise.segments as Array<{
    id: string;
    text: string;
    timeStartMs: number | null;
    timeEndMs: number | null;
    alignmentStatus: string;
  }>;
  expect(mappedSegments.map((segment) => segment.text)).toEqual(sentences);
  expect(mappedSegments.every((segment) => !material.segmentIds.includes(segment.id))).toBe(true);
  expect(mappedSegments[2]!.id).toBe(repairedThirdId);
  expect(mappedSegments[1]).toMatchObject({
    timeStartMs: 1600,
    timeEndMs: 3500,
    alignmentStatus: 'manual',
  });
  expect(mappedSegments[2]).toMatchObject({
    timeStartMs: 4200,
    timeEndMs: 5600,
    alignmentStatus: 'manual',
  });

  const originalRevisionAfter = (
    await (
      await page.request.get(
        '/api/v1/materials/' + material.materialId + '?revisionId=' + material.revisionId,
      )
    ).json()
  ).data;
  const originalExerciseAfter = (
    await (await page.request.get('/api/v1/exercises/' + material.exerciseId)).json()
  ).data;
  expect(originalRevisionAfter.revision.correctedText).toBe(
    originalRevision.revision.correctedText,
  );
  expect(originalRevisionAfter.segments.map((segment: { id: string }) => segment.id)).toEqual(
    material.segmentIds,
  );
  expect(originalExerciseAfter.blanks.map((blank: { answer: string }) => blank.answer)).toEqual(
    originalAnswers,
  );

  const publishResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/exercises/' + mappedExerciseId + '/publish') &&
      response.request().method() === 'POST',
  );
  await page
    .getByRole('region', { name: '生成学习材料' })
    .getByRole('button', { name: '生成学习材料', exact: true })
    .click();
  expect((await publishResponse).ok()).toBeTruthy();
  await expect(
    page.locator('.material-hero').getByRole('button', { name: '开始听写', exact: true }),
  ).toBeVisible();
});
