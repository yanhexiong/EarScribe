import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import type { ModelProviderRecord } from '@listening/contracts';
import { modelSettingsMock, routeModelSettings, viewOf } from './model-settings-fixtures';

const savedKey = 'fake-key-on-fixture';
const replacementKey = 'fake-key-replacement';
const provider: ModelProviderRecord = {
  id: 'provider-key-fixture',
  name: 'Credential fixture',
  protocol: 'openai-chat',
  baseURL: 'https://mock.example/v1',
  models: [{ id: 'fixture-chat', capabilities: ['text'] }],
  apiKey: savedKey,
};

test('retains a masked replacement after failed save, inline test, and catalog fetch', async ({
  page,
}) => {
  const state = modelSettingsMock([{ ...provider }]);
  await routeModelSettings(page, state);
  let failSave = true;
  let releaseSave!: () => void;
  const pendingSave = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  let tested = 0;
  let fetched = 0;
  await page.route('**/settings/providers/provider-key-fixture', async (route) => {
    if (!failSave) {
      await pendingSave;
      return route.fallback();
    }
    failSave = false;
    await route.fulfill({
      status: 500,
      json: { error: { code: 'internal_error', message: 'Synthetic save failure' } },
    });
  });
  await page.route('**/settings/providers/provider-key-fixture/test', async (route) => {
    tested++;
    expect(state.providers[0]?.apiKey).toBe(replacementKey);
    expect(route.request().postDataJSON()).toEqual({ model: 'fixture-chat' });
    await route.fulfill({
      json: { data: { ok: true, durationMs: 12, message: 'Fixture model reached' } },
    });
  });
  await page.route('**/settings/providers/provider-key-fixture/models/fetch', async (route) => {
    fetched++;
    expect(state.providers[0]?.apiKey).toBe(replacementKey);
    await route.fulfill({ json: { data: { models: [], message: 'Fixture catalog unavailable' } } });
  });

  await page.goto('/settings#models');
  const row = page.locator('.provider-row').filter({ hasText: provider.name });
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '编辑服务商' });
  const footer = dialog.locator('.recognition-dialog__footer');
  const close = footer.getByRole('button', { name: '关闭', exact: true });
  const key = dialog.getByLabel('API 密钥', { exact: true });
  await expect(dialog.getByText('密钥已保存')).toBeVisible();
  await expect(key).toHaveCount(0);
  await dialog.getByRole('button', { name: '更换密钥' }).click();
  await expect(key).toBeFocused();
  await key.fill(`  ${replacementKey}  `);
  const saveAndTest = dialog.getByRole('button', { name: '保存并测试', exact: true });
  await saveAndTest.click();
  await expect(dialog.locator('.provider-dialog__error')).toBeVisible();
  expect(tested).toBe(0);
  expect(state.providers[0]?.apiKey).toBe(savedKey);
  await expect(key).toHaveValue(`  ${replacementKey}  `);

  await saveAndTest.click();
  try {
    await expect(key).toBeDisabled();
    expect(tested).toBe(0);
  } finally {
    releaseSave();
  }
  await expect(dialog.getByText('Fixture model reached', { exact: false })).toBeVisible();
  await expect(key).toHaveValue(`  ${replacementKey}  `);
  await expect(key).toHaveAttribute('type', 'password');
  await expect(dialog.getByText('密钥已保存')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  expect(state.requests[0]?.body).toMatchObject({ apiKey: replacementKey });

  const screenshots = process.env.LISTENING_PHASE14B_SCREENSHOTS;
  if (screenshots) {
    await dialog.getByRole('combobox', { name: '新建模型默认协议' }).click();
    await page.screenshot({ path: join(screenshots, 'phase14b-provider-dialog-apikey.png') });
    await page.keyboard.press('Escape');
  }

  await dialog.getByRole('button', { name: '拉取模型列表', exact: true }).click();
  await expect(dialog.getByText('Fixture catalog unavailable')).toBeVisible();
  expect(fetched).toBe(1);
  expect(state.requests).toHaveLength(1);
  await expect(key).toHaveValue(`  ${replacementKey}  `);

  await close.click();
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '更换密钥' })).toBeVisible();
  await expect(key).toHaveCount(0);
  await dialog.getByRole('button', { name: '更换密钥' }).click();
  await key.fill('   ');
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '清除密钥', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '保存并测试', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '撤销' }).click();
  await expect(dialog.getByText('密钥已保存')).toBeVisible();
  await close.click();

  await row.getByLabel(`${provider.name} 的更多操作`).click();
  await row.getByRole('button', { name: '测试默认模型' }).click();
  await expect(row.getByText('Fixture model reached', { exact: false })).toBeVisible();
  expect(tested).toBe(2);
  expect(state.requests).toHaveLength(1);

  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await dialog.getByRole('button', { name: '清除密钥', exact: true }).click();
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.requests.at(-1)?.body).toMatchObject({ clearApiKey: true });
  expect(state.providers[0]?.apiKey).toBe('');
});

