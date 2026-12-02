import { expect, test, type Locator } from '@playwright/test';
import type { FetchedModelRecord, ModelProviderRecord } from '@listening/contracts';
import { siliconFlowModelIds } from '../fixtures/mixed-provider-catalog';
import { modelSettingsMock, routeModelSettings } from './model-settings-fixtures';
import { acceptStudioConfirmation, chooseStudioOption } from './studio-controls';

const FAKE_KEY = 'sk-fixture-never-shown';

async function readOptions(control: Locator, grouped = false) {
  await control.click();
  const id = await control.getAttribute('aria-controls');
  const list = control.page().locator(`[id="${id}"]`);
  await expect(list).toBeVisible();
  const options = grouped ? list.getByRole('group').getByRole('option') : list.getByRole('option');
  const labels = await options.allTextContents();
  await control.press('Escape');
  return labels.map((label) => label.trim());
}

function chatProvider(): ModelProviderRecord {
  return {
    id: 'provider_chat',
    name: 'DeepSeek',
    protocol: 'openai-chat',
    baseURL: 'https://api.deepseek.example/v1',
    apiKey: FAKE_KEY,
    structuredOutput: 'json_schema',
    models: [{ id: 'deepseek-chat', capabilities: ['text'] }],
  };
}

test('feature rows save one assignment at a time and explain what is missing', async ({ page }) => {
  const state = modelSettingsMock(
    [
      chatProvider(),
      {
        id: 'provider_vision',
        name: 'OpenAI',
        protocol: 'openai-responses',
        baseURL: 'https://api.openai.example/v1',
        apiKey: FAKE_KEY,
        models: [{ id: 'vision-model', capabilities: ['text', 'vision'] }],
      },
    ],
    { defaultText: { providerId: 'provider_chat', model: 'deepseek-chat' } },
  );
  await routeModelSettings(page, state);
  await page.goto('/settings#models');

  const subtitle = page.getByLabel('画面字幕识别');
  await expect(subtitle).toHaveAttribute('value', '');
  expect((await readOptions(subtitle))[0]).toBe('跟随默认（deepseek-chat）');
  // Only the model marked as able to read images is offered for subtitle recognition.
  expect(await readOptions(subtitle, true)).toEqual(['OpenAI · vision-model']);
  const subtitleRow = page.locator('.feature-models__row').filter({ has: subtitle });
  await expect(subtitleRow).toContainText('所选模型未声明图片能力');

  await chooseStudioOption(subtitle, { label: 'OpenAI · vision-model' });
  await expect(subtitleRow.locator('.model-status')).toHaveText('可用');
  expect(state.requests.at(-1)).toEqual({
    method: 'PUT',
    path: '/settings/features',
    body: {
      features: expect.objectContaining({
        defaultText: { providerId: 'provider_chat', model: 'deepseek-chat' },
        subtitleVision: { providerId: 'provider_vision', model: 'vision-model' },
        translation: null,
      }),
    },
  });
  // Features that follow the default can be switched off; the default and speech cannot.
  const summary = page.getByLabel('学习总结');
  expect(await readOptions(page.getByLabel('默认文字模型'))).not.toContain('不使用');
  await chooseStudioOption(summary, { label: '不使用' });
  const summaryRow = page.locator('.feature-models__row').filter({ has: summary });
  await expect(summaryRow.locator('.model-status')).toHaveText('未启用');
  await expect(summaryRow.locator('.model-status')).toHaveClass(/is-off/u);
  expect(state.requests.at(-1)?.body).toEqual({
    features: expect.objectContaining({ summary: 'off', translation: null }),
  });
  await chooseStudioOption(summary, { label: '跟随默认（deepseek-chat）' });
  await expect(summaryRow.locator('.model-status')).toHaveText('可用');
  expect(state.requests.at(-1)?.body).toEqual({
    features: expect.objectContaining({ summary: null }),
  });
  // Speech needs a transcription-protocol provider, which this fixture does not have.
  await expect(page.getByLabel('云端语音转写')).toHaveText('没有语音转写模型');
  await expect(page.locator('body')).not.toContainText(FAKE_KEY);
});

