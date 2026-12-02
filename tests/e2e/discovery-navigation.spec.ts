import { expect, test, type Page } from '@playwright/test';
import type { AudioProcessingConfig, TextProcessingConfig } from '@listening/contracts';
import type { SourceMetadata } from '../../apps/web/src/api/types';
import { routeFeatureReadiness } from './model-settings-fixtures';

const sources: SourceMetadata[] = [
  {
    id: 'elllo',
    title: 'ELLLO',
    subtitle: 'English Listening Lesson Library Online',
    description: '英语听力课程与对话。',
    color: 'coral',
    ruleRevision: 1,
  },
  {
    id: 'british-council',
    title: 'British Council',
    subtitle: 'LearnEnglish listening',
    description: '分级英语听力练习。',
    color: 'mint',
    ruleRevision: 1,
  },
  {
    id: 'ielts_listening',
    title: 'IELTS Listening',
    subtitle: 'Official samples',
    description: '官方考试样题。',
    color: 'coral',
    ruleRevision: 1,
  },
];

const candidates = [
  {
    id: 'fixture-lesson',
    sourceId: 'elllo',
    sourceItemId: 'fixture-lesson',
    title: 'A Short Listening Lesson',
    summary: 'A fixture served locally by the browser test.',
    sourceUrl: 'https://example.test/listening',
  },
];

const audio: AudioProcessingConfig = {
  enabled: true,
  minSilenceMs: 3000,
  noiseDb: -40,
  paddingMs: 200,
  defaultAction: 'skip',
};

const textProcessing: TextProcessingConfig = {
  schemaVersion: 1,
  version: 1,
  maxSentenceWords: 25,
  splitOnCommas: true,
  audio,
  rules: [
    {
      id: 'speaker-heading',
      name: '将说话人标题转为元数据',
      enabled: true,
      scope: 'segment_start',
      match: { type: 'speaker_header' },
      metadataKey: 'speaker',
    },
  ],
};

interface SourceRequests {
  profiles: number;
  candidates: string[];
  refreshes: string[];
}

async function mockLocalApis(page: Page) {
  const requests: SourceRequests = { profiles: 0, candidates: [], refreshes: [] };

  await page.route(/\/api\/v1\/sources$/, async (route) => {
    requests.profiles += 1;
    await route.fulfill({ json: { data: sources, requestId: 'fixture' } });
  });
  await page.route(/\/api\/v1\/sources\/([^/]+)\/candidates$/, async (route) => {
    const sourceId = new URL(route.request().url()).pathname.split('/').at(-2) ?? '';
    requests.candidates.push(sourceId);
    const items = sourceId === 'elllo' ? candidates : [];
    await route.fulfill({ json: { data: items, requestId: 'fixture' } });
  });
  await page.route(/\/api\/v1\/sources\/([^/]+)\/refresh$/, async (route) => {
    const sourceId = new URL(route.request().url()).pathname.split('/').at(-2) ?? '';
    requests.refreshes.push(sourceId);
    await route.fulfill({ json: { data: {}, requestId: 'fixture' } });
  });
  await page.route('**/api/v1/text-processing', (route) =>
    route.fulfill({ json: { data: textProcessing, requestId: 'fixture' } }),
  );
  await routeFeatureReadiness(page, { documentParser: false });

  return requests;
}

test('only the selected sources tab requests candidate data, and source navigation supports back and legacy links', async ({
  page,
}) => {
  const requests = await mockLocalApis(page);
  await page.goto('/discover?tab=url');

  for (const tab of ['本地文件导入', '扫描件与文档 OCR']) {
    await page.getByRole('link', { name: tab, exact: true }).click();
    await expect(page.locator('.source-feature, .candidate-list')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '刷新目录', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '导入规则库', exact: true })).toBeVisible();
    expect(requests.profiles).toBe(0);
    expect(requests.candidates).toEqual([]);
  }

  await page.getByRole('link', { name: '从链接导入', exact: true }).click();
  await expect(page.getByRole('link', { name: '导入规则库', exact: true })).toBeVisible();
  expect(requests.profiles).toBe(0);
  expect(requests.candidates).toEqual([]);

  await page.getByRole('link', { name: '精选来源', exact: true }).click();
  await expect(page.getByRole('link', { name: '导入规则库', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/tab=sources/);
  await expect(
    page.getByRole('region', { name: '英语听力' }).getByRole('button', { name: /ELLLO/ }),
  ).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: '官方考试样题' })
      .getByRole('button', { name: /IELTS Listening/ }),
  ).toBeVisible();
  expect(requests.candidates).not.toContain('ielts_listening');
  await expect(page.getByRole('heading', { name: 'ELLLO 候选材料' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'A Short Listening Lesson' })).toBeVisible();
  await expect(page.getByRole('button', { name: '刷新目录', exact: true })).toBeVisible();
  expect(requests.profiles).toBeGreaterThan(0);
  expect(requests.candidates).toContain('elllo');

  await page.getByRole('button', { name: '刷新目录', exact: true }).click();
  await expect.poll(() => requests.refreshes.length).toBe(1);
  await expect.poll(() => requests.candidates.length).toBeGreaterThan(1);

  await page.getByRole('link', { name: '从链接导入', exact: true }).click();
  await expect(page.locator('.source-feature, .candidate-list')).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/tab=sources/);
  await expect(page.getByRole('heading', { name: 'A Short Listening Lesson' })).toBeVisible();

  await page.goto('/discover?source=elllo');
  await expect(page.getByRole('link', { name: '精选来源', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.locator('.source-feature').filter({ hasText: 'ELLLO' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(new URL(page.url()).searchParams.get('source')).toBe('elllo');

  await page.goto('/discover?tab=upload');
  await expect(page).toHaveURL(/\/materials\/import$/);
  await expect(
    page.getByRole('navigation', { name: '材料来源与设置' }).getByRole('link'),
  ).toHaveCount(5);
});

test('legacy rules and cleanup links still open their dedicated management surfaces', async ({
  page,
}) => {
  const requests = await mockLocalApis(page);
  await page.goto('/discover?tab=rules');
  await expect(page).toHaveURL(/\/import-rules$/);
  const rules = page.getByRole('region', { name: '导入规则库' });
  await expect(
    rules.getByRole('heading', { name: 'B站英语 / 双语学习视频', exact: true }),
  ).toBeVisible();
  await expect(rules.getByRole('button', { name: '新建规则', exact: true })).toBeVisible();
  await expect(rules.getByRole('searchbox', { name: '搜索规则' })).toBeVisible();
  const cleanupSection = page.locator('.processing-defaults-cleanup');
  await expect(cleanupSection).toHaveCount(0);

  await page.goto('/discover?tab=rules&rules=cleanup');
  await expect(page).toHaveURL(/\/settings#text-processing$/);
  await expect(page.locator('#text-processing')).toBeFocused();
  await expect(cleanupSection).not.toHaveAttribute('open', '');
  await cleanupSection.locator('summary').click();
  await expect(page.getByRole('region', { name: '开场内容清洗规则', exact: true })).toBeVisible();
  await expect(cleanupSection).toHaveAttribute('open', '');
  expect(requests.profiles).toBe(0);
  expect(requests.candidates).toEqual([]);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
  }
});
