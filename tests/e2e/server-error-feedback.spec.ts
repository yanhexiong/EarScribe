import { expect, test } from '@playwright/test';

test('an internal server failure shows the Chinese action and traceable error id', async ({
  page,
}) => {
  const errorId = 'round21-synthetic-error-id';
  const message = `服务处理失败，请稍后重试。如需反馈，请提供错误编号 ${errorId}。`;
  await page.route('**/api/v1/materials', (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: 'internal_error', message, errorId }, requestId: 'round21-request' },
    }),
  );
  await page.goto('/materials');
  await expect(page.getByText(message, { exact: true })).toBeVisible();
});
