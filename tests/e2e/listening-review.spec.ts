import { expect, test, type Page } from '@playwright/test';
import { reviewWorkspace } from './review-actions';

const sentences = ['We begin here.', 'They planted seeds.', 'Tomorrow we return.'];
const transcript = sentences.join(' ');
const times = [
  [200, 1500],
  [1600, 3500],
  [4200, 5600],
] as const;

function wav(seconds = 8) {
  const sampleRate = 8000;
  const sampleCount = sampleRate * seconds;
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

/** An automatically aligned draft: every sentence awaits review, two carry listening advice. */
async function createAlignedDraft(page: Page) {
  const imported = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title: '重点试听校对',
      format: 'text',
      text: transcript,
      audio: { name: 'listening-review.wav', mimeType: 'audio/wav', buffer: wav() },
    },
  });
  expect(imported.ok()).toBeTruthy();
  const { materialId } = (await imported.json()).data as { materialId: string };
  const advice = (reasons: string[]) => ({
    engine: 'wav2vec2-base-960h-onnx-int8-v2-c9567efbe9c1',
    confidence: 0.0001,
    needsListeningReview: true,
    reasons: ['english_ctc_standard', 'listening_review_recommended', ...reasons],
  });
  const segments = sentences.map((text, index) => {
    const textStartOffset = transcript.indexOf(text);
    const [start, end] = times[index]!;
    return {
      text,
      textStartOffset,
      textEndOffset: textStartOffset + text.length,
      timeStartMs: start,
      timeEndMs: end,
      playbackStartMs: start - 80,
      playbackEndMs: end + 120,
      alignmentStatus: 'needs_review',
      ...(index === 1 ? { alignmentReview: advice(['speech_onset_precedes_ctc']) } : {}),
      ...(index === 2 ? { alignmentReview: advice(['dtw_disagreement_ms:640']) } : {}),
    };
  });
  const revision = await page.request.post(`/api/v1/materials/${materialId}/revisions`, {
    data: {
      correctedText: transcript,
      transcriptKind: 'provided',
      status: 'needs_review',
      segments,
    },
  });
  expect(revision.ok()).toBeTruthy();
  const revisionId = ((await revision.json()).data as { id: string }).id;
  const detail = (
    await (
      await page.request.get(`/api/v1/materials/${materialId}?revisionId=${revisionId}`)
    ).json()
  ).data as { segments: Array<{ id: string }> };
  return { materialId, revisionId, segmentIds: detail.segments.map((segment) => segment.id) };
}

test('listening advice is explained, filterable and kept with unchanged sentences on save', async ({
  page,
}) => {
  // Without server peaks the editor decodes the file; failing both forces the native fallback.
  await page.route('**/api/v1/media/*/waveform', (route) => route.fulfill({ status: 503 }));
  await page.addInitScript(() => {
    AudioContext.prototype.decodeAudioData = () =>
      Promise.reject(new DOMException('Synthetic decoder failure', 'EncodingError'));
    // Record every seek so the test can tell which range an audition starts from.
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!;
    const seeks: number[] = [];
    Object.assign(window, { seeks });
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get() {
        return time.get!.call(this);
      },
      set(value: number) {
        seeks.push(value);
        time.set!.call(this, value);
      },
    });
  });
  const material = await createAlignedDraft(page);
  await page.goto(
    `/materials/${material.materialId}/edit?step=transcript&review=alignment&revision=${material.revisionId}&segment=${material.segmentIds[0]}`,
  );

  const workspace = reviewWorkspace(page);
  const sentenceTable = workspace.getByRole('region', { name: '文稿句子表', exact: true });
  const sentenceFilter = sentenceTable.getByRole('group', { name: '筛选文稿句子' });
  const lowConfidence = sentenceFilter.getByRole('button', { name: '低置信 2', exact: true });
  await expect(workspace).toBeVisible();
  await lowConfidence.click();
  await expect(lowConfidence).toHaveAttribute('aria-pressed', 'true');
  await expect(sentenceTable.locator('[data-row-id]')).toHaveCount(2);

  const secondSentence = sentenceTable.getByRole('option', {
    name: '选择第 2 句',
    exact: true,
  });
  await secondSentence.click();
  await expect(secondSentence).toHaveAttribute('aria-selected', 'true');
  const currentSentence = workspace.getByRole('region', { name: '当前句编辑', exact: true });
  await expect(currentSentence).toContainText('语音起音可能早于句首');

  // Auditioning an unchanged sentence plays the saved playback range, not the editor range.
  const audio = page.locator('.audio-alignment-editor audio.segment-audio-native');
  await expect
    .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).readyState))
    .toBeGreaterThan(0);
  await page
    .locator('.audio-alignment-editor')
    .getByRole('button', { name: '试听当前句', exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { seeks: number[] }).seeks.at(-1)))
    .toBe(1.52);

  await workspace.getByRole('button', { name: '确认并下一句', exact: true }).click();
  // An unreferenced draft may be updated in place, so wait for the saved status instead of an id.
  await expect
    .poll(async () => (await savedSegments(page, material.materialId))[1]!.alignmentStatus)
    .toBe('manual');
  await expect(sentenceTable.locator('[data-row-id]')).toHaveCount(1);
  const thirdSentence = sentenceTable.getByRole('option', {
    name: '选择第 3 句',
    exact: true,
  });
  await expect(thirdSentence).toHaveAttribute('aria-selected', 'true');
  await expect(currentSentence).toContainText('与备用对齐相差 640 毫秒');

  const saved = await savedSegments(page, material.materialId);
  expect(saved.map((segment) => segment.alignmentStatus)).toEqual([
    'needs_review',
    'manual',
    'needs_review',
  ]);
  expect(saved.map((segment) => [segment.playbackStartMs, segment.playbackEndMs])).toEqual(
    times.map(([start, end]) => [start - 80, end + 120]),
  );
  expect(saved[1]!.alignmentReview?.reasons).toContain('speech_onset_precedes_ctc');
  expect(saved[2]!.alignmentReview?.needsListeningReview).toBe(true);

  // Moving a boundary drops the automatic padding and advice of that sentence only.
  const start = workspace.getByLabel('本句开始时间', { exact: true });
  await start.fill('4.3');
  await start.press('Tab');
  await expect(start).toHaveValue('0:04.300');
  await workspace.getByRole('button', { name: '确认并下一句', exact: true }).click();
  await expect
    .poll(async () => (await savedSegments(page, material.materialId))[2]!.alignmentStatus)
    .toBe('manual');
  const edited = await savedSegments(page, material.materialId);
  expect(edited[2]).toMatchObject({ alignmentStatus: 'manual', timeStartMs: 4300 });
  expect(edited[2]!.playbackStartMs).toBeUndefined();
  expect(edited[2]!.alignmentReview).toBeUndefined();
  expect(edited[0]).toMatchObject({ playbackStartMs: 120, playbackEndMs: 1620 });
  expect(edited[1]!.alignmentReview?.needsListeningReview).toBe(true);
});

/** Segments of the revision the editor currently shows (its id is kept in the URL). */
async function savedSegments(page: Page, materialId: string) {
  const revisionId = new URL(page.url()).searchParams.get('revision');
  const response = await page.request.get(
    `/api/v1/materials/${materialId}?revisionId=${revisionId}`,
  );
  expect(response.ok()).toBeTruthy();
  return (
    (await response.json()).data as {
      segments: Array<{
        alignmentStatus: string;
        timeStartMs: number | null;
        playbackStartMs?: number;
        playbackEndMs?: number;
        alignmentReview?: { needsListeningReview: boolean; reasons: string[] };
      }>;
    }
  ).segments;
}
