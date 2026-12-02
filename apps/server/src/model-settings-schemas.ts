import { z } from 'zod';
import {
  MODEL_PROVIDER_PROTOCOLS,
  modelProtocolIssue,
  supportsChatStructuredOutput,
  type ModelProviderRecord,
} from '@listening/contracts';

const providerProtocols = z.enum(MODEL_PROVIDER_PROTOCOLS);
const modelCapabilities = z.enum(['text', 'vision', 'speech', 'tts']);
const structuredOutputModes = z.enum(['json_schema', 'json_object', 'prompt']);
const serviceURL = z
  .string()
  .url()
  .max(4000)
  .refine((value) => {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  }, '服务地址必须使用 HTTP 或 HTTPS，且不能包含凭证、查询参数或片段');
const modelSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    label: z.string().max(200).optional(),
    protocol: providerProtocols.optional(),
    structuredOutput: structuredOutputModes.optional(),
    voice: z.string().trim().min(1).max(200).optional(),
    capabilities: z.array(modelCapabilities).max(4),
  })
  .strict()
  .superRefine((model, context) => {
    if (new Set(model.capabilities).size !== model.capabilities.length)
      context.addIssue({ code: 'custom', path: ['capabilities'], message: '模型能力不能重复' });
    const issue = model.protocol && modelProtocolIssue({ protocol: model.protocol }, model);
    if (issue) context.addIssue({ code: 'custom', path: [issue.field], message: issue.message });
  });
const modelsSchema = z
  .array(modelSchema)
  .max(1000)
  .superRefine((models, context) => {
    if (new Set(models.map((model) => model.id)).size !== models.length)
      context.addIssue({ code: 'custom', message: '同一服务商内不能重复添加相同模型' });
  });
const providerTemplateShape = {
  name: z.string().trim().min(1).max(200),
  protocol: providerProtocols,
  baseURL: serviceURL,
  structuredOutput: structuredOutputModes.optional(),
  models: modelsSchema,
};
export const optionalApiKey = z
  .string()
  .trim()
  .max(5000)
  .refine((key) => !/[\r\n]/u.test(key), 'API 密钥不能包含换行符')
  .optional()
  .transform((key) => key || undefined);
export const createProviderSchema = z
  .object({ ...providerTemplateShape, apiKey: optionalApiKey })
  .strict()
  .superRefine((provider, context) => validateProviderProtocols(provider, context));
export const updateProviderSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    protocol: providerProtocols.optional(),
    baseURL: serviceURL.optional(),
    apiKey: optionalApiKey,
    clearApiKey: z.boolean().optional(),
    structuredOutput: structuredOutputModes.optional(),
    models: modelsSchema.optional(),
  })
  .strict()
  .superRefine((patch, context) => {
    if (patch.apiKey !== undefined && patch.clearApiKey === true)
      context.addIssue({
        code: 'custom',
        path: ['clearApiKey'],
        message: 'apiKey 和 clearApiKey 不能同时设置',
      });
  });
export const modelTestSchema = z.object({ model: z.string().trim().min(1).max(200) }).strict();
const selectionSchema = z
  .object({
    providerId: z.string().trim().min(1).max(100),
    model: z.string().trim().min(1).max(200),
  })
  .strict();
const featureAssignmentSchema = selectionSchema.nullable().or(z.literal('off'));
const featuresSchema = z
  .object({
    defaultText: featureAssignmentSchema,
    translation: featureAssignmentSchema,
    cloze: featureAssignmentSchema,
    summary: featureAssignmentSchema,
    subtitleVision: featureAssignmentSchema,
    speech: featureAssignmentSchema,
    tts: featureAssignmentSchema.optional().default(null),
  })
  .strict()
  .transform((features) => ({ ...features, tts: features.tts === 'off' ? null : features.tts }));
export const featureUpdateSchema = z.object({ features: featuresSchema }).strict();
export const providerTemplateSchema = z
  .object({
    version: z.literal(1),
    providers: z
      .array(
        z
          .object({ ...providerTemplateShape, id: z.string().trim().min(1).max(100) })
          .strict()
          .superRefine((provider, context) => validateProviderProtocols(provider, context, true)),
      )
      .max(200),
    features: featuresSchema,
  })
  .strict();

function validateProviderProtocols(
  provider: Pick<ModelProviderRecord, 'protocol' | 'structuredOutput' | 'models'>,
  context: z.RefinementCtx,
  legacyTemplate = false,
): void {
  if (provider.structuredOutput !== undefined && !supportsChatStructuredOutput(provider))
    context.addIssue({
      code: 'custom',
      path: ['structuredOutput'],
      message: '结构化输出方式仅适用于 Chat Completions 模型',
    });
  for (const [index, model] of provider.models.entries()) {
    if (model.protocol) continue;
    const issue = modelProtocolIssue(provider, model);
    if (
      issue &&
      !(legacyTemplate && model.structuredOutput === undefined && issue.field === 'capabilities')
    )
      context.addIssue({
        code: 'custom',
        path: ['models', index, issue.field],
        message: issue.message,
      });
  }
}
export const documentParserSchema = z
  .object({
    baseURL: serviceURL,
    model: z.string().max(200),
    apiKey: optionalApiKey,
    clearApiKey: z.boolean().optional(),
  })
  .strict()
  .superRefine((patch, context) => {
    if (patch.apiKey !== undefined && patch.clearApiKey === true)
      context.addIssue({
        code: 'custom',
        path: ['clearApiKey'],
        message: 'apiKey 和 clearApiKey 不能同时设置',
      });
  });

export const apiTestSchema = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  required: ['ok'],
  additionalProperties: false,
};
export const modelTestTimeoutMs = 55_000;
export const modelFetchTimeoutMs = 15_000;
export const maximumModelListBytes = 2 * 1024 * 1024;

export type CreateProviderInput = z.infer<typeof createProviderSchema>;
export type UpdateProviderInput = z.infer<typeof updateProviderSchema>;
export type FeatureUpdateInput = z.infer<typeof featureUpdateSchema>;
export type DocumentParserInput = z.infer<typeof documentParserSchema>;
