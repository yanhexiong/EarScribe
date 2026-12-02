import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';
import { modelSettingsMock, viewOf } from './model-settings-fixtures';

const screenshotDirectory = process.env.LISTENING_PHASE11_SCREENSHOTS;
const studyFolder = 'D:\\Listening\\Study library';
const extensionsFolder = 'E:\\Listening\\Extensions and models';

test.use({ deviceScaleFactor: 2 });

async function expectWizardFits(page: Page) {
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await expect
      .poll(() =>
        page.locator('#wizard').evaluate((wizard) => ({
          page: document.documentElement.scrollWidth <= innerWidth,
          wizard: wizard.scrollWidth <= wizard.clientWidth,
        })),
      )
      .toEqual({ page: true, wizard: true });
  }
}

async function screenshot(page: Page, file: string, width = 1440) {
  if (!screenshotDirectory) return;
  await mkdir(screenshotDirectory, { recursive: true });
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
  if (width !== 1440) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width, height });
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: join(screenshotDirectory, file),
    animations: 'disabled',
  });
}

async function mockPlugins(page: Page, installInProgress = false) {
  let seen = false;
  await page.route('**/api/v1/components?status=1', (route) => {
    const installing = installInProgress && !seen;
    seen = true;
    return route.fulfill({
      json: {
        data: [
          { id: 'ffmpeg', source: 'system', jobId: null },
          {
            id: 'local-runtime',
            source: installing || !installInProgress ? 'missing' : 'managed',
            jobId: installing ? 'local-install' : null,
          },
        ],
      },
    });
  });
}

async function mockDesktop(page: Page, dataLocked = false) {
  let reopenCount = 0;
  await page.exposeFunction('recordSetupReopen', () => ++reopenCount);
  await page.addInitScript(
    ({ dataLocked, studyFolder, extensionsFolder }) => {
      Object.defineProperty(window, '__TAURI__', {
        value: {
          core: {
            async invoke(command: string) {
              if (command === 'get_desktop_storage')
                return {
                  dataDir: studyFolder,
                  extensionsDir: extensionsFolder,
                  systemDrive: 'C:',
                  dataLocked,
                  extensionsLocked: false,
                  locale: 'zh-CN',
                  version: '0.1.0',
                };
              if (command === 'get_desktop_storage_usage')
                return { dataBytes: 1536 * 1024 ** 2, extensionsBytes: 450 * 1024 ** 2 };
              if (command === 'reopen_desktop_setup')
                await (
                  window as Window & { recordSetupReopen?: () => Promise<number> }
                ).recordSetupReopen?.();
              if (command === 'window_is_maximized') return false;
            },
          },
        },
      });
    },
    { dataLocked, studyFolder, extensionsFolder },
  );
  return () => reopenCount;
}

