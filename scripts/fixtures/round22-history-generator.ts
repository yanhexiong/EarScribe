import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppState, Segment } from '@listening/contracts';
import { contextKey } from '../../packages/domain/src/error-history.js';
import { stableJson } from '../../packages/domain/src/text-normalization.js';
import {
  generateRound21HistoryFixture,
  type Round21HistoryFixture,
} from './round21-history-generator.js';

const BASE_TIME = '2026-10-30T00:00:00.000Z';
const DEFAULT_ATTEMPTS = 10_000;
const WORST_CASE_ERRORS = 3_000;
const WORST_CASE_CONTEXTS = 30_000;
const EXTRA_ATTEMPTS = 30_000;
const TARGET_TOTALS = [10_000, 40_000] as const;

export type Round22FixtureMode = 'ordinary' | 'worst';
export type Round22AttemptTotal = (typeof TARGET_TOTALS)[number];

export interface Round22FixtureOptions {
  mode?: Round22FixtureMode;
  totalAttempts?: Round22AttemptTotal;
}

export interface Round22HistoryFixture extends Round21HistoryFixture {
  profile: {
    mode: Round22FixtureMode;
    totalAttempts: Round22AttemptTotal;
    addedPastSuccessAttempts: number;
    uniqueObservedLexicalKeys: number;
    uniqueObservedForms: number;
    uniqueObservedContexts: number;
    uniqueSegmentContexts: number;
    observedFormLabels: string[];
    historyEvidenceSha256: string;
  };
}

export function generateRound22HistoryFixture(
  options: Round22FixtureOptions = {},
): Round22HistoryFixture {
  const mode = options.mode ?? 'ordinary';
  const totalAttempts = options.totalAttempts ?? DEFAULT_ATTEMPTS;
  if (!TARGET_TOTALS.includes(totalAttempts))
    throw new Error(`totalAttempts must be one of ${TARGET_TOTALS.join(', ')}`);

  const fixture = generateRound21HistoryFixture();
  if (mode === 'worst') makeWorstCaseContexts(fixture.snapshot.state);
  else if (mode !== 'ordinary') throw new Error(`Unknown fixture mode: ${String(mode)}`);

  if (totalAttempts === 40_000) addPastSuccessfulAttempts(fixture.snapshot.state, EXTRA_ATTEMPTS);

  fixture.counts.attempts = fixture.snapshot.state.attempts.length;
  const state = fixture.snapshot.state;
  const observations = state.errorObservations.filter(
    (observation) => observation.source === 'dictation',
  );
  const observedLearningItems = new Map(state.learningItems.map((item) => [item.id, item]));
  const analysesByObservationId = new Map(
    state.errorAnalyses.map((analysis) => [analysis.observationId, analysis]),
  );
  const observedLexicalKeys = new Set(
    observations.map((observation) => {
      const item = observedLearningItems.get(observation.learningItemId);
      const analysis = analysesByObservationId.get(observation.id);
      return analysis?.lexicalKey ?? item?.lexicalKey ?? observation.canonicalAnswer;
    }),
  );
  const observedForms = new Set(observations.map((observation) => observation.rawAnswer));
  const observedContexts = new Set(
    observations.map((observation) => observation.context.segmentText),
  );
  const segmentContexts = new Set(state.segments.map((segment) => segment.text));
  const observedFormLabels = new Set(
    observations.flatMap((observation) =>
      (analysesByObservationId.get(observation.id)?.formLabels ?? []).map((label) => label.tag),
    ),
  );
  if (
    mode === 'worst' &&
    (observedLexicalKeys.size !== WORST_CASE_ERRORS ||
      observedForms.size !== 1 ||
      observedContexts.size !== WORST_CASE_ERRORS ||
      segmentContexts.size !== WORST_CASE_CONTEXTS ||
      !observedFormLabels.has('noun_plural_omission'))
  )
    throw new Error('Worst-case fixture did not preserve its intended groups and contexts');

  return {
    ...fixture,
    profile: {
      mode,
      totalAttempts,
      addedPastSuccessAttempts: totalAttempts - DEFAULT_ATTEMPTS,
      uniqueObservedLexicalKeys: observedLexicalKeys.size,
      uniqueObservedForms: observedForms.size,
      uniqueObservedContexts: observedContexts.size,
      uniqueSegmentContexts: segmentContexts.size,
      observedFormLabels: [...observedFormLabels].sort(),
      historyEvidenceSha256: historyEvidenceSha256(state),
    },
  };
}

