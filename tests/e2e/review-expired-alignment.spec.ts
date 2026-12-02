import { expect, test } from '@playwright/test';

function wav() {
  const sampleRate = 8000;
  const sampleCount = sampleRate;
  const bytes = Buffer.alloc(44 + sampleCount * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(sampleCount * 2, 40);
  return bytes;
}

test('expired review alignment explains sentence fallback and offers only realignment', async ({
  page,
}) => {
  await page.route('**/api/v1/media/media-expired/regions', (route) =>
    route.fulfill({ json: { data: null } }),
  );
  await page.route('**/api/v1/media/media-expired', (route) =>
    route.fulfill({ body: wav(), headers: { 'content-type': 'audio/wav' } }),
  );
  await page.route('**/api/v1/settings', (route) =>
    route.fulfill({
      json: { data: { preferences: { reviewBatchSize: 1, playbackRate: 1 } } },
    }),
  );
  await page.route('**/api/v1/reviews/due**', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            card: { id: 'card-expired', dueAt: '2026-11-01T00:00:00.000Z' },
            targetBlank: { id: 'blank-expired', wordCount: 1 },
            segment: {
              id: 'segment-current',
              revisionId: 'revision-current',
              ordinal: 0,
              text: 'We heard birds.',
              clozeText: 'We heard {{blank:blank-expired}}.',
              textStartOffset: 0,
              textEndOffset: 15,
              timeStartMs: 0,
              timeEndMs: 1000,
            },
            cues: [
              {
                id: 'cue-expired',
                clozeText: 'We heard {{blank:blank-expired}}.',
                timeStartMs: 400,
                timeEndMs: 800,
                hiddenWordCount: 1,
                timing: 'segment',
                alignmentExpired: true,
              },
            ],
            materialTitle: '过期对齐材料',
            materialId: 'material-expired',
            mediaId: 'media-expired',
            pendingReview: null,
          },
        ],
      },
    }),
  );

  await page.goto('/reviews?cards=card-expired');

  const notice = page.getByRole('alert');
  await expect(notice).toContainText('这部分对齐结果已过期，需要重新对齐。');
  await expect(notice).toContainText('当前按句子范围播放。');
  await expect(notice.getByRole('link', { name: '重新对齐' })).toHaveAttribute(
    'href',
    '/materials/material-expired/edit?step=transcript&review=alignment',
  );
  await expect(notice.getByRole('link')).toHaveCount(1);
  await expect(notice.getByRole('link', { name: '在材料编辑器中对齐音频文字' })).toHaveCount(0);
});
