import { z } from 'zod';

const selector = z.string().min(1).max(2000);
const pattern = z
  .string()
  .max(2000)
  .refine((value) => {
    try {
      new RegExp(value, 'iu');
      return true;
    } catch {
      return false;
    }
  }, 'Invalid regular expression');
const hosts = z.array(z.string().regex(/^(?:\*\.)?[a-z0-9.-]+$/i)).min(1);
const httpsUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === '443')
    );
  }, 'Expected a public HTTPS URL');

export const TextRuleSchema = z
  .object({
    selector: selector.optional(),
    attribute: z.string().min(1).optional(),
    scope: z.enum(['container', 'link', 'url']).default('container'),
    remove: z.array(selector).default([]),
    before: selector.optional(),
    replace: z.array(z.object({ pattern, replacement: z.string() }).strict()).default([]),
    match: pattern.optional(),
    capture: z.number().int().min(0).max(10).default(0),
    transform: z.enum(['uppercase', 'lowercase']).optional(),
  })
  .strict();

export const ResourceRuleSchema = z
  .object({
    selector,
    attribute: z.string().min(1).default('href'),
    kind: z.enum(['direct', 'extractor']).default('direct'),
    queryParameter: z.string().min(1).optional(),
    allowedHosts: hosts.optional(),
    pathPattern: pattern.optional(),
    excludePathPattern: pattern.optional(),
    excludeAncestors: z.array(selector).default([]),
    labelPattern: pattern.optional(),
  })
  .strict();

/** Serializable rules only: no script callbacks, eval, or website-specific parser code. */
export const WebSourceProfileSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/),
    revision: z.number().int().positive(),
    title: z.string().min(1),
    description: z.string().default(''),
    baseUrl: httpsUrl,
    allowedHosts: hosts,
    itemPathPattern: pattern,
    excludeItemPathPattern: pattern.optional(),
    listings: z.record(z.string(), httpsUrl),
    defaultListing: z.string().min(1),
    listing: z
      .object({
        linkSelector: selector,
        containerSelector: selector,
        title: z.array(TextRuleSchema).min(1),
        summary: z.array(TextRuleSchema).default([]),
        pagination: z.enum(['slice', 'page']).default('slice'),
        pageParameter: z.string().default('page'),
        nextSelector: selector.optional(),
      })
      .strict(),
    lesson: z
      .object({
        title: z.array(TextRuleSchema).min(1),
        summary: z.array(TextRuleSchema).default([]),
        difficulty: z.array(TextRuleSchema).default([]),
        metadata: z.record(z.string(), z.array(TextRuleSchema)).default({}),
        audio: z.array(ResourceRuleSchema).min(1),
        transcript: z.discriminatedUnion('kind', [
          z
            .object({
              kind: z.literal('inline'),
              selectors: z.array(selector).min(1),
              excludeSelectors: z.array(selector).default([]),
              minCharacters: z.number().int().positive().default(20),
            })
            .strict(),
          z
            .object({
              kind: z.literal('linked'),
              format: z.enum(['text', 'srt', 'vtt', 'ass', 'html', 'pdf', 'epub']),
              links: z.array(ResourceRuleSchema).min(1),
            })
            .strict(),
        ]),
      })
      .strict(),
  })
  .strict()
  .refine((profile) => !!profile.listings[profile.defaultListing], 'Default listing is missing');

export type WebSourceProfile = z.infer<typeof WebSourceProfileSchema>;
export type TextRule = z.infer<typeof TextRuleSchema>;
export type ResourceRule = z.infer<typeof ResourceRuleSchema>;
export const SourceRuleFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    profiles: z
      .array(WebSourceProfileSchema)
      .refine(
        (profiles) => new Set(profiles.map((profile) => profile.id)).size === profiles.length,
        'Duplicate source rule IDs',
      ),
  })
  .strict();
