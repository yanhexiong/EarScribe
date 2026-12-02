import { expect, test } from '@playwright/test';
import { chooseStudioOption } from './studio-controls';
import type { DailyPlanSettings, TextProcessingConfig } from '@listening/contracts';

test('General settings persist daily study and transcript defaults, then Plan opens with today first', async ({
  page,
}) => {
  const planPath = '/api/v1/daily-plan/settings';
  const textPath = '/api/v1/text-processing';
  const originalPlan = (await (await page.request.get(planPath)).json()).data as DailyPlanSettings;
  const originalText = (await (await page.request.get(textPath)).json())
    .data as TextProcessingConfig;

  try {
    await page.goto('/settings#text-processing');
    await expect(
      page
        .getByRole('navigation', { name: '设置分区' })
        .getByRole('link', { name: '常规与学习偏好' }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#text-processing')).toBeFocused();
    await expect(page.locator('#text-processing')).toHaveCSS('outline-style', 'none');
    const threshold = page.getByLabel('长句阈值（词）');
    const split = page.getByRole('checkbox', { name: '长句按逗号细分' });
    await split.check();
    await threshold.fill(String(originalText.maxSentenceWords === 33 ? 34 : 33));
    const silence = page.getByRole('group', { name: '默认长静音检测' });
    await silence.getByRole('checkbox', { name: '检测长静音' }).check();
    await silence.getByLabel('最短静音（秒）').fill('4');
    await silence.getByLabel('静音音量阈值（dB）').fill('-45');
    await silence.getByLabel('边界保留（毫秒）').fill('250');
    await chooseStudioOption(silence.getByLabel('检测后的播放方式'), 'keep');
    await page.getByRole('button', { name: '保存处理默认值' }).click();
    await expect(page.getByText('默认文稿处理规则已保存。')).toBeVisible();
    expect((await (await page.request.get(textPath)).json()).data).toMatchObject({
      splitOnCommas: true,
      maxSentenceWords: originalText.maxSentenceWords === 33 ? 34 : 33,
      audio: {
        enabled: true,
        minSilenceMs: 4000,
        noiseDb: -45,
        paddingMs: 250,
        defaultAction: 'keep',
      },
      rules: originalText.rules,
    });

    const sentence = page.getByRole('switch', { name: '默认逐句听写模式' });
    await expect(sentence).toHaveAttribute('aria-checked', 'false');
    await sentence.click();
    expect(
      await page.evaluate(() => localStorage.getItem('listening.dictation.sentenceMode')),
    ).toBe('1');
    const minutes = originalPlan.dailyMinutes === 35 ? 40 : 35;
    const workload = page.getByRole('region', { name: '学习量' });
    await workload.getByText('计划范围', { exact: true }).click();
    const dailyGoal = workload.getByRole('spinbutton', { name: '每日计划目标时长（分钟）' });
    const includeReviews = !originalPlan.includeReviews;
    const priority = workload.getByRole('checkbox', { name: '优先安排到期复习' });
    await dailyGoal.fill('4');
    await dailyGoal.press('Tab');
    await expect(dailyGoal).toHaveValue(String(originalPlan.dailyMinutes));

    let releaseFirstWrite!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    await page.route('**' + planPath, async (route) => {
      if (route.request().method() === 'PATCH') await firstWrite;
      await route.continue();
    });
    const savingStatus = workload.getByRole('status');
    try {
      await dailyGoal.fill(String(minutes));
      // Clicking the switch blurs the minutes input while its PATCH is pending.
      await priority.click();
      await expect(savingStatus).toHaveText('正在保存学习量…');
    } finally {
      releaseFirstWrite();
    }
    await expect(savingStatus).toHaveText('学习量已保存。');
    expect((await (await page.request.get(planPath)).json()).data).toMatchObject({
      dailyMinutes: minutes,
      includeReviews,
      shelfIds: originalPlan.shelfIds,
    });
    await page.reload();
    await expect(sentence).toHaveAttribute('aria-checked', 'true');
    await workload.getByText('计划范围', { exact: true }).click();
    await expect(priority).toBeChecked({ checked: includeReviews });

    await page.goto('/plan');
    await expect(page.getByRole('heading', { name: '今天', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '调整学习量' }).click();
    const planWorkload = page.getByRole('dialog', { name: '调整学习量' });
    await planWorkload.getByText('计划范围', { exact: true }).click();
    await expect(
      planWorkload.getByRole('spinbutton', { name: '每日计划目标时长（分钟）' }),
    ).toHaveValue(String(minutes));
    await expect(planWorkload.getByRole('checkbox', { name: '优先安排到期复习' })).toBeChecked({
      checked: includeReviews,
    });
  } finally {
    const plan = (await (await page.request.get(planPath)).json()).data as DailyPlanSettings;
    const text = (await (await page.request.get(textPath)).json()).data as TextProcessingConfig;
    const { version: _planVersion, ...planSettings } = originalPlan;
    const { version: _textVersion, schemaVersion: _schemaVersion, ...textSettings } = originalText;
    await page.request.patch(planPath, {
      data: { ...planSettings, expectedVersion: plan.version },
    });
    await page.request.put(textPath, { data: { ...textSettings, expectedVersion: text.version } });
  }
});

test('changing the review batch size persists the preference and reloads the due queue', async ({
  page,
}) => {
  const path = '/api/v1/settings';
  const saved = (await (await page.request.get(path)).json()).data.preferences
    .reviewBatchSize as number;
  try {
    await page.goto('/reviews');
    const size = page.getByLabel('每批数量');
    await expect(size).toHaveAttribute('value', String(saved));
    const next = saved === 30 ? 15 : 30;
    const requestedBatch = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === '/api/v1/reviews/due' && url.searchParams.get('limit') === String(next)
      );
    });
    await chooseStudioOption(size, String(next));
    await requestedBatch;
    await expect(size).toHaveAttribute('value', String(next));
    await page.goto('/settings#preferences');
    await expect(page.getByLabel('每批复习数量', { exact: false })).toHaveAttribute(
      'value',
      String(next),
    );
  } finally {
    await page.request.patch(path, { data: { preferences: { reviewBatchSize: saved } } });
  }
});

test('model settings explain supported API protocols and service URLs', async ({ page }) => {
  await page.goto('/settings#models');
  await page.getByText('服务地址与接口格式', { exact: true }).click();
  const help = page.locator('.provider-protocol-help');
  await expect(help).toContainText('/chat/completions');
  await expect(help).toContainText('/responses');
  await expect(help).toContainText('不支持');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    .toBe(true);
});
