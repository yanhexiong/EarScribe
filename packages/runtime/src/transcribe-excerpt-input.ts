import { z } from 'zod';

/** Shared validation for an excerpt task submitted over HTTP or restored by a worker. */
export const transcribeExcerptInputSchema = z
  .object({
    materialId: z.string().min(1).max(300),
    materialRevisionId: z.string().min(1).max(300),
    segmentIds: z.array(z.string().min(1).max(300)).min(1),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().positive(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.endMs <= input.startMs)
      context.addIssue({ code: 'custom', path: ['endMs'], message: '结束位置必须晚于开始位置' });
    if (input.endMs - input.startMs > 120000)
      context.addIssue({ code: 'custom', path: ['endMs'], message: '所选音频不能超过 120 秒' });
  });
