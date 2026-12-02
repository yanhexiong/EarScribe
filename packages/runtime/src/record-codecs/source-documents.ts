import type { RecordDecodeContext } from '@listening/storage';
import { nonemptyString, object } from './common.js';

export interface StoredOriginalDocument {
  filename: string;
  originalName?: string;
}

export function decodeOriginalDocument(
  value: unknown,
  context: RecordDecodeContext,
): StoredOriginalDocument {
  const source = object(value, context, 'originalDocument');
  return {
    ...source,
    filename: nonemptyString(source.filename, context, 'filename'),
    ...(source.originalName !== undefined
      ? { originalName: nonemptyString(source.originalName, context, 'originalName') }
      : {}),
  };
}
