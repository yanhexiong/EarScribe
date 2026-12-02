import type { RecordDecodeContext } from '@listening/storage';
import type { StoredMedia } from '../media.js';
import type { StoredVideo } from '../video-picture.js';
import {
  finiteNumber,
  nonemptyString,
  nonnegativeInteger,
  nullableString,
  object,
  timestamp,
} from './common.js';

export function decodeStoredMedia(value: unknown, context: RecordDecodeContext): StoredMedia {
  const source = object(value, context, 'media');
  const sha256 = nonemptyString(source.sha256, context, 'sha256');
  if (!/^[a-f0-9]{64}$/u.test(sha256))
    throw new Error(`${context.collection}/${context.id} media.sha256 格式无效`);
  return {
    ...source,
    id: nonemptyString(source.id, context, 'id'),
    originalName: nonemptyString(source.originalName, context, 'originalName'),
    filename: nonemptyString(source.filename, context, 'filename'),
    mimeType: nonemptyString(source.mimeType, context, 'mimeType'),
    durationMs: nonnegativeInteger(source.durationMs, context, 'durationMs'),
    size: nonnegativeInteger(source.size, context, 'size'),
    sha256,
    createdAt: timestamp(source.createdAt, context, 'createdAt'),
  };
}

export function decodeStoredVideo(value: unknown, context: RecordDecodeContext): StoredVideo {
  const source = object(value, context, 'videoSource');
  const frameRate =
    source.frameRate === undefined
      ? undefined
      : finiteNumber(source.frameRate, context, 'frameRate');
  return {
    ...source,
    materialId: nonemptyString(source.materialId, context, 'materialId'),
    filename: nonemptyString(source.filename, context, 'filename'),
    width: positiveInteger(source.width, context, 'width'),
    height: positiveInteger(source.height, context, 'height'),
    ...(frameRate !== undefined ? { frameRate } : {}),
    durationMs: nonnegativeInteger(source.durationMs, context, 'durationMs'),
    sourceUrl: nullableString(source.sourceUrl, context, 'sourceUrl'),
  };
}

function positiveInteger(value: unknown, context: RecordDecodeContext, path: string): number {
  const result = nonnegativeInteger(value, context, path);
  if (result > 0) return result;
  throw new Error(`${context.collection}/${context.id} ${context.path}.${path} 必须为正整数`);
}
