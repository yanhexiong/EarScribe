import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { LocalHardware, LocalHardwareRecommendation } from '@listening/contracts';
import { recommendLocalHardware } from '../../apps/desktop/bootstrap/hardware-rules.mjs';
import { chooseStudioOption } from './studio-controls';

const fixture: LocalHardware = {
  platform: 'win32',
  arch: 'x64',
  cpu: { name: 'Intel(R) Core(TM) Ultra 7 270K Plus', cores: 24, threads: 24, avx2: true },
  ram: { totalGiB: 15.72, freeGiB: 6.2 },
  disk: { freeGiB: 63.2 },
  gpus: [
    {
      name: 'AMD Radeon RX 6600 LE',
      vendor: 'amd',
      status: 'ready',
      discrete: true,
      architecture: 'RDNA 2',
      vramBytes: 8573157376,
      driverVersion: '32.0.21045.16010',
      cudaCompute: null,
      dx12: true,
    },
  ],
  npus: [{ name: 'Intel(R) AI Boost', vendor: 'intel', status: 'ready' }],
};
const screenshotRoot = process.env.LISTENING_PHASE14_PREVIEWS;
const cjk = /[\p{Script=Han}\u3001-\u3002\uFF01-\uFF1F]/u;

test('settings saves mirror and profile choices and fits three widths', async ({
  page,
  request,
}) => {
  expect(
    (
      await request.put('/api/v1/components/settings/ffmpeg-source', {
        data: { ffmpegSource: 'auto' },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.put('/api/v1/local-inference/settings', {
        data: { selectedProfiles: [], executionPreference: 'auto' },
      })
    ).ok(),
  ).toBe(true);
  const observed = await request.get('/api/v1/local-inference/hardware?refresh=1');
  expect(observed.ok()).toBe(true);
  const hardware: LocalHardwareRecommendation = screenshotRoot
    ? (await observed.json()).data
    : recommendLocalHardware(fixture);
  await page.route('**/api/v1/local-inference/hardware*', (route) =>
    route.fulfill({ json: { data: hardware } }),
  );
  await page.route('**/api/v1/local-inference/runtimes/*/install', (route) =>
    route.fulfill({
      json: { data: { jobId: 'phase14-fixture-' + route.request().url().split('/').at(-2) } },
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/settings#components');
  const panel = page.locator('.inference-hardware');
  const region = page.locator('#components');
  await expect(panel.getByText('AMD Radeon RX 6600 LE', { exact: false }).first()).toBeVisible();
  await expect(panel.getByText('Intel(R) AI Boost', { exact: false }).first()).toBeVisible();
  const mirror = page.locator('#ffmpeg-source');
  await chooseStudioOption(mirror, 'npmmirror');
  await page.getByRole('button', { name: '保存下载源', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await request.get('/api/v1/components/settings')).json()).data.ffmpegSource,
    )
    .toBe('npmmirror');
  await page.reload();
  await expect(mirror).toHaveAttribute('value', 'npmmirror');
  await panel.getByRole('checkbox', { name: /OpenVINO/ }).check();
  await panel.getByRole('checkbox', { name: /DirectML/ }).check();
  await expect
    .poll(
      async () =>
        (await (await request.get('/api/v1/local-inference/runtimes')).json()).data
          .selectedProfiles,
    )
    .toEqual(['openvino', 'directml']);
  await expect(panel.getByRole('button', { name: '安装所选运行环境' })).toBeEnabled();
  await chooseStudioOption(
    panel.getByRole('combobox', { name: '英文对齐', exact: true }),
    'directml',
  );
  await expect
    .poll(
      async () =>
        (await (await request.get('/api/v1/local-inference/runtimes')).json()).data
          .executionPreference.alignment,
    )
    .toBe('directml');
  if (screenshotRoot) {
    await page
      .locator('.component-storage')
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: join(screenshotRoot, 'phase14-settings-zh-desktop.png') });
  }
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => localStorage.setItem('listening.locale', 'en'));
  await page.reload();
  await expect(
    panel.getByRole('heading', { name: 'Hardware and deployment recommendations' }),
  ).toBeVisible();
  await expect(region).toBeVisible();
  expect(await region.innerText()).not.toMatch(cjk);
  if (screenshotRoot) {
    await page
      .locator('.component-storage')
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: join(screenshotRoot, 'phase14-settings-en-desktop.png') });
  }
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (screenshotRoot && width === 390) {
      await page
        .locator('.component-storage')
        .evaluate((element) => element.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: join(screenshotRoot, 'phase14-settings-mobile.png') });
    }
  }
  await request.put('/api/v1/components/settings/ffmpeg-source', {
    data: { ffmpegSource: 'auto' },
  });
  await request.put('/api/v1/local-inference/settings', {
    data: { selectedProfiles: [], executionPreference: 'auto' },
  });
});

