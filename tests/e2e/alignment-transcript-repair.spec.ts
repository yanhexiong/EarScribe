import { expect, test, type Locator, type Page } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { openSentenceCandidates } from './review-actions';
import { routeFeatureReadiness } from './model-settings-fixtures';

const firstSplit = 'The travelers prepared to';
const secondSplit = 'leave before dawn.';
const thirdSentence = 'The guide checked the map.';
const transcript = [firstSplit, secondSplit, thirdSentence].join(' ');
const mergedSentence = firstSplit + ' ' + secondSplit;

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

async function createSplitMaterial(page: Page, title: string, blankCount = 3) {
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title,
      format: 'text',
      text: transcript,
      audio: { name: 'transcript-repair.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(importedResponse.ok()).toBeTruthy();
  const imported = (await importedResponse.json()).data as {
    materialId: string;
    revisionId: string;
  };

  const sourceTexts = [firstSplit, secondSplit, thirdSentence];
  const confirmedRevisionResponse = await page.request.post(
    '/api/v1/materials/' + imported.materialId + '/revisions',
    {
      data: {
        correctedText: transcript,
        transcriptKind: 'provided',
        status: 'needs_review',
        segments: sourceTexts.map((text, index) => {
          const textStartOffset = transcript.indexOf(text);
          return {
            text,
            textStartOffset,
            textEndOffset: textStartOffset + text.length,
            timeStartMs: [0, 2300, 4400][index],
            timeEndMs: [2300, 4300, 7000][index],
            alignmentStatus: 'manual',
          };
        }),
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
  const readyRevision = (await publishResponse.json()).data.revision as {
    id: string;
    version: number;
  };

  const detailResponse = await page.request.get(
    '/api/v1/materials/' + imported.materialId + '?revisionId=' + readyRevision.id,
  );
  expect(detailResponse.ok()).toBeTruthy();
  const detail = (await detailResponse.json()).data;
  const segments = detail.segments as Array<{ id: string; text: string }>;
  expect(segments.map((segment) => segment.text)).toEqual(sourceTexts);

  const answers = [
    { word: 'travelers', acceptedAnswers: ['travellers'] },
    { word: 'dawn', acceptedAnswers: ['daybreak'] },
    { word: 'map', acceptedAnswers: ['chart'] },
  ];
  const blanks = segments.map((segment, index) => {
    const answer = answers[index]!;
    const startOffset = segment.text.indexOf(answer.word);
    return {
      segmentId: segment.id,
      startOffset,
      endOffset: startOffset + answer.word.length,
      answer: answer.word,
      acceptedAnswers: answer.acceptedAnswers,
      metadataSource: 'user',
    };
  });
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: imported.materialId,
      materialRevisionId: readyRevision.id,
      title: title + ' · 听写练习',
      mode: 'manual',
      segmentIds: segments.map((segment) => segment.id),
      blanks: blanks.slice(0, blankCount),
      generationSettings: { source: 'manual_selection' },
      status: 'draft',
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exercise = (await exerciseResponse.json()).data as {
    exerciseVersionId: string;
    exerciseVersion: { id: string; version: number };
  };
  const exerciseId = exercise.exerciseVersionId ?? exercise.exerciseVersion.id;

  const revisionResponse = await page.request.post(
    '/api/v1/materials/' + imported.materialId + '/revisions',
    {
      data: {
        correctedText: transcript,
        transcriptKind: 'provided',
        status: 'needs_review',
        segments: sourceTexts.map((text, index) => {
          const textStartOffset = transcript.indexOf(text);
          return {
            text,
            textStartOffset,
            textEndOffset: textStartOffset + text.length,
            timeStartMs: [0, 2300, 4400][index],
            timeEndMs: [2300, 4300, 7000][index],
            alignmentStatus: index < 2 ? 'needs_review' : 'manual',
          };
        }),
      },
    },
  );
  expect(revisionResponse.ok()).toBeTruthy();
  const targetRevision = (await revisionResponse.json()).data as { id: string };
  const targetDetailResponse = await page.request.get(
    '/api/v1/materials/' + imported.materialId + '?revisionId=' + targetRevision.id,
  );
  expect(targetDetailResponse.ok()).toBeTruthy();
  const targetDetail = (await targetDetailResponse.json()).data;
  const targetSegments = targetDetail.segments as Array<{ id: string; text: string }>;
  const rebaseResponse = await page.request.post('/api/v1/exercises/' + exerciseId + '/rebase', {
    data: {
      expectedVersion: exercise.exerciseVersion.version,
      materialRevisionId: targetRevision.id,
      title: title + ' · 听写练习',
      mode: 'manual',
      segmentIds: targetSegments.map((segment) => segment.id),
      blanks: blanks
        .slice(0, blankCount)
        .map((blank, index) => ({ ...blank, segmentId: targetSegments[index]!.id })),
      generationSettings: { source: 'manual_selection' },
      status: 'draft',
    },
  });
  expect(rebaseResponse.ok()).toBeTruthy();

  return {
    materialId: imported.materialId,
    revisionId: targetRevision.id,
    exerciseId,
    segmentIds: targetSegments.map((segment) => segment.id),
    answers: answers.map((answer) => answer.word),
    acceptedAnswers: answers.map((answer) => answer.acceptedAnswers),
  };
}

async function openAlignmentReview(
  page: Page,
  material: { materialId: string; revisionId: string; exerciseId: string },
  segmentId: string,
) {
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&segment=${segmentId}&revision=${material.revisionId}&exercise=${material.exerciseId}`,
  );
  await expect(page).toHaveURL(/step=transcript/);
  const review = page.getByRole('region', { name: '文稿校对工作区', exact: true });
  await expect(review).toBeVisible();
  await expect(review.getByLabel('本句原文', { exact: true })).toHaveValue(firstSplit);
  return review;
}

async function mergeCurrentWithNext(review: Locator) {
  const source = review.getByLabel('本句原文');
  await expect(source).toHaveValue(firstSplit);
  await review
    .getByRole('region', { name: '当前句编辑', exact: true })
    .getByRole('button', { name: '合并下一句', exact: true })
    .click();
  await expect(source).toHaveValue(mergedSentence);
  return source;
}

test('merging a mis-split sentence creates a revision and remaps blanks without changing original transcript', async ({
  page,
}) => {
  const material = await createSplitMaterial(page, '错误切分句子合并校对');
  const materialUrl = '/api/v1/materials/' + material.materialId;
  const originalRevision = (
    await (await page.request.get(materialUrl + '?revisionId=' + material.revisionId)).json()
  ).data;
  const originalExercise = (
    await (await page.request.get('/api/v1/exercises/' + material.exerciseId)).json()
  ).data;
  expect(originalRevision.revision.status).toBe('needs_review');
  expect(originalExercise.exerciseVersion.status).toBe('draft');

  const review = await openAlignmentReview(page, material, material.segmentIds[0]!);
  await mergeCurrentWithNext(review);
  await review.getByRole('button', { name: '保存原文草稿', exact: true }).click();

  await expect(page).not.toHaveURL(new RegExp('revision=' + material.revisionId));
  const url = new URL(page.url());
  const newRevisionId = url.searchParams.get('revision');
  const newExerciseId = url.searchParams.get('exercise');
  expect(newRevisionId).toBeTruthy();
  expect(newRevisionId).not.toBe(material.revisionId);
  expect(newExerciseId).toBeTruthy();

  const savedRevision = (
    await (
      await page.request.get(materialUrl + '?revisionId=' + encodeURIComponent(newRevisionId!))
    ).json()
  ).data;
  expect(savedRevision.revision.id).toBe(newRevisionId);
  expect(savedRevision.revision.status).not.toBe('ready');
  expect(savedRevision.segments.map((segment: { text: string }) => segment.text)).toEqual([
    mergedSentence,
    thirdSentence,
  ]);

  const savedExercise = (
    await (await page.request.get('/api/v1/exercises/' + newExerciseId)).json()
  ).data;
  expect(savedExercise.exerciseVersion.materialRevisionId).toBe(newRevisionId);
  expect(savedExercise.exerciseVersion.status).toBe('draft');
  expect(savedExercise.blanks).toHaveLength(3);
  const mergedId = savedRevision.segments[0].id;
  const remainingId = savedRevision.segments[1].id;
  const mappedSegments = new Map(
    savedExercise.segments.map((segment: { id: string; text: string }) => [
      segment.id,
      segment.text,
    ]),
  );
  expect(mappedSegments.get(mergedId)).toBe(mergedSentence);
  expect(mappedSegments.get(remainingId)).toBe(thirdSentence);
  const blanks = savedExercise.blanks as Array<{
    segmentId: string;
    startOffset: number;
    endOffset: number;
    answer: string;
    acceptedAnswers: string[];
  }>;
  expect(blanks.map((blank) => blank.answer).sort()).toEqual([...material.answers].sort());
  expect(blanks.find((blank) => blank.answer === 'travelers')).toMatchObject({
    segmentId: mergedId,
    startOffset: mergedSentence.indexOf('travelers'),
    endOffset: mergedSentence.indexOf('travelers') + 'travelers'.length,
    acceptedAnswers: ['travellers'],
  });
  expect(blanks.find((blank) => blank.answer === 'dawn')).toMatchObject({
    segmentId: mergedId,
    startOffset: mergedSentence.indexOf('dawn'),
    endOffset: mergedSentence.indexOf('dawn') + 'dawn'.length,
    acceptedAnswers: ['daybreak'],
  });
  expect(blanks.find((blank) => blank.answer === 'map')).toMatchObject({
    segmentId: remainingId,
    startOffset: thirdSentence.indexOf('map'),
    endOffset: thirdSentence.indexOf('map') + 'map'.length,
    acceptedAnswers: ['chart'],
  });

  const originalRevisionAfter = (
    await (await page.request.get(materialUrl + '?revisionId=' + material.revisionId)).json()
  ).data;
  const originalExerciseAfter = (
    await (await page.request.get('/api/v1/exercises/' + material.exerciseId)).json()
  ).data;
  expect(originalRevisionAfter.revision.status).toBe('needs_review');
  expect(originalRevisionAfter.revision.correctedText).toBe(
    originalRevision.revision.correctedText,
  );
  expect(originalRevisionAfter.segments.map((segment: { id: string }) => segment.id)).toEqual(
    material.segmentIds,
  );
  expect(originalExerciseAfter.exerciseVersion.status).toBe('draft');
  expect(originalExerciseAfter.blanks.map((blank: { answer: string }) => blank.answer)).toEqual(
    material.answers,
  );
});

test('configured ASR previews the selected range, applies only on request, and preserves draft on provider failure', async ({
  page,
}) => {
  const material = await createSplitMaterial(page, '语音模型辅助校对切分');
  await routeFeatureReadiness(page, { speech: 'fixture-whisper-large' });

  const requestBodies: Array<Record<string, unknown>> = [];
  let failNextPreview = true;
  const recognizedText = 'The travelers planned to leave before dawn.';
  await page.route(
    '**/api/v1/materials/' + material.materialId + '/transcription-preview',
    async (route) => {
      requestBodies.push(route.request().postDataJSON() as Record<string, unknown>);
      if (failNextPreview) {
        failNextPreview = false;
        await route.fulfill({
          status: 503,
          json: { error: { message: '模拟语音模型暂时不可用' } },
        });
        return;
      }
      await route.fulfill({ json: { data: { jobId: 'alignment-asr-preview-1' } } });
    },
  );
  const at = new Date().toISOString();
  const completedTask: TaskRecord = {
    id: 'alignment-asr-preview-1',
    type: 'transcribe_excerpt',
    status: 'succeeded',
    stage: '识别完成',
    input: {
      materialId: material.materialId,
      materialRevisionId: material.revisionId,
      segmentIds: material.segmentIds.slice(0, 2),
      startMs: 0,
      endMs: 4300,
    },
    output: { text: recognizedText },
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  await page.route(taskReadRoute('alignment-asr-preview-1'), (route) => {
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    return route.fulfill({
      json: { data: isSummary ? taskSummary(completedTask) : completedTask },
    });
  });

  const review = await openAlignmentReview(page, material, material.segmentIds[0]!);
  const source = await mergeCurrentWithNext(review);
  await source.fill('The travelers hoped to leave before dawn.');
  const dialog = await openSentenceCandidates(page);
  const recognition = dialog.getByRole('region', { name: '语音模型识别', exact: true });
  await expect(recognition).toContainText('fixture-whisper-large');
  await expect(
    recognition.getByRole('button', { name: '用语音模型识别此范围', exact: true }),
  ).toBeEnabled();
  await expect(recognition).toContainText('识别范围：0:00.000 → 0:04.300');

  let revisionWrites = 0;
  page.on('request', (request) => {
    if (
      request.url().includes('/api/v1/materials/' + material.materialId + '/revisions') &&
      request.method() === 'POST'
    )
      revisionWrites += 1;
  });
  await recognition.getByRole('button', { name: '用语音模型识别此范围' }).click();
  await expect(recognition.getByRole('alert')).toContainText('模拟语音模型暂时不可用');
  await expect(source).toHaveValue('The travelers hoped to leave before dawn.');
  expect(revisionWrites).toBe(0);

  const requestFinished = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + material.materialId + '/transcription-preview') &&
      response.request().method() === 'POST',
  );
  await recognition.getByRole('button', { name: '用语音模型识别此范围', exact: true }).click();
  expect((await requestFinished).ok()).toBeTruthy();
  const recognitionResult = recognition.getByLabel('识别结果');
  await expect(recognitionResult).toHaveValue(recognizedText);
  await expect(source).toHaveValue('The travelers hoped to leave before dawn.');
  expect(requestBodies).toHaveLength(2);
  expect(requestBodies[1]).toEqual({
    materialRevisionId: material.revisionId,
    segmentIds: material.segmentIds.slice(0, 2),
    startMs: 0,
    endMs: 4300,
  });
  expect(revisionWrites).toBe(0);

  await recognition.getByRole('button', { name: '采用识别文字', exact: true }).click();
  await expect(source).toHaveValue(recognizedText);
  await expect(dialog).toBeHidden();
  expect(revisionWrites).toBe(0);

  await review.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp('revision=' + material.revisionId));
  const revisionId = new URL(page.url()).searchParams.get('revision');
  expect(revisionId).toBeTruthy();
  const saved = (
    await (
      await page.request.get(
        '/api/v1/materials/' +
          material.materialId +
          '?revisionId=' +
          encodeURIComponent(revisionId!),
      )
    ).json()
  ).data;
  expect(saved.segments.map((segment: { text: string }) => segment.text)).toEqual([
    recognizedText,
    thirdSentence,
  ]);
});

test('rewritten answers save without rebasing the old exercise, then start a new manual draft', async ({
  page,
}) => {
  const material = await createSplitMaterial(page, '识别纠错后重新选词', 2);
  const review = await openAlignmentReview(page, material, material.segmentIds[0]!);
  const source = await mergeCurrentWithNext(review);
  await source.fill('We sailed home.');
  await review.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp('revision=' + material.revisionId));
  const revisionId = new URL(page.url()).searchParams.get('revision');
  expect(revisionId).toBeTruthy();
  await expect(
    page.getByText('原文草稿已保存。定位完整后可发布并制作听写练习。', { exact: true }),
  ).toBeVisible();

  const corrected = (
    await (
      await page.request.get(
        '/api/v1/materials/' +
          material.materialId +
          '?revisionId=' +
          encodeURIComponent(revisionId!),
      )
    ).json()
  ).data;
  expect(corrected.segments.map((segment: { text: string }) => segment.text)).toEqual([
    'We sailed home.',
    thirdSentence,
  ]);
  const oldExercise = (
    await (await page.request.get('/api/v1/exercises/' + material.exerciseId)).json()
  ).data;
  expect(oldExercise.exerciseVersion.materialRevisionId).toBe(material.revisionId);
  expect(oldExercise.blanks.map((blank: { answer: string }) => blank.answer)).toEqual([
    'travelers',
    'dawn',
  ]);

  await review.getByRole('button', { name: '完成校对，进入挖空', exact: true }).click();
  await expect(page).toHaveURL(/step=cloze/);
  const picker = page.getByRole('group', { name: '逐词选择挖空' });
  await expect(picker).toContainText('We sailed home.');
  await picker.getByRole('button', { name: 'sailed', exact: true }).click();
  await page.getByRole('button', { name: /所选词分别挖空/ }).click();
  await page.getByRole('button', { name: '保存为练习草稿', exact: true }).click();
  await expect(page.locator('.notice').filter({ hasText: '挖空方案已保存' })).toBeVisible();
  const exerciseId = new URL(page.url()).searchParams.get('exercise');
  expect(exerciseId).toBeTruthy();
  expect(exerciseId).not.toBe(material.exerciseId);
  const saved = (await (await page.request.get('/api/v1/exercises/' + exerciseId)).json()).data;
  expect(saved.exerciseVersion.materialRevisionId).toBe(revisionId);
  expect(saved.exerciseVersion.status).toBe('draft');
  expect(saved.segments[0].text).toBe('We sailed home.');
  expect(saved.blanks.map((blank: { answer: string }) => blank.answer)).toEqual(['sailed']);
  const original = (
    await (
      await page.request.get(
        '/api/v1/materials/' + material.materialId + '?revisionId=' + material.revisionId,
      )
    ).json()
  ).data;
  expect(original.segments.map((segment: { text: string }) => segment.text)).toEqual([
    firstSplit,
    secondSplit,
    thirdSentence,
  ]);
});
