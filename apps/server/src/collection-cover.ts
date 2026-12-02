import { createHash, randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyRequest } from 'fastify';
import { DomainError } from '@listening/domain';
import { type Runtime, type StoredMedia } from '@listening/runtime';
import {
  beginRequestProcessing,
  markRequestCommitted,
  readUpload,
  requestSignal,
} from './request-scope.js';

const maxCoverBytes = 5 * 1024 * 1024;

export function collectionImageType(bytes: Buffer): 'png' | 'jpeg' | 'webp' | null {
  if (
    bytes.length >= 45 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString('ascii', 12, 16) === 'IHDR' &&
    bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND'
  ) {
    if (
      bytes.readUInt32BE(16) > 8192 ||
      bytes.readUInt32BE(20) > 8192 ||
      !bytes.readUInt32BE(16) ||
      !bytes.readUInt32BE(20)
    )
      return null;
    return 'png';
  }
  if (
    bytes.length >= 16 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes.at(-2) === 0xff &&
    bytes.at(-1) === 0xd9
  )
    return 'jpeg';
  if (
    bytes.length >= 24 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.readUInt32LE(4) === bytes.length - 8 &&
    bytes.toString('ascii', 8, 12) === 'WEBP' &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))
  )
    return 'webp';
  return null;
}

/** Keep cover assets in the same checked and backed-up media store as other local assets. */
export async function withCollectionCover<T>(
  request: FastifyRequest,
  runtime: Runtime,
  commit: (body: unknown, coverId?: string) => T,
): Promise<T> {
  if (!request.isMultipart()) return commit(request.body);
  const signal = requestSignal(request);
  let body: unknown;
  let image: Buffer | undefined;
  for await (const part of request.parts({
    limits: { files: 1, fields: 1, fileSize: maxCoverBytes, fieldSize: 16384 },
  })) {
    if (part.type === 'file' && part.fieldname === 'cover') {
      image = await readUpload(part.file, signal, maxCoverBytes);
    } else if (part.type === 'field' && part.fieldname === 'collection' && !part.valueTruncated) {
      try {
        body = JSON.parse(String(part.value));
      } catch {
        throw new DomainError('validation_error', 'Invalid collection details.');
      }
    } else {
      if (part.type === 'file') part.file.resume();
      throw new DomainError('validation_error', 'Invalid collection cover upload.');
    }
  }
  beginRequestProcessing(request);
  if (!image) throw new DomainError('validation_error', 'Choose a PNG, JPEG or WebP cover image.');
  const extension = collectionImageType(image);
  if (!extension)
    throw new DomainError('validation_error', 'Choose a valid PNG, JPEG or WebP cover image.');
  const id = 'cover_' + randomUUID();
  const filename = id + '.' + extension;
  const path = join(runtime.dir, 'media', filename);
  const media: StoredMedia = {
    id,
    originalName: filename,
    filename,
    mimeType: 'image/' + extension,
    durationMs: 0,
    size: image.length,
    sha256: createHash('sha256').update(image).digest('hex'),
    createdAt: new Date().toISOString(),
  };
  try {
    await writeFile(path, image, { flag: 'wx', mode: 0o600, signal });
    const result = runtime.store.transaction(() => {
      signal.throwIfAborted();
      runtime.store.put('media', media.id, media);
      return commit(body, media.id);
    });
    markRequestCommitted(request);
    return result;
  } catch (error) {
    await unlink(path).catch(() => undefined);
    throw error;
  }
}
