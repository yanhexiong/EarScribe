import { expect, type Locator } from '@playwright/test';

export async function chooseStudioOption(
  combobox: Locator,
  choice: string | { label: string },
): Promise<void> {
  await combobox.click();
  await expect(combobox).toHaveAttribute('aria-expanded', 'true');
  const id = await combobox.getAttribute('aria-controls');
  const listbox = combobox.page().locator(`[id=${JSON.stringify(id)}]`);
  const option =
    typeof choice === 'string'
      ? listbox.locator(`[role="option"][data-value=${JSON.stringify(choice)}]`)
      : listbox.getByRole('option', { name: choice.label, exact: true });
  await option.click();
}

export async function acceptStudioConfirmation(origin: Locator): Promise<void> {
  const confirmation = origin.page().locator('dialog.action-confirmation[open]');
  await expect(confirmation).toBeVisible();
  await confirmation.locator('button[value="confirm"]').click();
}
