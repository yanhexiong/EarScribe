import { expect, test, type Page } from '@playwright/test';
import type { TaskSummary } from '@listening/contracts';
import { importReadyMaterial } from '../fixtures/ready-material';
import { openSentenceCandidates, reviewWorkspace } from './review-actions';
import { taskSummary } from './task-fixtures';
import { routeFeatureReadiness } from './model-settings-fixtures';

const first = 'One two three four.';
const second = 'Another simple sentence.';
async function open(page: Page) {
  const material = await importReadyMaterial(
    page,
    '校对键盘与候选',
    first + '\n\n' + second,
    false,
  );
  await page.route('**/api/v1/media/*/waveform', (route) =>
    route.fulfill({
      json: {
        data: {
          version: 1,
          peaksPerSecond: 2,
          durationMs: 8000,
          peaks: Array(16).fill(128),
        },
      },
    }),
  );
  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  const workspace = reviewWorkspace(page);
  const timeline = workspace.locator('.audio-alignment-editor');
  await expect(timeline.getByRole('button', { name: '播放音频', exact: true })).toBeEnabled();
  return { ...material, workspace, timeline };
}
async function seekInsideFirst(page: Page) {
  const head = reviewWorkspace(page).getByRole('slider', { name: '播放头', exact: true });
  await head.press('Home');
  await head.press('Shift+ArrowRight');
  await head.press('Shift+ArrowRight');
  await expect(head).toHaveAttribute('aria-valuenow', '2000');
}

test('sentence-row Enter confirms and advances, and modified arrows work inside text inputs', async ({
  page,
}) => {
  const { workspace } = await open(page);
  await workspace.getByRole('option', { name: '选择第 1 句', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(second);
  const original = workspace.getByLabel('本句原文', { exact: true });
  await original.focus();
  await page.keyboard.press('Control+ArrowUp');
  await expect(original).toHaveValue(first);
  await original.press('s');
  await expect(workspace.locator('[data-row-id]')).toHaveCount(2);
});

test('list footer counts excluded rows separately from the active sentence badge', async ({
  page,
}) => {
  const { workspace } = await open(page);
  const footer = workspace.locator('.review-sentence-table__footer');
  await expect(footer).toContainText('显示 2 / 2 句');

  await workspace.getByLabel('更多句子操作', { exact: true }).click();
  await page.getByRole('menuitem', { name: '排除句子', exact: true }).click();

  await expect(
    workspace.getByRole('group', { name: '筛选文稿句子' }).getByRole('button', { name: /全部 1/ }),
  ).toBeVisible();
  await expect(footer).toContainText('显示 2 / 2 句');
});

test('S/M and undo/redo preserve sentence text and times through save and reload', async ({
  page,
}) => {
  const { materialId, workspace } = await open(page);
  await seekInsideFirst(page);
  await workspace.focus();
  await page.keyboard.press('s');
  await expect(workspace.locator('[data-row-id]')).toHaveCount(3);
  await page.keyboard.press('Control+z');
  await expect(workspace.locator('[data-row-id]')).toHaveCount(2);
  await page.keyboard.press('Control+Shift+z');
  await expect(workspace.locator('[data-row-id]')).toHaveCount(3);
  await workspace.getByRole('option', { name: '选择第 1 句', exact: true }).click();
  await page.keyboard.press('m');
  await expect(workspace.locator('[data-row-id]')).toHaveCount(2);
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(first);
  await workspace.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.getByText(/^原文草稿已保存。/)).toBeVisible();
  await page.reload();
  await expect(workspace.locator('[data-row-id]')).toHaveCount(2);
  const stored = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  expect(stored.segments.map((segment: { text: string }) => segment.text)).toEqual([first, second]);
  expect(stored.segments[0]).toMatchObject({ timeStartMs: 0, timeEndMs: 4000 });
});

test('a new split sentence and its Chinese draft save atomically with no request for a temporary ID', async ({
  page,
}) => {
  const { materialId, workspace } = await open(page);
  await seekInsideFirst(page);
  await workspace.focus();
  await page.keyboard.press('s');
  await expect(workspace.locator('[data-row-id]')).toHaveCount(3);
  const splitText = await workspace.getByLabel('本句原文', { exact: true }).inputValue();
  let translationWrites = 0;
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes('/translations/')) translationWrites++;
  });
  await workspace.getByLabel('本句中文译文', { exact: true }).fill('拆分后的中文译文');
  await workspace.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.getByText(/^原文草稿已保存。/)).toBeVisible();
  expect(translationWrites).toBe(0);
  const detail = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  const translations = (
    await (await page.request.get(`/api/v1/revisions/${detail.revision.id}/translations`)).json()
  ).data;
  const saved = detail.segments.find((segment: { text: string }) => segment.text === splitText);
  expect(translations.items).toContainEqual(
    expect.objectContaining({ segmentId: saved.id, text: '拆分后的中文译文' }),
  );
  await page.reload();
  await workspace.getByRole('option', { name: '选择第 2 句', exact: true }).click();
  await expect(workspace.getByLabel('本句中文译文', { exact: true })).toHaveValue(
    '拆分后的中文译文',
  );
});

