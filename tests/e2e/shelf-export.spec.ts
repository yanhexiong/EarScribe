import { test, expect, type Page, type Route } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';
import type { BookshelfDetail, ShelfEntryView, TaskSummary } from '@listening/contracts';
import { taskReadRoute } from './task-fixtures';

// FE-02 is frontend-first: the export endpoints are mocked here until the backend lands.
const shelfId = 'shelf_export_mock';
const now = '2026-10-13T08:00:00.000Z';

function entry(
  id: string,
  title: string,
  kind: 'section' | 'unit',
  parentId: string | null,
  position: number,
  availability: 'section' | 'ready' | 'needs_exercise' | 'unavailable' = 'ready',
): ShelfEntryView {
  return {
    id,
    shelfId,
    parentId,
    position,
    title,
    kind,
    materialRevisionId: kind === 'unit' ? 'rev_' + id : null,
    exerciseVersionId: availability === 'ready' ? 'ex_' + id : null,
    createdAt: now,
    materialId: kind === 'unit' ? 'mat_' + id : null,
    estimatedMinutes: kind === 'unit' ? 6 : 0,
    availability: kind === 'section' ? 'section' : availability,
    completed: false,
    activeSessionId: null,
  };
}

const detail: BookshelfDetail = {
  shelf: {
    id: shelfId,
    learnerId: 'learner_local',
    title: 'Linus 节目',
    kind: 'program',
    category: 'creator_video',
    cover: { mode: 'generated', style: 'auto' },
    description: '',
    version: 3,
    createdAt: now,
    updatedAt: now,
    unitCount: 4,
    readyUnitCount: 2,
    completedUnitCount: 0,
  },
  entries: [
    entry('ch1', '第一季', 'section', null, 0),
    entry('u1', 'AirPods 评测', 'unit', 'ch1', 0),
    entry('u2', '蓝光存储', 'unit', 'ch1', 1, 'needs_exercise'),
    entry('ch2', '第二季', 'section', null, 1),
    entry('u3', '散热器横评', 'unit', 'ch2', 0),
    entry('u4', '已删除的材料', 'unit', null, 2, 'unavailable'),
  ],
};

const ok = (route: Route, data: unknown) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data }) });

async function mockShelf(page: Page) {
  await page.route('**/api/v1/collections/' + shelfId, (route) => ok(route, detail));
  await page.route('**/api/v1/library/materials', (route) => ok(route, []));
}

