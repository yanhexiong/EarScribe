import type { ExerciseMode, JsonObject, NewBlankInput, Segment } from '@listening/contracts';
import { clozeStageIssues } from '@listening/contracts';
import {
  countClozeWords,
  EVIDENCE_SELECTOR_MODEL,
  generateEvidenceClozes,
  selectClozeCandidates,
  validateClozeCandidates,
  type ClozeGeneratorPort,
  type RuleClozeOptions,
} from '@listening/materials';
import { providerCheckpointFingerprint } from '../provider-checkpoint-key.js';
import { InvalidModelClozes, ModelClozeGenerator } from '../model-cloze-generator.js';
import { readEvidenceClozeInput } from './evidence-cloze-input.js';
import {
  automaticLevelGenerationSettings,
  type AutomaticClozeLevelSnapshot,
} from './automatic-cloze-level.js';
import type { PreparedGeneration } from './types.js';

interface GeneratedBlanks {
  blanks: NewBlankInput[];
  generators: Set<string>;
  hiddenWordCount: number;
}

export interface ClozeStageStatistics extends JsonObject {
  blankCount: number;
  singleWordBlankCount: number;
  phraseBlankCount: number;
  hiddenWordCount: number;
  sourceWordCount: number;
  actualHiddenWordRatio: number;
}

export interface ClozeStageOutput {
  materialId: string;
  revisionId: string;
  exerciseId: string;
  exerciseVersionId: string;
  stats: ClozeStageStatistics;
  needsReview: boolean;
}

export async function runClozeStage(
  generation: PreparedGeneration,
  automaticLevel?: AutomaticClozeLevelSnapshot,
): Promise<ClozeStageOutput> {
  const { runtime, job, revision, detail } = generation;
  generation.operations.progress('generate-cloze', '生成挖空草稿');
  runtime.jobs.update(job.id, { stage: '生成挖空草稿' }, job.runId);
  const revisionSegments = runtime.store
    .read({ aggregate: 'revision', id: revision.id })
    .segments.filter((segment) => segment.revisionId === revision.id)
    .sort((left, right) => left.ordinal - right.ordinal);
  const readinessIssues = clozeStageIssues(detail.material, revision, revisionSegments);
  if (readinessIssues.length)
    throw new Error([...new Set(readinessIssues.map((issue) => issue.message))].join(' '));
  const segments = revisionSegments.filter(
    (segment) => !segment.excludedFromExercises && !segment.metadata,
  );
  const options = readClozeOptions(generation);
  const generated = await generateBlanks(generation, segments, options, automaticLevel);
  const stats = blankStatistics(segments, generated);
  if (!generated.blanks.length)
    throw new Error('没有找到合适的挖空位置；请检查正文、切换模式或调整挖空比例后重新生成');
  const needsReview =
    !detail.material.mediaId ||
    segments.some(
      (segment) =>
        segment.timeStartMs === null ||
        segment.timeEndMs === null ||
        !['aligned', 'manual'].includes(segment.alignmentStatus),
    );
  return saveExerciseDraft(generation, segments, generated, stats, needsReview, automaticLevel);
}

function readClozeOptions(generation: PreparedGeneration): RuleClozeOptions {
  const { runtime, job, operations } = generation;
  const saved = job.checkpoints.clozeOptions as RuleClozeOptions | undefined;
  if (saved) return saved;
  // Weak-term selection needs source rows only; stale derived groups must not block generation.
  const errors = runtime.app.getErrors({ learnerId: 'local' }, { includeRelatedGroups: false });
  const weakTerms = [
    ...new Set(
      errors
        .filter(
          (error) =>
            !error.observation.invalidatedAt &&
            !error.learningItem.archivedAt &&
            !error.learningItem.paused,
        )
        .map((error) => error.learningItem.targetText),
    ),
  ];
  const options: RuleClozeOptions = {
    mode: (job.input.mode ?? 'comprehensive') as ExerciseMode,
    targetHiddenWordRatio: Number(job.input.ratio ?? 0.2),
    weakTerms,
  };
  operations.checkpoint('clozeOptions', options);
  return options;
}