test('split proposals and merge undo preserve translated text and sentence timing', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    '校对译文拆分与撤销',
    first + '\n\n' + second,
    false,
  );
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const originalSegments = detail.segments;
  const originalTranslations = [
    {
      segmentId: originalSegments[0].id,
      text: '这是前半句，这是后半句。',
      source: 'subtitle',
      version: 1,
      updatedAt: '2026-10-31T00:00:00.000Z',
    },
    {
      segmentId: originalSegments[1].id,
      text: '第二个原文译文。',
      source: 'subtitle',
      version: 1,
      updatedAt: '2026-10-31T00:00:00.000Z',
    },
  ];
  await page.route(`**/api/v1/revisions/${material.revisionId}/translations`, (route) =>
    route.fulfill({
      json: {
        data: {
          revisionId: material.revisionId,
          language: 'zh-CN',
          model: { configured: false, name: null },
          items: originalTranslations,
        },
      },
    }),
  );
  await page.route('**/api/v1/media/*/waveform', (route) =>
    route.fulfill({
      json: {
        data: {
          version: 1,
          peaksPerSecond: 2,
          durationMs: 8000,
          peaks: Array(16).fill(128),
        },
      },
    }),
  );
  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  const workspace = reviewWorkspace(page);
  const editor = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  const playhead = workspace.getByRole('slider', { name: '播放头', exact: true });
  await playhead.press('Home');
  await playhead.press('Shift+ArrowRight');
  await playhead.press('Shift+ArrowRight');
  await expect(playhead).toHaveAttribute('aria-valuenow', '2000');
  await workspace.focus();
  await page.keyboard.press('s');

  const rows = workspace.locator('.review-sentence-row');
  await expect(rows).toHaveCount(3);
  await expect(editor.getByRole('group', { name: '译文拆分提议' })).toBeVisible();
  await expect(editor.getByLabel('前半句译文')).toHaveValue('这是前半句，');
  await expect(editor.getByLabel('本句中文译文')).toHaveValue('这是后半句。');
  await editor.getByLabel('前半句译文').fill('修改后前半句，');
  await editor.getByLabel('本句中文译文').fill('修改后后半句。');
  await editor.getByRole('button', { name: '确认译文拆分', exact: true }).click();

  await workspace.getByRole('option', { name: '选择第 1 句', exact: true }).click();
  await editor.getByRole('button', { name: '合并下一句', exact: true }).click();
  await expect(editor.getByLabel('本句中文译文')).toHaveValue('修改后前半句，修改后后半句。');
  await workspace.focus();
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(3);
  await workspace.getByRole('option', { name: '选择第 1 句', exact: true }).click();
  await expect(editor.getByLabel('本句中文译文')).toHaveValue('修改后前半句，');
  await workspace.getByRole('option', { name: /选择第 2 句/ }).click();
  await expect(editor.getByLabel('本句中文译文')).toHaveValue('修改后后半句。');
  await workspace.focus();
  await page.keyboard.press('Control+z');
  await expect(rows).toHaveCount(2);

  await workspace.getByRole('option', { name: '选择第 1 句', exact: true }).click();
  await expect(editor.getByLabel('本句原文')).toHaveValue(first);
  await expect(editor.getByLabel('本句中文译文')).toHaveValue('这是前半句，这是后半句。');
  await expect(editor.getByLabel('本句开始时间')).toHaveValue('0:00.000');
  await expect(editor.getByLabel('本句结束时间')).toHaveValue('0:04.000');
  await workspace.getByRole('option', { name: '选择第 2 句', exact: true }).click();
  await expect(editor.getByLabel('本句原文')).toHaveValue(second);
  await expect(editor.getByLabel('本句中文译文')).toHaveValue('第二个原文译文。');
  await expect(editor.getByLabel('本句开始时间')).toHaveValue('0:04.000');
  await expect(editor.getByLabel('本句结束时间')).toHaveValue('0:08.000');
});

