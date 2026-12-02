import { runtimeRecordDecoders } from '@listening/runtime';
import { countClozeWords, EVIDENCE_SELECTOR_MODEL, tokenizeClozeText } from '@listening/materials';
import type { AudioTextAlignmentResult } from '@listening/materials';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { access, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import {
  saveTextProcessingConfig,
  readTextProcessingConfig,
  type Runtime,
  type StoredMedia,
} from '@listening/runtime';
import { createRuntimeForTest as createRuntime } from '../../../tests/helpers/derived-data.js';
import { configureTestModels } from '../../../tests/helpers/model-settings.js';
import type { AudioRegionAnalysisReport } from '@listening/contracts';
import { JobRunner, defaultAdapters } from './runner.js';
import { libraryExport } from './library-export.js';
import { runAuditTask } from '../../../scripts/run-audit-task.js';
let runtime: Runtime;
let dir: string;
const text = 'Cats are playing outside.';
function wave(durationSeconds = 4) {
  const rate = 8000,
    count = rate * durationSeconds,
    b = Buffer.alloc(44 + count * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(count * 2, 40);
  return b;
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'listening-worker-'));
  runtime = await createRuntime(dir);
  const bytes = wave();
  await writeFile(join(dir, 'media', 'audio.wav'), bytes);
  runtime.store.put('media', 'media', {
    id: 'media',
    filename: 'audio.wav',
    originalName: 'audio.wav',
    mimeType: 'audio/wav',
    durationMs: 4000,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    createdAt: new Date().toISOString(),
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  runtime?.store.close();
  await rm(dir, { recursive: true, force: true });
});
function material(timed: boolean, durationMs = 4000) {
  return runtime.app.createMaterial({
    title: 'Worker fixture',
    mediaId: 'media',
    durationMs,
    initialText: text,
    initialSegments: [
      {
        text,
        textStartOffset: 0,
        textEndOffset: text.length,
        timeStartMs: timed ? 0 : null,
        timeEndMs: timed ? durationMs : null,
        alignmentStatus: timed ? 'manual' : 'unmatched',
      },
    ],
  });
}
function shelfExportOptions(include: 'none' | 'answers', missing: 'blank' | 'model') {
  return {
    entryIds: ['unit'],
    mode: 'sentence' as const,
    missingExercise: 'skip' as const,
    split: { kind: 'unit' as const, maxMinutes: null },
    audio: {
      pauseSeconds: 0,
      repeat: 1 as const,
      speed: 1,
      includeOriginal: false,
      sentenceClips: false,
    },
    document: {
      format: 'docx' as const,
      title: 'Export progress fixture',
      answers: 'appendix' as const,
      includeTranscript: true,
    },
    translation: { include, missing, layout: 'interleaved' as const },
  };
}
function enqueueLibraryExport(exportId: string, options: ReturnType<typeof shelfExportOptions>) {
  const m = material(true);
  const segment = m.segments[0]!;
  const job = runtime.jobs.enqueue('library_export', { shelfId: 'shelf', exportId });
  runtime.store.put('exports', exportId, {
    id: exportId,
    shelfId: 'shelf',
    jobId: job.id,
    status: 'queued',
    title: options.document.title,
    createdAt: new Date().toISOString(),
    completedAt: null,
    fileName: null,
    sizeBytes: null,
    partCount: 1,
    error: null,
    options,
    parts: [
      {
        index: 1,
        title: 'Unit',
        sectionPath: ['Unit'],
        entryIds: ['unit'],
        mode: 'sentence',
        sentenceCount: 1,
        translatedCount: 0,
        blankCount: 0,
        sourceDurationMs: 4000,
        audioDurationMs: 4000,
        audioFileName: 'unit.mp3',
        sentences: [
          {
            segment,
            mediaId: 'media',
            entryId: 'unit',
            unitTitle: 'Unit',
            translation: null,
            blanks: [],
            mode: 'sentence',
          },
        ],
      },
    ],
    warnings: [],
  });
  return { material: m, job };
}
async function setMediaDuration(durationMs: number) {
  const bytes = wave(durationMs / 1000);
  await writeFile(join(dir, 'media', 'audio.wav'), bytes);
  const previous = runtime.store.get('media', 'media', runtimeRecordDecoders.media)!;
  runtime.store.put('media', 'media', {
    ...previous,
    durationMs,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
}
function audioRegionReport(durationMs: number, regions: AudioRegionAnalysisReport['regions'] = []) {
  return {
    mediaId: 'media',
    durationMs,
    version: 0,
    detectedAt: new Date().toISOString(),
    settings: {
      algorithm: 'ffmpeg-silencedetect' as const,
      noiseDb: -40,
      minimumSilenceMs: 3000,
      paddingMs: 200,
    },
    regions,
  };
}
function acousticFixture() {
  const adapters = defaultAdapters(dir);
  const align = vi.spyOn(adapters.acousticAligner, 'align').mockImplementation(async (input) => {
    const result = await adapters.aligner.align({
      document: {
        ...input.document,
        segments: input.document.segments.map((segment, index) => ({
          ...segment,
          timeStartMs: 300 + index * 1600,
          timeEndMs: 1400 + index * 1600,
          alignmentStatus: 'needs_review',
        })),
      },
      audio: input.audio,
    });
    return { ...result, status: 'needs_review' as const, provider: 'fixture-acoustic' };
  });
  return { adapters, align };
}
describe('material jobs through real persistence and adapter ports', () => {
  it('splits full sentences when comma refinement is disabled and rebases the cloze draft atomically', async () => {
    const config = readTextProcessingConfig(runtime);
    saveTextProcessingConfig(runtime, {
      expectedVersion: config.version,
      splitOnCommas: false,
      rules: config.rules,
    });
    const texts = ['Cats are playing. They are outside.', 'Birds are singing. They sound happy.'];
    const m = runtime.app.createMaterial({
      title: 'Two spoken turns',
      mediaId: 'media',
      durationMs: 4000,
      initialText: texts.join('\n\n'),
      initialSegments: texts.map((part, index) => ({
        text: part,
        textStartOffset: index ? texts[0].length + 2 : 0,
        textEndOffset: (index ? texts[0].length + 2 : 0) + part.length,
        timeStartMs: null,
        timeEndMs: null,
        alignmentStatus: 'unmatched',
      })),
    });
    const draft = runtime.app.createExerciseDraft({
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      title: 'Existing blanks',
      segmentIds: m.segments.map((s) => s.id),
      status: 'needs_review',
      blanks: m.segments.map((s) => ({
        segmentId: s.id,
        startOffset: 0,
        endOffset: s.text.indexOf(' '),
        metadataSource: 'model',
      })),
    });
    const { adapters, align } = acousticFixture();
    const alignSource = align.getMockImplementation()!;
    const unmatchedWord = 'outside';
    const unmatchedStart = m.revision!.correctedText.indexOf(unmatchedWord);
    align.mockImplementation(async (input) => ({
      ...(await alignSource(input)),
      unmatchedText: [
        {
          text: unmatchedWord,
          startOffset: unmatchedStart,
          endOffset: unmatchedStart + unmatchedWord.length,
          segmentId: input.document.segments[0]!.id,
        },
      ],
    }));
    adapters.speech = vi.fn(() => {
      throw new Error('ASR must not run with existing text');
    });
    const job = runtime.jobs.enqueue('align', {
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      exerciseVersionId: draft.exerciseVersion.id,
      exerciseExpectedVersion: draft.exerciseVersion.version,
    });
    await new JobRunner(runtime, adapters).runOnce();
    const done = runtime.jobs.get(job.id)!;
    expect(done.error).toBeUndefined();
    expect(done.status).toBe('needs_review');
    expect(done.progress?.steps.map((step) => step.key)).toContain('restore-alignment');
    expect(done.progress?.steps.map((step) => step.key)).not.toContain('match-timestamps');
    expect(adapters.speech).not.toHaveBeenCalled();
    expect(align).toHaveBeenCalledTimes(1);
    expect(align.mock.calls[0][0].document.segments.map((s) => s.text)).toEqual(texts);
    const detail = runtime.app.getMaterialDetail(m.material.id);
    expect(detail.segments.map((s) => s.text)).toEqual([
      'Cats are playing.',
      'They are outside.',
      'Birds are singing.',
      'They sound happy.',
    ]);
    expect(
      runtime.store.get('alignments', detail.revision!.id, runtimeRecordDecoders.alignments)
        ?.unmatchedText,
    ).toEqual([
      {
        text: unmatchedWord,
        startOffset: unmatchedStart,
        endOffset: unmatchedStart + unmatchedWord.length,
        segmentId: detail.segments[1]!.id,
      },
    ]);
    expect(detail.segments.map((s) => [s.timeStartMs, s.timeEndMs])).toEqual([
      [null, null],
      [null, null],
      [null, null],
      [null, null],
    ]);
    expect(done.output).toMatchObject({
      exerciseVersionId: draft.exerciseVersion.id,
      revisionId: detail.revision!.id,
    });
    const state = runtime.store.readFullSnapshot();
    const rebased = state.exerciseVersions.find((v) => v.id === draft.exerciseVersion.id)!;
    expect(rebased.materialRevisionId).toBe(detail.revision!.id);
    expect(rebased.version).toBe(draft.exerciseVersion.version + 1);
    expect(
      state.blanks
        .filter((b) => b.exerciseVersionId === rebased.id)
        .map((b) => ({
          answer: b.answer,
          source: b.metadataSource,
          valid: detail.segments.some(
            (s) => s.id === b.segmentId && s.text.slice(b.startOffset, b.endOffset) === b.answer,
          ),
        })),
    ).toEqual([
      { answer: 'Cats', source: 'model', valid: true },
      { answer: 'Birds', source: 'model', valid: true },
    ]);
    expect(
      state.segments
        .filter((s) => s.revisionId === m.revision!.id)
        .every((s) => s.timeStartMs == null),
    ).toBe(true);
  });
  it('does not replace a draft edited while acoustic alignment was running', async () => {
    const m = material(false);
    const draft = runtime.app.createExerciseDraft({
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      title: 'Original',
      segmentIds: [m.segments[0].id],
      blanks: [{ segmentId: m.segments[0].id, startOffset: 0, endOffset: 4 }],
    });
    const { adapters, align } = acousticFixture();
    const underlying = align.getMockImplementation()!;
    align.mockImplementation(async (input) => {
      const result = await underlying(input);
      runtime.app.updateExerciseDraft(draft.exerciseVersion.id, draft.exerciseVersion.version, {
        materialRevisionId: m.revision!.id,
        title: 'Changed while running',
        mode: draft.exerciseVersion.mode,
        segmentIds: [m.segments[0].id],
        blanks: [{ segmentId: m.segments[0].id, startOffset: 0, endOffset: 4 }],
        generationSettings: draft.exerciseVersion.generationSettings,
        status: 'needs_review',
      });
      return result;
    });
    const job = runtime.jobs.enqueue('align', {
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      exerciseVersionId: draft.exerciseVersion.id,
      exerciseExpectedVersion: draft.exerciseVersion.version,
    });
    await new JobRunner(runtime, adapters).runOnce();
    expect(runtime.jobs.get(job.id)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('练习草稿已在对齐期间修改'),
    });
    expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(1);
    expect(runtime.store.readFullSnapshot().exerciseVersions[0].title).toBe(
      'Changed while running',
    );
    expect(runtime.store.list('alignments')).toHaveLength(0);
  });
  it('cancels in-flight acoustic work and removes its temporary decoded audio', async () => {
    const m = material(false);
    const { adapters, align } = acousticFixture();
    const job = runtime.jobs.enqueue('align', { materialId: m.material.id });
    let aborted = false;
    align.mockImplementation(
      (input) =>
        new Promise((_, reject) => {
          input.signal!.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(new Error('cancelled acoustic operation'));
            },
            { once: true },
          );
          runtime.jobs.cancel(job.id);
        }),
    );
    await new JobRunner(runtime, adapters).runOnce();
    expect(aborted).toBe(true);
    expect(runtime.jobs.get(job.id)?.status).toBe('cancelled');
    expect(runtime.store.readFullSnapshot().materialRevisions).toHaveLength(1);
    expect(await readdir(join(dir, 'tmp'))).toEqual([]);
  });
  it('generates a source-backed publishable draft without any API', async () => {
    const m = material(true);
    runtime.app.publishRevision(m.revision!.id, m.revision!.version);
    const job = runtime.jobs.enqueue('generate', {
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      mode: 'vocabulary',
      ratio: 0.2,
    });
    await new JobRunner(runtime).runOnce();
    const done = runtime.jobs.get(job.id)!;
    expect(done.status).toBe('succeeded');
    const output = done.output as { exerciseVersionId: string };
    const state = runtime.store.readFullSnapshot();
    const version = state.exerciseVersions.find((v) => v.id === output.exerciseVersionId)!;
    expect(version.status).toBe('draft');
    expect(state.blanks[0].answer).toBeTruthy();
    const published = runtime.app.publishExerciseVersion(version.id, version.version);
    expect(published.status).toBe('ready');
  });
  it('generates evidence-ranked clozes globally and persists their selection through the worker', async () => {
    const sentenceTexts = ['We want to listen carefully.', 'We want to listen again.'];
    let sourceOffset = 0;
    const initialSegments = sentenceTexts.map((sentence, ordinal) => {
      const textStartOffset = sourceOffset;
      sourceOffset += sentence.length + 1;
      return {
        text: sentence,
        textStartOffset,
        textEndOffset: textStartOffset + sentence.length,
        timeStartMs: ordinal * 2000,
        timeEndMs: ordinal * 2000 + 1900,
        alignmentStatus: 'aligned' as const,
      };
    });
    const sourceText = sentenceTexts.join('\n');
    const m = runtime.app.createMaterial({
      title: 'Evidence selector fixture',
      mediaId: 'media',
      durationMs: 4000,
      initialText: sourceText,
      initialSegments,
    });
    runtime.app.publishRevision(m.revision!.id, m.revision!.version);
    const words = tokenizeClozeText(sourceText);
    const aligned: AudioTextAlignmentResult = {
      schemaVersion: 1,
      documentId: 'evidence-document',
      status: 'aligned',
      segments: m.segments.map((segment) => ({
        segmentId: segment.id,
        sourceStartOffset: segment.textStartOffset,
        sourceEndOffset: segment.textEndOffset,
        timeStartMs: segment.timeStartMs,
        timeEndMs: segment.timeEndMs,
        status: 'aligned',
        confidence: 0.9,
        evidence: ['fixture'],
      })),
      words: words.map((word) => {
        const segment = m.segments.find(
          (item) => item.textStartOffset <= word.start && word.end <= item.textEndOffset,
        )!;
        const segmentWords = words.filter(
          (item) => segment.textStartOffset <= item.start && item.end <= segment.textEndOffset,
        );
        const wordIndex = segmentWords.findIndex((item) => item.start === word.start);
        const timeStartMs = segment.timeStartMs! + 100 + wordIndex * 120;
        return {
          text: word.text,
          sourceStartOffset: word.start,
          sourceEndOffset: word.end,
          timeStartMs,
          timeEndMs: timeStartMs + 80,
          status: 'aligned' as const,
          confidence: 0.9,
          evidence: ['fixture'],
        };
      }),
      unmatchedText: [],
      unmatchedAudio: [],
      matchedWordCount: words.length,
      sourceWordCount: words.length,
      timedWordCount: words.length,
      confidence: 0.9,
      confidenceBasis: 'text_coverage',
      method: 'provided_timestamps',
      provider: 'fixture',
      warnings: [],
    };
    runtime.store.put('alignments', m.revision!.id, aligned);
    const job = runtime.jobs.enqueue('generate', {
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      selector: 'evidence',
      ratio: 0.5,
    });

    await new JobRunner(runtime).runOnce();

    const done = runtime.jobs.get(job.id)!;
    expect(done.status).toBe('succeeded');
    const output = done.output as { exerciseVersionId: string };
    const state = runtime.store.readFullSnapshot();
    const version = state.exerciseVersions.find((item) => item.id === output.exerciseVersionId)!;
    const blanks = state.blanks.filter((blank) => blank.exerciseVersionId === version.id);
    expect(blanks.length).toBeGreaterThan(0);
    expect(blanks.every((blank) => blank.selection?.model === EVIDENCE_SELECTOR_MODEL)).toBe(true);
    expect(version.generationSettings).toMatchObject({
      selector: 'evidence',
      difficulty: 'auto',
      level: 0.3,
      levelBasis: { sessions: 0, blanks: 0 },
      selectionPolicy: EVIDENCE_SELECTOR_MODEL,
    });

    const repeats = new Map<string, number>();
    for (const blank of blanks) {
      for (const token of tokenizeClozeText(blank.answer))
        repeats.set(token.normalized, (repeats.get(token.normalized) ?? 0) + 1);
    }
    expect(Math.max(...repeats.values())).toBeLessThanOrEqual(2);
  });
  it('generates with the same weak terms while derived history projections are stale', async () => {
    const m = material(true);
    const targetStart = text.indexOf('playing');
    const sourceDraft = runtime.app.createExerciseDraft({
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      title: 'Weak term source',
      segmentIds: [m.segments[0]!.id],
      blanks: [
        {
          segmentId: m.segments[0]!.id,
          startOffset: targetStart,
          endOffset: targetStart + 'playing'.length,
          metadataSource: 'user',
        },
      ],
    });
    const sourceVersion = runtime.app.publishExerciseVersion(
      sourceDraft.exerciseVersion.id,
      sourceDraft.exerciseVersion.version,
    );
    const session = runtime.app.startSession(sourceVersion.id);
    runtime.app.submitAttempt({
      sessionId: session.session.id,
      segmentId: m.segments[0]!.id,
      submissionId: 'cloze-stale-history-source',
      answersByBlank: { [sourceDraft.blanks[0]!.id]: 'play' },
    });

    const readyErrors = runtime.app.getErrors({ learnerId: 'local' });
    const expectedWeakTerms = [
      ...new Set(
        readyErrors
          .filter(
            (error) =>
              !error.observation.invalidatedAt &&
              !error.learningItem.archivedAt &&
              !error.learningItem.paused,
          )
          .map((error) => error.learningItem.targetText),
      ),
    ];
    expect(expectedWeakTerms).toEqual(['playing']);

    runtime.store.transaction(() => runtime.derivedRegistry.invalidateAll(runtime.store.db));
    expect(
      runtime.derivedRegistry.status(runtime.store.db).every((item) => item.state === 'stale'),
    ).toBe(true);

    const job = runtime.jobs.enqueue('generate', { materialId: m.material.id });
    await runAuditTask(runtime, new JobRunner(runtime), job.id);

    const completed = runtime.jobs.get(job.id)!;
    expect(completed.status).toBe('succeeded');
    expect(completed.checkpoints.clozeOptions).toMatchObject({ weakTerms: expectedWeakTerms });
  });
  it('returns the saved generated output without loading its source material again', async () => {
    const m = material(true);
    const segment = m.segments[0]!;
    const selection = {
      model: 'cloze-selection-v1',
      pMiss: 0.64,
      reasons: ['弱读'],
      features: { weakWord: 0.8 },
    };
    const draft = runtime.app.createExerciseDraft({
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      title: 'Checkpoint selection',
      segmentIds: [segment.id],
      blanks: [{ segmentId: segment.id, startOffset: 0, endOffset: 4, selection }],
    });
    const output = {
      materialId: m.material.id,
      revisionId: m.revision!.id,
      exerciseId: draft.exercise.id,
      exerciseVersionId: draft.exerciseVersion.id,
      stats: {
        blankCount: 1,
        singleWordBlankCount: 1,
        phraseBlankCount: 0,
        hiddenWordCount: 1,
        sourceWordCount: 5,
        actualHiddenWordRatio: 0.2,
      },
      needsReview: false,
    };
    const job = runtime.jobs.enqueue('generate', { materialId: 'already-deleted-material' });
    runtime.jobs.checkpoint(job.id, 'generatedOutput', output);

    await new JobRunner(runtime).runOnce();

    expect(runtime.jobs.get(job.id)).toMatchObject({ status: 'succeeded', output });
    expect(
      runtime.store.readFullSnapshot().blanks.find((blank) => blank.id === draft.blanks[0]?.id)
        ?.selection,
    ).toEqual(selection);
    expect(runtime.store.readFullSnapshot().materials).toHaveLength(1);
  });
  it('resumes alignment from alignedRevisionId without invoking the aligner again', async () => {
    const m = material(false);
    const { adapters, align } = acousticFixture();
    const job = runtime.jobs.enqueue('align', { materialId: m.material.id });
    runtime.jobs.checkpoint(job.id, 'alignedRevisionId', m.revision!.id);
    runtime.jobs.checkpoint(job.id, 'alignmentInfo', { method: 'fixture', segmentCount: 1 });

    await new JobRunner(runtime, adapters).runOnce();

    const resumed = runtime.jobs.get(job.id)!;
    expect(resumed.status).toBe('succeeded');
    expect(resumed.output).toMatchObject({
      revisionId: m.revision!.id,
      alignment: { method: 'fixture', segmentCount: 1 },
    });
    expect(align).not.toHaveBeenCalled();
    expect(resumed.progress?.steps.map((step) => step.key)).toContain('restore-alignment');
    expect(resumed.progress?.steps.every((step) => step.status !== 'running')).toBe(true);
  });
  it('closes interrupted generation steps before resuming from a saved output checkpoint', async () => {
    const job = runtime.jobs.enqueue('generate', { materialId: 'resumed-generation' });
    const interrupted = runtime.jobs.claim()!;
    const at = new Date().toISOString();
    runtime.jobs.updateProgress(
      job.id,
      {
        stage: '保存挖空',
        progress: {
          runId: interrupted.runId!,
          startedAt: at,
          updatedAt: at,
          currentStepKey: 'save-clozes',
          steps: [
            {
              key: 'validate-material',
              label: '校验材料',
              status: 'completed',
              startedAt: at,
              updatedAt: at,
              finishedAt: at,
            },
            {
              key: 'generate-clozes',
              label: '生成挖空',
              status: 'running',
              startedAt: at,
              updatedAt: at,
            },
            {
              key: 'save-clozes',
              label: '保存挖空',
              status: 'running',
              startedAt: at,
              updatedAt: at,
            },
          ],
        },
      },
      interrupted.runId!,
    );
    runtime.jobs.update(
      job.id,
      { status: 'failed', error: 'worker interrupted' },
      interrupted.runId,
    );

    expect(runtime.jobs.get(job.id)?.history[0]?.progress?.steps).toMatchObject([
      { key: 'validate-material', status: 'completed' },
      { key: 'generate-clozes', status: 'skipped' },
      { key: 'save-clozes', status: 'skipped' },
    ]);

    runtime.jobs.retry(job.id);
    const output = { exerciseVersionId: 'saved-output' };
    runtime.jobs.checkpoint(job.id, 'generatedOutput', output);
    await new JobRunner(runtime).runOnce();

    const resumed = runtime.jobs.get(job.id)!;
    expect(resumed.status).toBe('succeeded');
    expect(resumed.output).toEqual(output);
    expect(
      resumed.history.every(
        (run) => !run.progress || run.progress.steps.every((step) => step.status !== 'running'),
      ),
    ).toBe(true);
  });
  it('fails an AI cloze job before invoking any generator when text model config is missing', async () => {
    const m = material(true);
    runtime.app.publishRevision(m.revision!.id, m.revision!.version);
    const adapters = defaultAdapters();
    const generate = vi.fn(adapters.cloze.generate.bind(adapters.cloze));
    adapters.cloze = { generate };
    adapters.text = vi.fn(() => {
      throw new Error('text provider should not be created');
    });
    const job = runtime.jobs.enqueue('generate', { materialId: m.material.id, useAI: true });

    await new JobRunner(runtime, adapters).runOnce();

    expect(runtime.jobs.get(job.id)).toMatchObject({
      status: 'failed',
      error: 'AI 挖空未配置；请在设置中分配模型',
    });
    expect(generate).not.toHaveBeenCalled();
    expect(adapters.text).not.toHaveBeenCalled();
    expect(runtime.store.readFullSnapshot().exerciseVersions).toHaveLength(0);
  });
  it('rejects a legacy AI plus evidence job before invoking either generator', async () => {
    const m = material(true);
    runtime.app.publishRevision(m.revision!.id, m.revision!.version);
    configureTestModels(dir, {
      text: { baseURL: 'https://fake.example/v1', model: 'fixture', apiKey: 'test-only' },
    });
    const adapters = defaultAdapters(dir);
    const generate = vi.fn(adapters.cloze.generate.bind(adapters.cloze));
    const textGenerate = vi.fn(async () => {
      throw new Error('text model must not be called');
    });
    adapters.cloze = { generate };
    adapters.text = () => ({ kind: 'text', generateStructured: textGenerate });
    const job = runtime.jobs.enqueue('generate', {
      materialId: m.material.id,
      useAI: true,
      selector: 'evidence',
    });

    await new JobRunner(runtime, adapters).runOnce();

    expect(runtime.jobs.get(job.id)).toMatchObject({
      status: 'failed',
      error: 'AI 挖空暂不支持按音频证据选择，请关闭 AI 或选择规则挖空。',
    });
    expect(generate).not.toHaveBeenCalled();
    expect(textGenerate).not.toHaveBeenCalled();
    expect(runtime.store.readFullSnapshot().exerciseVersions).toHaveLength(0);
  });
  it('blocks a direct generation job when a timed segment still needs review', async () => {
    const m = runtime.app.createMaterial({
      title: 'Unconfirmed timing',
      mediaId: 'media',
      durationMs: 4000,
      initialText: text,
      initialSegments: [
        {
          text,
          textStartOffset: 0,
          textEndOffset: text.length,
          timeStartMs: 100,
          timeEndMs: 3000,
          alignmentStatus: 'needs_review',
        },
      ],
    });
    const adapters = defaultAdapters();
    const generate = vi.fn(adapters.cloze.generate.bind(adapters.cloze));
    adapters.cloze = { generate };
    const job = runtime.jobs.enqueue('generate', { materialId: m.material.id, ratio: 0.2 });

    await new JobRunner(runtime, adapters).runOnce();

    expect(runtime.jobs.get(job.id)?.status).toBe('failed');
    expect(runtime.jobs.get(job.id)?.error).toContain('音文定位尚未确认');
    const failed = runtime.jobs.get(job.id)!;
    expect(failed.failure).toMatchObject({
      code: expect.any(String),
      stage: expect.any(String),
      message: expect.stringContaining('音文定位尚未确认'),
      at: expect.any(String),
    });
    expect(failed.history[0].failure).toEqual(failed.failure);
    runtime.jobs.retry(job.id);
    expect(runtime.jobs.get(job.id)?.failure).toBeUndefined();
    expect(runtime.jobs.get(job.id)?.history[0].failure).toEqual(failed.failure);
    expect(generate).not.toHaveBeenCalled();
    expect(runtime.store.readFullSnapshot().exerciseVersions).toHaveLength(0);
  });
  it('does not call configured speech or text services for local automatic cloze', async () => {
    const m = material(false);
    configureTestModels(dir, {
      speech: { baseURL: 'https://fake.example/v1', model: 'fixture', apiKey: 'test-only' },
      text: { baseURL: 'https://fake.example/v1', model: 'fixture', apiKey: 'test-only' },
    });
    const adapters = defaultAdapters();
    adapters.speech = vi.fn(() => {
      throw new Error('unexpected ASR');
    });
    adapters.text = vi.fn(() => {
      throw new Error('unexpected text model');
    });
    const job = runtime.jobs.enqueue('generate', { materialId: m.material.id, transcribe: false });
    await new JobRunner(runtime, adapters).runOnce();
    expect(runtime.jobs.get(job.id)?.status).toBe('failed');
    expect(adapters.speech).not.toHaveBeenCalled();
    expect(adapters.text).not.toHaveBeenCalled();
    expect(runtime.store.readFullSnapshot().exerciseVersions).toHaveLength(0);
    expect(runtime.app.getMaterialDetail(m.material.id).segments[0].timeStartMs).toBeNull();
  });
  it('rejects combined transcription and generation before invoking providers', async () => {
    const m = material(false);
    configureTestModels(dir, {
      speech: { baseURL: 'https://fake.example/v1', model: 'fixture', apiKey: 'test-only' },
    });
    const { adapters } = acousticFixture();
    adapters.audioRegions = vi.fn(async () => audioRegionReport(4000));
    adapters.speech = vi.fn(() => {
      throw new Error('unexpected ASR');
    });
    const generate = vi.fn(adapters.cloze.generate.bind(adapters.cloze));
    adapters.cloze = { generate };
    const job = runtime.jobs.enqueue('generate', {
      materialId: m.material.id,
      transcribe: true,
    });

    await new JobRunner(runtime, adapters).runOnce();

    expect(runtime.jobs.get(job.id)?.status).toBe('failed');
    expect(runtime.jobs.get(job.id)?.error).toContain('第一阶段转写音频并完成校对');
    expect(generate).not.toHaveBeenCalled();
    expect(adapters.speech).not.toHaveBeenCalled();
    expect(runtime.store.readFullSnapshot().exerciseVersions).toHaveLength(0);
  });
  it('applies the word-first policy to a replaceable cloze port and excludes marked segments', async () => {
    const m = runtime.app.createMaterial({
      title: 'Phrase fixture',
      mediaId: 'media',
      durationMs: 4000,
      initialText: 'We look forward to quiet weekends.\nSupplementary words.',
      initialSegments: [
        {
          text: 'We look forward to quiet weekends.',
          textStartOffset: 0,
          textEndOffset: 34,
          timeStartMs: 0,
          timeEndMs: 3000,
          alignmentStatus: 'manual',
        },
        {
          text: 'Supplementary words.',
          textStartOffset: 35,
          textEndOffset: 55,
          timeStartMs: null,
          timeEndMs: null,
          alignmentStatus: 'unmatched',
          excludedFromExercises: true,
        },
      ],
    });
    const adapters = defaultAdapters();
    const generate = vi.fn(async ({ text: source }: { text: string }) => ({
      generator: 'replacement-fixture',
      candidates: [
        {
          startOffset: source.indexOf('look'),
          endOffset: source.indexOf(' quiet'),
          answer: 'look forward to',
          hiddenWordCount: 3,
          reason: 'rule' as const,
        },
      ],
    }));
    adapters.cloze = { generate };
    runtime.app.publishRevision(m.revision!.id, m.revision!.version);
    const job = runtime.jobs.enqueue('generate', { materialId: m.material.id });
    await new JobRunner(runtime, adapters).runOnce();
    const done = runtime.jobs.get(job.id)!;
    expect(done.error).toBeUndefined();
    expect(done.status).toBe('succeeded');
    expect(generate).toHaveBeenCalledTimes(1);
    const selected = runtime.store.readFullSnapshot().blanks;
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.length).toBeLessThanOrEqual(2);
    expect(selected.every((blank) => countClozeWords(blank.answer) === 1)).toBe(true);
    expect(done.output).toMatchObject({
      stats: {
        blankCount: selected.length,
        singleWordBlankCount: selected.length,
        phraseBlankCount: 0,
        hiddenWordCount: selected.length,
        sourceWordCount: 6,
        actualHiddenWordRatio: selected.length / 6,
      },
    });
    expect(runtime.store.readFullSnapshot().exerciseVersions[0].generationSettings).toMatchObject({
      generator: 'replacement-fixture',
      selectionPolicy: 'word-first-v1',
      stats: { blankCount: selected.length, hiddenWordCount: selected.length },
    });
  });
  it('rejects invalid ranges from replacement generators before saving any draft', async () => {
    const m = material(true);
    const adapters = defaultAdapters();
    adapters.cloze = {
      async generate() {
        return {
          generator: 'broken',
          candidates: [
            {
              startOffset: 1,
              endOffset: 4,
              answer: 'ats',
              hiddenWordCount: 1,
              reason: 'rule' as const,
            },
          ],
        };
      },
    };
    const job = runtime.jobs.enqueue('generate', { materialId: m.material.id });
    await new JobRunner(runtime, adapters).runOnce();
    expect(runtime.jobs.get(job.id)?.status).toBe('failed');
    expect(runtime.store.readFullSnapshot().exerciseVersions).toHaveLength(0);
  });
  it('prioritizes valid historical errors without treating correct favorites as weaknesses', async () => {
    const m = material(true);
    const exercise = runtime.app.createExerciseDraft({
      materialId: m.material.id,
      materialRevisionId: m.revision!.id,
      segmentIds: [m.segments[0].id],
      blanks: ['Cats', 'playing'].map((answer) => ({
        segmentId: m.segments[0].id,
        startOffset: text.indexOf(answer),
        endOffset: text.indexOf(answer) + answer.length,
      })),
    });
    const published = runtime.app.publishExerciseVersion(
      exercise.exerciseVersion.id,
      exercise.exerciseVersion.version,
    );
    const session = runtime.app.startSession(published.id);
    const attempt = runtime.app.submitAttempt({
      sessionId: session.session.id,
      segmentId: m.segments[0].id,
      submissionId: 'history',
      answersByBlank: { [exercise.blanks[0].id]: 'Cat', [exercise.blanks[1].id]: 'playing' },
    });
    runtime.app.createLearningItem({
      exerciseVersionId: published.id,
      blankId: exercise.blanks[1].id,
      favorite: true,
    });
    const adapters = defaultAdapters();
    const original = adapters.cloze.generate.bind(adapters.cloze);
    const generate = vi.fn(original);
    adapters.cloze = { generate };
    const runner = new JobRunner(runtime, adapters);
    runtime.jobs.enqueue('generate', { materialId: m.material.id });
    await runner.runOnce();
    expect(generate.mock.calls[0][0].options.weakTerms).toEqual(['Cats']);
    const errorItem = runtime.app.getErrors({ learnerId: 'local' })[0].learningItem;
    const paused = runtime.app.setLearningItemPaused({
      learningItemId: errorItem.id,
      expectedVersion: errorItem.version,
      paused: true,
    });
    runtime.jobs.enqueue('generate', { materialId: m.material.id });
    await runner.runOnce();
    expect(generate.mock.calls[1][0].options.weakTerms).toEqual([]);
    runtime.app.setLearningItemPaused({
      learningItemId: paused.id,
      expectedVersion: paused.version,
      paused: false,
    });
    runtime.app.invalidateAttempt({ attemptId: attempt.attempt.id, reason: 'wrong source answer' });
    runtime.jobs.enqueue('generate', { materialId: m.material.id });
    await runner.runOnce();
    expect(generate.mock.calls[2][0].options.weakTerms).toEqual([]);
  });
  it('uses timestamp evidence through a replaceable provider and aligner', async () => {
    const m = material(false);
    configureTestModels(dir, {
      speech: { baseURL: 'https://fake.example/v1', model: 'fixture', apiKey: 'test-only' },
    });
    const adapters = defaultAdapters();
    let calls = 0;
    adapters.audioRegions = vi.fn(async (_input, options) => {
      options?.onProgress?.({ stage: 'starting', progress: 0, processedMs: 0, durationMs: 4000 });
      options?.onProgress?.({
        stage: 'scanning',
        progress: 0.5,
        processedMs: 2000,
        durationMs: 4000,
      });
      options?.onProgress?.({
        stage: 'complete',
        progress: 1,
        processedMs: 4000,
        durationMs: 4000,
      });
      return audioRegionReport(4000);
    });
    adapters.speech = () => ({
      kind: 'speech',
      async transcribe() {
        calls++;
        return {
          text,
          words: [
            { word: 'Cats', startMs: 0, endMs: 700, confidence: null },
            { word: 'are', startMs: 750, endMs: 1200, confidence: null },
            { word: 'playing', startMs: 1300, endMs: 2200, confidence: null },
            { word: 'outside.', startMs: 2300, endMs: 3400, confidence: null },
          ],
          segments: [],
          hasWordTimestamps: true,
          model: 'fixture',
          usage: null,
        };
      },
    });
    const job = runtime.jobs.enqueue('align', { materialId: m.material.id, transcribe: true });
    await new JobRunner(runtime, adapters).runOnce();
    const done = runtime.jobs.get(job.id)!;
    expect(done.status).toBe('succeeded');
    expect(calls).toBe(1);
    expect(adapters.audioRegions).toHaveBeenCalledTimes(1);
    expect(
      runtime.store.get('audioRegions', 'media', runtimeRecordDecoders.audioRegions),
    ).toMatchObject({
      version: 1,
      regions: [],
    });
    expect(done.progress?.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'silence-analysis',
          measuredProgress: 1,
          status: 'completed',
        }),
        expect.objectContaining({
          key: 'transcription-0',
          completedUnits: 1,
          totalUnits: 1,
          status: 'completed',
        }),
        expect.objectContaining({
          key: 'match-timestamps',
          matchedWords: 4,
          totalWords: 4,
          matchedSegments: 1,
          totalSegments: 1,
          status: 'completed',
        }),
        expect.objectContaining({ key: 'save-alignment', status: 'completed' }),
      ]),
    );
    expect(done.history.at(-1)?.progress?.runId).toBe(done.progress?.runId);
    const revision = runtime.app.getMaterialDetail(m.material.id);
    expect(revision.segments[0].timeEndMs).toBe(3400);
    expect(revision.segments[0].alignmentStatus).toBe('aligned');
    expect(runtime.store.list('alignments')).toHaveLength(1);
  });
  it('re-analyzes long silences while preserving user regions and leaving text revisions untouched', async () => {
    const m = material(false);
    const userRegion: AudioRegionAnalysisReport['regions'][number] = {
      id: 'user-keep',
      startMs: 1000,
      endMs: 2000,
      kind: 'narration',
      action: 'keep',
      origin: 'user',
      label: '旁白',
    };
    const previous = {
      ...audioRegionReport(4000, [
        {
          id: 'old-detection',
          startMs: 0,
          endMs: 2500,
          kind: 'silence' as const,
          action: 'skip' as const,
          origin: 'detected' as const,
          label: null,
        },
        userRegion,
      ]),
      version: 3,
    };
    runtime.store.put('audioRegions', 'media', previous);
    const adapters = defaultAdapters(dir);
    adapters.audioRegions = vi.fn(async (_input, options) => {
      options?.onProgress?.({
        stage: 'scanning',
        progress: 0.25,
        processedMs: 1000,
        durationMs: 4000,
      });
      return audioRegionReport(4000, [
        {
          id: 'new-detection',
          startMs: 500,
          endMs: 2500,
          kind: 'silence' as const,
          action: 'skip' as const,
          origin: 'detected' as const,
          label: null,
        },
      ]);
    });
    const originalRevisionId = m.revision?.id;
    const job = runtime.jobs.enqueue('analyze_audio', { materialId: m.material.id });

    await new JobRunner(runtime, adapters).runOnce();

    const result = runtime.store.get('audioRegions', 'media', runtimeRecordDecoders.audioRegions)!;
    expect(runtime.jobs.get(job.id)?.status).toBe('succeeded');
    expect(result.version).toBe(4);
    expect(result.regions).toEqual([
      expect.objectContaining({
        id: 'new-detection',
        startMs: 500,
        endMs: 1000,
        origin: 'detected',
      }),
      userRegion,
      expect.objectContaining({
        id: 'new-detection:part:1',
        startMs: 2000,
        endMs: 2500,
        origin: 'detected',
      }),
    ]);
    expect(result.regions.some((region) => region.id === 'old-detection')).toBe(false);
    expect(runtime.app.getMaterialDetail(m.material.id).revision?.id).toBe(originalRevisionId);
  });
  it('stops an in-flight static analysis without storing a partial region report', async () => {
    const m = material(false);
    const adapters = defaultAdapters(dir);
    let signal: AbortSignal | undefined;
    let started!: () => void;
    const scanning = new Promise<void>((resolve) => {
      started = resolve;
    });
    adapters.audioRegions = (_input, options) =>
      new Promise((_resolve, reject) => {
        signal = options?.signal;
        options?.onProgress?.({ stage: 'starting', progress: 0, processedMs: 0, durationMs: 4000 });
        signal?.addEventListener(
          'abort',
          () => {
            const error = new Error('analysis stopped');
            error.name = 'AbortError';
            reject(error);
          },
          { once: true },
        );
        started();
      });
    const job = runtime.jobs.enqueue('analyze_audio', { materialId: m.material.id });
    const runner = new JobRunner(runtime, adapters);
    const pending = runner.runOnce();
    await scanning;
    runtime.jobs.stop(job.id);
    await pending;

    const stopped = runtime.jobs.get(job.id)!;
    expect(signal?.aborted).toBe(true);
    expect(stopped.status).toBe('cancelled');
    expect(stopped.progress?.steps.at(-1)).toMatchObject({
      key: 'silence-analysis',
      status: 'cancelled',
    });
    expect(stopped.history[0]?.progress?.steps.at(-1)?.status).toBe('cancelled');
    expect(runtime.store.get('audioRegions', 'media')).toBeUndefined();
    expect(runtime.app.getMaterialDetail(m.material.id).revision?.id).toBe(m.revision?.id);
  });
  it('retains completed ASR chunks in run history and reuses them on retry', async () => {
    await setMediaDuration(121_000);
    const m = material(false, 121_000);
    configureTestModels(dir, {
      speech: { baseURL: 'https://fake.example/v1', model: 'chunk-fixture', apiKey: 'test-only' },
    });
    const { adapters } = acousticFixture();
    adapters.audioRegions = async () => audioRegionReport(121_000);
    adapters.speechPauses = async () => [];
    let calls = 0;
    adapters.speech = () => ({
      kind: 'speech',
      async transcribe() {
        calls++;
        if (calls === 2) throw new Error('fixture second chunk failure');
        return {
          text,
          words: [],
          segments: [],
          hasWordTimestamps: false,
          model: 'chunk-fixture',
          usage: null,
        };
      },
    });
    const job = runtime.jobs.enqueue('align', { materialId: m.material.id, transcribe: true });
    const runner = new JobRunner(runtime, adapters);

    await runner.runOnce();
    const failed = runtime.jobs.get(job.id)!;
    expect(failed.status).toBe('failed');
    expect(failed.history[0]?.progress?.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'transcription-0',
          completedUnits: 1,
          totalUnits: 2,
          status: 'completed',
        }),
        expect.objectContaining({ key: 'transcription-1', status: 'failed' }),
      ]),
    );

    runtime.jobs.retry(job.id);
    expect(runtime.jobs.get(job.id)?.progress).toBeUndefined();
    await runner.runOnce();
    const recovered = runtime.jobs.get(job.id)!;
    expect(['succeeded', 'needs_review']).toContain(recovered.status);
    expect(calls).toBe(3);
    expect(recovered.history).toHaveLength(2);
    expect(
      recovered.history[0]?.progress?.steps.find((step) => step.key === 'transcription-0'),
    ).toMatchObject({ completedUnits: 1, totalUnits: 2, status: 'completed' });
    expect(recovered.progress?.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'transcription-0',
          detail: expect.stringContaining('复用检查点'),
        }),
        expect.objectContaining({
          key: 'transcription-1',
          completedUnits: 2,
          totalUnits: 2,
          status: 'completed',
        }),
      ]),
    );
  });
  it('transcribes long audio at a pause with overlap, merges text, and preserves source history', async () => {
    const media = runtime.store.get('media', 'media', runtimeRecordDecoders.media)!;
    runtime.store.put('media', 'media', { ...media, durationMs: 220_000 });
    const m = material(false, 220_000);
    const originalRevision = runtime.store
      .readFullSnapshot()
      .materialRevisions.find((revision) => revision.id === m.revision!.id)!;
    configureTestModels(dir, {
      speech: {
        baseURL: 'https://fake.example/v1',
        model: 'long-asr-fixture',
        apiKey: 'test-only',
      },
    });

    const { adapters } = acousticFixture();
    adapters.audioRegions = async () => audioRegionReport(220_000);
    adapters.speechPauses = vi.fn(async () => [{ startMs: 106_000, endMs: 108_000 }]);
    const clipRanges: Array<[number, number]> = [];
    adapters.clipAudio = vi.fn(
      async (clipDir: string, _media: StoredMedia, startMs: number, endMs: number) => {
        const index = clipRanges.length;
        clipRanges.push([startMs, endMs]);
        const path = join(clipDir, 'tmp', `long-asr-chunk-${index}.mp3`);
        await writeFile(path, Buffer.from(`chunk-${index}`));
        return { path, offsetMs: startMs };
      },
    );

    const timedWords = (values: string[], startMs: number, stepMs: number) =>
      values.map((word, index) => ({
        word,
        startMs: startMs + index * stepMs,
        endMs: startMs + index * stepMs + 300,
        confidence: null,
      }));
    const first = {
      text: 'Opening audio. We heard the bright red robin sings every morning',
      words: [
        ...timedWords(['Opening', 'audio.'], 1000, 500),
        ...timedWords(['We', 'heard'], 4000, 500),
        ...timedWords(['the', 'bright', 'red', 'robin', 'sings', 'every', 'morning'], 100_000, 500),
      ],
    };
    const second = {
      text: 'the bright red robin sings every morning by the river today.',
      words: [
        ...timedWords(['the', 'bright', 'red', 'robin', 'sings', 'every', 'morning'], 500, 500),
        ...timedWords(['by', 'the', 'river', 'today.'], 6000, 500),
      ],
    };
    const speechCalls: string[] = [];
    adapters.speech = () => ({
      kind: 'speech',
      async transcribe(input) {
        const chunk = Buffer.from(input.audio).toString();
        speechCalls.push(chunk);
        const result = chunk === 'chunk-0' ? first : second;
        return {
          ...result,
          segments: [],
          hasWordTimestamps: true,
          model: 'long-asr-fixture',
          usage: null,
        };
      },
    });
    const parser = adapters.parser;
    const parserInputs: string[] = [];
    adapters.parser = {
      ...parser,
      async parse(input) {
        if (typeof input.content === 'string') parserInputs.push(input.content);
        return parser.parse(input);
      },
    };

    const legacyKey =
      'transcription-' +
      createHash('sha256')
        .update('https://fake.example/v1|long-asr-fixture')
        .digest('hex')
        .slice(0, 12) +
      '-0';
    const legacyCheckpoint = { text: 'stale range result' };
    const job = runtime.jobs.enqueue('align', { materialId: m.material.id, transcribe: true });
    runtime.jobs.checkpoint(job.id, legacyKey, legacyCheckpoint);

    await new JobRunner(runtime, adapters).runOnce();

    const done = runtime.jobs.get(job.id)!;
    expect(['succeeded', 'needs_review']).toContain(done.status);
    expect(adapters.speechPauses).toHaveBeenCalledOnce();
    expect(clipRanges).toEqual([
      [0, 112_000],
      [102_000, 220_000],
    ]);
    expect(speechCalls).toEqual(['chunk-0', 'chunk-1']);
    const rangeCheckpointKeys = Object.keys(done.checkpoints).filter((key) =>
      /^transcription-[a-f0-9]{64}$/u.test(key),
    );
    expect(rangeCheckpointKeys).toHaveLength(2);
    expect(new Set(rangeCheckpointKeys).size).toBe(2);
    expect(done.checkpoints[legacyKey]).toEqual(legacyCheckpoint);

    const expectedTranscript =
      'Opening audio. We heard the bright red robin sings every morning by the river today.';
    const updated = runtime.app.getMaterialDetail(m.material.id);
    expect(updated.revision?.id).not.toBe(originalRevision.id);
    expect(updated.revision?.parentRevisionId).toBe(originalRevision.id);
    expect(updated.revision?.transcriptText).toBe(expectedTranscript);
    expect(updated.revision?.correctedText).toBe(expectedTranscript);
    expect(updated.revision?.transcriptText).not.toContain('\n');
    expect(expectedTranscript.match(/bright red robin sings every morning/gu)).toHaveLength(1);
    expect(parserInputs).toContain(expectedTranscript);
    expect(updated.segments.some((segment) => segment.timeEndMs! > 100_000)).toBe(true);
    expect(
      runtime.store
        .readFullSnapshot()
        .materialRevisions.find((revision) => revision.id === originalRevision.id),
    ).toEqual(originalRevision);
  });

  it.each([false, true])(
    'saves ASR text without word timestamps (thin desktop: %s)',
    async (desktop) => {
      const m = material(false);
      configureTestModels(dir, {
        speech: {
          baseURL: 'https://fake.example/v1/audio/transcriptions',
          model: 'fixture-asr',
          apiKey: 'test-only',
        },
      });
      const { adapters, align } = acousticFixture();
      if (desktop) {
        runtime.desktop = true;
        vi.stubEnv('LISTENING_DESKTOP', '1');
        vi.stubEnv('LISTENING_CACHE_DIR', join(dir, 'Cache'));
        adapters.clipAudio = async (_data, _media, startMs) => {
          const path = join(dir, 'tmp', 'mock-cloud-audio.wav');
          await writeFile(path, wave());
          return { path, offsetMs: startMs };
        };
      }
      adapters.speech = () => ({
        kind: 'speech',
        async transcribe() {
          return {
            text,
            words: [],
            segments: [{ text, startMs: 0, endMs: 4000 }],
            hasWordTimestamps: false,
            model: 'fixture-asr',
            usage: null,
          };
        },
      });
      const job = runtime.jobs.enqueue('align', { materialId: m.material.id, transcribe: true });
      await new JobRunner(runtime, adapters).runOnce();
      const done = runtime.jobs.get(job.id)!;
      expect(done.status).toBe('needs_review');
      expect(done.stage).toContain('时间轴');
      expect(align).toHaveBeenCalledTimes(desktop ? 0 : 1);
      expect(done.output).toMatchObject({
        transcription: {
          wordTimestampCount: 0,
          segmentTimestampCount: 1,
          textCharacters: text.length,
        },
      });
      const detail = runtime.app.getMaterialDetail(m.material.id);
      expect(detail.revision?.transcriptText).toBe(text);
      expect(detail.segments[0]).toMatchObject(
        desktop
          ? { timeStartMs: null, timeEndMs: null, alignmentStatus: 'unmatched' }
          : { timeStartMs: 300, timeEndMs: 1400, alignmentStatus: 'needs_review' },
      );
    },
  );
  it('force-refreshes completed audio analysis with the task option snapshot', async () => {
    const m = material(true);
    runtime.store.put('audioRegions', 'media', {
      ...audioRegionReport(4000),
      version: 2,
      analysisComplete: true,
    });
    const adapters = defaultAdapters(dir);
    adapters.audioRegions = vi.fn(async () => audioRegionReport(4000));
    const job = runtime.jobs.enqueue('analyze_audio', {
      materialId: m.material.id,
      processingOptions: {
        splitOnCommas: true,
        maxSentenceWords: 12,
        audio: {
          enabled: true,
          minSilenceMs: 5000,
          noiseDb: -45,
          paddingMs: 250,
          defaultAction: 'keep',
        },
      },
    });

    await new JobRunner(runtime, adapters).runOnce();

    expect(runtime.jobs.get(job.id)?.status).toBe('succeeded');
    expect(adapters.audioRegions).toHaveBeenCalledOnce();
    expect(adapters.audioRegions).toHaveBeenCalledWith(
      expect.objectContaining({ mediaId: 'media' }),
      expect.objectContaining({ minimumSilenceMs: 5000, noiseDb: -45, paddingMs: 250 }),
    );
    expect(
      runtime.store.get('audioRegions', 'media', runtimeRecordDecoders.audioRegions)?.version,
    ).toBe(3);
  });
  it('still scans silence after a manual-only playback policy has been saved', async () => {
    const m = material(true);
    const { adapters } = acousticFixture();
    const prior = { ...audioRegionReport(4000), version: 2, analysisComplete: false };
    prior.regions = [
      {
        id: 'manual-opening',
        startMs: 0,
        endMs: 100,
        kind: 'narration',
        action: 'keep',
        origin: 'user',
        label: null,
      },
    ];
    runtime.store.put('audioRegions', 'media', prior);
    const detect = vi.fn(async () => ({ ...audioRegionReport(4000), analysisComplete: true }));
    adapters.audioRegions = detect;
    const job = runtime.jobs.enqueue('align', { materialId: m.material.id });
    await new JobRunner(runtime, adapters).runOnce();
    expect(runtime.jobs.get(job.id)?.status).not.toBe('failed');
    expect(detect).toHaveBeenCalledOnce();
    expect(runtime.store.get('audioRegions', 'media')).toMatchObject({
      version: 3,
      analysisComplete: true,
      regions: expect.arrayContaining([
        expect.objectContaining({ id: 'manual-opening', action: 'keep' }),
      ]),
    });
  });
  it('re-requests rejected model output on explicit retry and caches only a valid draft', async () => {
    const m = material(true);
    configureTestModels(dir, {
      text: { baseURL: 'https://fake.example/v1', model: 'fixture', apiKey: 'test-only' },
    });
    const adapters = defaultAdapters();
    let calls = 0;
    adapters.text = () => ({
      kind: 'text',
      async generateStructured() {
        calls++;
        return {
          data: {
            candidates: [
              {
                answer: calls === 1 ? 'FAKE' : 'Cats',
                occurrence: 1,
              },
            ],
          },
          model: 'fixture',
          usage: null,
          responseId: null,
          finishReason: 'stop',
        };
      },
    });
    runtime.app.publishRevision(m.revision!.id, m.revision!.version);
    const job = runtime.jobs.enqueue('generate', { materialId: m.material.id, useAI: true });
    const runner = new JobRunner(runtime, adapters);
    await runner.runOnce();
    expect(runtime.jobs.get(job.id)?.status).toBe('failed');
    expect(runtime.store.readFullSnapshot().exerciseVersions).toHaveLength(0);
    runtime.jobs.retry(job.id);
    await runner.runOnce();
    expect(calls).toBe(2);
    expect(runtime.jobs.get(job.id)?.status).toBe('succeeded');
    expect(runtime.store.readFullSnapshot().blanks[0].answer).toBe('Cats');
  });
  it('completes each successful library export stage when translation is not requested', async () => {
    const exportId = 'export-without-translation';
    const { job } = enqueueLibraryExport(exportId, shelfExportOptions('none', 'blank'));

    await new JobRunner(runtime).runOnce();

    const done = runtime.jobs.get(job.id)!;
    expect(done.status).toBe('succeeded');
    expect(done.progress?.steps.map((step) => step.key)).toEqual(['audio', 'document', 'package']);
    expect(done.progress?.steps.every((step) => step.status === 'completed')).toBe(true);
    expect(runtime.store.get('exports', exportId, runtimeRecordDecoders.exports)).toMatchObject({
      status: 'succeeded',
      sizeBytes: expect.any(Number),
    });
    expect((await stat(join(dir, 'exports', `${exportId}.zip`))).size).toBeGreaterThan(0);
  });
  it('completes the optional translation stage before the audio and document export stages', async () => {
    const exportId = 'export-with-translation';
    configureTestModels(dir, {
      text: { baseURL: 'https://fake.example/v1', model: 'fixture', apiKey: 'test-only' },
    });
    const { job, material: m } = enqueueLibraryExport(
      exportId,
      shelfExportOptions('answers', 'model'),
    );
    const adapters = defaultAdapters(dir);
    const generate = vi.fn(async () => ({
      data: { text: '猫在外面玩。' },
      model: 'fixture',
      usage: null,
      responseId: null,
      finishReason: 'stop',
    }));
    adapters.text = () => ({ kind: 'text', generateStructured: generate });

    await new JobRunner(runtime, adapters).runOnce();

    const done = runtime.jobs.get(job.id)!;
    expect(done.status).toBe('succeeded');
    expect(done.progress?.steps.map((step) => step.key)).toEqual([
      'translation',
      'audio',
      'document',
      'package',
    ]);
    expect(done.progress?.steps.every((step) => step.status === 'completed')).toBe(true);
    expect(generate).toHaveBeenCalledOnce();
    expect(
      runtime.store
        .readFullSnapshot()
        .translations?.find((translation) => translation.revisionId === m.revision!.id),
    ).toMatchObject({ text: '猫在外面玩。', source: 'model' });
    expect((await stat(join(dir, 'exports', `${exportId}.zip`))).size).toBeGreaterThan(0);
  });

  it('removes its scratch directory when a library export is cancelled', async () => {
    const exportId = 'cancelled-export';
    const { job: queued } = enqueueLibraryExport(exportId, shelfExportOptions('none', 'blank'));
    const job = runtime.jobs.claim()!;
    const scratch = join(dir, 'tmp', `export-${job.id}-${job.runId}`);

    await expect(
      libraryExport(
        runtime,
        job,
        () => {
          throw new Error('translation provider should not be used');
        },
        (key) => {
          if (key === 'audio') runtime.jobs.cancel(queued.id);
        },
      ),
    ).rejects.toThrow();

    await expect(access(scratch)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
