import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEmptyState, type AppState, type ReviewCard } from '@listening/contracts';
import { createFsrsScheduler } from '../../packages/domain/src/adapters/fsrs-scheduler.js';
import { contextKey } from '../../packages/domain/src/error-history.js';
import { stableJson } from '../../packages/domain/src/text-normalization.js';

const MATERIAL_COUNT = 200;
const SENTENCES_PER_MATERIAL = 150;
const ATTEMPT_COUNT = 10_000;
const HISTORY_COUNT = 3_000;
const REVIEW_COUNT = 1_000;
const BASE_TIME = '2026-10-30T00:00:00.000Z';
const WAV_SAMPLE_RATE = 8_000;
const WAV_DURATION_SECONDS = 600;
const WAV_FILENAME = 'round21-shared-synthetic.wav';
const TARGET_WORDS = [
  'analysis',
  'anchor',
  'answer',
  'archive',
  'artist',
  'audio',
  'balance',
  'barrier',
  'battery',
  'beacon',
  'benefit',
  'border',
  'branch',
  'browser',
  'budget',
  'cabinet',
  'calendar',
  'camera',
  'campus',
  'channel',
  'chapter',
  'circuit',
  'climate',
  'cluster',
  'compass',
  'context',
  'culture',
  'current',
  'custom',
  'dataset',
  'debate',
  'decade',
  'default',
  'design',
  'detail',
  'device',
  'dialogue',
  'domain',
  'editor',
  'effort',
  'engine',
  'example',
  'feature',
  'fiction',
  'filter',
  'function',
  'gallery',
  'gateway',
  'gesture',
  'grammar',
  'history',
  'horizon',
  'impact',
  'index',
  'insight',
  'instance',
  'journey',
  'language',
  'lesson',
  'library',
  'machine',
  'material',
  'memory',
  'message',
] as const;
const TARGET_WORD_OFFSET = 'The word '.length;

export interface Round21HistoryFixture {
  snapshot: {
    schemaVersion: 1;
    state: AppState;
    records: { collection: string; id: string; json: string }[];
  };
  media: { id: string; filename: string; sha256: string; size: number };
  mediaWav: { sampleRate: number; durationSeconds: number };
  operationIds: {
    materialId: string;
    exerciseVersionId: string;
    sessionId: string;
    submitSessionIds: string[];
    editRevisionIds: string[];
  };
  counts: {
    materials: number;
    segments: number;
    attempts: number;
    learningItems: number;
    errorObservations: number;
    errorAnalyses: number;
    reviewCards: number;
    reviewAttempts: number;
    reviewEvents: number;
    jobs: number;
  };
}