test('an unconfirmed split proposal saves the original translation and keeps the second half pending', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    '保留未确认的译文拆分提议',
    first + '\n\n' + second,
    false,
  );
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const originalTranslation = '这是前半句，这是后半句。';
  const sourceId = detail.segments[0].id as string;
  const translationSaved = await page.request.put(
    `/api/v1/revisions/${material.revisionId}/translations/${sourceId}`,
    { data: { text: originalTranslation, expectedVersion: null } },
  );
  expect(translationSaved.ok()).toBeTruthy();
  await page.route('**/api/v1/media/*/waveform', (route) =>
    route.fulfill({
      json: {
        data: {
          version: 1,
          peaksPerSecond: 2,
          durationMs: 8000,
          peaks: Array(16).fill(128),
        },
      },
    }),
  );
  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  const workspace = reviewWorkspace(page);
  const editor = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  const playhead = workspace.getByRole('slider', { name: '播放头', exact: true });
  await playhead.press('Home');
  await playhead.press('Shift+ArrowRight');
  await playhead.press('Shift+ArrowRight');
  await workspace.focus();
  await page.keyboard.press('s');
  await expect(editor.getByRole('group', { name: '译文拆分提议' })).toBeVisible();
  await expect(editor.getByLabel('本句中文译文')).toHaveValue('这是后半句。');
  await workspace.getByRole('button', { name: '保存原文草稿', exact: true }).click();
  await expect(page.getByText(/^原文草稿已保存。/)).toBeVisible();

  const savedDetail = (
    await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json()
  ).data;
  expect(savedDetail.segments).toHaveLength(3);
  expect(savedDetail.segments[1].translationNeedsReview).toBe(true);
  const savedTranslations = (
    await (
      await page.request.get(`/api/v1/revisions/${savedDetail.revision.id}/translations`)
    ).json()
  ).data;
  expect(savedTranslations.items).toContainEqual(
    expect.objectContaining({
      segmentId: savedDetail.segments[0].id,
      text: originalTranslation,
    }),
  );

  await page.reload();
  const reloaded = reviewWorkspace(page);
  const problemFilter = reloaded
    .getByRole('group', { name: '筛选文稿句子' })
    .getByRole('button', { name: /有问题/ });
  await expect(problemFilter).toContainText('1');
  await problemFilter.click();
  await expect(reloaded.locator('.review-sentence-row')).toHaveCount(1);
  await expect(reloaded.locator('.review-sentence-row')).toContainText('译文待补');
});