async function generateBlanks(
  generation: PreparedGeneration,
  segments: Segment[],
  options: RuleClozeOptions,
  automaticLevel?: AutomaticClozeLevelSnapshot,
): Promise<GeneratedBlanks> {
  if (generation.job.input.selector === 'evidence')
    return generateEvidenceBlanks(generation, segments, options, automaticLevel);
  const result: GeneratedBlanks = { blanks: [], generators: new Set(), hiddenWordCount: 0 };
  for (const [index, segment] of segments.entries()) {
    generation.runtime.jobs.assertActive(generation.job.id, generation.job.runId);
    generation.runtime.jobs.update(
      generation.job.id,
      { stage: `自动挖空：${index + 1}/${segments.length} 段` },
      generation.job.runId,
    );
    const generated = await generateSegmentBlanks(generation, segment, options);
    result.blanks.push(...generated.blanks);
    result.generators.add(generated.generator);
    result.hiddenWordCount += generated.hiddenWordCount;
  }
  return result;
}

function generateEvidenceBlanks(
  generation: PreparedGeneration,
  segments: Segment[],
  options: RuleClozeOptions,
  automaticLevel?: AutomaticClozeLevelSnapshot,
): GeneratedBlanks {
  const { runtime, job, detail, revision } = generation;
  if (job.input.useAI === true)
    throw new Error('AI 挖空暂不支持按音频证据选择，请关闭 AI 或选择规则挖空。');
  const difficulty = readClozeDifficulty(job.input.difficulty);
  if (difficulty === 'auto' && !automaticLevel)
    throw new Error('自动难度等级未读取，请重试生成任务。');
  runtime.jobs.assertActive(job.id, job.runId);
  runtime.jobs.update(job.id, { stage: '按音频证据选择挖空' }, job.runId);
  const evidence = readEvidenceClozeInput({
    runtime,
    learnerId: detail.material.learnerId,
    revisionId: revision.id,
    segments,
    options,
  });
  const result = generateEvidenceClozes({
    text: evidence.text,
    options,
    difficulty,
    ...(automaticLevel ? { level: automaticLevel.level } : {}),
    alignedWords: evidence.alignedWords,
    alignmentValid: evidence.alignmentValid,
    history: evidence.history,
  });
  const validated = validateClozeCandidates(evidence.text, result.candidates);
  if (validated.rejected.length) throw new Error('挖空生成器返回了与原文不一致的位置');
  runtime.jobs.assertActive(job.id, job.runId);
  const blanks: NewBlankInput[] = [];
  for (const candidate of validated.accepted) {
    const range = evidence.segmentRanges.find(
      (item) => candidate.startOffset >= item.startOffset && candidate.endOffset <= item.endOffset,
    );
    if (!range) throw new Error('证据挖空位置不属于单个可练习句子');
    blanks.push({
      segmentId: range.segmentId,
      startOffset: candidate.startOffset - range.startOffset,
      endOffset: candidate.endOffset - range.startOffset,
      answer: candidate.answer,
      metadataSource: candidate.reason,
      ...(candidate.selection ? { selection: candidate.selection } : {}),
    });
  }
  return {
    blanks,
    generators: new Set([result.generator]),
    hiddenWordCount: validated.accepted.reduce(
      (sum, candidate) => sum + candidate.hiddenWordCount,
      0,
    ),
  };
}

function readClozeDifficulty(value: unknown): 'auto' | 'easy' | 'medium' | 'hard' {
  return value === 'easy' || value === 'medium' || value === 'hard' ? value : 'auto';
}

