import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const brandMark = 'svg.brand-mark__image';
const paletteFavicon = 'link[rel="icon"][type="image/svg+xml"]';

test.use({ locale: 'en-US' });

async function expectMatchingMarks(page: Page) {
  const href = await page.locator(paletteFavicon).getAttribute('href');
  expect(href).toMatch(/^data:image\/svg\+xml,/u);
  const [sidebar, favicon] = await page.locator(brandMark).evaluate(async (mark, url) => {
    const background = mark.querySelector('rect')!;
    const wave = mark.querySelector('path')!;
    const image = new Image();
    image.src = url!;
    await image.decode();
    const svg = new DOMParser().parseFromString(
      decodeURIComponent(url!.slice(url!.indexOf(',') + 1)),
      'image/svg+xml',
    );
    return [
      {
        bg: getComputedStyle(background).fill,
        fg: getComputedStyle(wave).stroke,
        stroke: getComputedStyle(background).stroke,
      },
      {
        bg: svg.querySelector('rect')?.getAttribute('fill'),
        fg: svg.querySelector('path')?.getAttribute('stroke'),
        stroke: svg.querySelector('rect')?.getAttribute('stroke'),
      },
    ];
  }, href);
  expect(favicon).toEqual(sidebar);
  return sidebar;
}

test('the vector brand and favicon follow palette switches and a saved custom accent', async ({
  page,
}) => {
  await page.route('**/api/v1/**', (route) => route.abort());
  await page.goto('/');
  const root = page.locator('html');
  const trigger = page.getByRole('button', { name: 'Interface color palette' });
  const picker = page.getByRole('dialog', { name: 'Interface color palette' });
  await expect(root).toHaveAttribute('data-palette', 'pine');
  await expect(page.locator(brandMark)).toBeVisible();
  await expect(page.locator(brandMark)).toHaveAttribute('viewBox', '0 0 64 64');
  await expect(page.locator(brandMark)).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('link[rel="icon"][href="/favicon.ico"]')).toHaveCount(1);
  const staticFavicon = await page.request.get('/icons/icon.svg');
  expect(staticFavicon.ok()).toBe(true);
  expect(staticFavicon.headers()['content-type']).toContain('image/svg+xml');
  expect(await staticFavicon.text()).toContain('fill="#e8f4ef"');
  expect((await page.request.get('/favicon.ico')).ok()).toBe(true);
  const pine = await expectMatchingMarks(page);
  expect(pine).toEqual({
    bg: 'rgb(232, 244, 239)',
    fg: 'rgb(15, 92, 71)',
    stroke: 'rgb(15, 92, 71)',
  });

  await trigger.click();
  await picker.getByRole('button', { name: 'Slate Blue' }).click();
  await expect(root).toHaveAttribute('data-palette', 'slate');
  const slate = await expectMatchingMarks(page);
  expect(slate.fg).not.toBe(pine.fg);
  expect(slate.bg).not.toBe(pine.bg);

  await picker.getByRole('button', { name: 'Midnight Dark' }).click();
  await expect(root).toHaveAttribute('data-palette', 'midnight');
  const midnight = await expectMatchingMarks(page);
  expect(midnight.fg).not.toBe(slate.fg);
  expect(midnight.bg).not.toBe(slate.bg);

  await picker.getByLabel('Custom accent color').fill('#913db1');
  await expect(root).toHaveAttribute('data-custom-accent', '');
  const custom = await expectMatchingMarks(page);
  expect(custom.fg).not.toBe(midnight.fg);
  await page.reload();
  await expect(root).toHaveAttribute('data-custom-accent', '');
  expect(await expectMatchingMarks(page)).toEqual(custom);

  await trigger.click();
  await picker.getByRole('button', { name: 'Reset to palette default' }).click();
  await expect(root).not.toHaveAttribute('data-custom-accent', '');
  expect(await expectMatchingMarks(page)).toEqual(midnight);
});