test('translation of a pending split half targets its saved revision segment ID', async ({
  page,
}) => {
  const material = await importReadyMaterial(
    page,
    '拆句后翻译新句',
    first + '\n\n' + second,
    false,
  );
  const detail = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  const sourceSegmentId: string = detail.segments[0].id;
  const originalTranslation = '这是尚未分句的译文';
  const savedTranslation = await page.request.put(
    `/api/v1/revisions/${material.revisionId}/translations/${sourceSegmentId}`,
    { data: { text: originalTranslation, expectedVersion: null } },
  );
  expect(savedTranslation.ok()).toBeTruthy();
  const taskId = 'round28-split-translation';
  const at = new Date().toISOString();
  const summary: TaskSummary = {
    id: taskId,
    type: 'translate_segments',
    status: 'queued',
    stage: '排队中',
    createdAt: at,
    updatedAt: at,
    attempts: 0,
    runAttempt: 0,
    inputVersion: 1,
    historyCount: 0,
    inputSummary: { materialId: material.materialId },
    checkpointSummary: {},
  };
  const task = {
    ...summary,
    input: { materialId: material.materialId },
    checkpoints: {},
    history: [],
    events: [],
  };
  const generated: Array<{ revisionId: string; segmentIds: string[] }> = [];
  await routeFeatureReadiness(page, { cloze: true });
  await page.route(`**/api/v1/revisions/${material.revisionId}/translations`, (route) =>
    route.fulfill({
      json: {
        data: {
          revisionId: material.revisionId,
          language: 'zh-CN',
          model: { configured: true, name: 'fixture-text' },
          items: [
            {
              segmentId: sourceSegmentId,
              text: originalTranslation,
              source: 'subtitle',
              version: 1,
              updatedAt: at,
            },
          ],
        },
      },
    }),
  );
  await page.route('**/api/v1/revisions/*/translations/generate', async (route) => {
    const body = route.request().postDataJSON() as { segmentIds: string[] };
    const revisionId = new URL(route.request().url()).pathname.split('/')[4]!;
    generated.push({ revisionId, segmentIds: body.segmentIds });
    await route.fulfill({ json: { data: task } });
  });
  await page.route('**/api/v1/jobs', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/v1/jobs/' + taskId + '**', (route) =>
    route.fulfill({ json: { data: taskSummary(task) } }),
  );
  await page.route('**/api/v1/media/*/waveform', (route) =>
    route.fulfill({
      json: {
        data: {
          version: 1,
          peaksPerSecond: 2,
          durationMs: 8000,
          peaks: Array(16).fill(128),
        },
      },
    }),
  );
  await page.goto(`/materials/${material.materialId}/edit?revision=${material.revisionId}`);
  const workspace = reviewWorkspace(page);
  const playhead = workspace.getByRole('slider', { name: '播放头', exact: true });
  await playhead.press('Home');
  await playhead.press('Shift+ArrowRight');
  await playhead.press('Shift+ArrowRight');
  await playhead.press('Shift+ArrowRight');
  await workspace.focus();
  await page.keyboard.press('s');
  const editor = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  await expect(editor.getByText('译文待补', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '翻译这句', exact: true }).click();
  await expect.poll(() => generated.length).toBeGreaterThan(0);
  const generation = generated[0]!;
  const latest = (await (await page.request.get(`/api/v1/materials/${material.materialId}`)).json())
    .data;
  expect(generation.revisionId).toBe(latest.revision.id);
  expect(generation.segmentIds).toEqual([latest.segments[1].id]);
  await expect(workspace.getByRole('region', { name: '译文任务', exact: true })).toContainText(
    '排队中',
  );
});

test('local OCR candidates show a diff and require explicit adoption; keyboard help and playback share one player', async ({
  page,
}) => {
  const { materialId, workspace, timeline } = await open(page);
  const candidate = 'One two corrected three four.';
  await page.route(`**/api/v1/materials/${materialId}/subtitle-ocr/preview`, (route) => {
    const input = route.request().postDataJSON();
    return route.fulfill({
      json: {
        data: {
          engine: 'local mock',
          region: input.region,
          frames: input.timestampsMs.map((atMs: number) => ({
            atMs,
            cropUrl: null,
            lines: [
              {
                text: candidate,
                confidence: 0.95,
                language: 'en',
                kept: true,
              },
            ],
          })),
          warnings: [],
        },
      },
    });
  });
  const dialog = await openSentenceCandidates(page);
  await dialog.getByRole('button', { name: '识别本句画面', exact: true }).click();
  await expect(dialog.getByLabel('候选文字差异')).toContainText('corrected');
  await expect(dialog.locator('ins')).toContainText('corrected');
  const before = (await (await page.request.get(`/api/v1/materials/${materialId}`)).json()).data;
  expect(before.segments[0].text).toBe(first);
  await dialog.getByRole('button', { name: '采用字幕候选', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(candidate);
  await workspace.focus();
  await page.keyboard.press('Control+z');
  await expect(workspace.getByLabel('本句原文', { exact: true })).toHaveValue(first);
  await workspace.focus();
  await page.keyboard.press('Space');
  await expect(timeline.getByRole('button', { name: '暂停音频', exact: true })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(timeline.getByRole('button', { name: '播放音频', exact: true })).toBeVisible();
  await page.keyboard.press('l');
  await expect(workspace.getByRole('button', { name: '循环本句', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('l');
  await page.keyboard.press('r');
  await expect(timeline.getByRole('button', { name: '暂停音频', exact: true })).toBeVisible();
  const shortcutLink = workspace.getByRole('button', { name: '查看快捷键帮助', exact: true });
  await expect(shortcutLink).toContainText('快捷键 ?');
  await shortcutLink.click();
  const shortcutDialog = page.getByRole('dialog', { name: '快捷键帮助', exact: true });
  await expect(shortcutDialog).toBeVisible();
  await shortcutDialog.getByRole('button', { name: '关闭快捷键帮助', exact: true }).click();
  await expect(shortcutDialog).toBeHidden();
  await workspace.focus();
  await expect(workspace).toBeFocused();
  await page.keyboard.press('?');
  await expect(shortcutDialog).toBeVisible();
});
