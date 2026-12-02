import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRuntime,
  planAlignmentRepairs,
  rebindAlignmentToRevision,
  runtimeRecordDecoders,
} from './index.js';
import type {
  AudioTextAlignmentResult,
  ParsedDocument,
  ParsedTextSegment,
} from '@listening/materials';

let directory: string | undefined;
let runtime: Awaited<ReturnType<typeof createRuntime>> | undefined;

afterEach(async () => {
  runtime?.store.close();
  runtime = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

async function setup(text = 'Hello there.') {
  directory = await mkdtemp(join(tmpdir(), 'listening-alignment-repair-'));
  runtime = await createRuntime(directory);
  const material = runtime.app.createMaterial({
    title: 'Alignment fixture',
    initialText: text,
    durationMs: 2000,
    initialSegments: [
      {
        text,
        textStartOffset: 0,
        textEndOffset: text.length,
        timeStartMs: 100,
        timeEndMs: 1200,
        alignmentStatus: 'manual',
      },
    ],
  });
  const segment = material.segments[0];
  if (!segment || !material.revision) throw new Error('fixture revision was not created');
  return { material, segment };
}

function alignmentFor(segment: {
  text: string;
  textStartOffset: number;
  textEndOffset: number;
  timeStartMs: number | null;
  timeEndMs: number | null;
}): AudioTextAlignmentResult {
  return {
    schemaVersion: 1,
    documentId: 'document-one',
    status: 'aligned',
    segments: [
      {
        segmentId: 'legacy-segment',
        sourceStartOffset: segment.textStartOffset,
        sourceEndOffset: segment.textEndOffset,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        status: 'needs_review',
        confidence: 0.7,
        evidence: ['fixture_alignment'],
      },
    ],
    words: [],
    unmatchedText: [],
    unmatchedAudio: [],
    matchedWordCount: 0,
    sourceWordCount: 0,
    timedWordCount: 0,
    confidence: 0.7,
    confidenceBasis: 'provider',
    method: 'provided_timestamps',
    provider: 'fixture',
    warnings: [],
  };
}

function documentFor(segment: {
  text: string;
  textStartOffset: number;
  textEndOffset: number;
  timeStartMs: number | null;
  timeEndMs: number | null;
}): ParsedDocument {
  const parsedSegment: ParsedTextSegment = {
    id: 'legacy-segment',
    chapterId: 'document-one:chapter:0',
    paragraphId: 'document-one:paragraph:0',
    ordinal: 0,
    text: segment.text,
    startOffset: segment.textStartOffset,
    endOffset: segment.textEndOffset,
    timeStartMs: segment.timeStartMs,
    timeEndMs: segment.timeEndMs,
    alignmentStatus: 'needs_review',
    confidence: 0.7,
    evidence: ['fixture_alignment'],
    sourceAnchor: {
      kind: 'document',
      ordinal: 0,
      sourceId: null,
      pageNumber: null,
      href: null,
      startOffset: null,
      endOffset: null,
    },
  };
  return {
    schemaVersion: 1,
    id: 'document-one',
    format: 'text',
    filename: null,
    mimeType: null,
    sourceUrl: null,
    title: null,
    originalText: segment.text,
    text: segment.text,
    chapters: [],
    paragraphs: [],
    segments: [parsedSegment],
    warnings: [],
  };
}

function insertLegacyAlignment(revisionId: string, value: AudioTextAlignmentResult) {
  runtime!.store.db
    .prepare('INSERT INTO records(collection,id,json) VALUES(?,?,?)')
    .run('alignments', revisionId, JSON.stringify(value));
}

describe('alignment record repair', () => {
  it('rebinds only a unique same-revision cue with exact ordinal/text and overlapping time', async () => {
    const { material, segment } = await setup();
    const sourceDocument = documentFor(segment);
    runtime!.store.put('documents', material.revision!.id, sourceDocument);
    insertLegacyAlignment(material.revision!.id, alignmentFor(segment));

    expect(
      rebindAlignmentToRevision(alignmentFor(segment), sourceDocument.segments, [segment])
        .segments[0]?.segmentId,
    ).toBe(segment.id);

    const plan = planAlignmentRepairs(runtime!.store.db);
    expect(plan.report).toMatchObject({ reassociated: 1, expired: 0, alreadyExpired: 0 });
    expect(plan.report.entries[0]).toMatchObject({
      revisionId: material.revision!.id,
      segmentId: 'legacy-segment',
      action: 'reassociated',
      ordinal: 0,
      candidateCount: 1,
      targetSegmentId: segment.id,
      matchEvidence: {
        documentId: 'document-one',
        ordinal: 0,
        exactText: true,
        sourceTime: { startMs: 100, endMs: 1200 },
        targetTime: { startMs: 100, endMs: 1200 },
      },
    });
    runtime!.store.transaction(() => plan.apply());

    const saved = runtime!.store.get(
      'alignments',
      material.revision!.id,
      runtimeRecordDecoders.alignments,
    );
    expect(saved?.segments[0]?.segmentId).toBe(segment.id);
    expect(saved?.expiredCues).toBeUndefined();
    expect(planAlignmentRepairs(runtime!.store.db).changedCount).toBe(0);
  });

  it('expires missing-source cues without losing alignment evidence and is idempotent', async () => {
    const { material, segment } = await setup();
    const oldAlignment = alignmentFor(segment);
    insertLegacyAlignment(material.revision!.id, oldAlignment);

    const plan = planAlignmentRepairs(runtime!.store.db);
    expect(plan.report).toMatchObject({ reassociated: 0, expired: 1 });
    expect(plan.report.entries[0]).toMatchObject({
      action: 'expired',
      reason: 'source_evidence_missing',
      candidateCount: 0,
    });
    runtime!.store.transaction(() => plan.apply());

    const saved = runtime!.store.get(
      'alignments',
      material.revision!.id,
      runtimeRecordDecoders.alignments,
    );
    expect(saved?.segments).toEqual([]);
    expect(saved?.expiredCues).toEqual([
      {
        ...oldAlignment.segments[0],
        reason: 'source_evidence_missing',
        ordinal: null,
      },
    ]);
    const secondRun = planAlignmentRepairs(runtime!.store.db);
    expect(secondRun.changedCount).toBe(0);
    expect(secondRun.report).toMatchObject({ expired: 0, alreadyExpired: 1 });
  });

  it('expires exact-text mismatches and ambiguous candidates instead of guessing', async () => {
    const { material, segment } = await setup();
    runtime!.store.put(
      'documents',
      material.revision!.id,
      documentFor({
        ...segment,
        text: 'Hello world!',
      }),
    );
    insertLegacyAlignment(material.revision!.id, alignmentFor(segment));
    const second = runtime!.app.createMaterial({
      title: 'Ambiguous fixture',
      initialText: segment.text,
      durationMs: 2000,
      initialSegments: [
        {
          text: segment.text,
          textStartOffset: 0,
          textEndOffset: segment.text.length,
          timeStartMs: 100,
          timeEndMs: 1200,
          alignmentStatus: 'manual',
        },
      ],
    });
    const secondSegment = second.segments[0];
    if (!secondSegment || !second.revision) throw new Error('second fixture revision missing');
    runtime!.store.put('documents', second.revision.id, documentFor(secondSegment));
    insertLegacyAlignment(second.revision.id, alignmentFor(secondSegment));
    const duplicate = runtime!.store.db
      .prepare("SELECT json FROM state_rows WHERE entity='segments' AND revision_id=?")
      .get(second.revision.id);
    if (!duplicate || typeof duplicate.json !== 'string') throw new Error('segment row missing');
    const duplicateJson = JSON.stringify({
      ...JSON.parse(duplicate.json),
      id: 'segment-duplicate',
    });
    runtime!.store.db
      .prepare(
        "INSERT INTO state_rows(entity,id,position,revision_id,ordinal,json) VALUES('segments','segment-duplicate',999,?,?,?)",
      )
      .run(second.revision.id, secondSegment.ordinal, duplicateJson);

    const plan = planAlignmentRepairs(runtime!.store.db);
    expect(plan.report).toMatchObject({ reassociated: 0, expired: 2 });
    expect(plan.report.entries.map((entry) => entry.reason).sort()).toEqual([
      'ambiguous_match',
      'no_unique_match',
    ]);
    expect(plan.report.entries.map((entry) => entry.candidateCount).sort()).toEqual([0, 2]);
  });

  it('requires matching ordinal and a positive overlap rather than a touching boundary', async () => {
    const { material, segment } = await setup();
    const sourceDocument = documentFor(segment);
    const sourceSegment = sourceDocument.segments[0]!;
    runtime!.store.put('documents', material.revision!.id, {
      ...sourceDocument,
      segments: [
        { ...sourceSegment, id: 'wrong-ordinal', ordinal: 1 },
        { ...sourceSegment, id: 'touching-range' },
      ],
    });
    const cues = alignmentFor(segment).segments[0]!;
    insertLegacyAlignment(material.revision!.id, {
      ...alignmentFor(segment),
      segments: [
        { ...cues, segmentId: 'wrong-ordinal' },
        {
          ...cues,
          segmentId: 'touching-range',
          timeStartMs: 0,
          timeEndMs: segment.timeStartMs,
        },
      ],
    });

    const plan = planAlignmentRepairs(runtime!.store.db);
    expect(plan.report).toMatchObject({ reassociated: 0, expired: 2 });
    expect(plan.report.entries.map((entry) => entry.candidateCount)).toEqual([0, 0]);
    expect(plan.report.entries.every((entry) => entry.reason === 'no_unique_match')).toBe(true);
  });

  it('rejects regular writes that reference a segment from another revision', async () => {
    const first = await setup();
    const second = runtime!.app.createMaterial({
      title: 'Another revision',
      initialText: 'Other sentence.',
      initialSegments: [
        {
          text: 'Other sentence.',
          textStartOffset: 0,
          textEndOffset: 'Other sentence.'.length,
          timeStartMs: 100,
          timeEndMs: 1200,
          alignmentStatus: 'manual',
        },
      ],
    });
    const invalid = {
      ...alignmentFor(first.segment),
      segments: [{ ...alignmentFor(first.segment).segments[0]!, segmentId: first.segment.id }],
    };
    expect(() => runtime!.store.put('alignments', second.revision!.id, invalid)).toThrow(
      '对齐记录包含不属于此修订的句子',
    );
  });

  it('preserves foreign unmatched-text references as expired metadata and clears the active ID', async () => {
    const { material, segment } = await setup();
    const alignment: AudioTextAlignmentResult = {
      ...alignmentFor(segment),
      segments: [],
      unmatchedText: [
        {
          text: 'older text',
          startOffset: 0,
          endOffset: 10,
          segmentId: 'missing-segment',
        },
      ],
    };
    insertLegacyAlignment(material.revision!.id, alignment);

    const plan = planAlignmentRepairs(runtime!.store.db);
    expect(plan.report).toMatchObject({ expired: 1, reassociated: 0 });
    runtime!.store.transaction(() => plan.apply());
    const repaired = runtime!.store.get(
      'alignments',
      material.revision!.id,
      runtimeRecordDecoders.alignments,
    );
    expect(repaired?.unmatchedText[0]?.segmentId).toBeNull();
    expect(repaired?.expiredUnmatchedText).toEqual([
      {
        text: 'older text',
        startOffset: 0,
        endOffset: 10,
        segmentId: 'missing-segment',
        reason: 'source_evidence_missing',
      },
    ]);
    expect(planAlignmentRepairs(runtime!.store.db).changedCount).toBe(0);
  });

  it('does not overwrite an alignment changed after its repair plan was prepared', async () => {
    const { material, segment } = await setup();
    const sourceDocument = documentFor(segment);
    runtime!.store.put('documents', material.revision!.id, sourceDocument);
    const original = alignmentFor(segment);
    insertLegacyAlignment(material.revision!.id, original);

    const plan = planAlignmentRepairs(runtime!.store.db);
    expect(plan.report.reassociated).toBe(1);

    const concurrent = {
      ...original,
      warnings: [
        { code: 'concurrent_update', message: 'kept concurrent update', sourceAnchor: null },
      ],
    };
    runtime!.store.db
      .prepare("UPDATE records SET json=? WHERE collection='alignments' AND id=?")
      .run(JSON.stringify(concurrent), material.revision!.id);

    expect(() => runtime!.store.transaction(() => plan.apply())).toThrow(
      '对齐修复期间记录发生变化',
    );
    expect(
      runtime!.store.get('alignments', material.revision!.id, runtimeRecordDecoders.alignments),
    ).toEqual(concurrent);
  });
});
