import { expect, test } from '@playwright/test';

test('clearing an empty material search resets the query and restores the list', async ({
  page,
}) => {
  const searches: string[] = [];
  await page.route('**/api/v1/materials**', async (route) => {
    const request = route.request();
    if (request.method() !== 'GET') {
      await route.abort();
      return;
    }
    const query = new URL(request.url()).searchParams.get('q') ?? '';
    searches.push(query);
    const materials = query
      ? []
      : [
          {
            id: 'round19-search-result',
            learnerId: 'local',
            title: '可恢复的 LTT 材料',
            source: 'manual',
            sourceItemId: null,
            sourceUrl: null,
            series: null,
            chapter: null,
            narrator: null,
            language: 'en',
            difficulty: null,
            intendedUse: 'personal',
            mediaId: null,
            durationMs: 8000,
            currentRevisionId: null,
            createdAt: '2026-10-23T00:00:00.000Z',
            updatedAt: '2026-10-23T00:00:00.000Z',
            archivedAt: null,
            workflow: {
              stage: 'transcript',
              revisionStatus: null,
              exerciseVersionCount: 0,
              hasAudio: false,
              unalignedSegmentCount: 0,
            },
          },
        ];
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ data: materials }),
    });
  });

  await page.goto('/materials');
  const search = page.getByLabel('搜索材料', { exact: true });
  await search.fill('not-found-481');
  await expect(page.getByText('没有匹配的材料', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '清除搜索', exact: true }).click();

  await expect(search).toHaveValue('');
  await expect(page.getByRole('link', { name: /可恢复的 LTT 材料/ })).toBeVisible();
  expect(searches).toContain('not-found-481');
  expect(searches).toContain('');
});
