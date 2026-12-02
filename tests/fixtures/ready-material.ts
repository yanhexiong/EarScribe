import { expect, type Page } from '@playwright/test';

export function fixtureWav(seconds = 8) {
  const audio = Buffer.alloc(44 + 8000 * seconds * 2);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8000, 24);
  audio.writeUInt32LE(16000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(audio.length - 44, 40);
  return audio;
}

/** Synthetic audio and explicitly confirmed timings for cloze-authoring fixtures. */
export async function importReadyMaterial(
  page: Page,
  title: string,
  text: string,
  confirmed = true,
) {
  const seconds = 8;
  const audio = fixtureWav(seconds);
  const response = await page.request.post('/api/v1/materials/import', {
    multipart: {
      title,
      format: 'text',
      text,
      audio: { name: 'confirmed-fixture.wav', mimeType: 'audio/wav', buffer: audio },
    },
  });
  expect(response.ok()).toBeTruthy();
  const imported = (await response.json()).data as { materialId: string; revisionId: string };
  const detail = (await (await page.request.get(`/api/v1/materials/${imported.materialId}`)).json())
    .data;
  const updated = await page.request.patch(`/api/v1/revisions/${imported.revisionId}`, {
    data: {
      expectedVersion: detail.revision.version,
      correctedText: detail.revision.correctedText,
      status: 'needs_review',
      segments: detail.segments.map(
        (
          segment: { text: string; textStartOffset: number; textEndOffset: number },
          index: number,
        ) => ({
          text: segment.text,
          textStartOffset: segment.textStartOffset,
          textEndOffset: segment.textEndOffset,
          timeStartMs: Math.floor((index * seconds * 1000) / detail.segments.length),
          timeEndMs: Math.floor(((index + 1) * seconds * 1000) / detail.segments.length),
          alignmentStatus: 'manual',
        }),
      ),
    },
  });
  expect(updated.ok()).toBeTruthy();
  if (confirmed) {
    const revision = (await updated.json()).data;
    const published = await page.request.post(`/api/v1/revisions/${imported.revisionId}/publish`, {
      data: { expectedVersion: revision.version },
    });
    expect(published.ok()).toBeTruthy();
  }
  return imported;
}
