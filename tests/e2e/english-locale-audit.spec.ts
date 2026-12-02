import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { DailyPlanView, MaterialDetail, TaskRecord } from '@listening/contracts';
import { contrastRatio } from '../../apps/web/src/theme/palettes';
import { importReadyMaterial } from '../fixtures/ready-material';
import { taskReadRoute, taskSummary } from './task-fixtures';
import { mockTranscriptCapabilities } from './transcript-workspace-fixtures';

const materialTitle = 'Morning at the river';
const transcript = 'The morning light crossed the river.\n\nWe waited on the wooden bridge.';
const screenshotDirectory = process.env.LISTENING_PHASE10_SCREENSHOTS;

test.use({ deviceScaleFactor: 2 });

async function screenshot(page: Page, file: string) {
  if (!screenshotDirectory) return;
  await mkdir(screenshotDirectory, { recursive: true });
  await page.screenshot({ path: join(screenshotDirectory, file), animations: 'disabled' });
}

type Audit = { screen: string; text: string[]; attributes: string[] };

async function auditEnglish(page: Page, audit: Audit[], screen: string) {
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('EarScribe');
  const result = await page.evaluate(() => {
    const cjk = /[\p{Script=Han}\u3001-\u3002\uFF01-\uFF1F【】「」]/u;
    const attrs = [
      'aria-label',
      'aria-description',
      'aria-valuetext',
      'placeholder',
      'title',
      'data-tooltip',
      'alt',
    ];
    return {
      text: document.body.innerText.split('\n').filter((line) => cjk.test(line)),
      attributes: [...document.querySelectorAll(attrs.map((attr) => '[' + attr + ']').join(','))]
        .filter(
          (element) =>
            element.getClientRects().length &&
            getComputedStyle(element).visibility === 'visible' &&
            !element.closest('[aria-hidden="true"]'),
        )
        .flatMap((element) =>
          attrs.flatMap((attr) => {
            const value = element.getAttribute(attr);
            return value && cjk.test(value) ? [element.tagName + ' ' + attr + '=' + value] : [];
          }),
        ),
    };
  });
  audit.push({ screen, ...result });
  expect.soft(result, screen).toEqual({ text: [], attributes: [] });
}

async function report(testInfo: TestInfo, audit: Audit[]) {
  await testInfo.attach('English interface audit', {
    body: JSON.stringify(audit, null, 2),
    contentType: 'application/json',
  });
}

// Other specs on this test server write learner records. Keep this audit's corpus English.
async function isolateLibrary(page: Page, materialId: string) {
  await page.route(
    /\/api\/v1\/(?:collections|library\/materials|materials|sessions|jobs|errors|error-groups|reviews\/due|learning\/cloze-level|import-rules)(?:\?.*)?$/,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/v1/learning/cloze-level') {
        const response = await route.fetch();
        const json = await response.json();
        return route.fulfill({ response, json: { ...json, data: { ...json.data, history: [] } } });
      }
      if (path === '/api/v1/import-rules') {
        const response = await route.fetch();
        const json = await response.json();
        return route.fulfill({
          response,
          json: {
            ...json,
            data: json.data.filter((rule: { origin: string }) => rule.origin === 'builtin'),
          },
        });
      }
      if (path !== '/api/v1/materials') return route.fulfill({ json: { data: [] } });
      const response = await route.fetch();
      const json = await response.json();
      if (Array.isArray(json.data)) {
        json.data = json.data.filter((item: { id: string }) => item.id === materialId);
      } else {
        json.data.items = json.data.items.filter((item: { id: string }) => item.id === materialId);
      }
      await route.fulfill({ response, json });
    },
  );
}

