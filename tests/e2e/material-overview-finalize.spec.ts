import { expect, test, type Page } from '@playwright/test';

const transcript = 'The curious children carried small baskets through the garden.';
const timedSubtitle = `1\n00:00:00,000 --> 00:00:06,500\n${transcript}\n`;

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

async function importDraftMaterial(
  page: Page,
  options: { title: string; audio: boolean; timed: boolean },
) {
  const importedResponse = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: options.title,
      format: options.timed ? 'srt' : 'text',
      text: options.timed ? timedSubtitle : transcript,
      ...(options.audio
        ? { audio: { name: 'overview.wav', mimeType: 'audio/wav', buffer: wav() } }
        : {}),
    },
  });
  expect(importedResponse.ok()).toBeTruthy();
  const imported = (await importedResponse.json()).data as {
    materialId: string;
    revisionId: string;
  };
  const detailResponse = await page.request.get('/api/v1/materials/' + imported.materialId);
  expect(detailResponse.ok()).toBeTruthy();
  const detail = (await detailResponse.json()).data;
  const segment = detail.segments[0] as {
    id: string;
    text: string;
    timeStartMs: number | null;
    timeEndMs: number | null;
    alignmentStatus: string;
  };
  expect(segment.text).toBe(transcript);

  const confirmation = await page.request.post(
    '/api/v1/revisions/' + imported.revisionId + '/publish',
    { data: { expectedVersion: detail.revision.version } },
  );
  expect(confirmation.ok()).toBeTruthy();

  const blankStart = transcript.indexOf('curious');
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: imported.materialId,
      materialRevisionId: imported.revisionId,
      title: options.title + ' 挖空练习',
      mode: 'manual',
      segmentIds: [segment.id],
      blanks: [
        {
          segmentId: segment.id,
          startOffset: blankStart,
          endOffset: blankStart + 'curious'.length,
          acceptedAnswers: [],
          metadataSource: 'user',
        },
      ],
      generationSettings: { source: 'manual_selection' },
      status: 'draft',
    },
  });
  expect(exerciseResponse.ok()).toBeTruthy();
  const exercise = (await exerciseResponse.json()).data as {
    exerciseVersionId: string;
    exerciseVersion: { id: string; version: number; status: string };
  };
  expect(exercise.exerciseVersion.status).toBe('draft');

  return {
    ...imported,
    segment,
    exerciseVersionId: exercise.exerciseVersionId,
    exerciseVersion: exercise.exerciseVersion,
  };
}

