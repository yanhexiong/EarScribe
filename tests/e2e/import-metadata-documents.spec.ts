import { expect, test, type Page } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';

test.use({ actionTimeout: 10000 });

test('document and media imports provide targeted setup links in both languages', async ({
  page,
}) => {
  await mockCapabilities(page, { media: 'missing', document: 'configuration_required' });
  await page.goto('/discover?tab=url');
  const youtube = page.getByRole('button', { name: /YouTube/ });
  await expect(youtube).toBeVisible();
  await youtube.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: '前往环境管理安装' })).toHaveAttribute(
    'href',
    '/settings?component=ffmpeg#components',
  );
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Install in Extensions' })).toBeVisible();
  await page.getByRole('button', { name: 'Simplified Chinese', exact: true }).click();
  await page.goto('/discover?tab=ocr');
  await expect(page.getByLabel('文档文件')).toBeEnabled();
  const submit = page.getByRole('button', { name: /提交文档解析任务/ });
  await expect(submit).toHaveAttribute('aria-disabled', 'true');
  await submit.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: '配置服务' })).toHaveAttribute(
    'href',
    '/settings#mineru',
  );
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByRole('link', { name: 'Configure service' }).click();
  await expect(page).toHaveURL(/\/settings#mineru$/);
  const card = page.locator('#mineru');
  await expect(card).toBeFocused();
  await expect(card).toBeInViewport();
  await expect(card.locator('details').first()).toHaveAttribute('open', '');
});

async function mockCapabilities(
  page: Page,
  status: {
    media: 'ready' | 'missing';
    document: 'ready' | 'configuration_required';
  },
) {
  await page.route('**/api/v1/components/capabilities', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'video-import',
            title: '视频导入',
            status: status.media,
            settingsPath: '/settings#components',
            dependencies: [
              {
                id: 'ffmpeg',
                title: 'FFmpeg / FFprobe',
                componentId: 'ffmpeg',
                status: status.media,
              },
            ],
          },
          {
            id: 'document-ocr',
            title: '文档 OCR',
            status: status.document,
            settingsPath: '/settings#mineru',
            dependencies: [{ id: 'mineru', title: 'MinerU 文档解析', status: status.document }],
          },
        ],
      },
    }),
  );
}

function previewResponse(input: {
  url: string;
  title: string;
  contentKind?: 'webpage' | 'video_metadata';
}) {
  return {
    data: {
      url: input.url,
      title: input.title,
      text: input.contentKind === 'video_metadata' ? '' : 'A short lesson transcript.',
      textCharacters: input.contentKind === 'video_metadata' ? 0 : 28,
      contentKind: input.contentKind ?? 'webpage',
      audioUrls: [],
      parser: input.contentKind === 'video_metadata' ? 'youtube metadata' : 'readability',
      ruleId: null,
      warnings:
        input.contentKind === 'video_metadata'
          ? ['已读取视频标题和字幕目录；预览不会下载视频或音频。']
          : [],
    },
  };
}

