import { expect, test } from '@playwright/test';

test('the installable shell opens a route offline without caching study APIs', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const manifest = await page.request.get('/manifest.webmanifest');
  expect(manifest.ok()).toBe(true);
  expect(await manifest.json()).toMatchObject({
    display: 'standalone',
    start_url: '/',
    icons: expect.arrayContaining([
      expect.objectContaining({ sizes: '192x192' }),
      expect.objectContaining({ sizes: '512x512' }),
    ]),
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      timeout: 15_000,
    })
    .toBe(true);
  const shellEntries = await page.evaluate(async () => {
    const names = (await caches.keys()).filter((name) => name.startsWith('listening-shell-'));
    const entries = await Promise.all(
      names.map(async (name) =>
        (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname),
      ),
    );
    return entries.flat();
  });
  expect(shellEntries).toContain('/index.html');
  expect(shellEntries.some((path) => path.startsWith('/assets/'))).toBe(true);
  expect(shellEntries.some((path) => path.startsWith('/api/'))).toBe(false);
  await context.setOffline(true);
  await page.goto('/settings#connection');
  await expect(page.getByRole('heading', { name: '服务连接与多端接入' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '常用页面' })).toBeVisible();
});