test('a new provider shows its real endpoint, saves without echoing the key, and fetches models', async ({
  page,
}) => {
  const state = modelSettingsMock();
  await routeModelSettings(page, state);
  let fetched = 0;
  await page.route('**/api/v1/settings/providers/*/models/fetch', async (route) => {
    fetched++;
    await route.fulfill({
      json: {
        data: {
          models: ['claude-fable-5-1', 'claude-haiku-5-5', 'claude-sonnet-5-5'].map(
            (id): FetchedModelRecord => ({
              id,
              category: 'text',
              protocol: 'anthropic-messages',
              capabilities: ['text'],
              supported: true,
              inferred: true,
            }),
          ),
        },
      },
    });
  });
  await page.goto('/settings#models');
  await expect(page.locator('.provider-list__empty')).toBeVisible();
  await page.getByRole('button', { name: '添加服务商' }).click();

  const dialog = page.getByRole('dialog', { name: '添加服务商' });
  await dialog.getByLabel('名称').fill('Anthropic');
  await chooseStudioOption(
    dialog.getByRole('combobox', { name: '新建模型默认协议' }),
    'anthropic-messages',
  );
  await expect(dialog.getByLabel('结构化输出')).toHaveCount(0);
  await dialog.getByLabel('服务地址').fill('https://api.anthropic.example');
  await expect(dialog.locator('.provider-dialog__endpoint')).toHaveText(
    '请求发往 https://api.anthropic.example/v1/messages',
  );
  await dialog.getByLabel('API 密钥').fill(FAKE_KEY);

  await dialog.getByRole('button', { name: '保存并拉取模型列表' }).click();
  await expect.poll(() => fetched).toBe(1);
  expect(state.requests[0]).toEqual({
    method: 'POST',
    path: '/settings/providers',
    body: {
      name: 'Anthropic',
      protocol: 'anthropic-messages',
      baseURL: 'https://api.anthropic.example',
      models: [],
      apiKey: FAKE_KEY,
    },
  });
  await expect(dialog.getByLabel('API 密钥')).toHaveValue(FAKE_KEY);
  await expect(dialog.getByLabel('API 密钥')).toHaveAttribute('type', 'password');
  await expect(dialog).toContainText('密钥已保存');

  await dialog.getByLabel('筛选模型').fill('5-5');
  await dialog.getByRole('checkbox', { name: 'claude-haiku-5-5' }).check();
  await dialog.getByRole('checkbox', { name: 'claude-sonnet-5-5' }).check();
  await dialog.getByRole('button', { name: '添加 2 个' }).click();
  await expect(dialog.getByLabel('模型名称')).toHaveCount(2);
  const sonnet = dialog.locator('.provider-model').nth(1);
  await sonnet.getByRole('checkbox', { name: '图片' }).check();
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const patch = state.requests.at(-1)!;
  expect(patch.method).toBe('PATCH');
  expect(patch.body).toEqual({
    name: 'Anthropic',
    protocol: 'anthropic-messages',
    baseURL: 'https://api.anthropic.example',
    models: [
      { id: 'claude-haiku-5-5', protocol: 'anthropic-messages', capabilities: ['text'] },
      { id: 'claude-sonnet-5-5', protocol: 'anthropic-messages', capabilities: ['text', 'vision'] },
    ],
  });
  const row = page.locator('.provider-row').filter({ hasText: 'Anthropic' });
  await expect(row.locator('.protocol-tag')).toHaveCount(0);
  await expect(row).toContainText('密钥已保存');
  const multimodal = row.getByRole('listitem').filter({ hasText: 'claude-sonnet-5-5' });
  await expect(multimodal).toContainText('多模态 · Messages');
  await expect(multimodal).not.toContainText('文字、图片');
  await expect(page.locator('body')).not.toContainText(FAKE_KEY);
});

