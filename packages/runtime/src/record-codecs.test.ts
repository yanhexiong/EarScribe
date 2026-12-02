import { expect, it } from 'vitest';
import { createEmptyState } from '@listening/contracts';
import { SqliteStore } from '@listening/storage';
import { decodeStoredAudioRegionReport } from './audio-region-store.js';
import { decodeMaterialProcessingOptions, decodeTextProcessing } from './record-codecs/config.js';
import { decodeParsedDocument } from './record-codecs/documents.js';
import { decodeStoredMedia } from './record-codecs/media.js';
import { decodeStoredSourceCandidate, runtimeRecordDecoders } from './record-codecs/index.js';

const context = { collection: 'candidates', id: 'elllo:one', path: 'record' };

it('registers a decoder for every known runtime record collection', () => {
  expect(Object.keys(runtimeRecordDecoders).sort()).toEqual(
    [
      'alignments',
      'audioRegions',
      'backups',
      'candidates',
      'documents',
      'events',
      'exports',
      'importAssets',
      'jobs',
      'localImports',
      'localInference',
      'maintenance',
      'materialProcessingOptions',
      'media',
      'originalDocuments',
      'preferences',
      'processingReports',
      'restores',
      'sourceEvidence',
      'summaries',
      'textProcessing',
      'videoSources',
    ].sort(),
  );
});

it('decodes persisted source candidate records and rejects non-scalar metadata', () => {
  const candidate = {
    id: 'one',
    sourceId: 'elllo',
    sourceItemId: 'one',
    title: 'An episode',
    url: 'https://example.test/one',
    description: null,
    difficulty: 'intermediate',
    durationMs: 1250,
    transcriptAvailable: true,
    metadata: { series: 'Travel', score: 4, featured: false, note: null },
  };

  expect(decodeStoredSourceCandidate(candidate, context)).toEqual(candidate);
  const metadata: unknown = JSON.parse('{"__proto__":"ordinary metadata","score":4}');
  const decoded = decodeStoredSourceCandidate({ ...candidate, metadata }, context);
  expect(Object.getPrototypeOf(decoded.metadata)).toBe(Object.prototype);
  expect(Object.hasOwn(decoded.metadata, '__proto__')).toBe(true);
  expect(decoded.metadata['__proto__']).toBe('ordinary metadata');
  expect(() =>
    decodeStoredSourceCandidate({ ...candidate, metadata: { chapters: ['first'] } }, context),
  ).toThrow('metadata.chapters 类型无效');
});

it('decodes optional task progress units while accepting old rows without them', () => {
  const now = '2026-10-30T00:00:00.000Z';
  const step = {
    key: 'download',
    label: '下载模型',
    status: 'running',
    startedAt: now,
    updatedAt: now,
    completedUnits: 20,
    totalUnits: 100,
    unit: 'bytes',
  };
  const task = {
    id: 'job-one',
    type: 'local_model_download',
    status: 'running',
    stage: '下载模型',
    input: {},
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    runAttempt: 1,
    inputVersion: 1,
    checkpoints: {},
    history: [],
    events: [],
    progress: {
      runId: 'run-one',
      startedAt: now,
      updatedAt: now,
      currentStepKey: 'download',
      steps: [step],
    },
  };
  const decode = runtimeRecordDecoders.jobs;
  expect(decode(task, { collection: 'jobs', id: 'job-one', path: 'record' })).toMatchObject({
    progress: { steps: [{ unit: 'bytes' }] },
  });
  const { unit: _unit, ...legacyStep } = step;
  expect(
    decode(
      { ...task, progress: { ...task.progress, steps: [legacyStep] } },
      { collection: 'jobs', id: 'job-one', path: 'record' },
    ),
  ).toMatchObject({ progress: { steps: [{ key: 'download' }] } });
});

it('preserves document and media extensions through typed read-modify-write', () => {
  const store = new SqliteStore(
    ':memory:',
    () => createEmptyState({ id: 'local', timeZone: 'UTC', createdAt: '2026-10-30T00:00:00.000Z' }),
    { recordDecoders: runtimeRecordDecoders },
  );
  const media = {
    id: 'media-one',
    originalName: 'source.wav',
    filename: 'media-one.wav',
    mimeType: 'audio/wav',
    durationMs: 1234,
    size: 42,
    sha256: 'a'.repeat(64),
    createdAt: '2026-10-30T00:00:00.000Z',
    vendorMetadata: { channel: 2 },
  };
  const document = {
    schemaVersion: 1,
    id: 'document-one',
    format: 'text',
    filename: null,
    mimeType: 'text/plain',
    sourceUrl: null,
    title: null,
    originalText: 'Hello.',
    text: 'Hello.',
    chapters: [],
    paragraphs: [],
    segments: [],
    warnings: [],
    ocrMetadata: { taskId: 'ocr-one', pages: [1] },
  };

  try {
    store.put('media', media.id, media);
    store.put('documents', document.id, document);
    const readMedia = store.get('media', media.id, decodeStoredMedia);
    const readDocument = store.get('documents', document.id, decodeParsedDocument);
    if (!readMedia || !readDocument) throw new Error('stored fixtures missing');
    expect(readMedia).toMatchObject({ vendorMetadata: { channel: 2 } });
    expect(readDocument).toMatchObject({ ocrMetadata: { taskId: 'ocr-one', pages: [1] } });
    store.put('media', media.id, { ...readMedia, durationMs: 2345 });
    store.put('documents', document.id, { ...readDocument, text: 'Updated.' });

    expect(store.get('media', media.id)).toEqual({ ...media, durationMs: 2345 });
    expect(store.get('documents', document.id)).toEqual({ ...document, text: 'Updated.' });
  } finally {
    store.close();
  }
});

