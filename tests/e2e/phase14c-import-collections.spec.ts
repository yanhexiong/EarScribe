import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { chooseStudioOption } from './studio-controls';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCioAAAAASUVORK5CYII=',
  'base64',
);
const screenshotDirectory = process.env.LISTENING_PHASE14C_SCREENSHOTS;
const data = (value: unknown) => ({ data: value });

async function screenshot(page: Page, filename: string) {
  if (screenshotDirectory)
    await page.screenshot({ path: join(screenshotDirectory, filename), animations: 'disabled' });
}

async function noOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => ({
        actual: document.documentElement.scrollWidth,
        allowed: document.documentElement.clientWidth,
      })),
    )
    .toEqual({ actual: page.viewportSize()!.width, allowed: page.viewportSize()!.width });
  await expect(page.locator('select, datalist')).toHaveCount(0);
}

async function showMissingComponents(page: Page) {
  await page.route('**/api/v1/components/capabilities', async (route) => {
    const response = await route.fetch();
    const result = await response.json();
    for (const capability of result.data) {
      if (['video-import', 'subtitle-ocr', 'local-media', 'local-asr'].includes(capability.id)) {
        capability.status = 'missing';
        for (const dependency of capability.dependencies) {
          dependency.status = 'missing';
          dependency.jobId = null;
        }
      }
    }
    await route.fulfill({ json: result });
  });
}

test('link channel detection and actionable locks survive missing video dependencies', async ({
  page,
}) => {
  await showMissingComponents(page);
  await page.goto('/discover?tab=url');
  const bilibili = page.getByRole('button', { name: /B站/ });
  const youtube = page.getByRole('button', { name: /YouTube/ });
  await expect(bilibili).toHaveAttribute('aria-disabled', 'true');
  await expect(youtube).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByText('需安装组件', { exact: true }).first()).toBeVisible();
  await page.getByLabel('材料链接').fill('https://youtu.be/jNQXAC9IVRw');
  await expect(page.getByRole('combobox', { name: '导入规则' })).toContainText('YouTube');
  await expect(page.getByRole('combobox', { name: '归属合集' })).toContainText('独立材料');
  await youtube.press('Enter');
  await expect(page.locator('.capability-gate')).toContainText('yt-dlp');
  await expect(page.locator('.capability-gate')).toContainText('FFmpeg');
  await screenshot(page, 'phase14c-link-import-channels.png');

  await page.getByRole('button', { name: /视频画面字幕转字幕/ }).press('Space');
  await expect(page.locator('.capability-gate')).toContainText('字幕 OCR 模型');
  await expect(page.getByRole('link', { name: '前往环境管理安装' })).toHaveAttribute(
    'href',
    /\/settings\?component=.*#components/,
  );
  await expect(page.getByRole('button', { name: '立即安装所需组件' })).toBeVisible();
  await screenshot(page, 'phase14c-gated-dependency-prompt.png');
  await expect(page.getByText('网页纯文字内容预览')).toHaveCount(0);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await noOverflow(page);
    if (width === 390) await screenshot(page, 'phase14c-mobile-390.png');
  }
});

test('analysis shows audio metadata without rendering scraped webpage text', async ({ page }) => {
  await page.route('**/api/v1/imports/preview', (route) =>
    route.fulfill({
      json: data({
        url: 'https://example.org/podcast',
        title: 'Daily listening',
        channel: 'podcast',
        text: 'Unwanted plain text from the page body',
        textCharacters: 38,
        contentKind: 'podcast',
        audioUrls: ['https://example.org/track.mp3'],
        parser: 'fixture',
        ruleId: null,
        warnings: [],
      }),
    }),
  );
  await page.goto('/discover?tab=url');
  await page.getByLabel('材料链接').fill('https://example.org/podcast');
  await page.getByRole('button', { name: '分析链接' }).click();
  await expect(page.getByRole('heading', { name: 'Daily listening' })).toBeVisible();
  await expect(page.getByText('1 条媒体链接')).toBeVisible();
  await expect(page.getByText('Unwanted plain text from the page body')).toHaveCount(0);
});