test('export a shelf or one section with dictation parts, audio and answers', async ({ page }) => {
  await mockShelf(page);
  const plans: Array<Record<string, any>> = [];
  let created: Record<string, any> | null = null;
  let listCalls = 0;
  const record = {
    id: 'export_1',
    shelfId,
    jobId: 'job_export_1',
    title: 'Linus 节目 听写讲义',
    createdAt: now,
    completedAt: null,
    fileName: 'Linus 节目 听写讲义.zip',
    sizeBytes: null,
    partCount: 2,
    error: null,
  };
  await page.route('**/api/v1/bookshelves/' + shelfId + '/exports/plan', async (route) => {
    const body = route.request().postDataJSON();
    plans.push(body);
    const parts = body.entryIds
      .filter((id: string) => !(id === 'u2' && body.missingExercise === 'skip'))
      .map((id: string, index: number) => ({
        index: index + 1,
        title:
          body.split.kind === 'daily'
            ? '第 ' + (index + 1) + ' 天'
            : detail.entries.find((item) => item.id === id)!.title,
        sectionPath: ['第一季'],
        ...(body.split.kind === 'daily' && index === 0
          ? { sectionPaths: [['第一季'], ['第二季']] }
          : {}),
        entryIds: [id],
        mode: id === 'u2' ? 'sentence' : body.mode,
        sentenceCount: 12,
        translatedCount: id === 'u1' ? 12 : 7,
        blankCount: 18,
        sourceDurationMs: 180_000,
        audioDurationMs: 420_000,
        audioFileName: String(index + 1).padStart(2, '0') + '-' + id + '.mp3',
      }));
    await ok(route, {
      parts,
      skipped:
        body.missingExercise === 'skip'
          ? [{ entryId: 'u2', title: '蓝光存储', reason: '没有已发布的练习' }]
          : [],
      totalAudioMs: parts.length * 420_000,
      translation:
        body.translation.include === 'none' ? null : { missingCount: 5, modelConfigured: true },
      warnings: [],
      defaults: { minutesPerDay: 30 },
    });
  });
  await page.route('**/api/v1/bookshelves/' + shelfId + '/exports', async (route) => {
    if (route.request().method() === 'POST') {
      created = route.request().postDataJSON();
      return ok(route, { ...record, status: 'queued' });
    }
    listCalls += 1;
    if (!created) return ok(route, []);
    return ok(route, [
      listCalls < 3
        ? { ...record, status: 'running' }
        : { ...record, status: 'succeeded', completedAt: now, sizeBytes: 12_400_000 },
    ]);
  });
  const exportTask: TaskSummary = {
    id: 'job_export_1',
    type: 'library_export',
    status: 'running',
    stage: '切割音频',
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    historyCount: 0,
    inputSummary: { title: 'Linus 节目 听写讲义' },
    checkpointSummary: {},
  };
  await page.route(taskReadRoute('job_export_1'), (route) => ok(route, exportTask));

  await page.goto('/bookshelf/' + shelfId);
  await page.getByRole('button', { name: '导出讲义', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出听写讲义' });
  await expect(dialog).toBeVisible();
  // Unavailable units cannot be chosen; everything else starts selected.
  await expect(dialog.getByLabel('已删除的材料')).toBeDisabled();
  await expect.poll(() => plans.at(-1)?.entryIds).toEqual(['u1', 'u2', 'u3']);
  // A daily workbook is the default, sized by the daily plan once the server reports it.
  await expect
    .poll(() => plans.at(-1)?.split)
    .toEqual({ kind: 'daily', minutesPerDay: 30, crossSections: true });
  await expect(dialog.getByLabel('每天学习分钟数')).toHaveValue('30');
  await expect(dialog.getByText('共 3 天')).toBeVisible();
  await expect(dialog.locator('.shelf-export__parts li').first()).toContainText('第一季 → 第二季');
  await expect.poll(() => plans.at(-1)?.document.layout).toBe('passage');
  await dialog.getByLabel('每天学习分钟数').fill('45');
  await expect
    .poll(() => plans.at(-1)?.split)
    .toEqual({ kind: 'daily', minutesPerDay: 45, crossSections: true });
  await dialog.getByRole('radio', { name: /按单元/ }).check();
  await expect(dialog.getByText('共 3 次听写')).toBeVisible();

  await dialog.getByLabel('第二季').uncheck();
  await expect.poll(() => plans.at(-1)?.entryIds).toEqual(['u1', 'u2']);
  await expect(dialog.getByLabel('第一季')).toBeChecked();
  await chooseStudioOption(dialog.getByLabel('缺少练习的单元'), 'skip');
  await expect(dialog.getByText('跳过 1 个单元')).toBeVisible();
  await chooseStudioOption(dialog.getByLabel('每句后停顿'), '6');
  await chooseStudioOption(dialog.getByLabel('答案位置'), 'separate');
  // Split options: cap per unit, per catalog section, or packed by approximate audio length.
  await expect.poll(() => plans.at(-1)?.split).toEqual({ kind: 'unit', maxMinutes: null });
  await dialog.getByRole('radio', { name: /按目录/ }).check();
  await chooseStudioOption(dialog.getByLabel('按哪一级目录切分'), '1');
  await dialog.getByRole('checkbox', { name: /分钟时在句子之间再分/ }).check();
  await dialog.getByLabel('每次听写最长分钟数').fill('12');
  await expect
    .poll(() => plans.at(-1)?.split)
    .toEqual({ kind: 'section', level: 1, maxMinutes: 12 });
  await dialog.getByRole('radio', { name: /按音频时长/ }).check();
  await dialog.getByLabel('每次听写大约分钟数').fill('8');
  await dialog.getByLabel('允许跨目录合并').check();
  await expect
    .poll(() => plans.at(-1)?.split)
    .toEqual({ kind: 'duration', targetMinutes: 8, crossSections: true });

  // Chinese translation in the handout, with coverage shown per dictation.
  await expect(
    dialog.getByText('5 句还没有中文翻译，导出时会用 AI 补全并保存到材料。'),
  ).toBeVisible();
  await expect(dialog.getByText('译 12/12')).toBeVisible();
  await chooseStudioOption(dialog.getByLabel('译文位置'), 'handout');
  // Side-by-side columns need one sentence per row.
  const translationLayout = dialog.getByRole('combobox', { name: /^排版/u });
  await translationLayout.click();
  await expect(dialog.getByRole('option', { name: /中英左右两栏/ })).toBeDisabled();
  await translationLayout.press('Escape');
  await chooseStudioOption(dialog.getByLabel('听写页排版'), 'sentences');
  await chooseStudioOption(translationLayout, 'columns');
  await expect(dialog.getByText('听写页带译文相当于提示', { exact: false })).toBeVisible();

  await dialog.getByRole('button', { name: '开始导出', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(created).toMatchObject({
    entryIds: ['u1', 'u2'],
    mode: 'cloze',
    missingExercise: 'skip',
    split: { kind: 'duration', targetMinutes: 8, crossSections: true },
    translation: { include: 'handout', missing: 'model', layout: 'columns' },
    audio: { pauseSeconds: 6, repeat: 2, speed: 1, includeOriginal: true, sentenceClips: false },
    document: {
      format: 'docx',
      title: 'Linus 节目 听写讲义',
      answers: 'separate',
      includeTranscript: true,
      layout: 'sentences',
    },
  });
  await expect(page.getByText('已开始导出，完成后可在“导出记录”中下载。')).toBeVisible();
  const history = page.getByRole('region', { name: '导出记录' });
  await expect(history).toContainText('正在导出');
  await expect(history.getByRole('link', { name: '下载' })).toHaveAttribute(
    'href',
    '/api/v1/exports/export_1/download',
    { timeout: 10_000 },
  );
  await expect(history).toContainText('11.8 MB');

  // A section's own export starts with only that section selected.
  await page.getByRole('button', { name: '导出 第二季', exact: true }).click();
  const sectionDialog = page.getByRole('dialog', { name: '导出「第二季」' });
  await expect.poll(() => plans.at(-1)?.entryIds).toEqual(['u3']);
  await expect(sectionDialog.getByLabel('讲义标题')).toHaveValue('Linus 节目 · 第二季 听写讲义');
});

test('export dialog explains when the backend has not shipped the export API yet', async ({
  page,
}) => {
  await mockShelf(page);
  // The backend now ships the export API, so mock it as not implemented.
  await page.route('**/api/v1/bookshelves/' + shelfId + '/exports**', (route) =>
    route.fulfill({
      status: 501,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'NOT_IMPLEMENTED', message: 'not implemented' } }),
    }),
  );
  await page.goto('/bookshelf/' + shelfId);
  await page.getByRole('button', { name: '导出讲义', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出听写讲义' });
  await expect(dialog.getByText('后端尚未提供导出（FE-02）', { exact: false })).toBeVisible();
  await expect(dialog.getByText('已选 3 个单元，约 18 分钟学习量', { exact: false })).toBeVisible();
  await dialog.getByRole('radio', { name: /按单元/ }).check();
  await expect(dialog.getByText('按当前设置共 3 次听写', { exact: false })).toBeVisible();
  // Without audio durations the frontend can still count section-based dictations.
  await dialog.getByRole('radio', { name: /按目录/ }).check();
  await chooseStudioOption(dialog.getByLabel('按哪一级目录切分'), '1');
  await expect(dialog.getByText('按当前设置共 2 次听写', { exact: false })).toBeVisible();
  await expect(page.getByRole('region', { name: '导出记录' })).toHaveCount(0);
});

test('missing PDF and FFmpeg remain actionable while a document-only Word export can run', async ({
  page,
}) => {
  await mockShelf(page);
  await page.route('**/api/v1/components/capabilities', (route) =>
    ok(route, [
      {
        id: 'local-media',
        title: '本地媒体处理',
        status: 'missing',
        dependencies: [
          { id: 'ffmpeg', title: 'FFmpeg / FFprobe', componentId: 'ffmpeg', status: 'missing' },
        ],
        settingsPath: '/settings#components',
      },
      {
        id: 'document-export',
        title: '文档导出',
        status: 'missing',
        dependencies: [
          { id: 'pdf-export', title: 'PDF 导出组件', componentId: 'pdf-export', status: 'missing' },
        ],
        settingsPath: '/settings#components',
      },
    ]),
  );
  await page.route('**/api/v1/bookshelves/' + shelfId + '/exports/plan', (route) =>
    ok(route, { parts: [], skipped: [], totalAudioMs: 0, warnings: [] }),
  );
  const started: object[] = [];
  await page.route('**/api/v1/bookshelves/' + shelfId + '/exports', (route) => {
    if (route.request().method() !== 'POST') return ok(route, []);
    started.push(route.request().postDataJSON());
    return ok(route, {
      id: 'export-gate-ready',
      shelfId,
      status: 'queued',
      jobId: 'export-gate-job',
      title: 'Fixture',
      createdAt: now,
      partCount: 1,
    });
  });

  await page.goto('/bookshelf/' + shelfId);
  await page.getByRole('button', { name: '导出讲义', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出听写讲义' });
  const audio = dialog.getByRole('checkbox', { name: '导出配套音频' });
  const start = dialog.getByRole('button', { name: '开始导出' });
  const pdfRequirements = dialog.getByRole('group', { name: 'PDF 导出要求' });
  const audioRequirements = dialog.getByRole('group', { name: '配套音频要求' });
  await expect(pdfRequirements.getByRole('link', { name: '安装 PDF 导出组件' })).toBeVisible();
  await expect(audio).not.toBeChecked();
  await expect(start).toBeEnabled();

  await chooseStudioOption(dialog.getByRole('combobox', { name: '格式' }), 'pdf');
  await start.click();
  await expect(pdfRequirements).toBeFocused();
  expect(started).toHaveLength(0);

  await chooseStudioOption(dialog.getByRole('combobox', { name: '格式' }), 'docx');
  await audio.check();
  await start.click();
  await expect(audioRequirements).toBeFocused();
  await expect(audioRequirements.getByRole('link', { name: '安装媒体处理工具' })).toBeVisible();
  expect(started).toHaveLength(0);

  await audio.uncheck();
  await start.click();
  await expect
    .poll(() => started[0])
    .toMatchObject({ audio: { enabled: false }, document: { format: 'docx' } });
});
