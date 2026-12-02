import { importReadyMaterial } from '../fixtures/ready-material';
import { expect, test } from '@playwright/test';
import type { TaskRecord } from '@listening/contracts';
import { taskReadRoute, taskSummary } from './task-fixtures';

const sourceText =
  'The curious children were looking forward to the picnic. They packed fresh sandwiches and carried their baskets through the garden.';

async function importTextMaterial(page: import('@playwright/test').Page, title: string) {
  return importReadyMaterial(page, title, sourceText);
}

function taskFixture(materialId: string): TaskRecord {
  const at = new Date().toISOString();
  return {
    id: 'material-workbench-task',
    type: 'generate',
    status: 'running',
    stage: '选择挖空词',
    input: {
      materialId,
      materialRevisionId: 'revision-current',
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

async function chooseStep(page: import('@playwright/test').Page, title: string) {
  const button = page
    .getByRole('navigation', { name: '材料制作步骤' })
    .getByRole('button', { name: new RegExp(title) });
  if ((await button.textContent())?.includes('制作挖空练习') && (await button.isDisabled())) {
    await page.getByRole('button', { name: '完成校对，进入挖空', exact: true }).first().click();
  } else await button.click();
  await expect(button).toHaveAttribute('aria-current', 'step');
}

async function expandTaskList(page: import('@playwright/test').Page) {
  const disclosure = page.locator('.material-task-disclosure');
  const summary = disclosure.locator('summary');
  await expect(summary).toContainText('处理任务');
  const isOpen = await disclosure.evaluate((element) => (element as HTMLDetailsElement).open);
  if (!isOpen) await summary.click();
}

test('material task summary keeps the full-audio transcription label', async ({ page }) => {
  const imported = await importTextMaterial(page, '整段音频转写任务标签');
  const task = taskFixture(imported.materialId);
  task.type = 'align';
  task.input.transcribe = true;
  const summary = taskSummary(task);
  expect(summary.inputSummary.transcribe).toBe(true);
  await page.route('**/api/v1/jobs', (route) => route.fulfill({ json: { data: [summary] } }));

  const source = (await (await page.request.get(`/api/v1/materials/${imported.materialId}`)).json())
    .data;
  const created = await page.request.post('/api/v1/exercises', {
    data: {
      materialId: imported.materialId,
      materialRevisionId: imported.revisionId,
      title: '任务标签练习',
      segmentIds: source.segments.map((segment: { id: string }) => segment.id),
      blanks: [{ segmentId: source.segments[0].id, startOffset: 0, endOffset: 3 }],
    },
  });
  expect(created.ok()).toBeTruthy();
  const exercise = (await created.json()).data;
  const published = await page.request.post(
    `/api/v1/exercises/${exercise.exerciseVersion.id}/publish`,
    {
      data: { expectedVersion: exercise.exerciseVersion.version },
    },
  );
  expect(published.ok()).toBeTruthy();
  await page.goto(`/materials/${imported.materialId}?step=overview`);
  await expandTaskList(page);
  await expect(page.locator('.material-task__title')).toContainText('AI 音频转文字与时间匹配');
});

async function chooseAutomaticCloze(page: import('@playwright/test').Page) {
  const tablist = page.getByRole('tablist', { name: '挖空方式' });
  const tab = tablist.getByRole('tab', { name: /自动\s*\/\s*AI 挖空/ });
  await expect(tablist.getByRole('tab', { name: '手动挖空' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

async function waitForGenerationPreview(
  page: import('@playwright/test').Page,
  materialId: string,
  taskId: string,
) {
  await expect(page).toHaveURL(new RegExp('/materials/' + materialId + '/edit\\?.*step=cloze'));
  await expect(page.getByRole('button', { name: '正在生成预览…', exact: true })).toBeVisible();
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
  await expect(page).toHaveURL(/clozeView=preview/);
  const exercise = (await (await page.request.get('/api/v1/exercises/' + exerciseId)).json()).data;
  expect(exercise.blanks.length).toBeGreaterThan(0);
  const preview = page.getByRole('region', { name: '挖空预览' });
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId('cloze-preview-sentence').first()).toBeVisible();
  await expect(preview.locator('.blank-word-slots--preview')).toHaveCount(exercise.blanks.length);
  await expect(preview.getByTestId('cloze-blank-count')).toHaveText(exercise.blanks.length + ' 空');
  return exerciseId;
}

test('material stages generate a local draft, retain overview on return, and allow regeneration', async ({
  page,
}) => {
  const imported = await importTextMaterial(page, '材料工作区生成流程');
  const materialPath = '/materials/' + imported.materialId;
  await page.goto(materialPath + '/edit?step=transcript');
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /文稿准备与校对/ }),
  ).toHaveAttribute('aria-current', 'step');
  await expect(page.getByRole('button', { name: '生成挖空预览', exact: true })).toHaveCount(0);
  await chooseStep(page, '制作挖空练习');
  await chooseAutomaticCloze(page);
  const generateButton = page.getByRole('button', { name: '生成挖空预览', exact: true });
  await expect(generateButton).toBeEnabled();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + imported.materialId + '/generate') &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '生成挖空预览', exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  const taskId = ((await response.json()).data as { jobId: string }).jobId;
  await waitForGenerationPreview(page, imported.materialId, taskId);
  await expect(page).toHaveURL(/step=cloze/);
  await page.getByRole('button', { name: '查看总览', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(materialPath + '\\?step=overview'));
  const overview = page
    .getByRole('navigation', { name: '材料制作步骤' })
    .getByRole('button', { name: /总览与微调/ });
  await expect(overview).toHaveAttribute('aria-current', 'step');
  await expect
    .poll(async () => {
      const res = await page.request.get('/api/v1/jobs/' + taskId);
      return ['succeeded', 'needs_review'].includes((await res.json()).data.status);
    })
    .toBe(true);
  const exerciseCard = page.locator('.material-overview-exercise').first();
  await expect(exerciseCard).toBeVisible({ timeout: 20000 });
  await expect(exerciseCard).toContainText(/\d+ 句 · \d+ 空/);
  await expect(page.getByTestId('material-overview-sentence')).toHaveCount(0);
  await exerciseCard.getByRole('button', { name: '预览与微调', exact: true }).click();
  const reviewDialog = page.getByRole('dialog');
  await expect(reviewDialog).toBeVisible();
  await expect(reviewDialog.getByRole('group', { name: '逐词选择挖空' })).toBeVisible();
  await reviewDialog.getByRole('button', { name: '关闭预览', exact: true }).click();
  await expect(reviewDialog).toHaveCount(0);
  await expandTaskList(page);
  await expect(
    page.locator('.material-task--needs_review, .material-task--succeeded'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '生成挖空预览', exact: true })).toHaveCount(0);
  const bodyFont = await page.locator('body').evaluate((el) => getComputedStyle(el).fontFamily);
  const headingFont = await page
    .locator('#material-overview-title')
    .evaluate((el) => getComputedStyle(el).fontFamily);
  expect(headingFont).toBe(bodyFont);

  await page.goto('/jobs');
  await page.goBack();
  await expect(overview).toHaveAttribute('aria-current', 'step');
  await page.reload();
  await expect(overview).toHaveAttribute('aria-current', 'step');
  await page.goto(materialPath);
  await expect(overview).toHaveAttribute('aria-current', 'step');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
  }
  await page.screenshot({
    path: '/tmp/listening-material-overview-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
  await chooseStep(page, '制作挖空练习');
  await page.getByRole('button', { name: '重新生成', exact: true }).click();
  const regeneration = page.waitForResponse(
    (response) =>
      response.url().endsWith('/materials/' + imported.materialId + '/generate') &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '生成挖空预览', exact: true }).click();
  const regenerationResponse = await regeneration;
  expect(regenerationResponse.ok()).toBeTruthy();
  const regenerationTaskId = ((await regenerationResponse.json()).data as { jobId: string }).jobId;
  await waitForGenerationPreview(page, imported.materialId, regenerationTaskId);
  await page.getByRole('button', { name: '查看总览', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(materialPath + '\\?step=overview'));
  const otherVersions = page.getByRole('button', { name: '查看其他方案（1）', exact: true });
  await expect(otherVersions).toBeVisible();
  await otherVersions.click();
  await expect(page.getByRole('button', { name: '收起其他方案', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(page.locator('.material-overview-exercise')).toHaveCount(2, { timeout: 20000 });
});

test('failed generation stays in stage two and can be retried from the task queue without entering overview', async ({
  page,
}) => {
  const imported = await importTextMaterial(page, '失败任务材料工作区');
  const task = taskFixture(imported.materialId);
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [taskSummary(task)] } }),
  );
  await page.route(taskReadRoute(task.id), (route) => {
    const isSummary = new URL(route.request().url()).searchParams.get('view') === 'summary';
    return route.fulfill({ json: { data: isSummary ? taskSummary(task) : task } });
  });
  await page.route('**/api/v1/jobs/' + task.id + '/retry', async (route) => {
    task.status = 'queued';
    task.stage = '等待工作进程';
    delete task.error;
    await route.fulfill({ json: { data: task } });
  });
  const editorUrl = `/materials/${imported.materialId}/edit?step=cloze&clozeTab=automatic&generationTask=${task.id}`;
  await page.goto(editorUrl);
  await expect(page.getByRole('button', { name: '正在生成预览…', exact: true })).toBeDisabled();
  await expect(
    page
      .getByRole('navigation', { name: '材料制作步骤' })
      .getByRole('button', { name: /总览与微调/ }),
  ).toBeDisabled();
  task.status = 'failed';
  task.stage = '生成挖空草稿';
  task.error = '词汇服务暂时不可用';
  await expect(page.getByRole('alert')).toContainText(task.error);
  await expect(page).toHaveURL(/step=cloze/);
  const detail = (await (await page.request.get(`/api/v1/materials/${imported.materialId}`)).json())
    .data;
  expect(detail.exercises).toHaveLength(0);
  await page.goto('/jobs?task=' + task.id);
  const row = page.locator('.task-row').filter({ hasText: task.error });
  await row.getByRole('button', { name: '修改参数', exact: true }).click();
  await expect(row.getByLabel('生成时转写音频')).toHaveCount(0);
  await expect(row.getByLabel('开始位置（毫秒）')).toHaveCount(0);
  await expect(row).toContainText('挖空仅使用已校对文稿');
  await row.getByRole('button', { name: '修改参数', exact: true }).click();
  await row.getByRole('button', { name: '重试任务', exact: true }).click();
  await expect(page.locator('.task-row')).toContainText('等待工作进程');
  await page.goto(editorUrl);
  await expect(page.getByRole('button', { name: '正在生成预览…', exact: true })).toBeDisabled();
});