test('installs a missing video setup in place and preserves the import', async ({ page }) => {
  const installed: string[] = [];
  await page.route('**/api/v1/components/capabilities', async (route) => {
    const response = await route.fetch();
    const result = await response.json();
    const video = result.data.find((item: { id: string }) => item.id === 'video-import');
    for (const dependency of video.dependencies) {
      dependency.status = installed.includes(dependency.componentId) ? 'ready' : 'missing';
      dependency.jobId = null;
    }
    video.status = installed.length === video.dependencies.length ? 'ready' : 'missing';
    await route.fulfill({ json: result });
  });
  await page.route(/\/api\/v1\/components\/(yt-dlp|ffmpeg)\/install$/, async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
    installed.push(id);
    await route.fulfill({ status: 202, json: data({ jobId: 'installation-' + id }) });
  });
  await page.route('**/api/v1/jobs/installation-*', (route) =>
    route.fulfill({ json: data({ status: 'succeeded' }) }),
  );

  await page.goto('/discover?tab=url');
  const url = 'https://youtu.be/jNQXAC9IVRw';
  const input = page.getByLabel('材料链接');
  await input.fill(url);
  const youtube = page.getByRole('button', { name: /YouTube/ });
  await expect(youtube).toHaveAttribute('aria-disabled', 'true');
  await youtube.press('Enter');
  await page.getByRole('button', { name: '立即安装所需组件' }).click();
  await expect(page.locator('.capability-gate__status')).toHaveText('就绪');
  await expect(youtube).not.toHaveAttribute('aria-disabled', 'true');
  await expect(input).toHaveValue(url);
  expect(installed).toEqual(['yt-dlp', 'ffmpeg']);
});

test('discovery groups online exam sources, local series and video channels', async ({ page }) => {
  await page.goto('/discover?tab=sources');
  const general = page.getByRole('region', { name: '英语听力' });
  const exams = page.getByRole('region', { name: '官方考试样题' });
  await expect(general.getByRole('button', { name: /ELLLO/ })).toBeVisible();
  await expect(exams.getByRole('button', { name: /IELTS Listening 官方样题/ })).toBeVisible();
  await expect(exams.getByRole('button', { name: /TOEFL iBT Listening 官方样题/ })).toBeVisible();
  const cambridge = page.getByRole('link', { name: '剑桥雅思听力系列' });
  await expect(cambridge).toBeVisible();
  await expect(page.getByRole('link', { name: '托福 TPO 听力' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'B站', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'YouTube', exact: true })).toBeVisible();
  await screenshot(page, 'phase14c-sources-ielts-toefl.png');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(page);
  }
  await cambridge.click();
  await expect(page.getByRole('heading', { name: '剑桥雅思听力系列' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '归属合集' })).toContainText('独立材料');
  await page.getByLabel('选择文件', { exact: true }).setInputFiles({
    name: 'Cam19T4S2.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from('1\n00:00:00,200 --> 00:00:01,000\nWelcome to this practice listening.\n'),
  });
  await expect(page.getByText('Cambridge IELTS 19 · Test 4', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '提交 1 条导入任务' })).toBeEnabled();
  await noOverflow(page);
});