export function historyEvidenceSha256(state: AppState): string {
  const relevantHistory = {
    learningItems: state.learningItems,
    errorObservations: state.errorObservations,
    errorAnalyses: state.errorAnalyses,
    reviewCards: state.reviewCards,
    reviewAttempts: state.reviewAttempts,
    reviewEvents: state.reviewEvents,
  };
  return createHash('sha256').update(stableJson(relevantHistory)).digest('hex');
}

function makeWorstCaseContexts(state: AppState): void {
  const revisionById = new Map(state.materialRevisions.map((revision) => [revision.id, revision]));
  const segmentById = new Map(state.segments.map((segment) => [segment.id, segment]));
  const blankById = new Map(state.blanks.map((blank) => [blank.id, blank]));
  const blankBySegmentId = new Map(state.blanks.map((blank) => [blank.segmentId, blank]));
  const learningItemsByBlankId = new Map(state.learningItems.map((item) => [item.blankId, item]));
  const receiptsBySubmissionId = new Map(
    state.idempotencyReceipts.map((receipt) => [receipt.submissionId, receipt]),
  );
  const sentenceBySegmentId = new Map<string, string>();

  for (const segment of state.segments) {
    const coordinates = /^segment_(\d{3})_(\d{3})$/u.exec(segment.id);
    if (!coordinates?.[1] || !coordinates[2])
      throw new Error(`Unexpected synthetic segment id ${segment.id}`);
    const materialIndex = Number(coordinates[1]);
    const sentenceIndex = Number(coordinates[2]);
    const group = (materialIndex * 150 + sentenceIndex) % WORST_CASE_ERRORS;
    const sentence = `At station ${pad(materialIndex, 3)}, bay ${pad(sentenceIndex, 3)}, the dogs arrived before noon.`;
    const startOffset = sentence.indexOf('dogs');
    sentenceBySegmentId.set(segment.id, sentence);
    segment.text = sentence;

    const blank = blankBySegmentId.get(segment.id);
    if (!blank) continue;
    blank.answer = 'dogs';
    blank.acceptedAnswers = [];
    blank.targetLemma = `canine_${String(group).padStart(4, '0')}`;
    blank.partOfSpeechHint = 'noun';
    blank.startOffset = startOffset;
    blank.endOffset = startOffset + 'dogs'.length;
  }

  rebuildRevisionBodies(state, sentenceBySegmentId);

  const observationsByAttemptId = new Map<string, (typeof state.errorObservations)[number]>();
  for (const observation of state.errorObservations)
    if (observation.attemptId) observationsByAttemptId.set(observation.attemptId, observation);
  const analysesByObservationId = new Map(
    state.errorAnalyses.map((analysis) => [analysis.observationId, analysis]),
  );

  for (const attempt of state.attempts) {
    const segment = segmentById.get(attempt.segmentId);
    const blank = attempt.outcomes[0] && blankById.get(attempt.outcomes[0].blankId);
    if (!segment || !blank) throw new Error(`R21 fixture is missing attempt target ${attempt.id}`);
    const wrong = Number(attempt.id.slice('attempt_'.length)) < WORST_CASE_ERRORS;
    const answer = wrong ? 'dog' : 'dogs';
    attempt.answersByBlank = { [blank.id]: answer };
    attempt.outcomes = [
      {
        blankId: blank.id,
        answer,
        state: 'answered',
        expectedAnswer: 'dogs',
        isCorrect: !wrong,
      },
    ];
    attempt.submittedBlankCount = 1;
    attempt.correctBlankCount = wrong ? 0 : 1;
    attempt.wrongBlankCount = wrong ? 1 : 0;

    const receipt = receiptsBySubmissionId.get(attempt.submissionId);
    if (!receipt) throw new Error(`R21 fixture is missing submit receipt for ${attempt.id}`);
    receipt.canonicalRequest = stableJson({
      sessionId: attempt.sessionId,
      segmentId: segment.id,
      answersByBlank: { [blank.id]: answer },
      skippedBlankIds: [],
    });

    const observation = observationsByAttemptId.get(attempt.id);
    if (!observation) continue;
    const sentence = sentenceBySegmentId.get(segment.id);
    const revision = revisionById.get(segment.revisionId);
    const learningItem = learningItemsByBlankId.get(blank.id);
    const analysis = analysesByObservationId.get(observation.id);
    if (!sentence || !revision || !learningItem || !analysis)
      throw new Error(`R21 fixture is missing error evidence for ${attempt.id}`);
    const lexicalKey = blank.targetLemma ?? blank.answer;
    observation.canonicalAnswer = blank.answer;
    observation.rawAnswer = answer;
    observation.context = {
      ...observation.context,
      materialId: revision.materialId,
      materialRevisionId: revision.id,
      exerciseVersionId: attempt.exerciseVersionId,
      segmentId: segment.id,
      segmentText: sentence,
      timeStartMs: segment.timeStartMs,
      timeEndMs: segment.timeEndMs,
      blankStartOffset: blank.startOffset,
      blankEndOffset: blank.endOffset,
    };
    learningItem.targetText = blank.answer;
    learningItem.lexicalKey = lexicalKey;
    learningItem.contextKey = contextKey({
      materialId: revision.materialId,
      segmentId: segment.id,
      blankStartOffset: blank.startOffset,
      blankEndOffset: blank.endOffset,
    });
    analysis.lexicalKey = lexicalKey;
    analysis.formLabels = [
      {
        tag: 'noun_plural_omission',
        source: 'rule',
        status: 'suggested',
        confidence: 0.75,
        evidence: ['Synthetic noun plural omission opportunity.'],
      },
    ];
  }

  updateWorstCaseReviewEvidence(state, learningItemsByBlankId, receiptsBySubmissionId);
}

