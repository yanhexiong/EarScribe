import { expect, test } from '@playwright/test';

test('proxy settings persist without exposing credentials and test only the saved configuration', async ({
  page,
}) => {
  const initial = (await (await page.request.get('/api/v1/network-proxy')).json()).data;
  try {
    await page.goto('/settings#network');
    const panel = page.getByRole('region', { name: '下载代理', exact: true });
    await expect(panel).toBeVisible();
    const presets = panel.getByRole('group', { name: '本机代理预设' });
    for (const [preset, address] of [
      ['Clash (7890)', 'http://127.0.0.1:7890'],
      ['Clash Verge (7897)', 'http://127.0.0.1:7897'],
      ['v2rayN HTTP (10809)', 'http://127.0.0.1:10809'],
      ['SOCKS5 (10808)', 'socks5://127.0.0.1:10808'],
    ]) {
      const button = presets.getByRole('button', { name: preset, exact: true });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByLabel('代理地址', { exact: true })).toHaveValue(address);
      await expect(panel.getByLabel('启用视频下载代理', { exact: true })).toBeChecked();
    }
    expect((await (await page.request.get('/api/v1/network-proxy')).json()).data).toEqual(initial);
    await panel.getByText('代理说明', { exact: true }).click();
    await expect(panel.getByText(/支持 HTTP、HTTPS、SOCKS5/)).toBeVisible();
    await panel.getByLabel('代理地址', { exact: true }).fill('socks5://127.0.0.1:17890');
    const bypass = panel.getByLabel('国内组件镜像优先直连', { exact: true });
    await bypass.uncheck();
    await panel.getByLabel('代理用户名（可选）', { exact: true }).fill('fixture-user');
    await panel.getByLabel('代理密码（可选）', { exact: true }).fill('fixture-secret');
    await expect(
      panel.getByRole('button', { name: '测试 YouTube 连接', exact: true }),
    ).toBeDisabled();
    await panel.getByRole('button', { name: '保存代理', exact: true }).click();
    await expect(
      panel.getByRole('button', { name: '测试 YouTube 连接', exact: true }),
    ).toBeEnabled();
    const config = (await (await page.request.get('/api/v1/network-proxy')).json()).data;
    expect(config).toMatchObject({
      enabled: true,
      bypassDomestic: false,
      url: 'socks5://127.0.0.1:17890',
      username: 'fixture-user',
      password: '',
      authConfigured: true,
    });
    expect(JSON.stringify(config)).not.toContain('fixture-secret');
    await page.reload();
    await expect(bypass).not.toBeChecked();
    await expect(panel.getByLabel('代理地址', { exact: true })).toHaveValue(
      'socks5://127.0.0.1:17890',
    );
    await expect(panel.getByLabel('代理密码（可选）', { exact: true })).toHaveValue('');
    await page.route('**/api/v1/network-proxy/test', (route) =>
      route.fulfill({
        json: {
          data: {
            status: 'success',
            testedAt: new Date().toISOString(),
            diagnostic: '模拟代理连接成功；此流程未请求真实 YouTube。',
          },
        },
      }),
    );
    await panel.getByRole('button', { name: '测试 YouTube 连接', exact: true }).click();
    await expect(panel.getByText('连接测试成功', { exact: true })).toBeVisible();
    await panel.getByLabel('保存时清除已存代理账号和密码', { exact: true }).check();
    await panel.getByRole('button', { name: '保存代理', exact: true }).click();
    await expect(panel.getByLabel('保存时清除已存代理账号和密码', { exact: true })).toHaveCount(0);
    expect(
      (await (await page.request.get('/api/v1/network-proxy')).json()).data.authConfigured,
    ).toBe(false);
    await panel.getByLabel('启用视频下载代理', { exact: true }).uncheck();
    await panel.getByRole('button', { name: '保存代理', exact: true }).click();
    await expect(panel.getByText('代理已关闭', { exact: true })).toBeVisible();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
        .toBe(true);
    }
    await page.getByRole('button', { name: 'English', exact: true }).click();
    const englishPanel = page.getByRole('region', { name: 'Download proxy', exact: true });
    await englishPanel.getByText('About the download proxy', { exact: true }).click();
    await expect(englishPanel.getByText(/Supports HTTP, HTTPS, SOCKS5/)).toBeVisible();
    await page.screenshot({
      path: '/tmp/listening-proxy-settings-mobile.png',
      fullPage: true,
      animations: 'disabled',
    });
  } finally {
    const latest = (await (await page.request.get('/api/v1/network-proxy')).json()).data;
    await page.request.put('/api/v1/network-proxy', {
      data: {
        expectedVersion: latest.version,
        enabled: initial.enabled,
        bypassDomestic: initial.bypassDomestic,
        url: initial.url,
        clearCredentials: true,
      },
    });
  }
});
