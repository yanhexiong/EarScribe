import { test, expect } from '@playwright/test';
import { acceptStudioConfirmation, chooseStudioOption } from './studio-controls';

test.use({ actionTimeout: 10000 });

test('import rules persist and an analyzed podcast keeps the selected rule and episode', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const nav = page.getByRole('navigation', { name: '材料来源与设置' });
  await page.goto('/discover');
  await nav.getByRole('link', { name: '导入规则库', exact: true }).click();
  await page.getByRole('button', { name: '新建规则', exact: true }).click();
  const create = page.getByRole('dialog', { name: '新建导入规则' });
  await create.getByLabel('规则名称', { exact: true }).fill('我的节目正文');
  await create.getByLabel('匹配域名', { exact: true }).fill('example.com');
  await chooseStudioOption(create.getByRole('combobox', { name: '来源渠道' }), 'podcast');
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/import-rules') && response.request().method() === 'POST',
  );
  await create.getByRole('button', { name: '保存规则', exact: true }).click();
  const ruleId = (await (await created).json()).data.id as string;
  const rule = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: '我的节目正文', exact: true }) });
  await expect(rule).toContainText('自定义');
  await rule.getByRole('button', { name: '停用 我的节目正文', exact: true }).click();
  await expect(rule).toContainText('已禁用');
  await page.reload();
  await page.getByLabel('搜索规则').fill('我的节目正文');
  await expect(rule).toContainText('已禁用');
  await rule.getByRole('button', { name: '启用 我的节目正文', exact: true }).click();
  await expect(rule).toContainText('已启用');
  await rule.getByRole('button', { name: '编辑 我的节目正文', exact: true }).click();
  const edit = page.getByRole('dialog', { name: '编辑导入规则' });
  await expect(edit.getByLabel('匹配域名')).toHaveValue('example.com');
  await edit.getByLabel('说明', { exact: true }).fill('节目与配套原文。');
  await edit.getByRole('button', { name: '保存规则', exact: true }).click();
  await expect(rule).toContainText('节目与配套原文。');
  await rule.getByRole('button', { name: '复制 我的节目正文', exact: true }).click();
  const copy = page.getByRole('dialog', { name: '复制导入规则' });
  await copy.getByLabel('规则名称').fill('我的节目正文副本');
  await copy.getByRole('button', { name: '复制规则', exact: true }).click();
  const copiedRule = page.getByRole('listitem').filter({
    has: page.getByRole('heading', { name: '我的节目正文副本', exact: true }),
  });
  const deleteCopy = copiedRule.getByRole('button', { name: '删除 我的节目正文副本', exact: true });
  await expect(copiedRule).toContainText('节目与配套原文。');
  await deleteCopy.click();
  await acceptStudioConfirmation(deleteCopy);
  await expect(copiedRule).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
  await page.screenshot({
    path: info.outputPath('discovery-rules-mobile.png'),
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 1440, height: 1000 });

  await page.route('**/api/v1/components/capabilities', (route) =>
    route.fulfill({
      json: { data: [{ id: 'local-media', status: 'ready', dependencies: [] }] },
    }),
  );
  await page.route('**/api/v1/imports/detect', async (route) => {
    const { url } = route.request().postDataJSON();
    await route.fulfill({ json: { data: { url, channel: 'podcast', kind: 'web', ruleId } } });
  });
  const episodes = [
    { title: 'Episode One', audioUrl: 'https://example.com/one.mp3', description: '' },
    {
      title: 'Episode Two',
      audioUrl: 'https://example.com/two.mp3',
      transcriptUrl: 'https://example.com/two.vtt',
      description: '',
    },
  ];
  const previewRequests: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/imports/preview', async (route) => {
    const request = route.request().postDataJSON() as Record<string, unknown>;
    previewRequests.push(request);
    await route.fulfill({
      json: {
        data: {
          url: request.url,
          title: 'Reading together',
          text: '<img src=x onerror=alert(1)> We read together.',
          textCharacters: 45,
          audioUrls: episodes.map((episode) => episode.audioUrl),
          episodes,
          contentKind: 'podcast',
          channel: 'podcast',
          parser: 'podcast-feed',
          importRuleId: ruleId,
          warnings: [],
        },
      },
    });
  });
  await page.goto('/discover?tab=url');
  const source = page.getByLabel('材料链接', { exact: true });
  const ruleSelect = page.getByRole('combobox', { name: '导入规则', exact: true });
  const analysis = page.getByRole('region', { name: '链接分析结果' });
  const analyze = page.getByRole('button', { name: '分析链接', exact: true });
  await source.fill('https://example.com/feed.xml');
  await expect(ruleSelect).toContainText('自动匹配 · 我的节目正文');
  await chooseStudioOption(ruleSelect, ruleId);
  await analyze.click();
  await expect(analysis.getByRole('heading', { name: 'Reading together' })).toBeVisible();
  expect(previewRequests).toEqual([
    expect.objectContaining({
      url: 'https://example.com/feed.xml',
      kind: 'auto',
      importRuleId: ruleId,
    }),
  ]);
  await expect(analysis).not.toContainText('<img src=x onerror=alert(1)>');
  await expect(analysis.locator('img')).toHaveCount(0);
  await chooseStudioOption(
    analysis.getByRole('combobox', { name: '播客单集' }),
    episodes[1]!.audioUrl,
  );

  await source.fill('https://example.com/other.xml');
  await expect(analysis).toHaveCount(0);
  await source.fill('https://example.com/feed.xml');
  await expect(ruleSelect).toContainText('自动匹配 · 我的节目正文');
  await chooseStudioOption(ruleSelect, ruleId);
  await analyze.click();
  await expect(analysis.getByRole('combobox', { name: '播客单集' })).toContainText('Episode One');
  await chooseStudioOption(
    analysis.getByRole('combobox', { name: '播客单集' }),
    episodes[1]!.audioUrl,
  );
  await page.screenshot({ path: info.outputPath('discovery-desktop.png'), fullPage: true });
  await page.route('**/api/v1/imports/url', async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      url: 'https://example.com/feed.xml',
      kind: 'auto',
      importRuleId: ruleId,
      title: 'Episode Two',
      audioUrl: episodes[1]!.audioUrl,
      transcriptUrl: episodes[1]!.transcriptUrl,
    });
    await route.fulfill({ status: 202, json: { data: { jobId: 'fixture' } } });
  });
  await page.getByRole('button', { name: '创建导入任务', exact: true }).click();
  await expect(page).toHaveURL(/\/jobs\?task=fixture$/);
  expect(errors).toEqual([]);
  expect((await page.request.delete('/api/v1/import-rules/' + ruleId)).ok()).toBe(true);
});

