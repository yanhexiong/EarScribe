import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { modelSettingsMock, routeModelSettings } from './model-settings-fixtures';

const screenshots = process.env.LISTENING_PHASE14B_SCREENSHOTS;
const cjk = /[\p{Script=Han}\u3000-\u303f\uff01-\uff1f【】「」]/u;

async function english(page: Page) {
  await page.addInitScript(() => localStorage.setItem('listening.locale', 'en'));
}

async function sourceFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((entry) => {
        const path = join(root, entry.name);
        if (entry.isDirectory()) return sourceFiles(path);
        return /\.(?:tsx?|m?js|html)$/.test(path) && !/\.test\.[^.]+$/.test(path) ? [path] : [];
      }),
    )
  ).flat();
}

test('app and bootstrap sources have no native selection, script dialogs, or media controls', async () => {
  const roots = [
    fileURLToPath(new URL('../../apps/web/src/', import.meta.url)),
    fileURLToPath(new URL('../../apps/desktop/bootstrap/', import.meta.url)),
  ];
  const files = (await Promise.all(roots.map(sourceFiles))).flat();
  const nativeUi =
    /<(?:select|datalist)\b|\b(?:window\.)?(?:alert|confirm|prompt)\s*\(|<(?:audio|video)\b[^>]*\scontrols\b|\btype=["'](?:color|date)["']/u;
  const matches = (
    await Promise.all(
      files.map(async (path) => (nativeUi.test(await readFile(path, 'utf8')) ? [path] : [])),
    )
  ).flat();
  expect(matches).toEqual([]);
  const styles = await readFile(new URL('../../apps/web/src/styles.css', import.meta.url), 'utf8');
  for (const pseudo of [
    'ms-reveal',
    'ms-clear',
    'webkit-search-cancel-button',
    'webkit-inner-spin-button',
  ])
    expect(styles).toContain('::-' + pseudo);
});

test('Studio listbox and voice suggestions work in the provider dialog with keyboard focus', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 960, height: 850 });
  await english(page);
  const settings = modelSettingsMock([
    {
      id: 'studio-controls',
      name: 'Studio controls fixture',
      apiKey: 'synthetic-key',
      protocol: 'openai-chat',
      baseURL: 'https://example.test/v1',
      models: [{ id: 'studio-voice', capabilities: ['tts'], protocol: 'openai-speech' }],
    },
  ]);
  await routeModelSettings(page, settings);
  await page.goto('/settings#models');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const provider = page.getByRole('dialog', { name: 'Edit provider' });
  const protocol = provider.getByRole('combobox', { name: 'Default protocol for new models' });
  await protocol.focus();
  await protocol.press('ArrowDown');
  const listbox = provider.getByRole('listbox');
  await expect(listbox).toBeVisible();
  await expect(protocol).toHaveAttribute('aria-haspopup', 'listbox');
  await expect(protocol).toHaveAttribute('aria-expanded', 'true');
  await expect(listbox.getByRole('option', { selected: true })).toHaveCount(1);
  expect(
    await listbox.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return (
        bounds.left >= 0 &&
        bounds.top >= 0 &&
        bounds.right <= innerWidth &&
        bounds.bottom <= innerHeight
      );
    }),
  ).toBe(true);
  if (screenshots) {
    await page.screenshot({
      path: testInfo.outputPath('phase14b-select-before.png'),
      animations: 'disabled',
    });
  }

  await protocol.press('Escape');
  await expect(provider).toBeVisible();
  await expect(protocol).toBeFocused();
  await expect(listbox).toHaveCount(0);
  await protocol.press('m');
  await expect(listbox).toBeVisible();
  await expect(listbox.locator('[data-active]')).toHaveText('Messages');
  await protocol.press('Enter');
  await expect(protocol).toHaveAttribute('value', 'anthropic-messages');

  const voice = provider.getByRole('combobox', { name: 'Voice' });
  await voice.press('ArrowDown');
  await expect(listbox.getByRole('option', { name: 'alloy' })).toBeVisible();
  await voice.press('Enter');
  await expect(voice).toHaveValue('alloy');
  await voice.fill('custom-voice');
  await expect(voice).toHaveValue('custom-voice');
  await expect(listbox).toHaveCount(0);

  await provider.getByRole('button', { name: 'Replace key' }).click();
  const key = provider.getByLabel('API key', { exact: true });
  await key.fill('fixture-typed-with-eye');
  await expect(key).toHaveAttribute('type', 'password');
  await provider.getByRole('button', { name: 'Show value' }).click();
  await expect(key).toHaveAttribute('type', 'text');
  await provider.getByRole('button', { name: 'Hide value' }).click();
  await expect(key).toHaveAttribute('type', 'password');

  await provider.getByRole('button', { name: 'Cancel', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Confirm action' });
  const cancel = confirmation.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  if (screenshots) {
    await page.screenshot({
      path: testInfo.outputPath('phase14b-confirm-before.png'),
      animations: 'disabled',
    });
  }
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(provider).toBeVisible();
  await provider.getByRole('button', { name: 'Cancel', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Confirm', exact: true }).press('Enter');
  await expect(provider).toHaveCount(0);
});

test('desktop context menu edits a field, copies selected text and suppresses native chrome', async ({
  page,
}) => {
  await english(page);
  await page.addInitScript(() => {
    document.addEventListener('contextmenu', (event) => {
      document.documentElement.dataset.contextPrevented = String(event.defaultPrevented);
    });
    Object.defineProperty(window, '__TAURI__', {
      value: {
        core: {
          async invoke(command: string) {
            if (command === 'read_studio_clipboard') return 'Synthetic pasted text';
            if (command === 'window_is_maximized') return false;
          },
        },
      },
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text: string) {
          document.documentElement.dataset.copied = text;
        },
      },
    });
  });
  await page.goto('/materials');
  const field = page.getByRole('textbox', { name: 'Search materials' });
  const menu = page.getByRole('menu', { name: 'Context menu' });
  const html = page.locator('html');
  const item = (name: string) => menu.getByRole('menuitem', { name, exact: true });
  await field.fill('Studio edit');
  await field.click({ button: 'right', position: { x: 28, y: 14 } });
  await expect(html).toHaveAttribute('data-context-prevented', 'true');
  await expect(menu).toBeVisible();
  await expect(item('Cut')).toBeDisabled();
  await expect(item('Copy')).toBeDisabled();
  await expect(menu.getByRole('menuitem')).toHaveCount(4);
  await expect(
    menu.getByText(/Share|Reload|Print|Back|Forward|Web capture|View source/),
  ).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(item('Select all')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  expect(await field.evaluate((element: HTMLInputElement) => element.selectionEnd)).toBe(11);

  await field.click({ button: 'right', position: { x: 28, y: 14 } });
  await expect(item('Cut')).toBeEnabled();
  await item('Copy').click();
  await expect(html).toHaveAttribute('data-copied', 'Studio edit');
  await field.press('Shift+F10');
  await expect(menu).toBeVisible();
  await item('Cut').click();
  await expect(field).toHaveValue('');
  await field.press('Shift+F10');
  await item('Paste').click();
  await expect(field).toHaveValue('Synthetic pasted text');

  const heading = page.locator('.page-content h1');
  const selected = await heading.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    const rect = range.getBoundingClientRect();
    return {
      text: element.textContent ?? '',
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  });
  await page.mouse.click(selected.x, selected.y, { button: 'right' });
  await expect(menu.getByRole('menuitem')).toHaveCount(2);
  await item('Copy').click();
  await expect(html).toHaveAttribute('data-copied', selected.text);

  await page.locator('.topbar').click({ button: 'right', position: { x: 2, y: 2 } });
  await expect(menu).toHaveCount(0);
  await expect(html).toHaveAttribute('data-context-prevented', 'true');
  await field.press('Shift+F10');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(field).toBeFocused();
});

