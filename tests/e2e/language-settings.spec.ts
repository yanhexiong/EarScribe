import { expect, test } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';

for (const systemLocale of ['en-US', 'ja-JP', 'zh-CN'] as const) {
  const chinese = systemLocale === 'zh-CN';
  test(`starts in the default language for ${systemLocale} and keeps the chosen override`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({ locale: systemLocale, baseURL });
    try {
      const page = await context.newPage();
      await page.goto('/');
      const root = page.locator('html');
      const navigation = page.getByRole('navigation', {
        name: chinese ? '学习导航' : 'Study navigation',
      });
      await expect(root).toHaveAttribute('lang', chinese ? 'zh-CN' : 'en');
      await expect(
        navigation.getByRole('link', { name: chinese ? '今日' : 'Today' }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: chinese ? '今日' : 'Today', exact: true }),
      ).toBeVisible();
      await expect(page.locator('.window-controls')).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem('listening.locale'))).toBeNull();

      await page
        .getByRole('button', { name: chinese ? 'English' : 'Simplified Chinese', exact: true })
        .click();
      const override = chinese ? 'en' : 'zh-CN';
      await expect(root).toHaveAttribute('lang', override);
      await page.reload();
      await expect(root).toHaveAttribute('lang', override);
      await expect(
        page.getByRole('heading', { name: chinese ? 'Today' : '今日', exact: true }),
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });
}

test('switches navigation and page copy immediately and restores locale after reload', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '今日', exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.name = 'locale-session';
  });
  const url = page.url();
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Study navigation' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('Listening');
  expect(page.url()).toBe(url);
  expect(await page.evaluate(() => window.name)).toBe('locale-session');
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'General and study preferences' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Device access' })).toHaveCount(0);
  await page.reload();
  const language = page.getByRole('combobox', { name: 'Interface language' });
  await expect(language).toHaveAttribute('value', 'en');
  await chooseStudioOption(language, 'zh-CN');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
});

test('the desktop caption buttons and palette fit narrow windows', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__TAURI__', {
      value: { core: { invoke: async () => false } },
    });
  });
  await page.goto('/?platform=windows&locale=en');
  const palette = page.getByRole('button', { name: 'Interface color palette', exact: true });
  const close = page.getByRole('button', { name: 'Close window', exact: true });
  const panel = page.getByRole('dialog', { name: 'Interface color palette' });
  for (const width of [400, 640, 641, 700, 768, 1440]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(close).toBeInViewport({ ratio: 1 });
    await palette.click();
    await expect(panel).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.keyboard.press('Escape');
  }
});

test('settings bookmarks select one category and focus the linked section', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings#mineru');
  const nav = page.getByRole('navigation', { name: '设置分区' });
  const mineru = page.locator('#mineru');
  await expect(nav.getByRole('link', { name: 'AI 与文档服务' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(mineru).toBeFocused();
  await expect(mineru.locator('details')).toHaveAttribute('open', '');
  await expect(page.locator('#preferences, #components, #network, #storage')).toHaveCount(0);

  for (const hash of ['backups', 'backup-restore']) {
    await page.goto('/settings#' + hash);
    await expect(nav.getByRole('link', { name: '存储与数据备份' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('region', { name: '从备份恢复' })).toBeFocused();
    await expect(page.locator('#mineru')).toHaveCount(0);
  }
  await nav.getByRole('link', { name: '网络与代理' }).click();
  await expect(page).toHaveURL(/#network$/);
  await expect(page.getByRole('region', { name: '下载代理', exact: true })).toBeFocused();
  await expect(page.locator('#storage')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});