export function generateRound21HistoryFixture(): Round21HistoryFixture {
  const state = createEmptyState({
    id: 'local',
    timeZone: 'Asia/Shanghai',
    createdAt: BASE_TIME,
  });
  const library = state.library;
  if (!library) throw new Error('initial state is missing library collections');
  const scheduler = createFsrsScheduler();
  state.translations = [];
  const media = createSharedMediaRecord();
  const sentences = Array.from({ length: SENTENCES_PER_MATERIAL }, (_, index) =>
    sentenceText(index),
  );
  const attemptSessions = new Map<number, { id: string; attempts: number }>();

  for (let materialIndex = 0; materialIndex < MATERIAL_COUNT; materialIndex++) {
    const materialKey = padded(materialIndex);
    const materialId = `material_${materialKey}`;
    const revisionId = `revision_${materialKey}`;
    const exerciseId = `exercise_${materialKey}`;
    const exerciseVersionId = `version_${materialKey}`;
    const editable = materialIndex >= 191;
    const text = sentences.join('\n');
    state.materials.push({
      id: materialId,
      learnerId: 'local',
      title: `Synthetic material ${materialKey}`,
      source: 'manual',
      sourceItemId: null,
      sourceUrl: null,
      series: 'Round 21 synthetic history',
      chapter: null,
      narrator: null,
      language: 'en',
      difficulty: null,
      intendedUse: 'personal',
      mediaId: media.id,
      durationMs: WAV_DURATION_SECONDS * 1000,
      currentRevisionId: revisionId,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
      archivedAt: null,
    });
    state.materialRevisions.push({
      id: revisionId,
      materialId,
      revisionNumber: 1,
      parentRevisionId: null,
      version: 1,
      rawText: text,
      transcriptText: null,
      correctedText: text,
      transcriptKind: 'provided',
      status: editable ? 'draft' : 'ready',
      createdAt: BASE_TIME,
      publishedAt: editable ? null : BASE_TIME,
      archivedAt: null,
    });

    const segmentIds: string[] = [];
    const blankIds: string[] = [];
    let offset = 0;
    for (let sentenceIndex = 0; sentenceIndex < SENTENCES_PER_MATERIAL; sentenceIndex++) {
      const segmentId = `segment_${materialKey}_${padded(sentenceIndex)}`;
      const blankId = `blank_${materialKey}_${padded(sentenceIndex)}`;
      const sentence = sentences[sentenceIndex];
      if (!sentence) throw new Error(`missing synthetic sentence ${sentenceIndex}`);
      const targetWord = targetWordAt(sentenceIndex);
      const blankStartOffset = TARGET_WORD_OFFSET;
      const blankEndOffset = blankStartOffset + targetWord.length;
      segmentIds.push(segmentId);
      state.segments.push({
        id: segmentId,
        revisionId,
        ordinal: sentenceIndex,
        text: sentence,
        textStartOffset: offset,
        textEndOffset: offset + sentence.length,
        timeStartMs: sentenceIndex * 4_000,
        timeEndMs: (sentenceIndex + 1) * 4_000,
        alignmentStatus: 'manual',
        excludedFromExercises: false,
        createdAt: BASE_TIME,
      });
      state.translations.push({
        revisionId,
        segmentId,
        text: `第 ${sentenceIndex + 1} 句：计算机和语言学习示例。`,
        source: 'model',
        version: 1,
        updatedAt: BASE_TIME,
      });
      if (!editable) {
        const blank: AppState['blanks'][number] = {
          id: blankId,
          exerciseVersionId,
          segmentId,
          startOffset: blankStartOffset,
          endOffset: blankEndOffset,
          answer: targetWord,
          acceptedAnswers: [],
          targetLemma: targetWord,
          partOfSpeechHint: 'noun',
          metadataSource: 'user',
        };
        state.blanks.push(blank);
        blankIds.push(blank.id);
      }
      offset += sentence.length + 1;
    }

    if (!editable) {
      state.exercises.push({
        id: exerciseId,
        learnerId: 'local',
        materialId,
        createdAt: BASE_TIME,
        archivedAt: null,
      });
      state.exerciseVersions.push({
        id: exerciseVersionId,
        exerciseId,
        versionNumber: 1,
        version: 1,
        materialRevisionId: revisionId,
        title: `Synthetic exercise ${materialKey}`,
        mode: 'manual',
        status: 'ready',
        segmentIds,
        blankIds,
        generationSettings: {},
        createdAt: BASE_TIME,
        publishedAt: BASE_TIME,
      });
      library.entries.push({
        id: `entry_${materialKey}`,
        shelfId: 'shelf_history',
        parentId: null,
        position: materialIndex,
        title: `Synthetic material ${materialKey}`,
        kind: 'unit',
        materialRevisionId: revisionId,
        exerciseVersionId,
        createdAt: BASE_TIME,
      });
    }

    const attemptsForMaterial = Math.min(
      SENTENCES_PER_MATERIAL,
      Math.max(0, ATTEMPT_COUNT - materialIndex * SENTENCES_PER_MATERIAL),
    );
    if (attemptsForMaterial > 0) {
      const sessionId = `session_${materialKey}`;
      attemptSessions.set(materialIndex, { id: sessionId, attempts: attemptsForMaterial });
      state.sessions.push({
        id: sessionId,
        learnerId: 'local',
        exerciseVersionId,
        status: attemptsForMaterial === SENTENCES_PER_MATERIAL ? 'completed' : 'in_progress',
        currentSegmentId:
          attemptsForMaterial === SENTENCES_PER_MATERIAL
            ? null
            : `segment_${materialKey}_${padded(attemptsForMaterial)}`,
        startedAt: BASE_TIME,
        completedAt:
          attemptsForMaterial === SENTENCES_PER_MATERIAL
            ? atOffset((materialIndex * SENTENCES_PER_MATERIAL + attemptsForMaterial - 1) * 1000)
            : null,
        version: attemptsForMaterial + 1,
      });
      if (attemptsForMaterial < SENTENCES_PER_MATERIAL)
        state.sessionDrafts.push({
          id: `session_draft_${materialKey}`,
          sessionId,
          version: attemptsForMaterial + 1,
          answersByBlank: {},
          currentSegmentId: `segment_${materialKey}_${padded(attemptsForMaterial)}`,
          audioPositionMs: attemptsForMaterial * 4_000,
          updatedAt: BASE_TIME,
        });
    }
  }

  library.shelves.push({
    id: 'shelf_history',
    learnerId: 'local',
    title: 'Synthetic history shelf',
    kind: 'collection',
    description: 'Generated fixture for local performance measurements.',
    version: 1,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  });
  library.settings.local = {
    version: 1,
    dailyMinutes: 180,
    shelfIds: ['shelf_history'],
    includeReviews: true,
  };

  for (let attemptIndex = 0; attemptIndex < ATTEMPT_COUNT; attemptIndex++) {
    const materialIndex = Math.floor(attemptIndex / SENTENCES_PER_MATERIAL);
    const sentenceIndex = attemptIndex % SENTENCES_PER_MATERIAL;
    const materialKey = padded(materialIndex);
    const segmentId = `segment_${materialKey}_${padded(sentenceIndex)}`;
    const blankId = `blank_${materialKey}_${padded(sentenceIndex)}`;
    const session = attemptSessions.get(materialIndex);
    if (!session) throw new Error(`missing synthetic session ${materialKey}`);
    const wrong = attemptIndex < HISTORY_COUNT;
    const targetWord = targetWordAt(sentenceIndex);
    const answer = wrong ? targetWord.slice(0, -1) : targetWord;
    const attemptId = `attempt_${padded(attemptIndex)}`;
    const submittedAt = atOffset(attemptIndex * 1000);
    state.attempts.push({
      id: attemptId,
      learnerId: 'local',
      sessionId: session.id,
      exerciseVersionId: `version_${materialKey}`,
      segmentId,
      submissionId: `submit_${padded(attemptIndex)}`,
      answersByBlank: { [blankId]: answer },
      skippedBlankIds: [],
      outcomes: [
        {
          blankId,
          answer,
          state: 'answered',
          expectedAnswer: targetWord,
          isCorrect: !wrong,
        },
      ],
      submittedBlankCount: 1,
      correctBlankCount: wrong ? 0 : 1,
      wrongBlankCount: wrong ? 1 : 0,
      submittedAt,
    });
    state.idempotencyReceipts.push({
      id: `receipt_submit_${padded(attemptIndex)}`,
      operation: 'dictation.submit',
      submissionId: `submit_${padded(attemptIndex)}`,
      canonicalRequest: stableJson({
        sessionId: session.id,
        segmentId,
        answersByBlank: { [blankId]: answer },
        skippedBlankIds: [],
      }),
      resultType: 'attempt',
      resultId: attemptId,
      createdAt: submittedAt,
    });
  }

  for (let historyIndex = 0; historyIndex < HISTORY_COUNT; historyIndex++) {
    const materialIndex = Math.floor(historyIndex / SENTENCES_PER_MATERIAL);
    const sentenceIndex = historyIndex % SENTENCES_PER_MATERIAL;
    const materialKey = padded(materialIndex);
    const segmentId = `segment_${materialKey}_${padded(sentenceIndex)}`;
    const blankId = `blank_${materialKey}_${padded(sentenceIndex)}`;
    const attemptId = `attempt_${padded(historyIndex)}`;
    const learningItemId = `learning_item_${padded(historyIndex)}`;
    const observedAt = atOffset(historyIndex * 1000);
    const targetWord = targetWordAt(sentenceIndex);
    const blankStartOffset = TARGET_WORD_OFFSET;
    const blankEndOffset = blankStartOffset + targetWord.length;
    state.learningItems.push({
      id: learningItemId,
      learnerId: 'local',
      version: 1,
      contextKey: contextKey({
        materialId: `material_${materialKey}`,
        segmentId,
        blankStartOffset,
        blankEndOffset,
      }),
      exerciseVersionId: `version_${materialKey}`,
      segmentId,
      blankId,
      targetText: targetWord,
      lexicalKey: targetWord,
      favorite: historyIndex % 2 === 0,
      paused: false,
      createdAt: observedAt,
      updatedAt: observedAt,
      archivedAt: null,
    });
    state.errorObservations.push({
      id: `observation_${padded(historyIndex)}`,
      learnerId: 'local',
      learningItemId,
      source: 'dictation',
      attemptId,
      reviewAttemptId: null,
      blankId,
      canonicalAnswer: targetWord,
      rawAnswer: targetWord.slice(0, -1),
      responseState: 'answered',
      context: {
        materialId: `material_${materialKey}`,
        materialRevisionId: `revision_${materialKey}`,
        exerciseVersionId: `version_${materialKey}`,
        segmentId,
        segmentText: sentences[sentenceIndex] ?? sentenceText(sentenceIndex),
        timeStartMs: sentenceIndex * 4_000,
        timeEndMs: (sentenceIndex + 1) * 4_000,
        blankStartOffset,
        blankEndOffset,
      },
      observedAt,
      invalidatedAt: null,
      invalidationReason: null,
    });
    state.errorAnalyses.push({
      id: `analysis_${padded(historyIndex)}`,
      observationId: `observation_${padded(historyIndex)}`,
      version: 1,
      supersedesAnalysisId: null,
      lexicalKey: targetWord,
      formLabels: [
        {
          tag: 'spelling_difference_candidate',
          source: 'rule',
          status: 'suggested',
          confidence: 0.95,
          evidence: ['Synthetic misspelling differs by one transposition.'],
        },
      ],
      causeLabels: [
        {
          tag: 'uncertain',
          source: 'rule',
          status: 'suggested',
          confidence: null,
          evidence: [],
        },
      ],
      createdAt: observedAt,
    });
    const cardId = `review_card_${padded(historyIndex)}`;
    const scheduled = scheduler.create({ now: observedAt });
    const card: ReviewCard = {
      id: cardId,
      learnerId: 'local',
      learningItemId,
      status: scheduled.status,
      suspensionReason: null,
      suspendedFromStatus: null,
      version: 1,
      dueAt: scheduled.dueAt,
      schedulerData: scheduled.data,
      createdAt: observedAt,
      updatedAt: observedAt,
      archivedAt: null,
    };
    state.reviewCards.push(card);
  }

  for (let reviewIndex = 0; reviewIndex < REVIEW_COUNT; reviewIndex++) {
    const cardId = `review_card_${padded(reviewIndex)}`;
    const reviewAttemptId = `review_attempt_${padded(reviewIndex)}`;
    const submissionId = `review_answer_${padded(reviewIndex)}`;
    const observedAt = atOffset(4 * 60 * 60 * 1000 + reviewIndex * 1000);
    const reviewedAt = atOffset(4 * 60 * 60 * 1000 + reviewIndex * 1000 + 500);
    const targetWord = targetWordAt(reviewIndex % SENTENCES_PER_MATERIAL);
    state.reviewAttempts.push({
      id: reviewAttemptId,
      learnerId: 'local',
      cardId,
      cardVersion: 1,
      submissionId,
      answer: targetWord,
      skipped: false,
      isCorrect: true,
      suggestedRating: 'good',
      observedAt,
    });
    const priorCard = state.reviewCards[reviewIndex];
    if (!priorCard) throw new Error(`missing synthetic review card ${reviewIndex}`);
    const scheduled = scheduler.review({
      current: {
        status: scheduler.statusFromData(priorCard.schedulerData),
        dueAt: priorCard.dueAt,
        data: priorCard.schedulerData,
      },
      rating: 'good',
      reviewedAt,
    });
    const scheduledCard: ReviewCard = {
      ...priorCard,
      status: scheduled.status,
      version: 2,
      dueAt: scheduled.dueAt,
      schedulerData: scheduled.data,
      updatedAt: reviewedAt,
    };
    state.reviewEvents.push({
      id: `review_event_${padded(reviewIndex)}`,
      reviewAttemptId,
      cardId,
      priorCardVersion: 1,
      rating: 'good',
      scheduledCard,
      submissionId: `review_grade_${padded(reviewIndex)}`,
      reviewedAt,
    });
    Object.assign(priorCard, scheduledCard);
    state.idempotencyReceipts.push({
      id: `receipt_review_answer_${padded(reviewIndex)}`,
      operation: 'review.answer',
      submissionId,
      canonicalRequest: stableJson({
        cardId,
        expectedCardVersion: 1,
        answer: targetWord,
        skipped: false,
      }),
      resultType: 'reviewAttempt',
      resultId: reviewAttemptId,
      createdAt: observedAt,
    });
    state.idempotencyReceipts.push({
      id: `receipt_review_grade_${padded(reviewIndex)}`,
      operation: 'review.grade',
      submissionId: `review_grade_${padded(reviewIndex)}`,
      canonicalRequest: stableJson({ reviewAttemptId, expectedCardVersion: 1, rating: 'good' }),
      resultType: 'reviewEvent',
      resultId: `review_event_${padded(reviewIndex)}`,
      createdAt: reviewedAt,
    });
  }

  for (let sampleIndex = 0; sampleIndex < 9; sampleIndex++) {
    const materialIndex = 100 + sampleIndex;
    const materialKey = padded(materialIndex);
    const sessionId = `submit_session_${materialKey}`;
    state.sessions.push({
      id: sessionId,
      learnerId: 'local',
      exerciseVersionId: `version_${materialKey}`,
      status: 'in_progress',
      currentSegmentId: `segment_${materialKey}_000`,
      startedAt: BASE_TIME,
      completedAt: null,
      version: 1,
    });
    state.sessionDrafts.push({
      id: `submit_draft_${materialKey}`,
      sessionId,
      version: 1,
      answersByBlank: {},
      currentSegmentId: `segment_${materialKey}_000`,
      audioPositionMs: 0,
      updatedAt: BASE_TIME,
    });
  }

  const records = [{ collection: 'media', id: media.id, json: JSON.stringify(media.record) }];
  records.push(...createJobs());

  return {
    snapshot: { schemaVersion: 1, state, records },
    media: {
      id: media.id,
      filename: media.record.filename,
      sha256: media.record.sha256,
      size: media.record.size,
    },
    mediaWav: { sampleRate: WAV_SAMPLE_RATE, durationSeconds: WAV_DURATION_SECONDS },
    operationIds: {
      materialId: 'material_000',
      exerciseVersionId: 'version_000',
      sessionId: 'session_066',
      submitSessionIds: Array.from(
        { length: 9 },
        (_, index) => `submit_session_${padded(100 + index)}`,
      ),
      editRevisionIds: Array.from({ length: 9 }, (_, index) => `revision_${padded(191 + index)}`),
    },
    counts: {
      materials: state.materials.length,
      segments: state.segments.length,
      attempts: state.attempts.length,
      learningItems: state.learningItems.length,
      errorObservations: state.errorObservations.length,
      errorAnalyses: state.errorAnalyses.length,
      reviewCards: state.reviewCards.length,
      reviewAttempts: state.reviewAttempts.length,
      reviewEvents: state.reviewEvents.length,
      jobs: 21,
    },
  };
}

