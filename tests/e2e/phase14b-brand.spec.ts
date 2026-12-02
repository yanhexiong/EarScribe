import { expect, test, type Page } from '@playwright/test';

const brandMark = 'svg.brand-mark__image';
const paletteFavicon = 'link[rel="icon"][type="image/svg+xml"]';

test.use({ locale: 'en-US' });

async function expectMatchingMarks(page: Page) {
  const href = await page.locator(paletteFavicon).getAttribute('href');
  expect(href).toMatch(/^data:image\/svg\+xml,/u);
  const [sidebar, favicon] = await page.locator(brandMark).evaluate(async (mark, url) => {
    const background = mark.querySelector('rect')!;
    const wave = mark.querySelector('path')!;
    const image = new Image();
    image.src = url!;
    await image.decode();
    const svg = new DOMParser().parseFromString(
      decodeURIComponent(url!.slice(url!.indexOf(',') + 1)),
      'image/svg+xml',
    );
    return [
      {
        bg: getComputedStyle(background).fill,
        fg: getComputedStyle(wave).stroke,
        stroke: getComputedStyle(background).stroke,
      },
      {
        bg: svg.querySelector('rect')?.getAttribute('fill'),
        fg: svg.querySelector('path')?.getAttribute('stroke'),
        stroke: svg.querySelector('rect')?.getAttribute('stroke'),
      },
    ];
  }, href);
  expect(favicon).toEqual(sidebar);
  return sidebar;
}

test('the vector brand and favicon follow palette switches and a saved custom accent', async ({
  page,
}) => {
  await page.route('**/api/v1/**', (route) => route.abort());
  await page.goto('/');
  const root = page.locator('html');
  const trigger = page.getByRole('button', { name: 'Interface color palette' });
  const picker = page.getByRole('dialog', { name: 'Interface color palette' });
  await expect(root).toHaveAttribute('data-palette', 'pine');
  await expect(page.locator(brandMark)).toBeVisible();
  await expect(page.locator(brandMark)).toHaveAttribute('viewBox', '0 0 64 64');
  await expect(page.locator(brandMark)).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('link[rel="icon"][href="/favicon.ico"]')).toHaveCount(1);
  const staticFavicon = await page.request.get('/icons/icon.svg');
  expect(staticFavicon.ok()).toBe(true);
  expect(staticFavicon.headers()['content-type']).toContain('image/svg+xml');
  expect(await staticFavicon.text()).toContain('fill="#e8f4ef"');
  expect((await page.request.get('/favicon.ico')).ok()).toBe(true);
  const pine = await expectMatchingMarks(page);
  expect(pine).toEqual({
    bg: 'rgb(232, 244, 239)',
    fg: 'rgb(15, 92, 71)',
    stroke: 'rgb(15, 92, 71)',
  });

  await trigger.click();
  await picker.getByRole('button', { name: 'Slate Blue' }).click();
  await expect(root).toHaveAttribute('data-palette', 'slate');
  const slate = await expectMatchingMarks(page);
  expect(slate.fg).not.toBe(pine.fg);
  expect(slate.bg).not.toBe(pine.bg);

  await picker.getByRole('button', { name: 'Midnight Dark' }).click();
  await expect(root).toHaveAttribute('data-palette', 'midnight');
  const midnight = await expectMatchingMarks(page);
  expect(midnight.fg).not.toBe(slate.fg);
  expect(midnight.bg).not.toBe(slate.bg);

  await picker.getByLabel('Custom accent color').fill('#913db1');
  await expect(root).toHaveAttribute('data-custom-accent', '');
  const custom = await expectMatchingMarks(page);
  expect(custom.fg).not.toBe(midnight.fg);
  await page.reload();
  await expect(root).toHaveAttribute('data-custom-accent', '');
  expect(await expectMatchingMarks(page)).toEqual(custom);

  await trigger.click();
  await picker.getByRole('button', { name: 'Reset to palette default' }).click();
  await expect(root).not.toHaveAttribute('data-custom-accent', '');
  expect(await expectMatchingMarks(page)).toEqual(midnight);
});
