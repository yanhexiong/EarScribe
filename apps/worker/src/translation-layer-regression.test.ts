import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { saveTranslation } from '@listening/domain';
import type { NewSegmentInput } from '@listening/contracts';
import { buildServerForTest } from '../../../tests/helpers/server.js';

function timed(texts: string[], ends: number[]): NewSegmentInput[] {
  let offset = 0;
  return texts.map((text, i) => {
    const start = offset;
    offset += text.length + 1;
    return {
      text,
      textStartOffset: start,
      textEndOffset: offset - 1,
      timeStartMs: i ? ends[i - 1] : 0,
      timeEndMs: ends[i],
      alignmentStatus: 'manual',
    };
  });
}

it('carries user translations without changing parent history, and protects concurrent manual edits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'translation-layer-'));
  const { server, runtime } = await buildServerForTest({ dataDir: dir, serveWeb: false });
  try {
    const texts = ['First sentence.', 'Second sentence.'];
    const initial = runtime.app.createMaterial({
      title: 'Layers',
      durationMs: 3000,
      initialText: texts.join('\n'),
      initialSegments: timed(texts, [1000, 3000]),
    });
    const oldId = initial.revision!.id;
    runtime.store.run(
      (state) =>
        saveTranslation(
          state,
          oldId,
          initial.segments[0]!.id,
          '已有人工译文。',
          'user',
          null,
          new Date().toISOString(),
        ),
      { aggregate: 'revision', id: oldId },
    );
    const parent = runtime.store.read({ aggregate: 'revision', id: oldId }).translations;
    const revision = runtime.app.createRevision(initial.material.id, {
      correctedText: texts.join('\n'),
      transcriptKind: 'transcription',
      status: 'needs_review',
      segments: timed(texts, [1500, 3000]),
    });
    expect(runtime.store.read({ aggregate: 'revision', id: oldId }).translations).toEqual(parent);
    const detail = runtime.app.getMaterialDetail(initial.material.id);
    expect(detail.segments[0]?.translationNeedsReview).toBe(true);
    expect(revision.translationCarryover).toMatchObject({ carriedCount: 1, droppedCount: 0 });
    const snapshot = runtime.app.captureTranslationImportSnapshot(revision.id);
    const imported = runtime.app.importRevisionTranslations(
      revision.id,
      [
        { text: '跨边界字幕。', timeStartMs: 1000, timeEndMs: 2000 },
        { text: '第二句字幕。', timeStartMs: 2000, timeEndMs: 2800 },
      ],
      'empty_only',
      { kind: 'subtitle_file', fileName: 'bilingual.srt' },
      snapshot.translationVersions,
      snapshot.revisionVersion,
    );
    expect(imported).toMatchObject({ filledCount: 1, keptCount: 1, noCueCount: 0 });
    expect(runtime.app.getMaterialDetail(initial.material.id).revision?.version).toBe(
      revision.version,
    );
    const beforeRace = runtime.app.captureTranslationImportSnapshot(revision.id);
    const first = runtime.store
      .read({ aggregate: 'revision', id: revision.id })
      .translations!.find((t) => t.segmentId === detail.segments[0]!.id)!;
    runtime.store.run(
      (state) =>
        saveTranslation(
          state,
          revision.id,
          first.segmentId,
          '刚输入的译文。',
          'user',
          first.version,
          new Date().toISOString(),
        ),
      { aggregate: 'revision', id: revision.id },
    );
    const race = runtime.app.importRevisionTranslations(
      revision.id,
      [{ text: '不应覆盖。', timeStartMs: 0, timeEndMs: 1000 }],
      'replace_all',
      { kind: 'ocr' },
      beforeRace.translationVersions,
      beforeRace.revisionVersion,
    );
    expect(race.conflictCount).toBe(1);
    expect(
      runtime.store
        .read({ aggregate: 'revision', id: revision.id })
        .translations!.find((t) => t.segmentId === first.segmentId)?.text,
    ).toBe('刚输入的译文。');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('advances translation versions when autosave edits an existing translation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'translation-autosave-version-'));
  const { server, runtime } = await buildServerForTest({ dataDir: dir, serveWeb: false });
  try {
    const created = runtime.app.createMaterial({
      title: 'Versioned translation',
      initialText: 'Yeah.',
      initialSegments: [
        { ...timed(['Yeah.'], [1000])[0]!, translation: '对。', translationSource: 'user' },
      ],
    });
    const before = runtime.app.captureTranslationImportSnapshot(created.revision!.id);
    const result = runtime.app.autosaveRevision(created.revision!.id, created.revision!.version, {
      correctedText: 'Yeah.',
      segments: [{ ...created.segments[0]!, translation: '没错。', translationSource: 'user' }],
    });
    expect(result.forked).toBe(false);
    const after = runtime.app.captureTranslationImportSnapshot(result.revision.id);
    expect(after.translationVersions[created.segments[0]!.id]).toBe(
      before.translationVersions[created.segments[0]!.id]! + 1,
    );
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