it('decodes export records written before daily splits and paragraph layout existed', () => {
  const segment = {
    id: 'segment-1',
    revisionId: 'revision-1',
    ordinal: 0,
    text: 'A sentence.',
    textStartOffset: 0,
    textEndOffset: 11,
    timeStartMs: 0,
    timeEndMs: 1000,
    alignmentStatus: 'manual',
    excludedFromExercises: false,
    createdAt: '2026-10-30T00:00:00.000Z',
  };
  const saved = runtimeRecordDecoders.exports(
    {
      id: 'export-1',
      shelfId: 'shelf-1',
      jobId: 'job-1',
      status: 'queued',
      title: 'Old export',
      createdAt: '2026-10-30T00:00:00.000Z',
      completedAt: null,
      fileName: null,
      sizeBytes: null,
      partCount: 1,
      error: null,
      options: {
        entryIds: ['unit-1'],
        mode: 'sentence',
        missingExercise: 'skip',
        split: { kind: 'unit', maxMinutes: null },
        audio: {
          pauseSeconds: 0,
          repeat: 1,
          speed: 1,
          includeOriginal: false,
          sentenceClips: false,
        },
        document: {
          format: 'docx',
          title: 'Old export',
          answers: 'appendix',
          includeTranscript: true,
        },
        translation: { include: 'none', missing: 'blank', layout: 'interleaved' },
      },
      parts: [
        {
          index: 1,
          title: 'Unit 1',
          sectionPath: ['Chapter 1'],
          entryIds: ['unit-1'],
          mode: 'sentence',
          sentenceCount: 1,
          translatedCount: 0,
          blankCount: 0,
          sourceDurationMs: 1000,
          audioDurationMs: 1000,
          audioFileName: '01-unit.mp3',
          sentences: [
            {
              segment,
              mediaId: 'media-1',
              entryId: 'unit-1',
              unitTitle: 'Unit 1',
              translation: null,
              blanks: [],
              mode: 'sentence',
            },
          ],
        },
      ],
      warnings: [],
    },
    { collection: 'exports', id: 'export-1', path: 'record' },
  );

  expect(saved.options.document.layout).toBe('sentences');
  expect(saved.parts[0]!.sectionPaths).toBeUndefined();
  expect(saved.parts[0]!.sentences[0]!.sectionPath).toBeUndefined();
});

it('preserves extensions on stored configuration and audio-region DTOs', () => {
  const audio = {
    enabled: true,
    minSilenceMs: 5000,
    noiseDb: -45,
    paddingMs: 250,
    defaultAction: 'keep',
    detectorName: 'local-v2',
  };
  const materialOptions = {
    splitOnCommas: false,
    maxSentenceWords: 11,
    audio,
    parentRevision: 'revision-parent',
  };
  const textProcessing = {
    schemaVersion: 1,
    version: 2,
    splitOnCommas: true,
    maxSentenceWords: 20,
    rules: [
      {
        id: 'prefix-rule',
        name: 'Opening note',
        enabled: true,
        scope: 'document_start',
        match: { type: 'prefix', text: 'Intro:', matcherVersion: 2 },
        metadataKey: 'speaker',
        owner: 'user',
      },
    ],
    parserEpoch: '2026-10',
  };
  const audioRegions = {
    mediaId: 'media-one',
    durationMs: 8000,
    version: 1,
    detectedAt: '2026-10-30T00:00:00.000Z',
    settings: {
      algorithm: 'ffmpeg-silencedetect',
      noiseDb: -45,
      minimumSilenceMs: 5000,
      paddingMs: 250,
      detectorName: 'local-v2',
    },
    regions: [
      {
        id: 'silence-one',
        startMs: 1000,
        endMs: 3000,
        kind: 'silence',
        action: 'skip',
        origin: 'detected',
        label: null,
        confidence: 0.91,
      },
    ],
    detectorVersion: 2,
  };

  expect(decodeMaterialProcessingOptions(materialOptions, context)).toMatchObject({
    parentRevision: 'revision-parent',
    audio: { detectorName: 'local-v2' },
  });
  expect(decodeTextProcessing(textProcessing, context)).toMatchObject({
    parserEpoch: '2026-10',
    rules: [{ owner: 'user', match: { matcherVersion: 2 } }],
  });
  expect(decodeStoredAudioRegionReport(audioRegions)).toMatchObject({
    detectorVersion: 2,
    settings: { detectorName: 'local-v2' },
    regions: [{ confidence: 0.91 }],
  });
});