test('MinerU tests a draft key and reuses the saved key after save and reload', async ({
  page,
}) => {
  const state = modelSettingsMock();
  let stored = '';
  const testKeys: (string | undefined)[] = [];
  const savedKeys: (string | undefined)[] = [];
  function view() {
    const current = viewOf(state);
    return {
      ...current,
      documentParser: {
        ...current.documentParser,
        keyConfigured: Boolean(stored),
        configured: Boolean(stored),
      },
    };
  }
  await page.route('**/settings/models', (route) => route.fulfill({ json: { data: view() } }));
  await page.route('**/settings/document-parser', async (route) => {
    const { apiKey } = route.request().postDataJSON() as { apiKey?: string };
    savedKeys.push(apiKey);
    stored = apiKey ?? stored;
    await route.fulfill({ json: { data: view() } });
  });
  await page.route('**/settings/document-parser/test', async (route) => {
    const { apiKey } = route.request().postDataJSON() as { apiKey?: string };
    testKeys.push(apiKey);
    expect(apiKey ?? stored).toBe(replacementKey);
    await route.fulfill({
      json: { data: { ok: true, durationMs: 7, message: 'Fixture parser reached' } },
    });
  });

  await page.goto('/settings#models');
  const parser = page.locator('#mineru');
  const key = parser.getByLabel('API 密钥', { exact: true });
  const testConnection = parser.getByRole('button', { name: '测试连接', exact: true });
  const save = parser.getByRole('button', { name: '保存', exact: true });
  await key.fill(` ${replacementKey} `);
  await testConnection.click();
  await expect(parser.getByText('Fixture parser reached', { exact: false })).toBeVisible();
  await expect(key).toHaveValue(` ${replacementKey} `);
  expect(stored).toBe('');

  await save.click();
  await expect(parser.getByText('密钥已保存')).toBeVisible();
  await expect(key).toHaveValue(` ${replacementKey} `);
  await expect(key).toHaveAttribute('type', 'password');
  await save.click();
  await expect.poll(() => savedKeys).toEqual([replacementKey, undefined]);

  await page.reload();
  await expect(parser.getByRole('button', { name: '更换密钥' })).toBeVisible();
  await expect(key).toHaveCount(0);
  await testConnection.click();
  await expect(parser.getByText('Fixture parser reached', { exact: false })).toBeVisible();
  expect(testKeys).toEqual([replacementKey, undefined]);
});

test('mobile English saved-key controls and a preset change preserve stored credentials', async ({
  page,
}) => {
  const state = modelSettingsMock([{ ...provider }]);
  await routeModelSettings(page, state);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => window.localStorage.setItem('listening.locale', 'en'));
  await page.goto('/settings#models');
  await page.locator('.provider-row').getByRole('button', { name: 'Edit', exact: true }).click();

  const edit = page.getByRole('dialog', { name: 'Edit provider' });
  await expect(edit.getByText('Key saved', { exact: true })).toBeVisible();
  await expect(edit.getByRole('button', { name: 'Replace key' })).toBeVisible();
  await expect(edit.getByRole('button', { name: 'Clear key' })).toBeVisible();
  const body = edit.locator('.recognition-dialog__body');
  await expect
    .poll(() => body.evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
    .toBe(true);
  const screenshots = process.env.LISTENING_PHASE14B_SCREENSHOTS;
  if (screenshots)
    await page.screenshot({ path: join(screenshots, 'phase14b-provider-apikey-mobile.png') });
  await edit
    .locator('.recognition-dialog__footer')
    .getByRole('button', { name: 'Close', exact: true })
    .click();

  await page.getByRole('button', { name: 'Add provider' }).click();
  const add = page.getByRole('dialog', { name: 'Add provider' });
  await add.getByRole('button', { name: 'OpenAI', exact: true }).click();
  const key = add.getByLabel('API key', { exact: true });
  await key.fill(replacementKey);
  await add.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Confirm action' });
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(key).toHaveValue(replacementKey);

  await add.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await confirm.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(key).toHaveValue('');
  expect(state.requests).toHaveLength(0);
  expect(state.providers[0]?.apiKey).toBe(savedKey);
});