export function createSyntheticWav(
  sampleRate = WAV_SAMPLE_RATE,
  durationSeconds = WAV_DURATION_SECONDS,
): Buffer {
  const dataBytes = sampleRate * durationSeconds * 2;
  const header = waveHeader(sampleRate, dataBytes);
  return Buffer.concat([header, Buffer.alloc(dataBytes)]);
}

export function targetWordAt(sentenceIndex: number): string {
  const word = TARGET_WORDS[sentenceIndex % TARGET_WORDS.length];
  if (!word) throw new Error(`missing target vocabulary entry ${sentenceIndex}`);
  return word;
}

function createSharedMediaRecord() {
  const sampleCount = WAV_SAMPLE_RATE * WAV_DURATION_SECONDS;
  const dataBytes = sampleCount * 2;
  const header = waveHeader(WAV_SAMPLE_RATE, dataBytes);
  const hash = createHash('sha256').update(header);
  const silence = Buffer.alloc(1024 * 1024);
  for (let remaining = dataBytes; remaining > 0; remaining -= silence.length)
    hash.update(silence.subarray(0, Math.min(remaining, silence.length)));
  const sha256 = hash.digest('hex');
  return {
    id: 'media_shared_history',
    record: {
      id: 'media_shared_history',
      originalName: WAV_FILENAME,
      filename: WAV_FILENAME,
      mimeType: 'audio/wav',
      durationMs: WAV_DURATION_SECONDS * 1000,
      size: header.length + dataBytes,
      sha256,
      createdAt: BASE_TIME,
    },
  };
}

