import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  readTextProcessingConfig,
  saveTextProcessingConfig,
  type Runtime,
} from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import type { AudioTextAlignmentResult } from '@listening/materials';
import { defaultAdapters, JobRunner } from './runner.js';

let runtime: Runtime, dir: string;
const text = 'Welcome to our show. We brought apples, and pears.';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-processing-'));
  runtime = await createRuntime(dir);
  saveTextProcessingConfig(runtime, {
    expectedVersion: 1,
    splitOnCommas: true,
    rules: [
      {
        id: 'intro',
        name: 'Fixed intro',
        enabled: true,
        scope: 'document_start',
        match: { type: 'prefix', text: 'Welcome to our show.' },
        metadataKey: 'introduction',
      },
    ],
  });
});
afterEach(async () => {
  runtime.store.close();
  await rm(dir, { recursive: true, force: true });
});

function materialWithAlignment() {
  const material = runtime.app.createMaterial({
    title: 'Fixed intro lesson',
    mediaId: 'fixture-media',
    durationMs: 10000,
    initialText: text,
    initialSegments: [
      {
        text,
        textStartOffset: 0,
        textEndOffset: text.length,
        timeStartMs: 100,
        timeEndMs: 9000,
        alignmentStatus: 'manual',
      },
    ],
  });
  const words = [...text.matchAll(/\w+/g)].map((match, index) => ({
    text: match[0],
    sourceStartOffset: match.index,
    sourceEndOffset: match.index + match[0].length,
    timeStartMs: 100 + index * 700,
    timeEndMs: 500 + index * 700,
    status: 'aligned' as const,
    confidence: null,
    evidence: [],
  }));
  const alignment: AudioTextAlignmentResult = {
    schemaVersion: 1,
    documentId: 'fixture',
    status: 'aligned',
    words,
    segments: [
      {
        segmentId: material.segments[0].id,
        sourceStartOffset: 0,
        sourceEndOffset: text.length,
        timeStartMs: 100,
        timeEndMs: 9000,
        status: 'manual',
        confidence: null,
        evidence: [],
      },
    ],
    unmatchedText: [],
    unmatchedAudio: [],
    matchedWordCount: words.length,
    sourceWordCount: words.length,
    timedWordCount: words.length,
    confidence: null,
    confidenceBasis: 'none',
    method: 'acoustic_forced_alignment',
    provider: 'fixture',
    warnings: [],
  };
  runtime.store.put('alignments', material.revision!.id, alignment);
  return material;
}

