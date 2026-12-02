import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** Stream a local media file; browsers seek through one byte range at a time. */
export async function sendPlaybackFile(
  request: FastifyRequest,
  reply: FastifyReply,
  path: string,
  mimeType: string,
) {
  const size = (await stat(path)).size;
  reply.type(mimeType).header('Accept-Ranges', 'bytes');
  const range = request.headers.range;
  if (!range) return reply.header('Content-Length', size).send(createReadStream(path));
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const invalid = () => reply.code(416).header('Content-Range', `bytes */${size}`).send();
  if (!match || (!match[1] && !match[2])) return invalid();
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] ? (match[2] ? Math.min(Number(match[2]), size - 1) : size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size)
    return invalid();
  return reply
    .code(206)
    .header('Content-Range', `bytes ${start}-${end}/${size}`)
    .header('Content-Length', end - start + 1)
    .send(createReadStream(path, { start, end }));
}