test('discovery uploads and document parsing require configuration and submit the chosen file', async ({
  page,
}) => {
  let ocrReady = false;
  await page.route('**/api/v1/components/capabilities', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'document-ocr',
            title: '文档 OCR',
            status: ocrReady ? 'ready' : 'configuration_required',
            dependencies: [],
            settingsPath: '/settings#mineru',
          },
        ],
      },
    }),
  );
  let submissions = 0;
  await page.route('**/api/v1/imports/ocr', async (route) => {
    submissions++;
    const body = route.request().postDataBuffer()!.toString();
    expect(body).toContain('filename="page.pdf"');
    expect(body).toContain('name="document"');
    expect(body).not.toContain('apiKey');
    await route.fulfill({ status: 202, json: { data: { jobId: 'ocr-fixture' } } });
  });
  const nav = page.getByRole('navigation', { name: '材料来源与设置' });
  await page.goto('/discover');
  const local = nav.getByRole('link', { name: '本地文件导入', exact: true });
  await local.click();
  await expect(page).toHaveURL(/\/materials\/import$/);
  await expect(local).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('textbox', { name: '材料标题' })).toBeVisible();
  const ocr = nav.getByRole('link', { name: '扫描件与文档 OCR', exact: true });
  await ocr.click();
  await expect(ocr).toHaveAttribute('aria-current', 'page');
  const submit = page.getByRole('button', { name: /^提交文档解析任务/ });
  await expect(submit).toHaveAttribute('aria-disabled', 'true');
  await submit.dispatchEvent('click');
  await expect(page.getByRole('link', { name: '配置服务', exact: true })).toHaveAttribute(
    'href',
    '/settings#mineru',
  );
  expect(submissions).toBe(0);

  ocrReady = true;
  await page.reload();
  await expect(submit).toBeEnabled();
  await page.getByLabel('文档文件').setInputFiles({
    name: 'page.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7 fixture'),
  });
  await submit.click();
  await expect(page).toHaveURL(/\/jobs\?task=ocr-fixture$/);
  expect(submissions).toBe(1);
});

test('a failed link analysis and source refresh link to download proxy settings', async ({
  page,
}) => {
  const timeout = {
    status: 504,
    json: { error: { code: 'external_error', message: '来源请求超时。' } },
  };
  await page.route('**/api/v1/imports/preview', (route) => route.fulfill(timeout));
  await page.route('**/api/v1/sources/elllo/refresh', (route) => route.fulfill(timeout));
  await page.route('**/api/v1/sources', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'elllo',
            title: 'ELLLO',
            description: 'Fixture source',
            color: 'mint',
            ruleRevision: 1,
          },
        ],
      },
    }),
  );
  await page.route('**/api/v1/sources/elllo/candidates', (route) =>
    route.fulfill({ json: { data: [] } }),
  );
  await page.goto('/discover?tab=url');
  await page.getByLabel('材料链接', { exact: true }).fill('https://example.com/story');
  await page.getByRole('button', { name: '分析链接', exact: true }).click();
  const proxyLink = page.getByRole('link', { name: '检查下载代理设置', exact: true });
  await expect(page.getByRole('alert').filter({ hasText: '来源请求超时。' })).toBeVisible();
  await expect(proxyLink).toHaveAttribute('href', '/settings#network');
  await page
    .getByRole('navigation', { name: '材料来源与设置' })
    .getByRole('link', { name: '精选来源', exact: true })
    .click();
  await page.getByRole('button', { name: '刷新目录', exact: true }).click();
  await expect(proxyLink).toHaveAttribute('href', '/settings#network');
  await proxyLink.click();
  await expect(page).toHaveURL(/\/settings#network$/);
  await expect(page.getByRole('region', { name: '下载代理', exact: true })).toBeInViewport();
  await expect(page.getByRole('region', { name: '下载代理', exact: true })).toBeFocused();
});
