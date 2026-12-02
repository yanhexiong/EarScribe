import { expect, test } from '@playwright/test';

test('settings and material page chunks load only after navigation', async ({ page }) => {
  const scripts = new Set<string>();
  await page.route('**/api/v1/stats', (route) =>
    route.fulfill({ json: { data: { dueReviewCount: 0 }, requestId: 'lazy-test' } }),
  );
  await page.route('**/api/v1/settings', (route) =>
    route.fulfill({
      json: {
        data: {
          preferences: {
            playbackRate: 1,
            reviewBatchSize: 10,
            defaultClozeRatio: 0.2,
            autoSave: true,
          },
        },
        requestId: 'lazy-test',
      },
    }),
  );
  await page.route('**/api/v1/backups', (route) =>
    route.fulfill({ json: { data: [], requestId: 'lazy-test' } }),
  );
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({ json: { data: [], requestId: 'lazy-test' } }),
  );
  await page.route('**/api/v1/local-speech', (route) =>
    route.fulfill({
      json: {
        data: {
          downloadSource: 'https://huggingface.co',
          pythonIndex: null,
          runtime: { configured: false, reason: '未配置' },
          models: [],
        },
        requestId: 'lazy-test',
      },
    }),
  );
  await page.route('**/api/v1/materials', (route) =>
    route.fulfill({ json: { data: [], requestId: 'lazy-test' } }),
  );

  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('.js')) scripts.add(url.pathname);
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: '今日', exact: true })).toBeVisible();
  const homeScripts = new Set(scripts);
  expect(homeScripts.size).toBeGreaterThan(0);

  await page
    .getByRole('navigation', { name: '工作台导航' })
    .getByRole('link', { name: '设置', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await expect.poll(() => scripts.size).toBeGreaterThan(homeScripts.size);
  const settingsScripts = new Set(scripts);

  await page
    .getByRole('navigation', { name: '材料中心导航' })
    .getByRole('link', { name: '材料库' })
    .click();
  await expect(page.getByRole('heading', { name: '材料库' })).toBeVisible();
  await expect.poll(() => scripts.size).toBeGreaterThan(settingsScripts.size);
});
