import { materialProcessingOptionsSchema } from '../material-processing-options.js';
import { textProcessingConfigSchema } from '../text-processing-config.js';
import type { RecordDecodeContext } from '@listening/storage';
import { boolean, finiteNumber, nonnegativeInteger, object } from './common.js';

export function decodeMaterialProcessingOptions(value: unknown, context: RecordDecodeContext) {
  const source = object(value, context, 'materialProcessingOptions');
  const sourceAudio =
    source.audio === undefined ? undefined : object(source.audio, context, 'audio');
  const parsed = materialProcessingOptionsSchema.parse({
    ...pickFields(source, ['splitOnCommas', 'maxSentenceWords']),
    ...(sourceAudio
      ? {
          audio: pickFields(sourceAudio, [
            'enabled',
            'minSilenceMs',
            'noiseDb',
            'paddingMs',
            'defaultAction',
          ]),
        }
      : {}),
  });
  return {
    ...source,
    ...parsed,
    ...(parsed.audio && sourceAudio ? { audio: { ...sourceAudio, ...parsed.audio } } : {}),
  };
}

export function decodeTextProcessing(value: unknown, context: RecordDecodeContext) {
  const source = object(value, context, 'textProcessing');
  const sourceAudio =
    source.audio === undefined ? undefined : object(source.audio, context, 'audio');
  const originalRules = source.rules;
  const parsedRules = Array.isArray(originalRules)
    ? originalRules.map((value, index) => {
        const rule = object(value, context, `rules[${index}]`);
        const match = object(rule.match, context, `rules[${index}].match`);
        return {
          ...pickFields(rule, ['id', 'name', 'enabled', 'scope', 'metadataKey']),
          match: pickFields(match, ['type', 'text', 'lineCount']),
        };
      })
    : source.rules;
  const parsed = textProcessingConfigSchema.parse({
    ...pickFields(source, ['schemaVersion', 'version', 'splitOnCommas', 'maxSentenceWords']),
    ...(sourceAudio
      ? {
          audio: pickFields(sourceAudio, [
            'enabled',
            'minSilenceMs',
            'noiseDb',
            'paddingMs',
            'defaultAction',
          ]),
        }
      : {}),
    ...(source.rules !== undefined ? { rules: parsedRules } : {}),
  });
  const rules = parsed.rules.map((rule, index) => {
    const sourceRule = object(
      Array.isArray(originalRules) ? originalRules[index] : undefined,
      context,
      `rules[${index}]`,
    );
    const sourceMatch = object(sourceRule.match, context, `rules[${index}].match`);
    return {
      ...sourceRule,
      ...rule,
      match: { ...sourceMatch, ...rule.match },
    };
  });
  return {
    ...source,
    ...parsed,
    ...(parsed.audio && sourceAudio ? { audio: { ...sourceAudio, ...parsed.audio } } : {}),
    rules,
  };
}

export function validatePreferences(
  value: unknown,
  context: RecordDecodeContext,
): Record<string, unknown> {
  const source = object(value, context, 'preferences');
  if (source.playbackRate !== undefined) {
    const rate = finiteNumber(source.playbackRate, context, 'playbackRate');
    if (rate < 0.25 || rate > 3)
      throw new Error(`${context.collection}/${context.id} playbackRate 越界`);
  }
  if (source.reviewBatchSize !== undefined) {
    const size = nonnegativeInteger(source.reviewBatchSize, context, 'reviewBatchSize');
    if (size < 1 || size > 100)
      throw new Error(`${context.collection}/${context.id} reviewBatchSize 越界`);
  }
  if (source.defaultClozeRatio !== undefined) {
    const ratio = finiteNumber(source.defaultClozeRatio, context, 'defaultClozeRatio');
    if (ratio < 0 || ratio > 1)
      throw new Error(`${context.collection}/${context.id} defaultClozeRatio 越界`);
  }
  if (source.autoSave !== undefined) boolean(source.autoSave, context, 'autoSave');
  return source;
}

function pickFields(
  value: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    if (Object.hasOwn(value, field)) result[field] = value[field];
  }
  return result;
}
