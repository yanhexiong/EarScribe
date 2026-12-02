import { expect, test } from '@playwright/test';

test('manages and searches persisted import rules using the localized Studio controls', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('listening.locale', 'en'));
  await page.goto('/import-rules');
  const library = page.getByRole('region', { name: 'Import Rule Library' });
  await expect(library).toBeVisible();
  const youtube = library.getByRole('listitem').filter({
    has: page.getByRole('heading', {
      name: 'YouTube English video (subtitles first)',
      exact: true,
    }),
  });
  await expect(youtube.getByText('Built-in · Enabled')).toBeVisible();
  await youtube
    .getByRole('button', { name: 'Duplicate YouTube English video (subtitles first)' })
    .click();
  const builtinCopy = page.getByRole('dialog', { name: 'Duplicate import rule' });
  await builtinCopy.getByRole('textbox', { name: 'Rule name' }).fill('Video subtitle preset copy');
  await builtinCopy.getByRole('button', { name: 'Duplicate rule' }).click();
  const localizedCopy = library
    .getByRole('listitem')
    .filter({ hasText: 'Video subtitle preset copy' });
  await expect(localizedCopy).toContainText('Import videos, Shorts and youtu.be share links.');
  expect(await localizedCopy.innerText()).not.toMatch(
    /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u,
  );
  await localizedCopy.getByRole('button', { name: 'Delete Video subtitle preset copy' }).click();
  await page
    .getByRole('dialog', { name: 'Confirm action' })
    .getByRole('button', { name: 'Confirm', exact: true })
    .click();
  await expect(localizedCopy).toHaveCount(0);

  await library.getByRole('button', { name: 'New rule' }).click();
  const create = page.getByRole('dialog', { name: 'New import rule' });
  await create.getByRole('textbox', { name: 'Rule name' }).fill('Nature audio');
  await create.getByRole('textbox', { name: 'Match domains' }).fill('media.example.org');
  await create.getByRole('textbox', { name: 'Match file extensions' }).fill('mp3');
  await create.getByRole('combobox', { name: 'Source channel' }).click();
  await create.getByRole('option', { name: 'Direct media link' }).click();
  await create.getByText('Parsing and language options').click();
  await create.getByRole('textbox', { name: 'Source language' }).fill('en-GB');
  await create.getByRole('combobox', { name: 'Content type' }).click();
  await create.getByRole('option', { name: 'Audio', exact: true }).click();
  await create.getByRole('button', { name: 'Save rule' }).click();
  await expect(create).toBeHidden();

  const search = library.getByRole('searchbox', { name: 'Search rules' });
  await search.fill('media.example.org');
  const custom = library.getByRole('listitem').filter({ hasText: 'Nature audio' });
  await expect(custom.getByText('Custom · Enabled')).toBeVisible();
  await expect(custom.getByText('Audio · Source en-GB')).toBeVisible();
  await expect(youtube).toHaveCount(0);
  const screenshot = process.env.LISTENING_IMPORT_RULE_SCREENSHOT;
  if (screenshot) {
    await search.clear();
    await expect(youtube).toBeVisible();
    await page.screenshot({ path: screenshot });
  }

  await custom.getByRole('button', { name: 'Edit Nature audio' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit import rule' });
  await edit.getByRole('textbox', { name: 'Rule name' }).fill('Daily nature audio');
  await edit.getByRole('button', { name: 'Save rule' }).click();
  await expect(library.getByRole('heading', { name: 'Daily nature audio' })).toBeVisible();
  await custom.getByRole('button', { name: 'Disable Daily nature audio' }).click();
  await expect(custom.getByText('Custom · Disabled')).toBeVisible();

  await custom.getByRole('button', { name: 'Duplicate Daily nature audio' }).click();
  const duplicate = page.getByRole('dialog', { name: 'Duplicate import rule' });
  await duplicate.getByRole('textbox', { name: 'Rule name' }).fill('Outdoor recordings');
  await duplicate.getByRole('button', { name: 'Duplicate rule' }).click();
  await expect(library.getByRole('heading', { name: 'Outdoor recordings' })).toBeVisible();
  await library.getByRole('button', { name: 'Delete Outdoor recordings' }).click();
  await page
    .getByRole('dialog', { name: 'Confirm action' })
    .getByRole('button', { name: 'Confirm', exact: true })
    .click();
  await expect(library.getByRole('heading', { name: 'Outdoor recordings' })).toHaveCount(0);

  await search.clear();
  await youtube
    .getByRole('button', { name: 'Disable YouTube English video (subtitles first)' })
    .click();
  await expect(youtube.getByText('Built-in · Disabled')).toBeVisible();
  await youtube
    .getByRole('button', { name: 'Reset YouTube English video (subtitles first) to its defaults' })
    .click();
  await expect(youtube.getByText('Built-in · Enabled')).toBeVisible();

  await page.reload();
  await expect(library.getByRole('heading', { name: 'Daily nature audio' })).toBeVisible();
});