test('first-launch preview recommends hardware before opt-in and queues only selected profiles', async ({
  page,
  request,
}) => {
  const hardware: LocalHardware = screenshotRoot
    ? (await (await request.get('/api/v1/local-inference/hardware')).json()).data
    : fixture;
  const origin = 'http://127.0.0.1:49198';
  const source = new URL('../../apps/desktop/bootstrap/', import.meta.url);
  await page.route(origin + '/**', async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    if (file === 'comparison')
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<style>body{margin:0;display:flex}iframe{border:0;width:50vw;height:100vh}</style><iframe title="简体中文" src="/?locale=zh-CN"></iframe><iframe title="English" src="/?locale=en"></iframe>',
      });
    if (
      ![
        'index.html',
        'startup.js',
        'copy.js',
        'startup.css',
        'design-tokens.css',
        'hardware-rules.mjs',
        'appearance-colors.mjs',
        'studio-context-menu.mjs',
        'studio-context-menu.css',
        'icon.png',
      ].includes(file)
    )
      return route.abort();
    const type = /\.(?:m?js)$/.test(file)
      ? 'text/javascript'
      : file.endsWith('.css')
        ? 'text/css'
        : file.endsWith('.png')
          ? 'image/png'
          : 'text/html';
    return route.fulfill({ contentType: type, body: await readFile(new URL(file, source)) });
  });
  await page.addInitScript((probe) => {
    let locale = new URL(location.href).searchParams.get('locale') || 'zh-CN';
    Object.defineProperty(window, '__TAURI__', {
      value: {
        core: {
          async invoke(command: string, args: { locale?: string; selection?: unknown }) {
            if (command === 'set_desktop_locale') locale = args.locale!;
            if (command === 'detect_desktop_hardware') return probe;
            if (command.startsWith('inspect_')) return { kind: 'new' };
            if (command === 'complete_setup')
              (window as typeof window & { phase14Selection?: unknown }).phase14Selection =
                args.selection;
            if (command === 'bootstrap_status')
              return {
                state: 'setup',
                locale,
                default_directory: 'D:\\Study',
                current_directory: 'D:\\Study',
                default_extensions: 'D:\\Extensions',
                current_extensions: 'D:\\Extensions',
              };
          },
        },
      },
    });
  }, hardware);
  await page.goto(origin + '/?locale=en');
  await expect(page.locator('#hardware-verdict')).toContainText('Strongly recommended');
  await expect(page.locator('#hardware-devices')).toContainText('AMD Radeon RX 6600 LE');
  expect(await page.locator('#components-title').innerText()).not.toMatch(cjk);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.locator('#install-local-runtime').check();
  await expect(page.locator('#hardware-profiles')).toBeVisible();
  await page.locator('[data-profile=cpu]').uncheck();
  await page.locator('#submit-setup').click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as typeof window & { phase14Selection?: { runtimeProfiles: string[] } })
            .phase14Selection?.runtimeProfiles,
      ),
    )
    .toEqual(['openvino', 'directml']);
  if (screenshotRoot) {
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.goto(origin + '/comparison');
    for (const title of ['简体中文', 'English']) {
      const frame = page.frameLocator('iframe[title="' + title + '"]');
      await expect(frame.locator('#hardware-verdict')).toBeVisible();
    }
    await page.screenshot({ path: join(screenshotRoot, 'phase14-bootstrap-wizard-hardware.png') });
  }
});