function rebuildRevisionBodies(
  state: AppState,
  changedSegments: ReadonlyMap<string, string>,
): void {
  const segmentsByRevision = new Map<string, Segment[]>();
  for (const segment of state.segments) {
    const revisionSegments = segmentsByRevision.get(segment.revisionId) ?? [];
    revisionSegments.push(segment);
    segmentsByRevision.set(segment.revisionId, revisionSegments);
  }

  const revisionsById = new Map(state.materialRevisions.map((revision) => [revision.id, revision]));
  for (const [revisionId, segments] of segmentsByRevision) {
    if (!segments.some((segment) => changedSegments.has(segment.id))) continue;
    const orderedSegments = segments.sort((left, right) => left.ordinal - right.ordinal);
    let offset = 0;
    for (const segment of orderedSegments) {
      segment.text = changedSegments.get(segment.id) ?? segment.text;
      segment.textStartOffset = offset;
      segment.textEndOffset = offset + segment.text.length;
      offset = segment.textEndOffset + 1;
    }
    const text = orderedSegments.map((segment) => segment.text).join('\n');
    const revision = revisionsById.get(revisionId);
    if (!revision) throw new Error(`R21 fixture is missing revision ${revisionId}`);
    revision.rawText = text;
    revision.correctedText = text;
  }
}

function updateWorstCaseReviewEvidence(
  state: AppState,
  learningItemsByBlankId: ReadonlyMap<string, AppState['learningItems'][number]>,
  receiptsBySubmissionId: ReadonlyMap<string, AppState['idempotencyReceipts'][number]>,
): void {
  const cardsById = new Map(state.reviewCards.map((card) => [card.id, card]));
  const itemsById = new Map(state.learningItems.map((item) => [item.id, item]));
  for (const reviewAttempt of state.reviewAttempts) {
    const card = cardsById.get(reviewAttempt.cardId);
    const learningItem = card && itemsById.get(card.learningItemId);
    const item = learningItem && learningItemsByBlankId.get(learningItem.blankId);
    if (!card || !learningItem || !item)
      throw new Error(`R21 fixture is missing review evidence ${reviewAttempt.id}`);
    reviewAttempt.answer = item.targetText;
    const receipt = receiptsBySubmissionId.get(reviewAttempt.submissionId);
    if (!receipt) throw new Error(`R21 fixture is missing review receipt ${reviewAttempt.id}`);
    receipt.canonicalRequest = stableJson({
      cardId: reviewAttempt.cardId,
      expectedCardVersion: reviewAttempt.cardVersion,
      answer: item.targetText,
      skipped: reviewAttempt.skipped,
    });
  }
}