describe('shared text processing in ingestion and existing materials', () => {
  it('applies configured cleanup when a local parsing task ingests text, retaining the original', async () => {
    const job = runtime.jobs.enqueue('local_import', { title: 'Incoming', format: 'text', text });
    await new JobRunner(runtime).runOnce();
    const done = runtime.jobs.get(job.id)!;
    expect(done.status).toBe('needs_review');
    const detail = runtime.app.getMaterialDetail(
      (done.output as { materialId: string }).materialId,
    );
    expect(detail.revision!.correctedText).toBe(text);
    expect(detail.segments[0]).toMatchObject({
      text: 'Welcome to our show.',
      excludedFromExercises: true,
      metadata: {
        key: 'introduction',
        value: 'Welcome to our show.',
        ruleId: 'intro',
        ruleVersion: 2,
      },
    });
    expect(detail.segments[1].text).toBe('We brought apples, and pears.');
    expect(done.checkpoints.textProcessingConfig).toMatchObject({ version: 2 });
    expect(() =>
      runtime.app.createExerciseDraft({
        materialId: detail.material.id,
        materialRevisionId: detail.revision!.id,
        segmentIds: [detail.segments[0].id],
        blanks: [{ segmentId: detail.segments[0].id, startOffset: 0, endOffset: 7 }],
      }),
    ).toThrow();
  });

  it('uses this material task long-sentence threshold without rewriting published scores', async () => {
    const original = materialWithAlignment();
    runtime.app.publishRevision(original.revision!.id, original.revision!.version);
    const start = text.indexOf('apples');
    const draft = runtime.app.createExerciseDraft({
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      segmentIds: [original.segments[0].id],
      blanks: [{ segmentId: original.segments[0].id, startOffset: start, endOffset: start + 6 }],
    });
    runtime.app.publishExerciseVersion(draft.exerciseVersion.id, draft.exerciseVersion.version);
    const oldExercise = runtime.store
      .readFullSnapshot()
      .exerciseVersions.find((v) => v.id === draft.exerciseVersion.id)!;
    const session = runtime.app.startSession(oldExercise.id);
    const targetBlank = runtime.store
      .readFullSnapshot()
      .blanks.find((b) => b.exerciseVersionId === oldExercise.id)!;
    runtime.app.submitAttempt({
      sessionId: session.session.id,
      segmentId: original.segments[0].id,
      submissionId: 'before-processing',
      answersByBlank: { [targetBlank.id]: 'apple' },
    });
    const attempts = JSON.stringify(runtime.store.readFullSnapshot().attempts);
    const snapshot = JSON.stringify({
      exercise: oldExercise,
      blanks: runtime.store.readFullSnapshot().blanks,
    });
    const job = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      processingOptions: { splitOnCommas: true, maxSentenceWords: 3 },
    });
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(job.id)?.error).toBeUndefined();
    const detail = runtime.app.getMaterialDetail(original.material.id);
    expect(detail.revision!.id).not.toBe(original.revision!.id);
    expect(detail.segments.map((s) => s.text)).toEqual([
      'Welcome to our show.',
      'We brought apples,',
      'and pears.',
    ]);
    expect(detail.segments[1]).toMatchObject({ timeStartMs: 2900, timeEndMs: 4700 });
    expect(detail.segments[2]).toMatchObject({ timeStartMs: 5000, timeEndMs: 6100 });
    expect(
      JSON.stringify({
        exercise: runtime.store
          .readFullSnapshot()
          .exerciseVersions.find((v) => v.id === oldExercise.id),
        blanks: runtime.store.readFullSnapshot().blanks,
      }),
    ).toBe(snapshot);
    expect(JSON.stringify(runtime.store.readFullSnapshot().attempts)).toBe(attempts);
    expect(runtime.store.readFullSnapshot().attempts[0]?.wrongBlankCount).toBe(1);
    expect(runtime.store.get('processingReports', detail.revision!.id)).toMatchObject({
      metadataCount: 1,
      bodySegmentCount: 2,
    });
    expect(runtime.store.get('materialProcessingOptions', detail.revision!.id)).toMatchObject({
      splitOnCommas: true,
      maxSentenceWords: 3,
    });
    expect(readTextProcessingConfig(runtime).maxSentenceWords).toBe(25);
  });

  it('keeps processing options isolated between materials', async () => {
    const first = materialWithAlignment();
    const second = materialWithAlignment();
    const firstJob = runtime.jobs.enqueue('process_text', {
      materialId: first.material.id,
      materialRevisionId: first.revision!.id,
      processingOptions: { splitOnCommas: true, maxSentenceWords: 3 },
    });
    const secondJob = runtime.jobs.enqueue('process_text', {
      materialId: second.material.id,
      materialRevisionId: second.revision!.id,
      processingOptions: { splitOnCommas: true, maxSentenceWords: 25 },
    });
    const runner = new JobRunner(runtime);
    await runner.runOnce();
    await runner.runOnce();

    expect(runtime.jobs.get(firstJob.id)?.error).toBeUndefined();
    expect(runtime.jobs.get(secondJob.id)?.error).toBeUndefined();
    const firstDetail = runtime.app.getMaterialDetail(first.material.id);
    const secondDetail = runtime.app.getMaterialDetail(second.material.id);
    expect(firstDetail.segments.map((segment) => segment.text)).toContain('We brought apples,');
    expect(secondDetail.segments.map((segment) => segment.text)).toContain(
      'We brought apples, and pears.',
    );
    expect(runtime.store.get('materialProcessingOptions', firstDetail.revision!.id)).toMatchObject({
      maxSentenceWords: 3,
    });
    expect(runtime.store.get('materialProcessingOptions', secondDetail.revision!.id)).toMatchObject(
      { maxSentenceWords: 25 },
    );
  });

  it('reuses the same processing option snapshot when a failed task is retried', async () => {
    const original = materialWithAlignment();
    const adapters = defaultAdapters(dir);
    const parser = adapters.parser;
    let failOnce = true;
    adapters.parser = {
      parse: async (input) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('temporary parser failure');
        }
        return parser.parse(input);
      },
    };
    const job = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      processingOptions: { splitOnCommas: true, maxSentenceWords: 3 },
    });
    const runner = new JobRunner(runtime, adapters);
    await runner.runOnce();
    expect(runtime.jobs.get(job.id)?.status).toBe('failed');
    expect(runtime.jobs.get(job.id)?.checkpoints.materialProcessingOptions).toMatchObject({
      maxSentenceWords: 3,
    });

    const current = readTextProcessingConfig(runtime);
    saveTextProcessingConfig(runtime, {
      expectedVersion: current.version,
      splitOnCommas: true,
      maxSentenceWords: 50,
      rules: current.rules,
    });
    runtime.jobs.retry(job.id);
    await runner.runOnce();

    expect(runtime.jobs.get(job.id)?.error).toBeUndefined();
    expect(
      runtime.app.getMaterialDetail(original.material.id).segments.map((s) => s.text),
    ).toContain('We brought apples,');
  });

  it('keeps a short comma sentence intact at the default threshold', async () => {
    const original = materialWithAlignment();
    const job = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
    });
    await new JobRunner(runtime).runOnce();

    expect(runtime.jobs.get(job.id)?.error).toBeUndefined();
    expect(runtime.app.getMaterialDetail(original.material.id).segments.map((s) => s.text)).toEqual(
      ['Welcome to our show.', 'We brought apples, and pears.'],
    );
  });

  it('merges pre-existing comma fragments across soft newlines and rebases selected drafts', async () => {
    const text = 'You know,\nit is fine.';
    const newline = text.indexOf('\n');
    const original = runtime.app.createMaterial({
      title: 'Old comma fragments',
      mediaId: 'fixture-media',
      durationMs: 3000,
      initialText: text,
      initialSegments: [
        {
          text: text.slice(0, newline),
          textStartOffset: 0,
          textEndOffset: newline,
          timeStartMs: 100,
          timeEndMs: 900,
          alignmentStatus: 'aligned',
        },
        {
          text: text.slice(newline + 1),
          textStartOffset: newline + 1,
          textEndOffset: text.length,
          timeStartMs: 1000,
          timeEndMs: 2200,
          alignmentStatus: 'aligned',
        },
      ],
    });
    const draft = runtime.app.createExerciseDraft({
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      segmentIds: [original.segments[0]!.id],
      blanks: [{ segmentId: original.segments[0]!.id, startOffset: 0, endOffset: 3 }],
    });
    const job = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      exerciseVersionId: draft.exerciseVersion.id,
      exerciseExpectedVersion: draft.exerciseVersion.version,
    });
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(job.id)?.error).toBeUndefined();

    const detail = runtime.app.getMaterialDetail(original.material.id);
    expect(detail.segments.map((s) => s.text)).toEqual([text]);
    expect(detail.segments[0]).toMatchObject({
      timeStartMs: 100,
      timeEndMs: 2200,
      alignmentStatus: 'aligned',
    });
    const state = runtime.store.readFullSnapshot();
    const rebased = state.exerciseVersions.find(
      (version) => version.id === draft.exerciseVersion.id,
    )!;
    expect(rebased.materialRevisionId).toBe(detail.revision!.id);
    expect(rebased.segmentIds).toEqual([detail.segments[0]!.id]);
    const blank = state.blanks.find((entry) => entry.exerciseVersionId === rebased.id)!;
    expect(detail.segments[0]!.text.slice(blank.startOffset, blank.endOffset)).toBe('You');
  });

  it('retains separate trusted times for old segments that already contain full sentences', async () => {
    const text = 'First sentence. Second sentence.';
    const boundary = text.indexOf('.') + 1;
    const original = runtime.app.createMaterial({
      title: 'Timed complete sentences',
      mediaId: 'fixture-media',
      durationMs: 3000,
      initialText: text,
      initialSegments: [
        {
          text: text.slice(0, boundary),
          textStartOffset: 0,
          textEndOffset: boundary,
          timeStartMs: 100,
          timeEndMs: 900,
          alignmentStatus: 'aligned',
        },
        {
          text: text.slice(boundary + 1),
          textStartOffset: boundary + 1,
          textEndOffset: text.length,
          timeStartMs: 1000,
          timeEndMs: 2200,
          alignmentStatus: 'aligned',
        },
      ],
    });
    const job = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
    });
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(job.id)?.error).toBeUndefined();

    expect(
      runtime.app
        .getMaterialDetail(original.material.id)
        .segments.map((s) => [s.text, s.timeStartMs, s.timeEndMs]),
    ).toEqual([
      ['First sentence.', 100, 900],
      ['Second sentence.', 1000, 2200],
    ]);
  });

  it('rebases draft blank offsets and retains a phrase that crosses the comma as one blank', async () => {
    const original = materialWithAlignment();
    const start = text.indexOf('apples');
    const draft = runtime.app.createExerciseDraft({
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      segmentIds: [original.segments[0].id],
      blanks: [
        { segmentId: original.segments[0].id, startOffset: 0, endOffset: 7 },
        {
          segmentId: original.segments[0].id,
          startOffset: start,
          endOffset: text.length - 1,
          acceptedAnswers: ['apples and pears'],
        },
      ],
    });
    const job = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      exerciseVersionId: draft.exerciseVersion.id,
      exerciseExpectedVersion: draft.exerciseVersion.version,
    });
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(job.id)?.error).toBeUndefined();
    const state = runtime.store.readFullSnapshot(),
      detail = runtime.app.getMaterialDetail(original.material.id);
    const remaining = state.blanks.filter((b) => b.exerciseVersionId === draft.exerciseVersion.id);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({
      answer: 'apples, and pears',
      acceptedAnswers: expect.arrayContaining(['apples and pears']),
    });
    const segment = detail.segments.find((s) => s.id === remaining[0].segmentId)!;
    expect(segment.text.slice(remaining[0].startOffset, remaining[0].endOffset)).toBe(
      'apples, and pears',
    );
    expect(runtime.store.get('processingReports', detail.revision!.id)).toMatchObject({
      removedBlankCount: 1,
    });
  });

  it('rejects removing all blanks atomically and can restore metadata to text when its rule is disabled', async () => {
    const original = materialWithAlignment();
    const draft = runtime.app.createExerciseDraft({
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      segmentIds: [original.segments[0].id],
      blanks: [{ segmentId: original.segments[0].id, startOffset: 0, endOffset: 7 }],
    });
    const blocked = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
      exerciseVersionId: draft.exerciseVersion.id,
      exerciseExpectedVersion: draft.exerciseVersion.version,
    });
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(blocked.id)?.status).toBe('failed');
    expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(1);
    const next = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: original.revision!.id,
    });
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(next.id)?.status).toBe('needs_review');
    const processed = runtime.app.getMaterialDetail(original.material.id);
    saveTextProcessingConfig(runtime, { expectedVersion: 2, splitOnCommas: true, rules: [] });
    const restore = runtime.jobs.enqueue('process_text', {
      materialId: original.material.id,
      materialRevisionId: processed.revision!.id,
    });
    await new JobRunner(runtime).runOnce();
    expect(runtime.jobs.get(restore.id)?.error).toBeUndefined();
    expect(
      runtime.app
        .getMaterialDetail(original.material.id)
        .segments.every((s) => !s.metadata && !s.excludedFromExercises),
    ).toBe(true);
  });
});
