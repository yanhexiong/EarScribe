import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { AudioTextAlignmentResult } from '@listening/materials';
import type { Segment } from '@listening/contracts';
import {
  cloneRevisionAlignment,
  createRuntime,
  reconcileRevisionAlignment,
  runtimeRecordDecoders,
} from './index.js';

let directory: string | undefined;
let runtime: Awaited<ReturnType<typeof createRuntime>> | undefined;

afterEach(async () => {
  runtime?.store.close();
  runtime = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

async function setup() {
  directory = await mkdtemp(join(tmpdir(), 'listening-autosave-alignment-'));
  runtime = await createRuntime(directory);
  const texts = ['The first sentence.', 'The second sentence.'];
  let offset = 0;
  const material = runtime.app.createMaterial({
    title: 'Autosave alignment fixture',
    durationMs: 5000,
    initialText: texts.join('\n'),
    initialSegments: texts.map((text, ordinal) => {
      const textStartOffset = offset;
      const textEndOffset = textStartOffset + text.length;
      offset = textEndOffset + 1;
      return {
        text,
        textStartOffset,
        textEndOffset,
        timeStartMs: ordinal * 2000,
        timeEndMs: ordinal * 2000 + 1500,
        alignmentStatus: 'manual' as const,
      };
    }),
  });
  const source = material.revision;
  const sourceSegments = material.segments;
  if (!source || sourceSegments.length !== 2)
    throw new Error('source revision fixture is incomplete');
  return { material, source, sourceSegments };
}

function alignment(
  segments: readonly Pick<
    Segment,
    'id' | 'textStartOffset' | 'textEndOffset' | 'timeStartMs' | 'timeEndMs'
  >[],
): AudioTextAlignmentResult {
  return {
    schemaVersion: 1,
    documentId: 'source-document',
    status: 'aligned',
    segments: segments.map((segment, ordinal) => ({
      segmentId: segment.id,
      sourceStartOffset: segment.textStartOffset,
      sourceEndOffset: segment.textEndOffset,
      timeStartMs: segment.timeStartMs,
      timeEndMs: segment.timeEndMs,
      status: 'aligned',
      confidence: 0.91 - ordinal * 0.1,
      evidence: [`word-timestamp-${ordinal}`],
    })),
    words: [
      {
        text: 'first',
        sourceStartOffset: segments[0]!.textStartOffset + 4,
        sourceEndOffset: segments[0]!.textStartOffset + 9,
        timeStartMs: 120,
        timeEndMs: 410,
        status: 'aligned',
        confidence: 0.91,
        evidence: ['ctc'],
      },
      {
        text: 'second',
        sourceStartOffset: segments[1]!.textStartOffset + 4,
        sourceEndOffset: segments[1]!.textStartOffset + 10,
        timeStartMs: 2120,
        timeEndMs: 2410,
        status: 'aligned',
        confidence: 0.81,
        evidence: ['ctc'],
      },
    ],
    unmatchedText: [
      {
        text: 'missed one',
        startOffset: segments[0]!.textStartOffset + 2,
        endOffset: segments[0]!.textStartOffset + 10,
        segmentId: segments[0]!.id,
      },
      {
        text: 'unscoped',
        startOffset: segments[1]!.textStartOffset + 2,
        endOffset: segments[1]!.textStartOffset + 9,
        segmentId: null,
      },
    ],
    unmatchedAudio: [{ text: 'um', timeStartMs: 600, timeEndMs: 740, timedWordOrdinal: 5 }],
    matchedWordCount: 7,
    sourceWordCount: 9,
    timedWordCount: 8,
    confidence: 0.86,
    confidenceBasis: 'provider',
    method: 'acoustic_forced_alignment',
    provider: 'round44-fixture',
    modelSha256: 'fixture-model-sha256',
    warnings: [{ code: 'fixture', message: 'retained warning', sourceAnchor: null }],
  };
}

function createFork(
  materialId: string,
  text: string,
  segmentTexts: readonly string[],
  firstEndMs = 1500,
) {
  if (!runtime) throw new Error('runtime fixture is not initialized');
  let offset = 0;
  const segments = segmentTexts.map((segmentText, ordinal) => {
    const textStartOffset = offset;
    const textEndOffset = textStartOffset + segmentText.length;
    offset = textEndOffset + 1;
    return {
      text: segmentText,
      textStartOffset,
      textEndOffset,
      timeStartMs: ordinal * 2000,
      timeEndMs: ordinal === 0 ? firstEndMs : ordinal * 2000 + 1500,
      alignmentStatus: 'manual' as const,
    };
  });
  const revision = runtime.app.createRevision(materialId, {
    correctedText: text,
    transcriptKind: 'edited',
    status: 'needs_review',
    segments,
  });
  const state = runtime.store.read({ aggregate: 'revision', id: revision.id });
  return {
    revision,
    segments: state.segments.filter((segment) => segment.revisionId === revision.id),
  };
}

it('clones aligned cues and all word/audio metadata with the forked segment IDs', async () => {
  const { material, source, sourceSegments } = await setup();
  const sourceAlignment = alignment(sourceSegments);
  runtime!.store.put('alignments', source.id, sourceAlignment);
  const fork = createFork(
    material.material.id,
    material.revision!.correctedText,
    sourceSegments.map((segment) => segment.text),
  );
  const idMap = new Map(
    sourceSegments.map((segment, index) => [segment.id, fork.segments[index]!.id]),
  );

  expect(cloneRevisionAlignment(runtime!, source.id, fork.revision.id, idMap)).toEqual({
    copied: true,
    expiredCues: 0,
    expiredUnmatchedText: 0,
  });
  const saved = runtime!.store.get(
    'alignments',
    fork.revision.id,
    runtimeRecordDecoders.alignments,
  );
  expect(saved).toEqual({
    ...sourceAlignment,
    segments: sourceAlignment.segments.map((cue) => ({
      ...cue,
      segmentId: idMap.get(cue.segmentId),
    })),
    unmatchedText: sourceAlignment.unmatchedText.map((entry) => ({
      ...entry,
      segmentId: entry.segmentId ? idMap.get(entry.segmentId)! : null,
    })),
  });
});

it('expires evidence for removed segments instead of retaining foreign active IDs', async () => {
  const { material, source, sourceSegments } = await setup();
  const sourceAlignment = alignment(sourceSegments);
  sourceAlignment.unmatchedText[0]!.segmentId = sourceSegments[1]!.id;
  runtime!.store.put('alignments', source.id, sourceAlignment);
  const fork = createFork(material.material.id, sourceSegments[0]!.text, [sourceSegments[0]!.text]);
  const idMap = new Map([[sourceSegments[0]!.id, fork.segments[0]!.id]]);

  expect(cloneRevisionAlignment(runtime!, source.id, fork.revision.id, idMap)).toEqual({
    copied: true,
    expiredCues: 1,
    expiredUnmatchedText: 1,
  });
  const saved = runtime!.store.get(
    'alignments',
    fork.revision.id,
    runtimeRecordDecoders.alignments,
  );
  expect(saved?.status).toBe('needs_review');
  expect(saved?.segments).toEqual([
    { ...sourceAlignment.segments[0], segmentId: fork.segments[0]!.id },
  ]);
  expect(saved?.expiredCues).toEqual([
    {
      ...sourceAlignment.segments[1],
      reason: 'no_unique_match',
      ordinal: 1,
    },
  ]);
  expect(saved?.unmatchedText).toEqual([{ ...sourceAlignment.unmatchedText[1] }]);
  expect(saved?.expiredUnmatchedText).toEqual([
    {
      ...sourceAlignment.unmatchedText[0],
      segmentId: sourceSegments[1]!.id,
      reason: 'no_unique_match',
    },
  ]);
  expect(saved?.words).toEqual(sourceAlignment.words);
  expect(saved?.unmatchedAudio).toEqual(sourceAlignment.unmatchedAudio);
  expect(saved?.modelSha256).toBe(sourceAlignment.modelSha256);
  expect(saved?.warnings).toEqual(sourceAlignment.warnings);
});

it('expires evidence for an edited segment while preserving and shifting adjacent evidence', async () => {
  const { material, source, sourceSegments } = await setup();
  const sourceAlignment = alignment(sourceSegments);
  runtime!.store.put('alignments', source.id, sourceAlignment);
  const editedFirst = 'The first sentence has now grown longer.';
  const secondText = sourceSegments[1]!.text;
  const fork = createFork(
    material.material.id,
    [editedFirst, secondText].join('\n'),
    [editedFirst, secondText],
    1600,
  );
  const idMap = new Map(
    sourceSegments.map((segment, index) => [segment.id, fork.segments[index]!.id]),
  );

  expect(cloneRevisionAlignment(runtime!, source.id, fork.revision.id, idMap)).toMatchObject({
    copied: true,
    expiredCues: 1,
    expiredUnmatchedText: 1,
  });
  const saved = runtime!.store.get(
    'alignments',
    fork.revision.id,
    runtimeRecordDecoders.alignments,
  );
  const first = fork.segments[0]!;
  const second = fork.segments[1]!;
  expect(saved?.status).toBe('needs_review');
  expect(saved?.segments).toEqual([
    {
      ...sourceAlignment.segments[1],
      segmentId: second.id,
      sourceStartOffset: second.textStartOffset,
      sourceEndOffset: second.textEndOffset,
    },
  ]);
  expect(saved?.expiredCues).toEqual([
    {
      ...sourceAlignment.segments[0],
      segmentId: first.id,
      sourceStartOffset: first.textStartOffset,
      sourceEndOffset: first.textEndOffset,
      reason: 'no_unique_match',
      ordinal: first.ordinal,
    },
  ]);
  expect(saved?.unmatchedText).toEqual([
    {
      ...sourceAlignment.unmatchedText[1],
    },
  ]);
  expect(saved?.expiredUnmatchedText).toEqual([
    {
      ...sourceAlignment.unmatchedText[0],
      startOffset: first.textStartOffset,
      endOffset: first.textEndOffset,
      segmentId: first.id,
      reason: 'no_unique_match',
    },
  ]);
  expect(saved?.words).toEqual(
    sourceAlignment.words.map((word) =>
      word.sourceStartOffset >= sourceSegments[1]!.textStartOffset
        ? {
            ...word,
            sourceStartOffset:
              word.sourceStartOffset + second.textStartOffset - sourceSegments[1]!.textStartOffset,
            sourceEndOffset:
              word.sourceEndOffset + second.textStartOffset - sourceSegments[1]!.textStartOffset,
          }
        : word,
    ),
  );
});

it('leaves the fork unchanged when the ready revision has no alignment record', async () => {
  const { material, source, sourceSegments } = await setup();
  const fork = createFork(
    material.material.id,
    source.correctedText,
    sourceSegments.map((segment) => segment.text),
  );
  expect(
    cloneRevisionAlignment(
      runtime!,
      source.id,
      fork.revision.id,
      new Map(sourceSegments.map((segment, index) => [segment.id, fork.segments[index]!.id])),
    ),
  ).toEqual({ copied: false, expiredCues: 0, expiredUnmatchedText: 0 });
  expect(
    runtime!.store.get('alignments', fork.revision.id, runtimeRecordDecoders.alignments),
  ).toBeUndefined();
});

it('reconciles the same working draft after PATCH without replacing its segment IDs', async () => {
  const { material, source, sourceSegments } = await setup();
  const sourceAlignment = alignment(sourceSegments);
  runtime!.store.put('alignments', source.id, sourceAlignment);
  const beforeSegments = runtime!.store.read({ aggregate: 'revision', id: source.id }).segments;
  const changedFirst = 'The first sentence is now longer.';
  const texts = [changedFirst, sourceSegments[1]!.text];
  let offset = 0;
  const inputs = beforeSegments.map((segment, index) => {
    const text = texts[index]!;
    const textStartOffset = offset;
    const textEndOffset = textStartOffset + text.length;
    offset = textEndOffset + 1;
    return {
      id: segment.id,
      text,
      textStartOffset,
      textEndOffset,
      timeStartMs: segment.timeStartMs,
      timeEndMs: index === 0 ? 1700 : segment.timeEndMs,
      alignmentStatus: segment.alignmentStatus,
    };
  });
  const saved = runtime!.app.autosaveRevision(source.id, source.version, {
    correctedText: texts.join('\n'),
    segments: inputs,
  });
  expect(saved.forked).toBe(false);
  expect(saved.revision.id).toBe(source.id);
  const result = reconcileRevisionAlignment(runtime!, source.id, beforeSegments);
  expect(result).toEqual({ copied: true, expiredCues: 1, expiredUnmatchedText: 1 });
  const after = runtime!.store.read({ aggregate: 'revision', id: source.id });
  expect(after.segments.map((segment) => segment.id)).toEqual(
    sourceSegments.map((segment) => segment.id),
  );
  const savedAlignment = runtime!.store.get(
    'alignments',
    source.id,
    runtimeRecordDecoders.alignments,
  );
  expect(savedAlignment?.status).toBe('needs_review');
  expect(savedAlignment?.segments.map((cue) => cue.segmentId)).toEqual([sourceSegments[1]!.id]);
  expect(savedAlignment?.expiredCues).toHaveLength(1);
  expect(savedAlignment?.expiredCues?.[0]?.segmentId).toBe(sourceSegments[0]!.id);
  expect(savedAlignment?.segments[0]?.sourceStartOffset).toBe(after.segments[1]!.textStartOffset);
});