test('desktop bootstrap uses saved appearance and custom preference listboxes', async ({
  page,
}) => {
  const origin = 'http://127.0.0.1:49197';
  const source = new URL('../../apps/desktop/bootstrap/', import.meta.url);
  const styles = await readFile(new URL('../../apps/web/src/styles.css', import.meta.url), 'utf8');
  const tokens = [
    ...styles.matchAll(
      /^:root(?:\[data-palette='[a-z]+'\]|\[data-custom-accent\])? \{[\s\S]*?^\}/gmu,
    ),
  ].map(([block]) => block);
  const assets = [
    'index.html',
    'startup.js',
    'startup.css',
    'copy.js',
    'hardware-rules.mjs',
    'appearance-colors.mjs',
    'studio-context-menu.mjs',
    'studio-context-menu.css',
  ];
  await page.route(origin + '/**', async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    if (file === 'design-tokens.css')
      return route.fulfill({ body: tokens.join('\n'), contentType: 'text/css' });
    if (!assets.includes(file)) return route.abort();
    return route.fulfill({
      body: await readFile(new URL(file, source)),
      contentType: file.endsWith('.css')
        ? 'text/css'
        : /\.m?js$/u.test(file)
          ? 'text/javascript'
          : 'text/html',
      headers: { 'content-security-policy': "default-src 'self'; style-src 'self'" },
    });
  });
  let selection: unknown;
  await page.exposeFunction('captureSelection', (value: unknown) => {
    selection = value;
  });
  await page.addInitScript(() => {
    const saved = { palette: 'midnight', customAccent: '#913db1' };
    const status = {
      state: 'setup',
      locale: 'en',
      default_directory: 'D:\\Study',
      current_directory: 'D:\\Study',
      default_extensions: 'D:\\Addons',
      current_extensions: 'D:\\Addons',
    };
    Object.defineProperty(window, '__TAURI__', {
      value: {
        core: {
          async invoke(command: string, args?: { selection: unknown }) {
            if (command === 'bootstrap_appearance') return saved;
            if (command === 'bootstrap_status') return status;
            if (command.startsWith('inspect_')) return { kind: 'new' };
            if (command === 'complete_setup')
              await (
                window as typeof window & { captureSelection: (value: unknown) => Promise<void> }
              ).captureSelection(args!.selection);
          },
        },
      },
    });
  });

  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto(origin);
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'midnight');
  await expect(page.locator('html')).toHaveAttribute('data-custom-accent', '');
  await expect(page.locator('#setup .app-icon')).toBeVisible();
  await expect(page.locator('#setup .app-icon path')).toHaveCSS('stroke', 'rgb(184, 129, 204)');
  await expect(page.locator('select')).toHaveCount(0);
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(page.locator('#install-media')).toHaveCSS('appearance', 'none');
  await page.emulateMedia({ forcedColors: 'none' });
  const directory = page.locator('#data-directory');
  const context = page.getByRole('menu', { name: 'Context menu' });
  await directory.click({ button: 'right', position: { x: 15, y: 12 } });
  await expect(context.getByRole('menuitem')).toHaveCount(4);
  await expect(context.getByText(/Share|Reload|Print/)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(context).toHaveCount(0);
  await expect(directory).toBeFocused();
  await page.locator('#setup-title').click({ button: 'right' });
  await expect(context).toHaveCount(0);
  await page.locator('#setup-options summary').click();
  const rate = page.locator('#playback-rate');
  const ratio = page.locator('#cloze-ratio');
  const size = page.locator('#review-size');
  await rate.focus();
  await page.keyboard.press('End');
  await expect(rate).toHaveAttribute('aria-expanded', 'true');
  await expect(rate).toHaveAttribute('aria-activedescendant', 'playback-rate-option-3');
  await page.keyboard.press('Escape');
  await expect(rate).toBeFocused();
  await expect(rate).toHaveAttribute('value', '1');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(rate).toHaveAttribute('value', '0.85');

  await ratio.click();
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  const bounds = await listbox.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(720);
  await listbox.getByRole('option', { name: /40%/u }).click();
  await expect(ratio).toBeFocused();
  await expect(ratio).toHaveAttribute('value', '0.4');

  await size.focus();
  await page.keyboard.press('3');
  await page.keyboard.press('Enter');
  await expect(size).toHaveAttribute('value', '30');
  await expect(page.locator('#preferences-summary')).toContainText('0.85×');
  await expect(page.locator('#preferences-summary')).toContainText('40%');
  await expect(page.locator('#preferences-summary')).toContainText('30');
  await page.locator('#submit-setup').click();
  await expect
    .poll(() => selection)
    .toMatchObject({
      preferences: {
        playbackRate: 0.85,
        defaultClozeRatio: 0.4,
        reviewBatchSize: 30,
        autoSave: true,
      },
    });
});