test('imports TTS voices and lets the learner override an unsupported catalog row', async ({
  page,
}) => {
  const [text, vision, asr, tts, embedding, , image] = siliconFlowModelIds;
  const state = modelSettingsMock([{ ...chatProvider(), name: 'SiliconFlow fixture', models: [] }]);
  await routeModelSettings(page, state);
  const recommended = { supported: true, inferred: true, reason: 'model_id' } as const;
  const unsupported = {
    supported: false,
    inferred: true,
    reason: 'model_id',
  } as const;
  const models = [
    { id: text, category: 'text', protocol: 'openai-chat', capabilities: ['text'], ...recommended },
    {
      id: vision,
      category: 'multimodal',
      protocol: 'openai-chat',
      capabilities: ['text', 'vision'],
      ...recommended,
    },
    {
      id: asr,
      category: 'asr',
      protocol: 'openai-audio',
      capabilities: ['speech'],
      ...recommended,
    },
    {
      id: tts,
      category: 'tts',
      protocol: 'openai-speech',
      capabilities: ['tts'],
      voice: `${tts}:alex`,
      ...recommended,
    },
    { id: embedding, category: 'embedding', capabilities: [], ...unsupported },
    { id: image, category: 'image_gen', capabilities: [], ...unsupported },
  ] satisfies FetchedModelRecord[];
  await page.route('**/api/v1/settings/providers/*/models/fetch', (route) =>
    route.fulfill({ json: { data: { models } } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings#models');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit provider' });
  await dialog.getByRole('button', { name: 'Fetch models', exact: true }).click();
  const catalog = dialog.getByRole('region', { name: 'Fetched models' });
  await expect(catalog.getByRole('button', { name: 'Recommended 4' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await catalog.getByRole('button', { name: 'Text-to-speech 1', exact: true }).click();
  await catalog.getByRole('checkbox', { name: tts, exact: true }).check();
  await catalog.getByRole('button', { name: 'Text 1', exact: true }).click();
  await catalog.getByRole('checkbox', { name: text, exact: true }).check();
  await catalog.getByRole('button', { name: 'Transcription 1' }).click();
  await catalog.getByRole('checkbox', { name: asr, exact: true }).check();
  await catalog.getByRole('button', { name: 'Unsupported 2' }).click();
  for (const id of [embedding, image])
    await expect(catalog.getByRole('checkbox', { name: id, exact: true })).toHaveCount(0);
  await expect(catalog.getByText('Manual protocol required')).toHaveCount(2);
  const manualAdd = catalog
    .locator('[data-category="image_gen"].fetched-model')
    .locator('div.fetched-model__row[data-unavailable="true"]')
    .getByRole('button', { name: 'Add manually' });
  await manualAdd.click();
  const manual = dialog.locator('.provider-model').first();
  await expect(manual.getByLabel('Model name', { exact: true })).toHaveValue(image);
  await chooseStudioOption(
    manual.getByRole('combobox', { name: 'Model transport protocol' }),
    'openai-speech',
  );
  await manual.getByLabel('Voice', { exact: true }).fill('ash');
  await expect
    .poll(() => catalog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
    .toBe(true);
  await expect
    .poll(() =>
      dialog
        .locator('.recognition-dialog__footer')
        .evaluate(
          (footer) =>
            footer.getBoundingClientRect().bottom <=
            footer.closest('dialog')!.getBoundingClientRect().bottom,
        ),
    )
    .toBe(true);
  await catalog.getByRole('button', { name: 'Multimodal 1' }).click();
  await catalog.getByRole('checkbox', { name: vision, exact: true }).check();
  await catalog.getByRole('button', { name: 'Add 4', exact: true }).click();
  const audioRow = dialog.locator('.provider-model').nth(3);
  const protocol = audioRow.getByRole('combobox', { name: 'Model transport protocol' });
  await expect(protocol).toHaveAttribute('value', 'openai-audio');
  expect(
    (await readOptions(protocol)).filter((label) => label === 'Audio Transcriptions'),
  ).toHaveLength(1);
  await expect(audioRow).toContainText('/audio/transcriptions');
  await expect(audioRow.getByRole('group', { name: 'Model capabilities' })).toHaveText('Speech');
  await expect(audioRow.getByRole('checkbox')).toHaveCount(0);
  await chooseStudioOption(protocol, 'openai-responses');
  await expect(audioRow.getByRole('checkbox', { name: 'Text' })).toBeChecked();
  await expect(audioRow).toContainText('/responses');
  await chooseStudioOption(protocol, 'openai-audio');
  await expect(audioRow.getByRole('checkbox', { name: 'Vision' })).toHaveCount(0);
  await expect(audioRow.getByRole('group', { name: 'Model capabilities' })).toHaveText('Speech');
  const speechRow = dialog.locator('.provider-model').last();
  const speechProtocol = speechRow.getByRole('combobox', { name: 'Model transport protocol' });
  await expect(speechProtocol).toHaveAttribute('value', 'openai-speech');
  expect(
    (await readOptions(speechProtocol)).filter((label) => label === 'Audio Speech (TTS)'),
  ).toHaveLength(1);
  await expect(speechRow.getByLabel('Voice', { exact: true })).toHaveValue(`${tts}:alex`);
  await chooseStudioOption(speechProtocol, 'openai-chat');
  await expect(speechRow.getByLabel('Voice', { exact: true })).toHaveCount(0);
  await chooseStudioOption(speechProtocol, 'openai-speech');
  await expect(speechRow.getByLabel('Voice', { exact: true })).toHaveValue('');
  await speechRow.getByLabel('Voice', { exact: true }).fill(`${tts}:anna`);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.providers[0]?.models).toEqual([
    { id: image, protocol: 'openai-speech', capabilities: ['tts'], voice: 'ash' },
    { id: text, protocol: 'openai-chat', capabilities: ['text'] },
    { id: vision, protocol: 'openai-chat', capabilities: ['text', 'vision'] },
    { id: asr, protocol: 'openai-audio', capabilities: ['speech'] },
    { id: tts, protocol: 'openai-speech', capabilities: ['tts'], voice: `${tts}:anna` },
  ]);
  expect(await readOptions(page.getByLabel('Default text model'), true)).toHaveLength(2);
  expect(await readOptions(page.getByLabel('Burned-in subtitle recognition'), true)).toEqual([
    `SiliconFlow fixture · ${vision}`,
  ]);
  expect(await readOptions(page.getByLabel('Cloud transcription'), true)).toEqual([
    `SiliconFlow fixture · ${asr}`,
  ]);
  expect(await readOptions(page.getByLabel('Cloud text-to-speech'), true)).toEqual([
    `SiliconFlow fixture · ${image}`,
    `SiliconFlow fixture · ${tts}`,
  ]);
});

test('a model test can be cancelled and a late answer does not overwrite the cancellation', async ({
  page,
}) => {
  const state = modelSettingsMock([chatProvider()]);
  await routeModelSettings(page, state);
  let release!: () => void;
  const late = new Promise<void>((resolve) => (release = resolve));
  let entered!: () => void;
  const started = new Promise<void>((resolve) => (entered = resolve));
  await page.route('**/api/v1/settings/providers/provider_chat/test', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ model: 'deepseek-chat' });
    entered();
    await late;
    try {
      await route.fulfill({
        json: { data: { ok: true, durationMs: 900, message: '晚到的成功结果' } },
      });
    } catch {
      // The page aborted the request when the test was cancelled.
    }
  });
  await page.goto('/settings#models');
  await page.getByRole('button', { name: '编辑' }).click();
  const dialog = page.getByRole('dialog', { name: '编辑服务商' });
  await dialog.getByRole('button', { name: '测试', exact: true }).click();
  await started;
  await expect(dialog.getByRole('status').filter({ hasText: '正在测试' })).toBeVisible();
  await dialog.getByRole('button', { name: '取消测试' }).click();
  await expect(dialog).toContainText('测试已取消。');
  release();
  await page.waitForTimeout(300);
  await expect(dialog).not.toContainText('晚到的成功结果');
});

test('deleting a provider in use names the features that still need it', async ({ page }) => {
  const state = modelSettingsMock([chatProvider()], {
    defaultText: { providerId: 'provider_chat', model: 'deepseek-chat' },
  });
  state.deleteConflicts.provider_chat = [
    { label: '默认文字模型' },
    { label: '句子翻译', inherited: true },
  ];
  await routeModelSettings(page, state);
  await page.goto('/settings#models');
  await page.getByLabel('DeepSeek 的更多操作').click();
  const remove = page.getByRole('button', { name: '删除服务商 DeepSeek' });
  await remove.click();
  await acceptStudioConfirmation(remove);
  await expect(page.getByRole('alert')).toHaveText(
    '服务商仍被功能使用：默认文字模型、句子翻译（跟随默认）。先在“功能分配”里给它们换一个模型，跟随默认的功能也可以设为“不使用”。',
  );
  await expect(page.locator('.provider-row')).toHaveCount(1);
});

test('model settings fit a phone screen without horizontal scrolling', async ({ page }) => {
  const state = modelSettingsMock([chatProvider()], {
    defaultText: { providerId: 'provider_chat', model: 'deepseek-chat' },
  });
  await routeModelSettings(page, state);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings#models');
  await expect(page.locator('.feature-models__row')).toHaveCount(7);
  await page.getByRole('button', { name: '编辑' }).click();
  await expect(page.getByRole('dialog', { name: '编辑服务商' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
});