test('collection cover creation, filtering and inline import assignment', async ({ page }) => {
  await page.request.post('/api/v1/collections', {
    data: { title: 'Listening drills', category: 'corpus' },
  });
  await page.request.post('/api/v1/collections', {
    data: { title: 'A listening anthology', category: 'book' },
  });
  await page.goto('/collections');
  await expect(page.getByRole('heading', { name: '合集', exact: true })).toBeVisible();
  await expect(page.locator('main')).not.toContainText('书架');
  await page.getByRole('button', { name: '语料库 / 专项语料', exact: true }).click();
  await expect(page.getByRole('link', { name: /Listening drills/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /A listening anthology/ })).toHaveCount(0);
  await page.getByRole('button', { name: '新建合集', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建合集' });
  await dialog.getByLabel('合集名称').fill('The Sunday listening room');
  await chooseStudioOption(dialog.getByRole('combobox', { name: '分类' }), 'creator_video');
  await expect(dialog.getByTestId('collection-cover-preview')).toContainText(
    'The Sunday listening room',
  );
  await expect(dialog.getByRole('button', { name: '自定义封面' })).toBeVisible();
  await screenshot(page, 'phase14c-collections-cover-import.png');
  await dialog.getByRole('button', { name: '自定义封面' }).click();
  await dialog
    .getByLabel('上传封面')
    .setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: png });
  await expect(dialog.getByTestId('collection-cover-preview').locator('img')).toBeVisible();
  await dialog.getByRole('button', { name: '创建合集' }).click();
  await expect(page).toHaveURL(/\/collections\/shelf_/);
  await expect(page.getByRole('heading', { name: 'The Sunday listening room' })).toBeVisible();
  const createdId = new URL(page.url()).pathname.split('/').at(-1);
  const record = (await (await page.request.get('/api/v1/collections/' + createdId)).json()).data;
  expect(record.shelf).toMatchObject({ category: 'creator_video', cover: { mode: 'custom' } });
  const image = await page.request.get('/api/v1/media/' + record.shelf.cover.mediaId);
  expect(await image.body()).toEqual(png);

  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('Targeted passage');
  await page.getByLabel('粘贴文字或字幕').fill('This is a targeted listening exercise.');
  await expect(page.getByRole('combobox', { name: '归属合集' })).toContainText('独立材料');
  await page.getByRole('button', { name: '新建合集', exact: true }).click();
  const quick = page.getByRole('dialog', { name: '新建合集' });
  await quick.getByLabel('合集名称').fill('Quick collection');
  await quick.getByRole('button', { name: '创建合集' }).click();
  await expect(page.getByLabel('材料标题')).toHaveValue('Targeted passage');
  await expect(page.getByRole('combobox', { name: '归属合集' })).toContainText('Quick collection');
  await page.getByRole('button', { name: '创建并开始解析' }).click();
  await expect(page).toHaveURL(/\/jobs\?task=/);
  const shelves = (await (await page.request.get('/api/v1/collections')).json()).data;
  const id = shelves.find((shelf: { title: string }) => shelf.title === 'Quick collection').id;
  await expect
    .poll(
      async () => (await (await page.request.get('/api/v1/collections/' + id)).json()).data.entries,
    )
    .toMatchObject([{ title: 'Targeted passage', availability: 'pending_publication' }]);

  await page.goto('/materials/import');
  await page.getByLabel('材料标题').fill('Standalone passage');
  await page.getByLabel('粘贴文字或字幕').fill('This passage stands on its own.');
  const request = page.waitForRequest(
    (value) => value.url().endsWith('/api/v1/imports/local') && value.method() === 'POST',
  );
  await page.getByRole('button', { name: '创建并开始解析' }).click();
  expect((await request).postData()).toMatch(/name="collectionId"\r\n\r\n\r\n/);
});

test('Phase 14C navigation and gates contain no CJK interface copy in English', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('listening.locale', 'en'));
  await showMissingComponents(page);
  for (const [path, title] of [
    ['/discover?tab=url', 'Add material'],
    ['/discover?tab=ocr', 'Add material'],
    ['/materials/import', 'Add material'],
    ['/collections', 'Collections'],
    ['/import-rules', 'Import Rule Library'],
    ['/discover?tab=sources', 'Discover sources'],
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    if (path.includes('tab=url')) {
      await expect(
        page.getByRole('button', { name: /Extract on-screen subtitles/ }),
      ).toHaveAttribute('aria-disabled', 'true');
      await page.getByRole('button', { name: /Extract on-screen subtitles/ }).press('Enter');
      await expect(page.locator('.capability-gate')).toContainText('Subtitle OCR model');
    }
    const visibleUi = await page.locator('main').innerText();
    expect(visibleUi).not.toMatch(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u);
    await expect(page.locator('select, datalist')).toHaveCount(0);
  }
});