async function mockDailyPlan(page: Page) {
  const now = new Date().toISOString();
  const plan: DailyPlanView = {
    id: 'audit-plan',
    learnerId: 'audit-learner',
    date: now.slice(0, 10),
    version: 1,
    targetMinutes: 20,
    tasks: [
      {
        id: 'audit-task',
        kind: 'study',
        title: materialTitle,
        shelfId: 'audit-shelf',
        entryId: 'audit-entry',
        exerciseVersionId: 'audit-exercise',
        reviewCardId: null,
        reviewCardVersion: null,
        estimatedMinutes: 8,
        status: 'pending',
        sessionId: null,
      },
    ],
    createdAt: now,
    updatedAt: now,
    estimatedMinutes: 8,
    completedCount: 0,
  };
  await page.route('**/api/v1/daily-plan/today', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { data: plan } }) : route.fallback(),
  );
}

async function mockTaskProgress(page: Page) {
  const at = new Date().toISOString();
  const task: TaskRecord = {
    id: 'english-audit-import',
    type: 'local_import',
    status: 'running',
    stage: '检查上传文件与参数',
    input: { title: materialTitle },
    createdAt: at,
    updatedAt: at,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    runId: 'audit-run',
    checkpoints: {},
    history: [],
    events: [],
    progress: {
      runId: 'audit-run',
      currentStepKey: 'transcribe',
      startedAt: at,
      updatedAt: at,
      steps: [
        {
          key: 'transcribe',
          label: '分块转写',
          status: 'running',
          startedAt: at,
          updatedAt: at,
          completedUnits: 1,
          totalUnits: 3,
          unitLabel: '分块',
        },
      ],
    },
  };
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [taskSummary(task)] } }),
  );
}

async function selectFile(page: Page, label: string, name: string, buffer: Buffer) {
  const input = page.getByLabel(label, { exact: true });
  await expect(input).toHaveAttribute('type', 'file');
  await expect(input).toHaveClass('visually-hidden');
  await input.setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('.file-picker__name').filter({ hasText: name })).toBeVisible();
  expect(
    await page.locator('input[type=file]').evaluateAll(
      (inputs) =>
        inputs.filter((input) => {
          const style = getComputedStyle(input);
          return (
            input.getClientRects().length > 0 &&
            style.visibility === 'visible' &&
            (style.clip === 'auto' || input.getBoundingClientRect().width > 1)
          );
        }).length,
    ),
  ).toBe(0);
}

async function auditSubtitleRecognition(
  page: Page,
  audit: Audit[],
  materialId: string,
  revisionId: string,
  editUrl: string,
  srt: Buffer,
) {
  await mockTranscriptCapabilities(page);
  const materialApi = '**/api/v1/materials/' + materialId;
  await page.route(materialApi + '/video-source', (route) =>
    route.fulfill({
      json: {
        data: { materialId, status: 'ready', width: 1280, height: 720, durationMs: 8000 },
      },
    }),
  );
  await page.route(materialApi + '/subtitle-ocr/preview', (route) =>
    route.fulfill({
      json: { data: { engine: 'local_bilingual', warnings: [], frames: [] } },
    }),
  );
  const now = new Date().toISOString();
  const task: TaskRecord = {
    id: 'english-audit-subtitles',
    type: 'subtitle_ocr',
    status: 'succeeded',
    stage: '完成',
    input: { materialId },
    output: {
      revisionId,
      translationCarriedCount: 1,
      translationDroppedCount: 0,
      translationFilledCount: 2,
      translationReplacedCount: 0,
      translationKeptCount: 1,
      translationConflictCount: 0,
      translationNoCueCount: 0,
      translationUnmatchedCueCount: 0,
    },
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
  };
  await page.route(materialApi + '/subtitle-ocr', (route) =>
    route.fulfill({ json: { data: task } }),
  );
  await page.route(taskReadRoute(task.id), (route) =>
    route.fulfill({
      json: { data: route.request().url().endsWith('?view=summary') ? taskSummary(task) : task },
    }),
  );

  await page.goto(editUrl);
  const menu = page.locator('.transcript-acquisition-menu');
  await menu.locator('summary').click();
  await menu.getByRole('button', { name: 'Recognize video subtitles again' }).click();
  const dialog = page.getByRole('dialog', { name: 'Recognize on-screen subtitles' });
  const translation = dialog.locator('.acquisition-translation');
  await translation.locator('summary').click();
  await translation.getByRole('radio', { name: /Chinese or bilingual subtitle file/ }).check();
  await selectFile(page, 'Choose subtitle file', 'translation.srt', srt);
  const start = dialog.getByRole('button', { name: 'Start recognition', exact: true });
  await expect(start).toBeEnabled();
  await auditEnglish(page, audit, 'Subtitle recognition and separate translation');
  await start.click();
  const result = page.getByRole('region', { name: 'Translation results' });
  await expect(result).toContainText('Separately imported translations:');
  await auditEnglish(page, audit, 'Subtitle recognition results');
}

