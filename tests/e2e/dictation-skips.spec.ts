import { expect } from '@playwright/test';
import type { SessionDetail } from '@listening/contracts';
import { apiData, readyExercise, startDictation, test } from './phase14d-study-fixtures';

for (const [binding, key] of [
  ['Tab', 'Tab'],
  ['Alt+KeyK', 'Alt+K'],
] as const) {
  test(`${key} skips a blank and keeps it distinct from an empty answer after reload`, async ({
    page,
    studyServer,
  }) => {
    await studyServer.setTime('2026-12-03T02:00:00.000Z');
    await page.addInitScript(() => localStorage.setItem('listening.locale', 'zh-CN'));
    const material = await readyExercise(page, 'Keyboard skip regression');
    const started = await startDictation(page, material.exerciseVersionId);
    const route = `/sessions/${started.session.id}`;
    const firstId = started.blanks[0]!.id;
    const draft = async () =>
      (await apiData<SessionDetail>(await page.request.get(`/api/v1${route}`))).draft;
    await apiData(
      await page.request.put('/api/v1/settings/shortcuts', {
        data: { 'dictation.skip': binding },
      }),
    );

    await page.goto(route);
    const first = page.getByLabel('第 1 个空', { exact: true });
    const second = page.getByLabel('第 2 个空', { exact: true });
    const shortcuts = page.locator('[aria-label="听写快捷键"]');
    await expect(shortcuts).toContainText('跳过当前空格');
    await first.press(key);
    await expect(second).toBeFocused();
    await expect(first).toHaveAttribute('placeholder', '已跳过');
    await expect.poll(async () => (await draft()).skippedBlankIds).toEqual([firstId]);

    await page.reload();
    await expect(first).toHaveAttribute('placeholder', '已跳过');
    await first.fill('light');
    await expect(first).not.toHaveAttribute('placeholder');
    await expect.poll(async () => (await draft()).skippedBlankIds).toEqual([]);
    await first.clear();
    await first.press(key);
    await expect(second).toBeFocused();
    await page.getByRole('button', { name: '提交本单元并订正' }).click();
    await page.getByRole('button', { name: '仍要提交' }).click();
    await expect(page.getByRole('button', { name: '完成本轮' })).toBeVisible();
    const stats = page.locator('.unit-review-stats');
    for (const label of ['已跳过', '留空']) {
      const count = stats.locator('div').filter({ has: page.getByText(label, { exact: true }) });
      await expect(count.locator('dd')).toHaveText('1');
      await expect(
        page
          .locator('.correction-row__original s')
          .filter({ hasText: new RegExp('^' + label + '$') }),
      ).toBeVisible();
    }

    const result = await apiData<SessionDetail>(await page.request.get(`/api/v1${route}`));
    expect(result.attempts.flatMap(({ outcomes }) => outcomes).map(({ state }) => state)).toEqual([
      'skipped',
      'empty',
    ]);
    expect(result.attempts.reduce((total, item) => total + item.wrongBlankCount, 0)).toBe(2);
  });
}
