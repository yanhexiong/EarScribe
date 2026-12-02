import { z } from 'zod';
import {
  materialProcessingOptionsSchema,
  transcriptionSettingsSchema,
  translationImportOptionsSchema,
} from '@listening/runtime';
export const object = z.record(z.string(), z.unknown());
export const key = z.string().min(1).max(300);
export const version = z.number().int().positive();
export const answers = z.record(key, z.string().max(10000));
export const segment = z
  .object({
    text: z.string().min(1),
    translation: z
      .string({ error: '译文必须是文字。' })
      .max(20000, '译文不能超过 20000 字符。')
      .optional(),
    translationSource: z.enum(['subtitle', 'model', 'user']).optional(),
    textStartOffset: z.number().int().nonnegative(),
    textEndOffset: z.number().int().nonnegative(),
    timeStartMs: z.number().nonnegative().nullable().optional(),
    playbackStartMs: z.number().int().nonnegative().nullable().optional(),
    playbackEndMs: z.number().int().nonnegative().nullable().optional(),
    timeEndMs: z.number().nonnegative().nullable().optional(),
    timingCleared: z.boolean().optional(),
    translationNeedsReview: z.boolean().optional(),
    alignmentStatus: z.enum(['aligned', 'manual', 'needs_review', 'unmatched']).optional(),
    alignmentReview: z
      .object({
        engine: z.string().max(100),
        modelSha256: z.string().max(100).optional(),
        confidence: z.number().min(0).max(1).nullable(),
        needsListeningReview: z.boolean(),
        reasons: z.array(z.string().max(200)).max(20),
      })
      .optional(),
    excludedFromExercises: z.boolean().optional(),
    metadata: z
      .object({
        key: z.string().min(1).max(80),
        value: z.string().max(2000000),
        ruleId: z.string().min(1).max(80),
        ruleVersion: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.timingCleared && (value.timeStartMs != null || value.timeEndMs != null))
      context.addIssue({
        code: 'custom',
        path: ['timingCleared'],
        message: 'A deliberately cleared segment cannot have an audio time range',
      });
  });
export const revision = z.object({
  correctedText: z.string().max(2000000),
  segments: z.array(segment).max(20000),
  status: z.enum(['draft', 'needs_review']).default('draft'),
  transcriptKind: z.enum(['provided', 'transcription', 'edited']).default('edited'),
  rawText: z.string().nullable().optional(),
  transcriptText: z.string().nullable().optional(),
  expectedVersion: version.optional(),
});
export const revisionUpdate = revision.extend({
  status: z.enum(['draft', 'needs_review']).optional(),
  segments: z.array(segment.extend({ id: key.optional() })).max(20000),
  expectedVersion: version,
});
export const blank = z.object({
  segmentId: key,
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  answer: z.string().optional(),
  acceptedAnswers: z.array(z.string()).optional(),
  targetLemma: z.string().nullable().optional(),
  partOfSpeechHint: z.enum(['noun', 'verb', 'adjective', 'adverb', 'other', 'unknown']).optional(),
  metadataSource: z.enum(['user', 'source', 'rule', 'model']).nullable().optional(),
  selection: z
    .object({
      model: z.string().min(1).max(100),
      pMiss: z.number().finite().min(0).max(1),
      reasons: z.array(z.string().max(100)).max(3),
      features: z.record(z.string(), z.number().finite().min(0).max(1)),
    })
    .strict()
    .optional(),
});
export const exercise = z.object({
  materialId: key,
  materialRevisionId: key,
  title: z.string().min(1).max(300).optional(),
  mode: z
    .enum(['comprehensive', 'vocabulary', 'listening_discrimination', 'manual'])
    .default('manual'),
  segmentIds: z.array(key).min(1),
  blanks: z.array(blank).min(1),
  generationSettings: z.record(z.string(), z.json()).default({}),
  status: z.enum(['draft', 'needs_review']).default('draft'),
});
export const exercisePatch = exercise
  .omit({ materialId: true, materialRevisionId: true })
  .extend({ expectedVersion: version, materialRevisionId: key, title: z.string().min(1).max(300) });
export const draft = z.object({
  expectedVersion: version,
  answersByBlank: answers,
  skippedBlankIds: z.array(key).optional(),
  currentSegmentId: key.nullable(),
  audioPositionMs: z.number().nonnegative(),
});
export const attempt = z.object({
  segmentId: key,
  submissionId: key,
  answersByBlank: answers,
  skippedBlankIds: z.array(key).default([]),
});
export const reviewAnswer = z.object({
  expectedCardVersion: version,
  submissionId: key,
  answer: z.string().max(10000),
  skipped: z.boolean().default(false),
});
export const reviewGrade = z.object({
  reviewAttemptId: key,
  expectedCardVersion: version,
  submissionId: key,
  rating: z.enum(['again', 'hard', 'good', 'easy']),
});
const generateBase = z.object({
  materialRevisionId: key.optional(),
  mode: z
    .enum(['comprehensive', 'vocabulary', 'listening_discrimination'])
    .default('comprehensive'),
  ratio: z.number().min(0.05).max(0.6).default(0.2),
  startMs: z.number().nonnegative().optional(),
  endMs: z.number().positive().optional(),
  useAI: z.boolean().default(false),
  transcribe: z.boolean().default(false),
  processingOptions: materialProcessingOptionsSchema.optional(),
});
const generateFields = generateBase.extend({
  selector: z.enum(['rules', 'evidence']).default('rules'),
  difficulty: z.enum(['auto', 'easy', 'medium', 'hard']).default('auto'),
});

function rejectAiEvidenceSelection(
  input: { useAI: boolean; selector?: 'rules' | 'evidence' },
  context: z.RefinementCtx,
): void {
  if (input.useAI && input.selector === 'evidence')
    context.addIssue({
      code: 'custom',
      path: ['selector'],
      message: 'AI 挖空暂不支持按音频证据选择，请关闭 AI 或选择规则挖空。',
    });
}

export const generate = generateFields.superRefine(rejectAiEvidenceSelection);
export const alignment = generateBase
  .extend({
    ...transcriptionSettingsSchema.shape,
    exerciseVersionId: key.optional(),
    exerciseExpectedVersion: version.optional(),
    keepTranslations: z.boolean().optional(),
    translation: translationImportOptionsSchema.optional(),
  })
  .superRefine(rejectAiEvidenceSelection);
const source = z.enum(['rule', 'model', 'user']);
const status = z.enum(['suggested', 'confirmed', 'rejected']);
const label = z.object({
  source,
  status,
  confidence: z.number().min(0).max(1).nullable(),
  evidence: z.array(z.string()),
});
export const analysis = z.object({
  expectedVersion: z.number().int().nonnegative(),
  lexicalKey: z.string().nullable().optional(),
  formLabels: z
    .array(
      label.extend({
        tag: z.enum([
          'unanswered',
          'noun_plural_omission',
          'verb_inflection_difference',
          'other_inflection_difference',
          'spelling_difference_candidate',
          'wrong_word',
          'phrase_omission',
          'phrase_partial_mismatch',
          'undetermined',
        ]),
      }),
    )
    .optional(),
  causeLabels: z
    .array(
      label.extend({
        tag: z.enum([
          'unknown_word_or_sense',
          'known_but_unheard',
          'spelling_not_mastered',
          'grammar_not_noticed_or_mastered',
          'typing_slip',
          'uncertain',
        ]),
      }),
    )
    .optional(),
});