test('web metadata title is automatic, manual title wins, and the import panel fits mobile widths', async ({
  page,
}) => {
  const imports: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/imports/preview', async (route) => {
    const body = route.request().postDataJSON() as { url: string };
    await route.fulfill({
      json: previewResponse({ url: body.url, title: 'Automatically scraped title' }),
    });
  });
  await page.route('**/api/v1/imports/url', async (route) => {
    imports.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ status: 202, json: { data: { jobId: 'url-fixture' } } });
  });
  await page.goto('/discover?tab=url');

  await page.getByLabel('材料链接', { exact: true }).fill('https://example.com/story');
  await expect(page.getByRole('region', { name: '链接分析结果' })).toHaveCount(0);
  await page.getByRole('button', { name: '分析链接', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Automatically scraped title' })).toBeVisible();
  await page.getByText('更多链接选项', { exact: true }).click();
  await expect(page.getByLabel('材料标题（可选）')).toHaveValue('');
  await page.getByLabel('材料标题（可选）').fill('My selected title');
  await page.getByRole('button', { name: '创建导入任务', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\?task=/u);
  expect(imports[0]).toMatchObject({
    url: 'https://example.com/story',
    title: 'My selected title',
  });

  await page.goto('/discover?tab=url');
  await page.getByLabel('材料链接', { exact: true }).fill('https://example.com/untitled-lesson');
  await page.getByRole('button', { name: '分析链接', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Automatically scraped title' })).toBeVisible();
  await page.getByRole('button', { name: '创建导入任务', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\?task=/u);
  expect(imports[1]).not.toHaveProperty('title');

  await page.goto('/discover?tab=url');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
  }
});

test('video metadata preview ignores stale URLs and preserves a hand-entered title', async ({
  page,
}) => {
  await mockCapabilities(page, { media: 'ready', document: 'ready' });
  let releaseFirst!: () => void;
  let firstStarted!: () => void;
  const firstRequest = new Promise<void>((resolve) => {
    firstStarted = resolve;
  });
  const blockedFirst = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const imports: Array<Record<string, unknown>> = [];

  await page.route('**/api/v1/imports/preview', async (route) => {
    const body = route.request().postDataJSON() as { url: string; kind: string };
    if (body.url === 'https://example.com/old-story') {
      firstStarted();
      await blockedFirst;
      await route.fulfill({
        json: previewResponse({ url: body.url, title: 'Stale old title' }),
      });
      return;
    }
    if (body.url.includes('youtube.com')) {
      await route.fulfill({
        json: previewResponse({
          url: body.url,
          title: 'Current video title',
          contentKind: 'video_metadata',
        }),
      });
      return;
    }
    await route.fulfill({ json: previewResponse({ url: body.url, title: 'Fresh page title' }) });
  });
  await page.route('**/api/v1/imports/url', async (route) => {
    imports.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ status: 202, json: { data: { jobId: 'video-fixture' } } });
  });
  await page.goto('/discover?tab=url');

  await page.getByLabel('材料链接', { exact: true }).fill('https://example.com/old-story');
  await page.getByRole('button', { name: '分析链接', exact: true }).click();
  await firstRequest;
  await page
    .getByLabel('材料链接', { exact: true })
    .fill('https://www.youtube.com/watch?v=current-video');
  await page.getByRole('button', { name: '分析链接', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Current video title' })).toBeVisible();
  await expect(page.getByText('已读取视频信息')).toBeVisible();
  releaseFirst();
  await expect(page.getByRole('heading', { name: 'Current video title' })).toBeVisible();
  await expect(page.getByText('Stale old title', { exact: true })).toHaveCount(0);

  await page.getByText('更多链接选项', { exact: true }).click();
  await page.getByLabel('材料标题（可选）').fill('Handwritten video title');
  await page
    .getByLabel('材料链接', { exact: true })
    .fill('https://www.youtube.com/watch?v=next-video');
  await page.getByRole('button', { name: '分析链接', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Handwritten video title' })).toBeVisible();
  await expect(page.getByLabel('材料标题（可选）')).toHaveValue('Handwritten video title');
  await page.getByRole('button', { name: '创建导入任务', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\?task=/u);
  expect(imports[0]).toMatchObject({ title: 'Handwritten video title' });
});

test('document parsing submits OCR Pipeline and VLM modes selected for each task', async ({
  page,
}) => {
  const modes: string[] = [];
  await mockCapabilities(page, { media: 'ready', document: 'ready' });
  await page.route('**/api/v1/imports/ocr', async (route) => {
    const body = route.request().postDataBuffer()?.toString() ?? '';
    const mode = body.match(/name="parseMode"\r\n\r\n([^\r\n]+)/u)?.[1];
    if (mode) modes.push(mode);
    await route.fulfill({ status: 202, json: { data: { jobId: `doc-${mode}` } } });
  });
  await page.route(
    (url) => url.pathname === '/api/v1/jobs' && url.search === '',
    (route) => route.fulfill({ json: { data: [] } }),
  );

  await page.goto('/discover?tab=ocr');
  await page.getByText('微调本次参数', { exact: true }).click();
  const mode = page.getByLabel('本次解析方式');
  await expect(mode).toBeVisible();

  await chooseStudioOption(mode, 'ocr');
  await page.getByLabel('文档文件').setInputFiles({
    name: 'lesson.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-fixture'),
  });
  await page.getByRole('button', { name: '提交文档解析任务', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\?task=/u);
  expect(modes[0]).toBe('ocr');

  await page.goto('/discover?tab=ocr');
  await page.getByText('微调本次参数', { exact: true }).click();
  await chooseStudioOption(page.getByLabel('本次解析方式'), 'vlm');
  await page.getByLabel('文档文件').setInputFiles({
    name: 'lesson-vlm.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-fixture'),
  });
  await page.getByRole('button', { name: '提交文档解析任务', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\?task=/u);
  expect(modes).toEqual(['ocr', 'vlm']);
});