async function createSession(page: Page, materialId: string, revisionId: string) {
  const detailResponse = await page.request.get('/api/v1/materials/' + materialId);
  const detail = (await detailResponse.json()).data as MaterialDetail;
  const blanks = detail.segments.map((line, index) => {
    const word = index === 0 ? 'light' : 'wooden';
    const startOffset = line.text.indexOf(word);
    return { segmentId: line.id, startOffset, endOffset: startOffset + word.length };
  });
  const draft = await page.request.post('/api/v1/exercises', {
    data: {
      materialId,
      materialRevisionId: revisionId,
      title: 'Morning at the river',
      segmentIds: detail.segments.map(({ id }) => id),
      blanks,
    },
  });
  expect(draft.ok(), await draft.text()).toBe(true);
  const { id, version } = (await draft.json()).data.exerciseVersion;
  const published = await page.request.post('/api/v1/exercises/' + id + '/publish', {
    data: { expectedVersion: version },
  });
  expect(published.ok(), await published.text()).toBe(true);
  const session = await page.request.post('/api/v1/sessions', { data: { exerciseVersionId: id } });
  expect(session.ok(), await session.text()).toBe(true);
  return (await session.json()).data.session.id as string;
}

for (const { locale, brand, manifest } of [
  { locale: 'en', brand: 'EarScribe', manifest: '/manifest.webmanifest' },
  { locale: 'zh-CN', brand: '听写间', manifest: '/manifest.zh-CN.webmanifest' },
]) {
  test(`browser metadata and app branding in ${locale}`, async ({ page }) => {
    await page.addInitScript((locale) => localStorage.setItem('listening.locale', locale), locale);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page).toHaveTitle(brand);
    await expect(page.locator('.brand-name')).toHaveText(brand);
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', manifest);
    const response = await page.request.get(manifest);
    expect(response.ok()).toBe(true);
    expect(await response.json()).toMatchObject({ lang: locale, name: brand, short_name: brand });
  });
}

