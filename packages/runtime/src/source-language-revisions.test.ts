import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createRuntime } from './runtime.js';

it('cleans initial pasted subtitles and preserves generated evidence across save, reopen, and backup restore', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'source-language-revision-'));
  let runtime = await createRuntime(directory);
  try {
    const imported = runtime.app.createMaterial({
      title: 'Bilingual subtitle',
      language: 'en',
      initialText: 'Yeah.\n对。',
      initialSegments: [
        {
          text: 'Yeah.\n对。',
          textStartOffset: 0,
          textEndOffset: 7,
          timeStartMs: 0,
          timeEndMs: 1000,
          alignmentStatus: 'needs_review',
        },
      ],
    });
    expect(imported.revision?.correctedText).toBe('Yeah.');
    expect(imported.segments[0]).toMatchObject({ text: 'Yeah.', translationNeedsReview: true });
    expect(imported.revision?.sourceCleanupEvidence).toMatchObject([
      { action: 'moved_to_translation', fragment: '对。', sourceOrdinal: 0 },
    ]);

    const source = imported.revision!;
    const sourceSegment = imported.segments[0]!;
    const updated = runtime.app.updateRevision(source.id, source.version, {
      correctedText: 'Yeah.对。',
      status: 'needs_review',
      segments: [
        {
          id: sourceSegment.id,
          text: 'Yeah.对。',
          textStartOffset: 0,
          textEndOffset: 7,
          timeStartMs: 0,
          timeEndMs: 1000,
          alignmentStatus: 'needs_review',
        },
      ],
    });
    expect(runtime.app.getMaterialDetail(imported.material.id).segments[0]?.id).toBe(
      sourceSegment.id,
    );
    expect(updated.correctedText).toBe('Yeah.');
    expect(updated.sourceCleanupEvidence).toHaveLength(2);
    expect(
      runtime.store.read({ aggregate: 'revision', id: updated.id }).translations?.[0]?.text,
    ).toBe('对。');

    const backup = await runtime.backups.create();
    const archive = await readFile(join(directory, 'backups', backup.filename));
    const validated = await runtime.backups.validate(archive);
    await runtime.backups.apply(validated.id);
    runtime.store.close();
    runtime = await createRuntime(directory);
    const reopened = runtime.app.getMaterialDetail(imported.material.id);
    expect(reopened.revision?.sourceCleanupEvidence).toEqual(updated.sourceCleanupEvidence);
    expect(reopened.segments[0]?.id).toBe(sourceSegment.id);
  } finally {
    runtime.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('normalizes English ASR revisions through the same createRevision boundary', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'source-language-asr-'));
  const runtime = await createRuntime(directory);
  try {
    const material = runtime.app.createMaterial({ title: 'ASR fixture', language: 'en' });
    const revision = runtime.app.createRevision(material.material.id, {
      transcriptKind: 'transcription',
      correctedText: 'That is it.对。',
      segments: [
        {
          text: 'That is it.对。',
          textStartOffset: 0,
          textEndOffset: 12,
          timeStartMs: 0,
          timeEndMs: 800,
          alignmentStatus: 'needs_review',
        },
      ],
    });
    expect(revision.correctedText).toBe('That is it.');
    expect(runtime.app.getMaterialDetail(material.material.id).segments[0]).toMatchObject({
      text: 'That is it.',
      translationNeedsReview: true,
    });
  } finally {
    runtime.store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
