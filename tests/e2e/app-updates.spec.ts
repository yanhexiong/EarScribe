import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { UpdatePreferences, Distribution } from '@listening/contracts';
import { updateFixture } from '../helpers/update-feed';
type Fixture = Awaited<ReturnType<typeof updateFixture>>;
const screenshots = process.env.LISTENING_UPDATE_SCREENSHOTS;
async function shot(page: Page, name: string) {
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' });
  }
}
async function setup(page: Page, f: Fixture, mode: Distribution, en = false) {
  let installs = 0;
  const handle = async (action: string, tag?: string, p?: Partial<UpdatePreferences>) => {
    switch (action) {
      case 'status':
        return f.service.status;
      case 'check':
      case 'auto':
        return f.service.check(action === 'check');
      case 'preferences':
        return f.service.preferences(p);
      case 'download':
        return f.service.download(tag!);
      case 'cancel':
        return f.service.cancel();
      case 'install':
        f.service.handoff(tag!);
        installs++;
        return true;
    }
  };
  await page.addInitScript(
    ({ en }) => {
      localStorage.setItem('listening.locale', en ? 'en' : 'zh-CN');
      if (en) localStorage.setItem('listening.theme.palette', 'midnight');
    },
    { en },
  );
  if (mode === 'web') {
    await page.route('**/api/v1/updates**', async (route) => {
      const r = route.request(),
        p = new URL(r.url()).pathname.split('/').at(-1);
      const data = await handle(
        p === 'updates' ? 'status' : p === 'preferences' ? 'preferences' : 'check',
        undefined,
        r.postDataJSON() ?? undefined,
      );
      await route.fulfill({ json: { data } });
    });
  } else {
    await page.exposeFunction('updateTestHost', handle);
    await page.addInitScript(() => {
      Object.defineProperty(window, '__TAURI__', {
        value: {
          core: {
            invoke: async (
              name: string,
              args: { action: string; tag?: string; preferences?: UpdatePreferences },
            ) => {
              if (name === 'app_update')
                return (window as unknown as { updateTestHost: typeof handle }).updateTestHost(
                  args.action,
                  args.tag,
                  args.preferences,
                );
              if (name === 'window_is_maximized') return false;
              if (name === 'get_desktop_storage')
                return {
                  version: '0.1.0',
                  dataDir: 'C:/Study',
                  extensionsDir: 'C:/Models',
                  systemDrive: 'C:',
                  locale: localStorage.getItem('listening.locale'),
                };
            },
          },
        },
      });
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings#updates');
  return () => installs;
}
test('installed release check, skip, persisted reload, cancel, rejection and verified handoff', async ({
  page,
}) => {
  const f = await updateFixture('windows-nsis');
  try {
    const installs = await setup(page, f, 'windows-nsis');
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('v0.2.0');
    await dialog.getByRole('button', { name: '关闭预览' }).click();
    await expect(page.locator('.update-dot')).toBeVisible();
    await shot(page, 'phase16-settings-updates-zh');
    await page.getByRole('button', { name: /查看更新说明/ }).click();
    await dialog.getByRole('button', { name: '跳过此版本' }).click();
    await page.reload();
    await expect(page.locator('#updates')).toContainText('已跳过 v0.2.0');
    await expect(page.locator('.update-dot')).toHaveCount(0);
    f.advance(61000);
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    f.behavior.delay = 110;
    await dialog.getByRole('button', { name: '立即更新' }).click();
    await expect(dialog.getByRole('progressbar')).toBeVisible();
    await expect.poll(() => f.service.status.downloaded).toBeGreaterThan(200000);
    await shot(page, 'phase16-update-dialog-progress');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog.getByRole('progressbar')).toHaveCount(0);
    f.behavior.delay = 4;
    f.behavior.corrupt = true;
    await dialog.getByRole('button', { name: '立即更新' }).click();
    await expect(dialog.getByRole('alert')).toContainText('校验失败');
    expect(installs()).toBe(0);
    f.behavior.corrupt = false;
    await dialog.getByRole('button', { name: '立即更新' }).click();
    await expect.poll(installs).toBe(1);
  } finally {
    await f.close();
  }
});
test('portable debug notes in six palettes and mobile sizes', async ({ page }) => {
  const f = await updateFixture('windows-portable-debug');
  try {
    await setup(page, f, 'windows-portable-debug', true);
    await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('link', { name: 'Open release page' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Update now' })).toHaveCount(0);
    for (const id of ['pine', 'slate', 'sand', 'indigo', 'graphite', 'midnight']) {
      await page.evaluate((id) => (document.documentElement.dataset.palette = id), id);
      await expect(dialog).toBeVisible();
      expect(await dialog.innerText()).not.toMatch(/[\p{Script=Han}，。；：]/u);
    }
    await shot(page, 'phase16-update-dialog-midnight-en');
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await dialog.evaluate(
          (el) =>
            document.documentElement.scrollWidth <= innerWidth && el.scrollWidth <= el.clientWidth,
        ),
      ).toBe(true);
      if (width === 390) await shot(page, 'phase16-update-mobile-390');
    }
    await expect(dialog.locator('select,datalist')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Remind me later' }).click();
    expect(f.service.status.preferences.snoozedUntil).toBeGreaterThan(Date.now());
  } finally {
    await f.close();
  }
});
test('Web release action offers the deployment archive and upgrade steps', async ({ page }) => {
  const f = await updateFixture('web');
  try {
    await setup(page, f, 'web', true);
    await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Download Web archive' })).toHaveAttribute(
      'href',
      /web-v0.2.0.*tar.gz$/,
    );
    await expect(page.getByRole('dialog')).toContainText('corepack pnpm start');
    await expect(page.getByRole('button', { name: 'Update now' })).toHaveCount(0);
  } finally {
    await f.close();
  }
});
test('packaged Web serves its running version and Web-only capabilities', async ({ page }) => {
  const { data } = await (await page.request.get('/api/v1/health')).json();
  const { data: status } = await (await page.request.get('/api/v1/updates')).json();
  expect(status.mode).toBe('web');
  expect(status.version).toBe(data.version);
  await page.goto('/settings#updates');
  await expect(page.locator('#updates')).toContainText('v' + data.version);
  await expect(page.locator('#updates a[href$=".exe"]')).toHaveCount(0);
});