test('English interface has no Chinese copy or CJK punctuation across routes, editors and dialogs', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const audit: Audit[] = [];
  await page.addInitScript(() => localStorage.setItem('listening.locale', 'en'));
  const material = await importReadyMaterial(page, materialTitle, transcript);
  const { materialId, revisionId } = material;
  const sessionId = await createSession(page, materialId, revisionId);
  await isolateLibrary(page, materialId);
  await mockDailyPlan(page);
  const screens = [
    ['Dashboard', '/', 'Today', 'phase10-english-dashboard.png'],
    ['Collections', '/collections', 'Collections'],
    ['Daily plan', '/plan', 'Daily plan'],
    ['Reviews', '/reviews', 'Review queue'],
    ['Mistakes', '/errors', 'Mistake history'],
    ['Materials', '/materials', 'Library'],
    ['Local import', '/materials/import', 'Add material', 'phase10-english-local-import.png'],
    ['Discover URL', '/discover?tab=url', 'Add material'],
    ['Discover OCR', '/discover?tab=ocr', 'Add material', 'phase10-english-ocr-import.png'],
    ['Curated sources', '/discover?tab=sources', 'Discover sources'],
    ['Import rules', '/import-rules', 'Import Rule Library'],
    ['Tasks', '/jobs', 'Tasks'],
    ['Setup wizard', '/settings#wizard', 'First-time setup wizard'],
    [
      'Preferences',
      '/settings#preferences',
      'General and study preferences',
      'phase10-english-settings.png',
    ],
    ['Models', '/settings#models', 'AI and document services', 'phase10-english-models.png'],
    ['Components', '/settings#components', 'Extensions and local models'],
    ['Network', '/settings#network', 'Download proxy'],
    ['Storage', '/settings#storage', 'Backup and restore'],
    ['Material overview', '/materials/' + materialId, materialTitle],
    [
      'Unit dictation',
      '/sessions/' + sessionId,
      'Morning at the river',
      'phase10-english-dictation.png',
    ],
  ] as const;
  try {
    for (const [screen, path, heading, image] of screens) {
      await test.step(screen, async () => {
        if (screen === 'Tasks') await mockTaskProgress(page);
        await page.goto(path);
        await expect(
          page.getByRole('heading', { name: heading, exact: true }).first(),
        ).toBeVisible();
        await expect(page.locator('.state-panel:has(.spin)')).toHaveCount(0);
        if (screen === 'Tasks') {
          await expect(
            page.getByRole('progressbar', { name: 'Transcribe in chunks' }),
          ).toBeVisible();
        }
        await auditEnglish(page, audit, screen);
        if (image) await screenshot(page, image);

        if (screen === 'Setup wizard') {
          const wizard = page.locator('#wizard');
          const next = wizard.getByRole('button', { name: 'Next', exact: true });
          await next.click();
          await expect(
            wizard.getByRole('combobox', { name: /Default playback speed/ }),
          ).toBeVisible();
          await auditEnglish(page, audit, 'Setup wizard: study preferences');
          await next.click();
          await expect(
            wizard.getByText('Media tools (FFmpeg / FFprobe)', { exact: true }),
          ).toBeVisible();
          await auditEnglish(page, audit, 'Setup wizard: optional plugins');
          await next.click();
          await expect(
            wizard.getByText('Document parsing (MinerU)', { exact: true }),
          ).toBeVisible();
          await auditEnglish(page, audit, 'Setup wizard: AI services');
          await wizard.getByRole('button', { name: 'Finish setup' }).click();
          await auditEnglish(page, audit, 'Setup wizard: completed');
        } else if (screen === 'Local import') {
          await expect(
            page.getByText('Choose or drop an audio file', { exact: true }),
          ).toBeVisible();
          await expect(
            page.getByText(
              'Up to 256 MB. Import it on its own, then transcribe or add the text later.',
              {
                exact: true,
              },
            ),
          ).toBeVisible();
          await page.getByRole('button', { name: 'Video file', exact: true }).click();
          await expect(
            page.getByText('Choose or drop a video file', { exact: true }),
          ).toBeVisible();
          await auditEnglish(page, audit, 'Local import: video');
        }

        if (screen === 'Discover OCR') {
          const file = await page.evaluateHandle(() => {
            const data = new DataTransfer();
            data.items.add(new File(['mock document'], 'dropped.pdf', { type: 'application/pdf' }));
            return data;
          });
          const zone = page.locator('.file-picker--dropzone');
          await zone.dispatchEvent('dragenter', { dataTransfer: file });
          await expect(zone).toHaveAttribute('data-dragging', 'true');
          await zone.dispatchEvent('drop', { dataTransfer: file });
          await expect(zone.getByText('dropped.pdf')).toBeVisible();
          await zone.getByRole('button', { name: 'Remove selected file' }).click();
          await expect(zone.getByText('dropped.pdf')).toHaveCount(0);
          await selectFile(page, 'Document file', 'sample.pdf', Buffer.from('%PDF-1.4'));
          await auditEnglish(page, audit, 'OCR upload selected');
        } else if (screen === 'Models') {
          await page.getByText('Service URLs and API formats', { exact: true }).click();
          await auditEnglish(page, audit, 'Provider protocol help');
          await page.getByRole('button', { name: 'Add provider', exact: true }).click();
          await expect(page.getByRole('dialog')).toBeVisible();
          await auditEnglish(page, audit, 'Provider dialog');
        } else if (screen === 'Import rules') {
          await page.getByRole('button', { name: 'New rule', exact: true }).click();
          await auditEnglish(page, audit, 'New import rule dialog');
        } else if (screen === 'Material overview') {
          await page.getByRole('button', { name: 'Edit details', exact: true }).click();
          await expect(page.getByRole('dialog')).toBeVisible();
          await auditEnglish(page, audit, 'Material details dialog');
        } else if (screen === 'Unit dictation') {
          const controls = page.getByRole('group', { name: 'Audio controls', exact: true });
          const audio = controls.locator('audio');
          await expect(page.locator('audio[controls], video[controls]')).toHaveCount(0);
          const seek = controls.getByRole('slider', { name: 'Playback position' });
          await expect(seek).toBeEnabled();
          await seek.press('ArrowRight');
          await expect
            .poll(() => audio.evaluate((node) => (node as HTMLMediaElement).currentTime))
            .toBeGreaterThan(0);
          await controls.getByRole('button', { name: 'Play audio' }).click();
          await expect(audio).toHaveJSProperty('paused', false);
          await controls.getByRole('button', { name: 'Pause audio' }).click();
          await expect(audio).toHaveJSProperty('paused', true);
          await controls.getByLabel('Audio options').click();
          await controls.getByRole('button', { name: 'Mute audio' }).click();
          await expect(audio).toHaveJSProperty('muted', true);
          await auditEnglish(page, audit, 'Dictation audio options');
          await controls.getByLabel('Audio options').click();
          await page.getByLabel('Blank 1', { exact: true }).fill('glow');
          await page.getByLabel('Blank 2', { exact: true }).fill('stone');
          await page.getByRole('button', { name: 'Submit unit and review', exact: true }).click();
          await expect(page.locator('.correction-row')).toHaveCount(2);
          await auditEnglish(page, audit, 'Unit review');
        }
      });
    }

    const edit = '/materials/' + materialId + '/edit?revision=' + revisionId;
    await page.goto(edit + '&step=transcript');
    const acquisition = page.locator('.transcript-acquisition-menu');
    await expect(acquisition).toBeVisible();
    await auditEnglish(page, audit, 'Material editor: transcript');
    await acquisition.locator('summary').click();
    await auditEnglish(page, audit, 'Transcript source menu');
    await acquisition.locator('.transcript-acquisition-menu__import button').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const srt = Buffer.from('1\n00:00:00,000 --> 00:00:02,000\nThe river is quiet.\n');
    await selectFile(page, 'Choose subtitles or transcript', 'source.srt', srt);
    await auditEnglish(page, audit, 'Transcript attachment dialog');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Import translations…', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await selectFile(page, 'Choose subtitle file', 'translation.srt', srt);
    await auditEnglish(page, audit, 'Translation source dialog');
    await page.goto(edit + '&step=cloze');
    await expect(page.getByRole('tab').first()).toBeVisible();
    await auditEnglish(page, audit, 'Material editor: manual cloze');
    await page.getByRole('tab').last().click();
    await auditEnglish(page, audit, 'Material editor: automatic cloze');
    await auditSubtitleRecognition(
      page,
      audit,
      materialId,
      revisionId,
      edit + '&step=transcript',
      srt,
    );
  } finally {
    await report(testInfo, audit);
  }
});