function addPastSuccessfulAttempts(state: AppState, count: number): void {
  const versions = [...state.exerciseVersions].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
  const blanksByVersionAndSegment = new Map<string, string>();
  const blanksById = new Map(state.blanks.map((blank) => [blank.id, blank]));
  for (const blank of state.blanks)
    blanksByVersionAndSegment.set(`${blank.exerciseVersionId}:${blank.segmentId}`, blank.id);
  const segmentsById = new Map(state.segments.map((segment) => [segment.id, segment]));
  let added = 0;
  let pass = 0;

  while (added < count) {
    for (const version of versions) {
      if (added >= count) break;
      const remaining = count - added;
      const segmentIds = version.segmentIds.slice(0, remaining);
      if (!segmentIds.length) break;
      const sessionId = `prefill_session_${pass}_${version.id}`;
      const firstAt = pastAttemptTime(added);
      const sessionAttempts: AppState['attempts'][number][] = [];

      for (const segmentId of segmentIds) {
        const blankId = blanksByVersionAndSegment.get(`${version.id}:${segmentId}`);
        const segment = segmentsById.get(segmentId);
        const blank = blankId ? blanksById.get(blankId) : undefined;
        if (!blankId || !segment || !blank)
          throw new Error(`Exercise version ${version.id} has an incomplete segment/blank pair`);

        const index = added;
        const submittedAt = pastAttemptTime(index);
        const submissionId = `submit_prefill_${pad(index, 5)}`;
        const attemptId = `attempt_prefill_${pad(index, 5)}`;
        const attempt = {
          id: attemptId,
          learnerId: 'local',
          sessionId,
          exerciseVersionId: version.id,
          segmentId,
          submissionId,
          answersByBlank: { [blankId]: blank.answer },
          skippedBlankIds: [],
          outcomes: [
            {
              blankId,
              answer: blank.answer,
              state: 'answered' as const,
              expectedAnswer: blank.answer,
              isCorrect: true,
            },
          ],
          submittedBlankCount: 1,
          correctBlankCount: 1,
          wrongBlankCount: 0,
          submittedAt,
        };
        state.idempotencyReceipts.push({
          id: `receipt_prefill_${pad(index, 5)}`,
          operation: 'dictation.submit',
          submissionId,
          canonicalRequest: stableJson({
            sessionId,
            segmentId,
            answersByBlank: { [blankId]: blank.answer },
            skippedBlankIds: [],
          }),
          resultType: 'attempt',
          resultId: attemptId,
          createdAt: submittedAt,
        });
        sessionAttempts.push(attempt);
        added++;
      }

      const completedAt = sessionAttempts.at(-1)?.submittedAt;
      if (!completedAt) throw new Error(`No attempts were generated for ${version.id}`);
      state.sessions.push({
        id: sessionId,
        learnerId: 'local',
        exerciseVersionId: version.id,
        status: 'completed',
        currentSegmentId: null,
        startedAt: firstAt,
        completedAt,
        version: sessionAttempts.length + 1,
      });
      state.attempts.push(...sessionAttempts);
    }
    pass++;
  }
}

function uniqueLemma(index: number): string {
  let value = index;
  let suffix = '';
  do {
    suffix = String.fromCharCode(97 + (value % 26)) + suffix;
    value = Math.floor(value / 26);
  } while (value > 0);
  return `lemma${suffix.padStart(3, 'a')}`;
}

function contextSentence(index: number, lemma: string): string {
  return `In distinct context ${pad(index, 4)}, the report examines ${lemma} during measurement.`;
}

function pastAttemptTime(index: number): string {
  return new Date(Date.parse(BASE_TIME) - 86_400_000 + index * 10).toISOString();
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function optionMode(): Round22FixtureMode {
  const value = argument('--mode') ?? 'ordinary';
  if (value === 'ordinary' || value === 'worst') return value;
  throw new Error('--mode must be ordinary or worst');
}

function optionAttempts(): Round22AttemptTotal {
  const value = Number(argument('--attempts') ?? DEFAULT_ATTEMPTS);
  if (value === 10_000 || value === 40_000) return value;
  throw new Error('--attempts must be 10000 or 40000');
}

function writeFixture(
  output: string,
  mode: Round22FixtureMode,
  totalAttempts: Round22AttemptTotal,
) {
  const fixture = generateRound22HistoryFixture({ mode, totalAttempts });
  const outputPath = resolve(output);
  const json = JSON.stringify(fixture);
  mkdirSync(dirname(outputPath), { recursive: true, mode: 0o700 });
  writeFileSync(outputPath, json, { mode: 0o600 });
  console.log(
    JSON.stringify({
      outputPath,
      bytes: Buffer.byteLength(json),
      counts: fixture.counts,
      profile: fixture.profile,
    }),
  );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const output = argument('--output');
  if (!output)
    throw new Error(
      'Usage: round22-history-generator.ts --output <fixture.json> [--mode ordinary|worst] [--attempts 10000|40000]',
    );
  writeFixture(output, optionMode(), optionAttempts());
}