function waveHeader(sampleRate: number, dataBytes: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

function createJobs(): { collection: string; id: string; json: string }[] {
  return Array.from({ length: 21 }, (_, jobIndex) => {
    const id = `history_job_${padded(jobIndex)}`;
    const runIds = Array.from({ length: 5 }, (_, runIndex) => `${id}_run_${runIndex + 1}`);
    const history = runIds.map((runId, runIndex) => ({
      runId,
      attempt: runIndex + 1,
      input: {
        materialId: `material_${padded(jobIndex)}`,
        transcriptText: 'Synthetic historical task input. '.repeat(120),
      },
      status: runIndex === runIds.length - 1 ? 'succeeded' : 'failed',
      stage: 'Synthetic historical run',
      startedAt: atOffset(runIndex * 60_000),
      updatedAt: atOffset((runIndex + 1) * 60_000),
      ...(runIndex === runIds.length - 1 ? { finishedAt: atOffset((runIndex + 1) * 60_000) } : {}),
      ...(runIndex < runIds.length - 1 ? { error: `Synthetic retry ${runIndex + 1}` } : {}),
    }));
    const checkpoints = Object.fromEntries(
      Array.from({ length: 12 }, (_, checkpointIndex) => [
        `ocr-frame-${checkpointIndex}`,
        {
          frame: checkpointIndex,
          notes: 'Synthetic cached OCR evidence. '.repeat(400),
        },
      ]),
    );
    const job = {
      id,
      type: 'subtitle_ocr',
      status: 'succeeded',
      stage: 'Synthetic task complete',
      input: { materialId: 'material_000', engine: 'local_bilingual' },
      output: {
        materialId: 'material_000',
        revisionId: 'revision_000',
        segmentCount: SENTENCES_PER_MATERIAL,
        transcriptText: 'Synthetic task output. '.repeat(1600),
      },
      createdAt: BASE_TIME,
      updatedAt: atOffset(300_000),
      attempts: 5,
      runAttempt: 1,
      inputVersion: 1,
      checkpoints,
      history,
      events: [
        { type: 'created', at: BASE_TIME },
        { type: 'started', at: atOffset(1000), runId: runIds[0] },
        { type: 'succeeded', at: atOffset(300_000), runId: runIds[runIds.length - 1] },
      ],
    };
    return { collection: 'jobs', id, json: JSON.stringify(job) };
  });
}

function sentenceText(index: number): string {
  return `The word ${targetWordAt(index)} appears in the sample sentence during language practice.`;
}

function padded(value: number): string {
  return String(value).padStart(3, '0');
}

function atOffset(milliseconds: number): string {
  return new Date(Date.parse(BASE_TIME) + milliseconds).toISOString();
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const output = argument('--output');
  if (!output) throw new Error('Usage: round21-history-generator.ts --output <fixture.json>');
  const fixture = generateRound21HistoryFixture();
  const outputPath = resolve(output);
  mkdirSync(dirname(outputPath), { recursive: true, mode: 0o700 });
  writeFileSync(outputPath, JSON.stringify(fixture), { mode: 0o600 });
  console.log(
    JSON.stringify({
      outputPath,
      bytes: Buffer.byteLength(JSON.stringify(fixture)),
      counts: fixture.counts,
    }),
  );
}