async function expectPrimaryContrast(page: Page) {
  await expect
    .poll(async () => {
      const [foreground, background] = await page.locator('.sidebar-create').evaluate((element) => {
        const { color, backgroundColor } = getComputedStyle(element);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d')!;
        return [color, backgroundColor].map((paint) => {
          context.fillStyle = paint;
          context.fillRect(0, 0, 1, 1);
          const rgb = context.getImageData(0, 0, 1, 1).data.slice(0, 3);
          return '#' + Array.from(rgb, (part) => part.toString(16).padStart(2, '0')).join('');
        });
      });
      return contrastRatio(foreground!, background!);
    })
    .toBeGreaterThanOrEqual(4.5);
}

test('palette controls persist, keep accessible contrast, and fit narrow screens', async ({
  page,
}) => {
  await page.goto('/settings#preferences');
  const root = page.locator('html');
  const appearance = page.locator('#appearance');
  await expect.poll(() => root.evaluate((el) => el.scrollWidth)).toBe(1440);
  await expect(root).toHaveAttribute('data-palette', 'pine');
  await expect(appearance.getByRole('button', { name: '松绿工作室' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expectPrimaryContrast(page);
  await screenshot(page, 'phase10-palette-settings-zh.png');
  await page.goto('/discover?tab=ocr');
  await expect(page.getByRole('button', { name: /选择或拖入文件/u })).toBeVisible();
  await screenshot(page, 'phase10-ocr-file-picker-zh.png');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.goto('/');

  const trigger = page.getByRole('button', { name: 'Interface color palette', exact: true });
  const popover = page.getByRole('dialog', { name: 'Interface color palette' });
  await trigger.click();
  await popover.getByRole('button', { name: 'Slate Blue' }).click();
  await expect(root).toHaveAttribute('data-palette', 'slate');
  await expect(page.locator('meta[name=theme-color]')).toHaveAttribute('content', '#f6f8fb');
  await expectPrimaryContrast(page);
  await screenshot(page, 'phase10-palette-popover-slate.png');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await popover.getByRole('button', { name: 'Warm Paper' }).click();
  await expect(root).toHaveAttribute('data-palette', 'sand');
  await expectPrimaryContrast(page);
  await page.getByRole('heading', { name: 'Today', exact: true }).click();
  await expect(popover).toHaveCount(0);
  await mockDailyPlan(page);
  await page.goto('/plan');
  await expect(
    page.getByRole('heading', { name: 'Daily plan', exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText(materialTitle, { exact: true })).toBeVisible();
  await screenshot(page, 'phase10-palette-sand-daily-plan.png');

  await trigger.click();
  await popover.getByRole('button', { name: 'Midnight Dark' }).click();
  await expect(root).toHaveAttribute('data-palette', 'midnight');
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await expectPrimaryContrast(page);
  await page.goto('/settings#models');
  await expect(page.getByRole('heading', { name: 'AI and document services' })).toBeVisible();
  await screenshot(page, 'phase10-palette-midnight-models.png');

  await trigger.click();
  await popover.getByLabel('Custom accent color', { exact: true }).fill('#ffff00');
  await expect
    .poll(() => root.evaluate((el) => el.style.getPropertyValue('--forest')))
    .toBe('#ffff00');
  await page.reload();
  await expect(root).toHaveAttribute('data-palette', 'midnight');
  await expect
    .poll(() => root.evaluate((el) => el.style.getPropertyValue('--on-primary')))
    .toBe('#000000');
  await expectPrimaryContrast(page);
  await trigger.click();
  await expect(popover.getByLabel('Custom accent color', { exact: true })).toHaveValue('#ffff00');
  await popover.getByRole('button', { name: 'Reset to palette default' }).click();
  await expect(popover.getByLabel('Custom accent color', { exact: true })).toHaveValue('#269977');
  await popover.getByRole('link', { name: 'Open appearance settings' }).click();
  await expect(appearance).toBeFocused();
  await appearance.getByRole('button', { name: 'Cobalt' }).click();
  await expect(appearance.getByRole('button', { name: 'Cobalt' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expectPrimaryContrast(page);
  for (const name of ['Indigo Focus', 'Graphite Mono', 'Midnight Dark']) {
    await appearance.getByRole('button', { name, exact: true }).click();
    await expect(appearance.getByRole('button', { name, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expectPrimaryContrast(page);
  }

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => root.evaluate((el) => el.scrollWidth)).toBe(width);
    await trigger.click();
    const bounds = await popover.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await screenshot(page, 'phase10-mobile-' + width + '.png');
    await page.keyboard.press('Escape');
    await page.goto('/discover?tab=ocr');
    await expect(page.locator('.file-picker--dropzone')).toBeVisible();
    await expect.poll(() => root.evaluate((el) => el.scrollWidth)).toBe(width);
    await page.goto('/settings#appearance');
    await expect(appearance).toBeVisible();
  }
});

async function serveBootstrap(page: Page) {
  const bootstrap = new URL('../../apps/desktop/bootstrap/', import.meta.url);
  const origin = 'http://127.0.0.1:49196/';
  const assets = [
    'index.html',
    'startup.js',
    'copy.js',
    'hardware-rules.mjs',
    'appearance-colors.mjs',
    'studio-context-menu.mjs',
    'studio-context-menu.css',
    'design-tokens.css',
    'startup.css',
    'icon.png',
  ];
  await page.route(origin + '**', async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    if (!assets.includes(file)) return route.abort();
    const type = /\.(?:m?js)$/.test(file)
      ? 'text/javascript'
      : file.endsWith('.css')
        ? 'text/css'
        : file.endsWith('.png')
          ? 'image/png'
          : 'text/html';
    return route.fulfill({
      body: await readFile(new URL(file, bootstrap)).catch(() => ''),
      contentType: type,
    });
  });
  return origin;
}

test('desktop setup and startup failures switch to English', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  const audit: Audit[] = [];
  const origin = await serveBootstrap(page);
  await page.addInitScript(() => {
    let locale = 'zh-CN';
    let failed = false;
    let maximized = false;
    Object.defineProperty(window, '__TAURI__', {
      value: {
        core: {
          async invoke(command: string, args?: { locale: string }) {
            if (command === 'set_desktop_locale') {
              locale = args!.locale;
            } else if (command === 'bootstrap_status') {
              return failed
                ? {
                    state: 'failed',
                    locale,
                    message: '本地服务启动失败 (E2E)。',
                    log_path: 'startup.log',
                  }
                : {
                    state: 'setup',
                    locale,
                    default_directory: 'D:\\study',
                    current_directory: 'D:\\study',
                    default_extensions: 'D:\\extensions',
                    current_extensions: 'D:\\extensions',
                  };
            } else if (command.startsWith('inspect_')) {
              return { kind: 'new' };
            } else if (command === 'complete_setup') {
              failed = true;
            } else if (command === 'window_is_maximized') {
              return maximized;
            } else if (command === 'window_toggle_maximize') {
              maximized = !maximized;
              return maximized;
            }
          },
        },
      },
    });
  });
  await page.goto(origin);
  await expect(page.getByRole('heading', { name: '设置听写间' })).toBeVisible();
  await expect(page).toHaveTitle('听写间');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'Set up EarScribe' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Minimize window', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close window', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Maximize window', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Restore window', exact: true })).toBeVisible();
  const advanced = page.locator('#setup-options');
  await expect(advanced).not.toHaveAttribute('open', '');
  await expect(page.getByRole('heading', { name: 'Storage locations' })).toBeInViewport();
  await expect(
    page.getByRole('heading', { name: 'Optional plugins & extensions' }),
  ).toBeInViewport();
  await expect(
    page.getByRole('checkbox', { name: 'Media tools (FFmpeg / FFprobe)' }),
  ).toBeInViewport();
  await expect(
    page.getByRole('checkbox', { name: 'Local speech and subtitle runtime' }),
  ).toBeInViewport();
  await auditEnglish(page, audit, 'Desktop setup');
  await advanced.locator('summary').click();
  await expect(page.getByRole('heading', { name: 'Customize initial preferences' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Start with' })).toBeVisible();
  await auditEnglish(page, audit, 'Desktop setup: initial preferences and start page');
  await page.getByRole('button', { name: 'Skip and use defaults' }).click();
  await expect(page.getByText('The local service could not start (E2E).')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close window', exact: true })).toBeVisible();
  await auditEnglish(page, audit, 'Desktop startup failure');
  await report(testInfo, audit);
});

test('reopened desktop setup keeps custom paths and can only apply or return', async ({
  page,
}, testInfo) => {
  const audit: Audit[] = [];
  const origin = await serveBootstrap(page);
  const actions: string[] = [];
  await page.exposeFunction('recordSetupAction', (command: string) => actions.push(command));
  await page.addInitScript(() => {
    Object.defineProperty(window, '__TAURI__', {
      value: {
        core: {
          async invoke(command: string) {
            if (command === 'bootstrap_status')
              return {
                state: 'setup',
                locale: 'en',
                default_directory: 'C:\\defaults\\study',
                current_directory: 'D:\\my-study',
                default_extensions: 'C:\\defaults\\extensions',
                current_extensions: 'E:\\my-extensions',
                can_return_to_settings: true,
                system_media: true,
              };
            if (command.startsWith('inspect_')) return { kind: 'existing' };
            if (command === 'complete_setup' || command === 'cancel_desktop_setup')
              await (
                window as Window & { recordSetupAction?: (command: string) => Promise<void> }
              ).recordSetupAction?.(command);
          },
        },
      },
    });
  });
  await page.goto(origin);
  await expect(page.getByLabel('Projects and study data')).toHaveValue('D:\\my-study');
  await expect(
    page.getByRole('textbox', { name: 'Extensions and local models', exact: true }),
  ).toHaveValue('E:\\my-extensions');
  await expect(page.getByRole('button', { name: 'Apply settings and restart' })).toBeEnabled();
  await expect(
    page.getByRole('checkbox', { name: 'Media tools (FFmpeg / FFprobe)' }),
  ).toBeDisabled();
  await expect(page.getByText('System FFmpeg and FFprobe are ready to use')).toBeVisible();
  const skip = page.locator('#skip-setup');
  await expect(skip).toBeHidden();
  await auditEnglish(page, audit, 'Desktop setup reopened from Settings');
  await skip.evaluate((button: HTMLButtonElement) => button.click());
  await page.getByRole('button', { name: 'Back to Settings' }).click();
  await expect.poll(() => actions).toEqual(['cancel_desktop_setup']);
  await report(testInfo, audit);
});

test('desktop bootstrap uses the browser language when the host supplies no locale', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'ja-JP' });
  try {
    const page = await context.newPage();
    const origin = await serveBootstrap(page);
    await page.goto(origin);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('EarScribe');
    await expect(page.getByRole('heading', { name: 'EarScribe', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close window', exact: true })).toHaveCount(0);

    await page.addInitScript(() => {
      Object.defineProperty(window, '__TAURI__', {
        value: { core: { invoke: async () => ({ state: 'starting' }) } },
      });
    });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('EarScribe');
    await expect(page.getByText('Starting the local service…', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close window', exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('desktop appearance restores with fresh browser storage and saves through the bridge', async ({
  page,
}) => {
  const saved: unknown[] = [];
  await page.exposeFunction('recordAppearance', (appearance: unknown) => saved.push(appearance));
  await page.addInitScript(() => {
    localStorage.clear();
    Object.defineProperty(window, '__TAURI__', {
      value: {
        core: {
          async invoke(command: string, args: { appearance: unknown }) {
            if (command === 'set_desktop_appearance') {
              await (
                window as Window & {
                  recordAppearance?(value: unknown): Promise<void>;
                }
              ).recordAppearance?.(args.appearance);
            }
          },
        },
      },
    });
  });
  await page.goto('/?platform=windows&locale=en&palette=graphite&accent=%23334455');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-palette', 'graphite');
  await expect
    .poll(() => root.evaluate((el) => el.style.getPropertyValue('--forest')))
    .toBe('#334455');
  await page.getByRole('button', { name: 'Interface color palette', exact: true }).click();
  const popover = page.getByRole('dialog', { name: 'Interface color palette' });
  await popover.getByRole('button', { name: 'Slate Blue' }).click();
  await expect.poll(() => saved).toEqual([{ palette: 'slate', customAccent: '#334455' }]);
  await page.reload();
  await expect(root).toHaveAttribute('data-palette', 'slate');
  await expect
    .poll(() => root.evaluate((el) => el.style.getPropertyValue('--forest')))
    .toBe('#334455');
});
