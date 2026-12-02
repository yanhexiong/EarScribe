import type { Page } from '@playwright/test';

export async function mockReviewMedia(page: Page, materialId: string, durationMs = 8000) {
  await page.route(`**/api/v1/materials/${materialId}/video-source`, (route) =>
    route.fulfill({
      json: {
        data: {
          materialId,
          status: 'unsupported',
          reason: '此测试没有视频画面。',
          width: null,
          height: null,
          durationMs,
          sourceUrl: null,
          fetchJobId: null,
        },
      },
    }),
  );
  await page.route('**/api/v1/media/*/waveform', (route) =>
    route.fulfill({
      json: {
        data: {
          version: 1,
          peaksPerSecond: 2,
          durationMs,
          peaks: Array.from({ length: Math.ceil(durationMs / 500) }, (_, index) =>
            index % 2 ? 150 : 80,
          ),
        },
      },
    }),
  );
}
