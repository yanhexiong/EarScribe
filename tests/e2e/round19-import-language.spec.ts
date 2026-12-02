import { expect, test } from '@playwright/test';

test('import language pattern accepts en and en-US without browser regex errors', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const blockedWrites: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/api/v1/**', async (route) => {
    const method = route.request().method();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      blockedWrites.push(method + ' ' + new URL(route.request().url()).pathname);
      await route.abort();
      return;
    }
    await route.continue();
  });

  await page.goto('/materials/import');
  await expect(page.locator('.import-rule-selector')).toContainText('原文 en');
  await page.getByText('微调本次参数', { exact: true }).click();
  const language = page.getByLabel('原文语言', { exact: true });
  await expect(language).toHaveValue('');
  for (const value of ['en', 'en-US']) {
    await language.fill(value);
    await expect
      .poll(() =>
        language.evaluate((input) => {
          if (!(input instanceof HTMLInputElement)) throw new Error('Expected a language input');
          return input.validity.valid;
        }),
      )
      .toBe(true);
  }
  await language.fill('en!');
  const invalidState = await language.evaluate((input) => {
    if (!(input instanceof HTMLInputElement)) throw new Error('Expected a language input');
    return {
      valid: input.validity.valid,
      patternMismatch: input.validity.patternMismatch,
    };
  });

  expect(invalidState).toEqual({ valid: false, patternMismatch: true });
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(blockedWrites).toEqual([]);
});
