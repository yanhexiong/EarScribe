import { z } from 'zod';
import type { AudioRegionAnalysisReport } from '@listening/contracts';

export const audioRegionSchema = z
  .object({
    id: z.string().min(1).max(120),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().positive(),
    kind: z.enum(['silence', 'narration', 'manual']),
    action: z.enum(['skip', 'keep']),
    origin: z.enum(['detected', 'user']),
    label: z.string().max(200).nullable(),
  })
  .strict();

export const audioRegionReportSchema = z
  .object({
    mediaId: z.string().min(1),
    durationMs: z.number().int().positive(),
    version: z.number().int().nonnegative(),
    detectedAt: z.iso.datetime(),
    analysisComplete: z.boolean().optional(),
    settings: z
      .object({
        algorithm: z.literal('ffmpeg-silencedetect'),
        noiseDb: z.number().min(-80).max(-10),
        minimumSilenceMs: z.number().min(1000).max(60000),
        paddingMs: z.number().min(0).max(1000),
      })
      .strict(),
    regions: z.array(audioRegionSchema).max(10000),
  })
  .strict()
  .superRefine((report, context) => {
    const ids = new Set<string>();
    for (const [i, region] of report.regions.entries()) {
      if (ids.has(region.id) || region.endMs <= region.startMs || region.endMs > report.durationMs)
        context.addIssue({
          code: 'custom',
          path: ['regions', i],
          message: '区间重复或超出音频范围',
        });
      ids.add(region.id);
    }
  });

export function validateAudioRegionReport(value: unknown): AudioRegionAnalysisReport {
  return audioRegionReportSchema.parse(value);
}

export function decodeStoredAudioRegionReport(value: unknown): AudioRegionAnalysisReport {
  const reportFields = [
    'mediaId',
    'durationMs',
    'version',
    'detectedAt',
    'analysisComplete',
    'settings',
    'regions',
  ];
  const settingFields = ['algorithm', 'noiseDb', 'minimumSilenceMs', 'paddingMs'];
  const regionFields = ['id', 'startMs', 'endMs', 'kind', 'action', 'origin', 'label'];
  const source = objectRecord(value) ? value : undefined;
  const regions = source?.regions;
  const parseInput = source
    ? {
        ...pickFields(source, reportFields),
        ...(source.settings !== undefined
          ? { settings: pickFields(source.settings, settingFields) }
          : {}),
        ...(regions !== undefined
          ? {
              regions: Array.isArray(regions)
                ? regions.map((region) => pickFields(region, regionFields))
                : regions,
            }
          : {}),
      }
    : value;
  const parsed = audioRegionReportSchema.parse(parseInput);
  if (!source) return parsed;

  const settings = objectRecord(source.settings) ? source.settings : {};
  const originalRegions = Array.isArray(regions) ? regions : [];
  return {
    ...source,
    ...parsed,
    settings: { ...settings, ...parsed.settings },
    regions: parsed.regions.map((region, index) => {
      const original = originalRegions[index];
      return { ...(objectRecord(original) ? original : {}), ...region };
    }),
  };
}

function pickFields(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!objectRecord(value)) return {};
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    if (Object.hasOwn(value, field)) result[field] = value[field];
  }
  return result;
}

function objectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