test('overview dialogs keep the page concise and save sentence-level cloze edits', async ({
  page,
}) => {
  const material = await importDraftMaterial(page, {
    title: '总览弹窗挖空微调',
    audio: true,
    timed: true,
  });
  await page.goto(`/materials/${material.materialId}?step=overview`);

  const overview = page.getByRole('region', { name: '生成学习材料' });
  await expect(overview.getByRole('button', { name: '生成学习材料' })).toBeVisible();
  await expect(page.getByTestId('material-overview-sentence')).toHaveCount(0);
  const card = page.locator('.material-overview-exercise');
  await expect(card).toContainText('1 空');

  await page.getByRole('button', { name: '预览原文与时间', exact: true }).click();
  const transcriptDialog = page.getByRole('dialog', { name: '原文与时间预览' });
  await expect(transcriptDialog).toContainText(transcript);
  await expect(transcriptDialog).toContainText('0:00–0:06');
  await transcriptDialog.getByRole('button', { name: '关闭预览' }).click();
  await expect(transcriptDialog).toHaveCount(0);

  await card.getByRole('button', { name: '预览与微调' }).click();
  const dialog = page.getByRole('dialog', { name: '挖空预览与微调' });
  await expect(dialog).toContainText(transcript);
  const picker = dialog.getByRole('group', { name: '逐词选择挖空' });
  await picker.getByRole('button', { name: 'garden', exact: true }).click();
  await dialog.getByRole('button', { name: '所选词分别挖空（1）' }).click();

  const curiousBlank = dialog
    .locator('.exercise-review-dialog__blank')
    .filter({ hasText: 'curious' });
  await curiousBlank.getByRole('button', { name: '移除挖空' }).click();
  const gardenBlank = dialog
    .locator('.exercise-review-dialog__blank')
    .filter({ hasText: 'garden' });
  await gardenBlank.getByLabel('为 garden 添加可接受答案').fill('gardens');
  await gardenBlank.getByRole('button', { name: '添加 garden 的答案变体' }).click();
  await expect(gardenBlank).toContainText('gardens');

  await dialog.getByRole('button', { name: '保存微调' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('status')).toContainText('挖空微调已保存');
  await dialog.getByRole('button', { name: '关闭预览' }).click();
  await expect(dialog).toHaveCount(0);

  const saved = (
    await (await page.request.get('/api/v1/exercises/' + material.exerciseVersionId)).json()
  ).data;
  expect(saved.exerciseVersion.status).toBe('draft');
  expect(saved.blanks).toHaveLength(1);
  expect(saved.blanks[0]).toMatchObject({ answer: 'garden', acceptedAnswers: ['gardens'] });
  await expect(page.locator('.material-overview-exercise')).toContainText('1 空');
  await expect(page.getByTestId('material-overview-sentence')).toHaveCount(0);
});

test('overview publishes one ready study material, starts dictation, and forks edits into a draft', async ({
  page,
}) => {
  const material = await importDraftMaterial(page, {
    title: '总览生成听写材料',
    audio: true,
    timed: true,
  });
  await page.goto(`/materials/${material.materialId}?step=overview`);
  const overview = page.getByRole('region', { name: '生成学习材料' });

  let publishCalls = 0;
  await page.route(`**/api/v1/exercises/${material.exerciseVersionId}/publish`, async (route) => {
    publishCalls += 1;
    await route.continue();
  });
  const publishResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/exercises/${material.exerciseVersionId}/publish`) &&
      response.request().method() === 'POST',
  );
  await overview.getByRole('button', { name: '生成学习材料', exact: true }).click();
  expect((await publishResponse).ok()).toBeTruthy();

  await expect(overview.getByRole('heading', { name: '学习材料已就绪' })).toBeVisible();
  const readyDetail = (
    await (await page.request.get('/api/v1/materials/' + material.materialId)).json()
  ).data;
  expect(readyDetail.revision.status).toBe('ready');
  const readyExercise = (
    await (await page.request.get('/api/v1/exercises/' + material.exerciseVersionId)).json()
  ).data;
  expect(readyExercise.exerciseVersion.status).toBe('ready');
  const materialHero = page.locator('.material-hero');
  await expect(materialHero.getByText('已发布可练', { exact: true })).toBeVisible();
  await expect(materialHero.getByRole('button', { name: '开始听写', exact: true })).toBeVisible();
  await expect(overview.getByRole('button', { name: '生成学习材料', exact: true })).toHaveCount(0);
  await page.reload();
  expect(publishCalls).toBe(1);

  const card = page.locator('.material-overview-exercise');
  await card.getByRole('button', { name: '预览与微调' }).click();
  const dialog = page.getByRole('dialog', { name: '挖空预览与微调' });
  const picker = dialog.getByRole('group', { name: '逐词选择挖空' });
  await picker.getByRole('button', { name: 'children', exact: true }).click();
  await dialog.getByRole('button', { name: '所选词分别挖空（1）' }).click();
  await dialog.getByRole('button', { name: '保存微调' }).click();
  await expect(dialog.getByRole('status')).toContainText('挖空微调已保存');

  const unchangedReady = (
    await (await page.request.get('/api/v1/exercises/' + material.exerciseVersionId)).json()
  ).data;
  expect(unchangedReady.exerciseVersion.status).toBe('ready');
  expect(unchangedReady.blanks).toHaveLength(1);
  await expect.poll(() => new URL(page.url()).searchParams.get('exercise')).not.toBeNull();
  const newExerciseId = new URL(page.url()).searchParams.get('exercise')!;
  expect(newExerciseId).not.toBe(material.exerciseVersionId);
  const newDraft = (await (await page.request.get('/api/v1/exercises/' + newExerciseId)).json())
    .data;
  expect(newDraft.exerciseVersion.status).toBe('draft');
  expect(newDraft.blanks).toHaveLength(2);

  await dialog.getByRole('button', { name: '关闭预览' }).click();
  await page.getByRole('button', { name: /查看其他方案/ }).click();
  const readyCard = page.locator('.material-overview-exercise').filter({
    has: page.locator('.status-tag--ready'),
  });
  await expect(readyCard).toHaveCount(1);
  await readyCard.getByRole('button', { name: '选择此方案' }).click();
  await expect(materialHero.getByRole('button', { name: '开始听写', exact: true })).toBeVisible();
  const startResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/sessions') && response.request().method() === 'POST',
  );
  await materialHero.getByRole('button', { name: '开始听写', exact: true }).click();
  expect((await startResponse).ok()).toBeTruthy();
  await expect(page).toHaveURL(/\/sessions\//);
});

test('incomplete audio prerequisites block creating a cloze draft and link to transcript repair', async ({
  page,
}) => {
  for (const scenario of [
    { audio: false, timed: true },
    { audio: true, timed: false },
  ]) {
    const response = await page.request.post('/api/v1/materials/import', {
      multipart: {
        title: '挖空前检查音频与时间',
        format: scenario.timed ? 'srt' : 'text',
        text: scenario.timed ? timedSubtitle : transcript,
        ...(scenario.audio
          ? { audio: { name: 'incomplete.wav', mimeType: 'audio/wav', buffer: wav() } }
          : {}),
      },
    });
    expect(response.ok()).toBeTruthy();
    const imported = (await response.json()).data;
    const detail = (
      await (await page.request.get('/api/v1/materials/' + imported.materialId)).json()
    ).data;
    const segment = detail.segments[0];
    const startOffset = transcript.indexOf('curious');
    const draft = await page.request.post('/api/v1/exercises', {
      data: {
        materialId: imported.materialId,
        materialRevisionId: imported.revisionId,
        title: '不可提前创建的草稿',
        segmentIds: [segment.id],
        blanks: [{ segmentId: segment.id, startOffset, endOffset: startOffset + 7 }],
      },
    });
    expect(draft.status()).toBe(400);
    await page.goto(`/materials/${imported.materialId}/edit?step=cloze`);
    const check = page.getByRole('region', { name: '文稿校对工作区', exact: true });
    await expect(check).toBeVisible();
    await expect(check).toContainText(scenario.audio ? '有问题' : '音频');
    await expect(
      check.getByRole('button', { name: '完成校对，进入挖空', exact: true }),
    ).toBeDisabled();
    await expect(page.getByRole('button', { name: '生成挖空预览', exact: true })).toBeHidden();
    await expect(page).toHaveURL(/step=transcript/);
    const after = (
      await (await page.request.get('/api/v1/materials/' + imported.materialId)).json()
    ).data;
    expect(after.exercises).toHaveLength(0);
  }
});