test('English settings keeps the header focused and fits desktop and mobile', async ({ page }) => {
  await english(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  const header = page.locator('.topbar-actions');
  await expect(header.getByText(/Model Service|Models|模型服务/iu)).toHaveCount(0);
  await expect(header.getByRole('button', { name: /Palette/iu })).toBeVisible();
  await expect(
    page.locator('select, datalist, input[type="color"], audio[controls], video[controls]'),
  ).toHaveCount(0);
  const visibleEnglish = await page.evaluate(() => document.body.innerText);
  expect(visibleEnglish).not.toMatch(cjk);
  if (screenshots) {
    await page.screenshot({
      path: join(screenshots, 'phase14b-settings-desktop-en.png'),
      animations: 'disabled',
    });
  }

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBe(0);
    if (width === 390 && screenshots) {
      await page.screenshot({
        path: join(screenshots, 'phase14b-mobile-390.png'),
        animations: 'disabled',
      });
    }
  }
  await page.goto('/settings#network');
  const checkbox = page.locator('.network-proxy-settings input[type="checkbox"]').first();
  await expect(checkbox).toHaveCSS('appearance', 'none');
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(checkbox).toHaveCSS('appearance', 'none');
});

test('required URL fields display localized Studio validation feedback', async ({ page }) => {
  await english(page);
  let previewRequests = 0;
  await page.route('**/api/v1/imports/preview', (route) => {
    previewRequests++;
    return route.fulfill({ status: 400, json: { error: { message: 'Invalid fixture URL' } } });
  });
  await page.goto('/discover?tab=url');
  const url = page.getByLabel('Material link', { exact: true });
  await url.fill('not a valid URL');
  await page.getByRole('button', { name: 'Analyze link', exact: true }).click();
  const warning = page.getByRole('alert').filter({
    hasText: 'Enter a valid HTTPS link or a Bilibili BV / AV ID.',
  });
  await expect(warning).toBeVisible();
  await expect(url).toBeFocused();
  await expect(url).toHaveAttribute('aria-invalid', 'true');
  await url.clear();
  await expect(warning).toHaveCount(0);
  await page.getByRole('button', { name: 'Analyze link', exact: true }).click();
  await expect(warning).toBeVisible();
  await expect(url).toBeFocused();
  expect(previewRequests).toBe(0);
});