test('the browser wizard walks through real controls and saves study preferences', async ({
  page,
}) => {
  await mockPlugins(page);
  const original = (await (await page.request.get('/api/v1/settings')).json()).data.preferences
    .playbackRate as number;
  const newRate = original === 1.15 ? 0.85 : 1.15;
  try {
    await page.goto('/settings');
    await page
      .getByRole('navigation', { name: '设置分区' })
      .getByRole('link', { name: '设置向导' })
      .click();
    await expect(page).toHaveURL(/#wizard$/);
    const wizard = page.locator('#wizard');
    const headings = wizard.getByRole('heading', { level: 3 });
    const current = wizard.locator('[aria-current="step"]');
    const back = wizard.getByRole('button', { name: 'Back', exact: true });
    const next = wizard.getByRole('button', { name: 'Next', exact: true });
    await expect(current).toContainText('语言与调色盘');
    await expectWizardFits(page);
    await wizard.getByRole('button', { name: 'English', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(wizard.getByText(/Windows desktop app \(Listening\.exe\)/)).toBeVisible();
    await expect(
      wizard.getByRole('list', { name: 'Wizard steps' }).getByRole('listitem'),
    ).toHaveCount(4);
    await expect(back).toBeDisabled();
    await wizard.getByRole('button', { name: 'Slate Blue' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-palette', 'slate');
    await expectWizardFits(page);

    await next.click();
    await expect(current).toContainText('Study preferences');
    await expect(headings).toBeFocused();
    const speed = wizard.getByRole('combobox', { name: /Default playback speed/ });
    await expect(speed).toHaveAttribute('value', String(original));
    const saved = page.waitForResponse(
      (res) => res.url().endsWith('/api/v1/settings') && res.request().method() === 'PATCH',
    );
    await chooseStudioOption(speed, String(newRate));
    expect((await saved).ok()).toBe(true);
    expect(
      (await (await page.request.get('/api/v1/settings')).json()).data.preferences.playbackRate,
    ).toBe(newRate);
    await expectWizardFits(page);

    await next.click();
    await expect(current).toContainText('Optional local plugins');
    await expect(wizard.getByText('Media tools (FFmpeg / FFprobe)', { exact: true })).toBeVisible();
    await expect(wizard.getByText('Not installed', { exact: true })).toBeVisible();
    await expect(wizard.getByRole('link', { name: 'Manage local extensions' })).toHaveAttribute(
      'href',
      '/settings#components',
    );
    await expectWizardFits(page);
    await back.click();
    await expect(speed).toHaveAttribute('value', String(newRate));
    await next.click();
    await next.click();
    await expect(current).toContainText('AI services and finish');
    await expect(wizard.getByText('Document parsing (MinerU)', { exact: true })).toBeVisible();
    await expect(wizard.getByRole('link', { name: 'Configure model services' })).toHaveAttribute(
      'href',
      '/settings#models',
    );
    await expectWizardFits(page);
    await wizard.getByRole('button', { name: 'Finish setup' }).click();
    await expect(wizard.getByRole('heading', { name: 'Setup complete' })).toBeFocused();
    await wizard.getByRole('button', { name: 'Restart the wizard' }).click();
    await expect(current).toContainText('Language and color palette');
    await expect(wizard.getByRole('button', { name: 'Slate Blue' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  } finally {
    await page.request.patch('/api/v1/settings', {
      data: { preferences: { playbackRate: original } },
    });
  }
});

test('the desktop wizard shows live setup status and launches only after confirmation', async ({
  page,
}) => {
  const reopenCount = await mockDesktop(page);
  await mockPlugins(page, true);
  await page.route('**/api/v1/settings', (route) =>
    route.fulfill({
      json: {
        data: {
          preferences: {
            playbackRate: 1.15,
            defaultClozeRatio: 0.25,
            reviewBatchSize: 20,
            autoSave: true,
          },
        },
      },
    }),
  );
  const models = viewOf(modelSettingsMock());
  models.documentParser.configured = true;
  await page.route('**/api/v1/settings/models', (route) =>
    route.fulfill({ json: { data: models } }),
  );

  await page.goto('/settings?platform=windows&locale=zh-CN');
  await page
    .getByRole('navigation', { name: '设置分区' })
    .getByRole('link', { name: '设置向导' })
    .click();
  const wizard = page.locator('#wizard');
  await expect(wizard.getByRole('heading', { name: '首次使用设置向导' })).toBeVisible();
  await expect(wizard.getByText(studyFolder, { exact: true })).toBeVisible();
  await expect(wizard.getByText(extensionsFolder, { exact: true })).toBeVisible();
  await expect(wizard.getByText('已占用 1.50 GB', { exact: true })).toBeVisible();
  await expect(wizard.getByText('系统已有', { exact: true })).toBeVisible();
  await expect(wizard.getByText('正在安装…', { exact: true })).toBeVisible();
  await expect(wizard.getByText('已安装', { exact: true })).toBeVisible({ timeout: 8_000 });
  await expect(wizard.getByText('松绿工作室', { exact: true })).toBeVisible();
  await expect(wizard.getByText('1.15×', { exact: true })).toBeVisible();
  await expect(wizard.getByText('25%', { exact: true })).toBeVisible();
  await expect(wizard.getByText('20 张', { exact: true })).toBeVisible();
  await expect(wizard.getByText('已配置', { exact: true })).toBeVisible();
  await expect(wizard.getByRole('link', { name: '调整存储目录' })).toHaveAttribute(
    'href',
    '/settings#storage',
  );
  await expect(wizard.getByRole('link', { name: '修改偏好与外观' })).toHaveAttribute(
    'href',
    '/settings#preferences',
  );
  await expectWizardFits(page);
  await screenshot(page, 'phase11-settings-wizard-zh.png');

  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(wizard.getByRole('heading', { name: 'First-time setup wizard' })).toBeVisible();
  await expect(wizard.getByText('1.50 GB used', { exact: true })).toBeVisible();
  await expect(wizard.getByText('Pine Studio', { exact: true })).toBeVisible();
  await expect(wizard).not.toContainText(/[\p{Script=Han}\u3001-\u3002\uFF01-\uFF1F【】「」]/u);
  await expectWizardFits(page);
  await screenshot(page, 'phase11-settings-wizard-en.png');
  await screenshot(page, 'phase11-settings-wizard-mobile-390.png', 390);

  const launch = wizard.getByRole('button', { name: 'Launch setup wizard' });
  await launch.click();
  const confirmation = page.getByRole('dialog', { name: 'Confirm action' });
  await expect(confirmation).toContainText(
    'The local service and any running tasks will stop first.',
  );
  expect(reopenCount()).toBe(0);
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  expect(reopenCount()).toBe(0);
  await launch.click();
  await confirmation.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect.poll(reopenCount).toBe(1);
});

test('desktop wizard aliases focus the wizard and respect the data directory override', async ({
  page,
}) => {
  const reopenCount = await mockDesktop(page, true);
  for (const alias of ['setup', 'setup-wizard', 'onboarding']) {
    await page.goto('/settings?platform=windows&locale=en#' + alias);
    await expect(page.locator('#wizard')).toBeFocused();
    await expect(page.getByRole('link', { name: 'Setup wizard' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('button', { name: 'Launch setup wizard' })).toBeDisabled();
    await expect(
      page.getByText(
        'The launch environment sets the data folder, so the setup wizard cannot be reopened from the app.',
      ),
    ).toBeVisible();
  }
  expect(reopenCount()).toBe(0);
});