async function generateSegmentBlanks(
  generation: PreparedGeneration,
  segment: Segment,
  options: RuleClozeOptions,
): Promise<{ blanks: NewBlankInput[]; generator: string; hiddenWordCount: number }> {
  const { job, adapters, configs, operations } = generation;
  const textConfig = job.input.useAI === true ? configs.text : undefined;
  if (job.input.useAI === true && !textConfig) throw new Error('AI 挖空模型未配置');
  const checkpointKey = textConfig ? clozeCheckpointKey(textConfig, segment.id) : null;
  const generator: ClozeGeneratorPort = textConfig
    ? new ModelClozeGenerator({
        generateStructured: (request) => {
          if (!checkpointKey) throw new Error('AI 挖空模型未配置');
          return operations.external(checkpointKey, () =>
            adapters.text(textConfig).generateStructured(request),
          );
        },
      })
    : adapters.cloze;
  let result;
  try {
    result = await generator.generate({ text: segment.text, options });
  } catch (error) {
    if (error instanceof InvalidModelClozes && checkpointKey)
      operations.checkpoint(checkpointKey, null);
    throw error;
  }
  const validated = validateClozeCandidates(segment.text, result.candidates);
  if (validated.rejected.length) throw new Error('挖空生成器返回了与原文不一致的位置');
  const selected = selectClozeCandidates(segment.text, validated.accepted, options);
  return {
    generator: result.generator,
    hiddenWordCount: selected.reduce((sum, candidate) => sum + candidate.hiddenWordCount, 0),
    blanks: selected.map((candidate) => ({
      segmentId: segment.id,
      startOffset: candidate.startOffset,
      endOffset: candidate.endOffset,
      answer: candidate.answer,
      metadataSource: candidate.reason,
    })),
  };
}

function blankStatistics(segments: Segment[], generated: GeneratedBlanks): ClozeStageStatistics {
  const sourceWordCount = segments.reduce((sum, segment) => sum + countClozeWords(segment.text), 0);
  return {
    blankCount: generated.blanks.length,
    singleWordBlankCount: generated.blanks.filter(
      (blank) => countClozeWords(blank.answer ?? '') === 1,
    ).length,
    phraseBlankCount: generated.blanks.filter((blank) => countClozeWords(blank.answer ?? '') > 1)
      .length,
    hiddenWordCount: generated.hiddenWordCount,
    sourceWordCount,
    actualHiddenWordRatio: sourceWordCount ? generated.hiddenWordCount / sourceWordCount : 0,
  };
}

function saveExerciseDraft(
  generation: PreparedGeneration,
  segments: Segment[],
  generated: GeneratedBlanks,
  stats: ClozeStageStatistics,
  needsReview: boolean,
  automaticLevel?: AutomaticClozeLevelSnapshot,
): ClozeStageOutput {
  const { runtime, job, materialId, detail, revision, operations } = generation;
  const output = runtime.store.transaction(() => {
    const result = runtime.app.createExerciseDraft({
      materialId,
      materialRevisionId: revision.id,
      title: detail.material.title,
      mode: (job.input.mode ?? 'comprehensive') as ExerciseMode,
      segmentIds: segments
        .filter((segment) => generated.blanks.some((blank) => blank.segmentId === segment.id))
        .map((segment) => segment.id),
      blanks: generated.blanks,
      status: needsReview ? 'needs_review' : 'draft',
      generationSettings: {
        selectionPolicy:
          job.input.selector === 'evidence' ? EVIDENCE_SELECTOR_MODEL : 'word-first-v1',
        ratio: Number(job.input.ratio ?? 0.2),
        generator: [...generated.generators].join(', '),
        stats,
        useAI: Boolean(job.input.useAI),
        ...(job.input.selector === 'evidence'
          ? evidenceGenerationSettings(job.input.difficulty, automaticLevel)
          : {}),
      },
    });
    const output = {
      materialId,
      revisionId: revision.id,
      exerciseId: result.exercise.id,
      exerciseVersionId: result.exerciseVersion.id,
      stats,
      needsReview,
    };
    operations.checkpoint('generatedOutput', output);
    return output;
  });
  operations.progress('generate-cloze', '生成挖空草稿', { status: 'completed' });
  if (needsReview)
    runtime.jobs.update(
      job.id,
      { status: 'needs_review', stage: '请校对原文与句子播放时间', output },
      job.runId,
    );
  return output;
}

function evidenceGenerationSettings(
  value: unknown,
  automaticLevel?: AutomaticClozeLevelSnapshot,
): JsonObject {
  if (value !== 'auto' && value !== undefined)
    return { selector: 'evidence', difficulty: readClozeDifficulty(value) };
  if (!automaticLevel) throw new Error('自动难度等级未读取，请重试生成任务。');
  return automaticLevelGenerationSettings(automaticLevel);
}

function clozeCheckpointKey(
  provider: NonNullable<PreparedGeneration['configs']['text']>,
  segmentId: string,
): string {
  return 'cloze-v3-' + providerCheckpointFingerprint(provider) + '-' + segmentId;
}
