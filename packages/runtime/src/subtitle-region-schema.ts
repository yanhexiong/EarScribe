import { z } from 'zod';

/** Shared crop bounds used by preview, durable OCR and translation OCR inputs. */
export const subtitleRegionSchema = z
  .object({
    top: z.number().min(0).max(1),
    bottom: z.number().min(0).max(1),
    left: z.number().min(0).max(1),
    right: z.number().min(0).max(1),
  })
  .strict()
  .refine(
    (region) => region.bottom > region.top && region.right > region.left,
    '字幕区域必须有宽度和高度',
  );
