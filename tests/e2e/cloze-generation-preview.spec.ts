import { importReadyMaterial } from '../fixtures/ready-material';
import { expect, test } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { routeFeatureReadiness } from './model-settings-fixtures';

const transcript =
  'The curious children were looking forward to the picnic. They packed fresh sandwiches and carried their baskets through the garden.';

async function importTextMaterial(page: import('@playwright/test').Page, title: string) {
  return importReadyMaterial(page, title, transcript);
}

async function expectGeneratedPreview(
  page: import('@playwright/test').Page,
  materialId: string,
  taskId: string,
) {
  await expect(page).toHaveURL(
    new RegExp('/materials/' + materialId + '/edit\\?.*step=cloze.*clozeView=preview'),
  );
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/jobs/' + taskId);
      return ['needs_review', 'succeeded'].includes((await response.json()).data.status);
    })
    .toBe(true);
  const task = (await (await page.request.get('/api/v1/jobs/' + taskId)).json()).data as {
    output?: { exerciseVersionId?: string };
  };
  const exerciseId = task.output?.exerciseVersionId;
  expect(exerciseId).toBeTruthy();
  await expect(page).toHaveURL(new RegExp('exercise=' + exerciseId));
  await expect(page).toHaveURL(/clozeTab=automatic/);

  const exercise = (await (await page.request.get('/api/v1/exercises/' + exerciseId)).json()).data;
  expect(exercise.blanks.length).toBeGreaterThan(0);
  for (const blank of exercise.blanks) {
    const segment = exercise.segments.find((entry: { id: string }) => entry.id === blank.segmentId);
    expect(segment).toBeTruthy();
    expect(segment.text.slice(blank.startOffset, blank.endOffset)).toBe(blank.answer);
  }

  await expect(page).toHaveURL(/clozeView=preview/);
  const preview = page.getByRole('region', { name: '挖空预览' });
  await expect(preview).toBeVisible();
  const previewHeading = preview.getByRole('heading', { name: /挖空预览/ });
  const firstPreviewSentence = preview.getByTestId('cloze-preview-sentence').first();
  await expect(previewHeading).toBeVisible();
  await expect(firstPreviewSentence).toBeVisible();
  await expect
    .poll(() =>
      preview.evaluate((element) => {
        const heading = element.querySelector('h2, h3');
        const sentence = element.querySelector('[data-testid="cloze-preview-sentence"]');
        return Boolean(
          heading &&
          sentence &&
          heading.getBoundingClientRect().top >= 0 &&
          sentence.getBoundingClientRect().bottom <= window.innerHeight,
        );
      }),
    )
    .toBe(true);
  await expect(page.locator('.material-authoring-controls')).toBeHidden();
  await expect(preview.locator('.blank-word-slots--preview')).toHaveCount(exercise.blanks.length);
  await expect(preview.getByTestId('cloze-blank-count')).toHaveText(exercise.blanks.length + ' 空');
  const hiddenWordCount = exercise.blanks.reduce(
    (total: number, blank: { answer: string }) =>
      total + blank.answer.trim().split(/\s+/u).filter(Boolean).length,
    0,
  );
  await expect(preview.locator('.cloze-generation-preview__heading')).toContainText(
    `已挖空 ${exercise.blanks.length} 处 · 隐藏 ${hiddenWordCount} 个词`,
  );
  await expect(page.getByRole('button', { name: '查看总览', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '手动调整挖空', exact: true })).toBeVisible();
  await expect(preview.getByRole('button', { name: '重新生成', exact: true })).toBeVisible();
  await expect(preview.getByRole('button', { name: '改用 AI 挖空', exact: true })).toBeVisible();
  await expect(preview.getByRole('button', { name: '放弃此方案', exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/generationTask=/);
  return { exerciseId, exercise };
}

function failedGenerationTask(materialId: string, revisionId: string): TaskRecord {
  const at = new Date().toISOString();
  return {
    id: 'preview-generation-failure',
    type: 'generate',
    status: 'running',
    stage: '正在生成本地挖空',
    input: {
      materialId,
      materialRevisionId: revisionId,
      mode: 'comprehensive',
      ratio: 0.2,
      useAI: false,
      transcribe: false,
    },
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
}

test('automatic generation stays in cloze preview, saves the loaded exercise, and opens overview explicitly', async ({
  page,
}) => {
  const material = await importTextMaterial(page, '自动挖空预览工作区');
  await routeFeatureReadiness(page, { cloze: true });
  let generationPosts = 0;
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().endsWith('/materials/' + material.materialId + '/generate')
    )
      generationPosts += 1;
  });
  await page.goto(
    `/materials/${material.materialId}/edit?step=cloze&revision=${material.revisionId}&clozeTab=automatic`,
  );
  const automaticPanel = page.locator('#cloze-panel-automatic');
  await expect(page.getByRole('tablist', { name: '挖空方式' })).toBeVisible();
  await expect(page.locator('.cloze-method-workspace__heading .subtle-count')).toHaveText(
    '尚未挖空',
  );
  await expect(page.getByRole('tab', { name: '自动 / AI 挖空' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(
    automaticPanel.getByRole('button', { name: '常规规则', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');

  const generationRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith('/materials/' + material.materialId + '/generate') &&
      request.method() === 'POST',
  );
  const generationResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + material.materialId + '/generate') &&
      response.request().method() === 'POST',
  );
  await automaticPanel.getByRole('button', { name: '生成挖空预览', exact: true }).click();
  const response = await generationResponse;
  expect(response.ok()).toBeTruthy();
  const taskId = ((await response.json()).data as { jobId: string }).jobId;
  expect((await generationRequest).postDataJSON()).toMatchObject({
    useAI: false,
    transcribe: false,
  });
  await expect(page).toHaveURL(/step=cloze/);
  const generated = await expectGeneratedPreview(page, material.materialId, taskId);

  const firstBlank = generated.exercise.blanks[0];
  const firstSegment = generated.exercise.segments.find(
    (segment: { id: string }) => segment.id === firstBlank.segmentId,
  );
  expect(firstSegment).toBeTruthy();
  await page
    .getByRole('region', { name: '挖空预览' })
    .getByRole('button', {
      name: '调整原文第 ' + (firstSegment.ordinal + 1) + ' 句的挖空',
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/clozeView=edit/);
  await expect(page).toHaveURL(/clozeTab=manual/);
  await expect(page).toHaveURL(new RegExp('segment=' + firstSegment.id));
  await expect(page.getByRole('tab', { name: '手动挖空' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const activeSegmentBlanks = generated.exercise.blanks.filter(
    (blank: { segmentId: string }) => blank.segmentId === firstSegment.id,
  );
  await expect(page.getByRole('group', { name: '逐词选择挖空' })).toContainText(firstSegment.text);
  await expect(page.locator('.blank-edit-main strong')).toHaveText(
    activeSegmentBlanks.map((blank: { answer: string }) => blank.answer),
  );

  const firstEditableBlank = page.locator('.blank-edit-row').first();
  const answer = await firstEditableBlank.locator('strong').innerText();
  await firstEditableBlank.getByLabel('可接受答案变体').fill('saved variant');
  await firstEditableBlank.getByRole('button', { name: '添加变体' }).click();
  await expect(firstEditableBlank.locator('.variant-list')).toContainText('saved variant');
  const saveResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' &&
      response.url().endsWith('/exercises/' + generated.exerciseId),
  );
  await page.getByRole('button', { name: '更新练习草稿', exact: true }).click();
  expect((await saveResponse).ok()).toBeTruthy();
  await expect(
    page.getByText('挖空方案已保存。预览确认后，前往第三阶段生成学习材料。', { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/clozeView=preview/);
  await expect(page.getByRole('region', { name: '挖空预览' })).toBeVisible();
  const saved = (await (await page.request.get('/api/v1/exercises/' + generated.exerciseId)).json())
    .data;
  expect(
    saved.blanks.find((blank: { answer: string }) => blank.answer === answer).acceptedAnswers,
  ).toContain('saved variant');

  await page.reload();
  await expect(page).toHaveURL(/step=cloze/);
  await expect(page).toHaveURL(new RegExp('exercise=' + generated.exerciseId));
  await expect(page).toHaveURL(/clozeView=preview/);
  await expect(page.getByRole('region', { name: '挖空预览' })).toBeVisible();

  await page.getByRole('button', { name: '重新生成', exact: true }).click();
  await expect(page).toHaveURL(/clozeView=edit/);
  await expect(page).toHaveURL(/clozeTab=automatic/);
  await expect(
    automaticPanel.getByRole('button', { name: 'AI 辅助', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  expect(generationPosts).toBe(1);
  await page.getByRole('button', { name: '返回挖空预览', exact: true }).click();
  await expect(page).toHaveURL(/clozeView=preview/);
  await expect(page).toHaveURL(new RegExp('exercise=' + generated.exerciseId));

  await page.getByRole('button', { name: '改用 AI 挖空', exact: true }).click();
  await expect(page).toHaveURL(/clozeView=edit/);
  await expect(page).toHaveURL(/clozeTab=automatic/);
  await expect(
    automaticPanel.getByRole('button', { name: 'AI 辅助', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(generationPosts).toBe(1);
  await page.getByRole('button', { name: '返回挖空预览', exact: true }).click();
  await expect(page).toHaveURL(/clozeView=preview/);
  await expect(page).toHaveURL(new RegExp('exercise=' + generated.exerciseId));
  await expect(page.getByRole('region', { name: '挖空预览' })).toBeVisible();

  await page.getByRole('button', { name: '查看总览', exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp('/materials/' + material.materialId + '\\?step=overview'),
  );
  const overviewCard = page.locator('.material-overview-exercise');
  await expect(overviewCard).toContainText(/\d+ 句 · \d+ 空/);
  await expect(page.getByTestId('material-overview-sentence')).toHaveCount(0);
  await overviewCard.getByRole('button', { name: '预览与微调', exact: true }).click();
  const reviewDialog = page.getByRole('dialog', { name: '挖空预览与微调' });
  await expect(reviewDialog).toBeVisible();
  await expect(reviewDialog.getByRole('group', { name: '逐词选择挖空' })).toBeVisible();
  await reviewDialog.getByRole('button', { name: '关闭预览', exact: true }).click();
});

test('a failed automatic generation stays in cloze and preserves the existing manual draft', async ({
  page,
}) => {
  const material = await importTextMaterial(page, '自动挖空失败保留草稿');
  const materialDetail = (
    await (await page.request.get('/api/v1/materials/' + material.materialId)).json()
  ).data;
  const segment = materialDetail.segments[0];
  const existingAnswer = 'children';
  const startOffset = segment.text.indexOf(existingAnswer);
  const exerciseResponse = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: material.materialId,
      materialRevisionId: material.revisionId,
      title: '原有手动练习草稿',
      mode: 'comprehensive',
      segmentIds: [segment.id],
      blanks: [
        {
          segmentId: segment.id,
          startOffset,
          endOffset: startOffset + existingAnswer.length,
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
  const exerciseId = ((await exerciseResponse.json()).data as { exerciseVersionId: string })
    .exerciseVersionId;
  const task = failedGenerationTask(material.materialId, material.revisionId);
  let submitted = false;

  const taskRead = taskReadRoute(task.id);
  await page.route(
    (url) => url.pathname === '/api/v1/jobs' || taskRead(url),
    async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/v1/jobs')
        return route.fulfill({ json: { data: submitted ? [taskSummary(task)] : [] } });
      const isSummary = url.searchParams.get('view') === 'summary';
      return route.fulfill({ json: { data: isSummary ? taskSummary(task) : task } });
    },
  );
  await page.route('**/api/v1/materials/' + material.materialId + '/generate', async (route) => {
    submitted = true;
    await route.fulfill({ json: { data: { jobId: task.id } } });
  });

  await page.goto(
    `/materials/${material.materialId}/edit?step=cloze&revision=${material.revisionId}&exercise=${exerciseId}&segment=${segment.id}&clozeTab=automatic&clozeView=edit`,
  );
  const tablist = page.getByRole('tablist', { name: '挖空方式' });
  const automaticTab = tablist.getByRole('tab', { name: '自动 / AI 挖空' });
  const manualTab = tablist.getByRole('tab', { name: '手动挖空' });
  await expect(automaticTab).toHaveAttribute('aria-selected', 'true');
  await manualTab.click();
  await page.getByLabel('可接受答案变体').fill('kids');
  await page.getByRole('button', { name: '添加变体' }).click();
  await automaticTab.click();
  const automaticPanel = page.locator('#cloze-panel-automatic');
  const generateButton = automaticPanel.getByRole('button', { name: '生成挖空预览', exact: true });
  await expect(generateButton).toBeEnabled();
  await generateButton.click();
  await expect(page).toHaveURL(/step=cloze/);
  await expect(page.getByRole('button', { name: '正在生成预览…', exact: true })).toBeVisible();
  await expect(page.getByTestId('cloze-blank-count')).toHaveText('生成中…');

  task.status = 'failed';
  task.stage = '生成挖空预览';
  task.error = '模拟本地挖空生成失败';
  task.updatedAt = new Date().toISOString();
  await expect(page.getByRole('alert')).toContainText(task.error);
  await expect(page).toHaveURL(/step=cloze/);
  await expect(page).toHaveURL(new RegExp('exercise=' + exerciseId));
  await expect(page.getByTestId('cloze-blank-count')).toHaveText('1 空');

  await manualTab.click();
  await expect(manualTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.blank-edit-main strong')).toHaveText([existingAnswer]);
  const stored = (await (await page.request.get('/api/v1/exercises/' + exerciseId)).json()).data;
  expect(stored.exerciseVersion.status).toBe('draft');
  expect(stored.blanks).toHaveLength(1);
  expect(stored.blanks[0].answer).toBe(existingAnswer);
  expect(stored.blanks[0].acceptedAnswers).toContain('kids');

  await automaticTab.click();
  await expect(automaticTab).toHaveAttribute('aria-selected', 'true');
  await expect(
    automaticPanel.getByRole('button', { name: '生成挖空预览', exact: true }),
  ).toBeEnabled();
});

test('discarding a generated draft archives it and keeps the imported audio and transcript', async ({
  page,
}) => {
  const material = await importReadyMaterial(page, '保留原文音频的挖空草稿', transcript);

  const before = (await (await page.request.get('/api/v1/materials/' + material.materialId)).json())
    .data as {
    material: { mediaId: string; durationMs: number };
    revision: { id: string };
  };
  expect(before.material.mediaId).toBeTruthy();

  await page.goto(
    `/materials/${material.materialId}/edit?step=cloze&revision=${material.revisionId}&clozeTab=automatic&clozeView=edit`,
  );
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + material.materialId + '/generate') &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '生成挖空预览', exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  const taskId = ((await response.json()).data as { jobId: string }).jobId;
  const generated = await expectGeneratedPreview(page, material.materialId, taskId);

  const discardResponse = page.waitForResponse(
    (candidate) =>
      candidate.url().endsWith('/exercises/' + generated.exerciseId + '/discard') &&
      candidate.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '放弃此方案', exact: true }).click();
  const discarded = await discardResponse;
  expect(discarded.ok()).toBeTruthy();
  expect((await discarded.json()).data).toMatchObject({
    id: generated.exerciseId,
    status: 'archived',
  });
  await expect(page).toHaveURL(/clozeView=edit/);
  await expect(page).not.toHaveURL(/exercise=/);
  await expect(page.getByRole('region', { name: '挖空预览' })).toHaveCount(0);
  await expect(page.locator('.material-authoring-controls')).toBeVisible();
  await expect(page.locator('.cloze-method-workspace__heading .subtle-count')).toHaveText(
    '尚未挖空',
  );

  const after = (await (await page.request.get('/api/v1/materials/' + material.materialId)).json())
    .data;
  expect(after.revision.id).toBe(before.revision.id);
  expect(after.material.mediaId).toBe(before.material.mediaId);
  expect(after.material.durationMs).toBe(before.material.durationMs);

  await page.reload();
  await expect(page).toHaveURL(/clozeView=edit/);
  await expect(page).not.toHaveURL(/exercise=/);
  await expect(page.getByRole('region', { name: '挖空预览' })).toHaveCount(0);
  await expect(page.locator('.cloze-method-workspace__heading .subtle-count')).toHaveText(
    '尚未挖空',
  );
});

test('listening-difficulty generation follows the learner level, shows reasons, and keeps them when the draft is saved', async ({
  page,
}) => {
  const material = await importTextMaterial(page, '听力难点挖空');
  await page.goto(
    `/materials/${material.materialId}/edit?step=cloze&revision=${material.revisionId}&clozeTab=automatic`,
  );
  const automaticPanel = page.locator('#cloze-panel-automatic');
  await automaticPanel.getByRole('button', { name: '听力难点（试用）', exact: true }).click();
  // Difficulty is no longer a choice: the panel shows the level the server will use.
  await expect(automaticPanel.getByRole('group', { name: '难度' })).toHaveCount(0);
  await expect(automaticPanel.locator('.generation-level')).toHaveText(/自动难度\s*\d+\/10/u);

  const generationRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith('/materials/' + material.materialId + '/generate') &&
      request.method() === 'POST',
  );
  const generationResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + material.materialId + '/generate') &&
      response.request().method() === 'POST',
  );
  await automaticPanel.getByRole('button', { name: '生成挖空预览', exact: true }).click();
  expect((await generationRequest).postDataJSON()).toMatchObject({
    useAI: false,
    selector: 'evidence',
    difficulty: 'auto',
  });
  const taskId = ((await (await generationResponse).json()).data as { jobId: string }).jobId;
  const generated = await expectGeneratedPreview(page, material.materialId, taskId);
  await expect(page.getByRole('region', { name: '挖空预览' })).toContainText(
    /按听力难点生成（难度 \d+\/10）/u,
  );
  const blanks = generated.exercise.blanks as Array<{
    segmentId: string;
    answer: string;
    metadataSource: string | null;
    targetLemma: string | null;
    selection?: { reasons: string[] };
  }>;
  expect(blanks.every((blank) => (blank.selection?.reasons.length ?? 0) > 0)).toBe(true);

  const first = blanks[0]!;
  const segment = generated.exercise.segments.find(
    (entry: { id: string }) => entry.id === first.segmentId,
  );
  await page
    .getByRole('region', { name: '挖空预览' })
    .getByRole('button', { name: '调整原文第 ' + (segment.ordinal + 1) + ' 句的挖空', exact: true })
    .click();
  const row = page.locator('.blank-edit-row').first();
  await expect(row.locator('strong')).toHaveText(first.answer);
  await expect(row.getByLabel('挖空理由').locator('span')).toHaveText(first.selection!.reasons);

  // Editing variants keeps the blank in place, so its evidence must survive the save.
  await row.getByLabel('可接受答案变体').fill('kept variant');
  await row.getByRole('button', { name: '添加变体' }).click();
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PATCH' &&
      response.url().endsWith('/exercises/' + generated.exerciseId),
  );
  await page.getByRole('button', { name: '更新练习草稿', exact: true }).click();
  expect((await saved).ok()).toBeTruthy();
  const reloaded = (
    await (await page.request.get('/api/v1/exercises/' + generated.exerciseId)).json()
  ).data;
  const kept = reloaded.blanks.find(
    (blank: { segmentId: string; answer: string }) =>
      blank.segmentId === first.segmentId && blank.answer === first.answer,
  );
  expect(kept.acceptedAnswers).toContain('kept variant');
  expect(kept.selection?.reasons).toEqual(first.selection!.reasons);
  // The draft save must not relabel generated blanks as hand-made.
  expect(kept.metadataSource).toBe(first.metadataSource);
  expect(kept.targetLemma).toBe(first.targetLemma);
});
