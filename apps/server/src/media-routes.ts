import { sendPlaybackFile } from './file-playback.js';
import type { FastifyInstance } from 'fastify';
import { runtimeRecordDecoders, waveformPeaks } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { failure, params } from './server-route-input.js';
import type { ServerContext } from './server-context.js';
import { requestSignal } from './request-scope.js';
import type { FastifyRequest } from 'fastify';
import { join } from 'node:path';

export function registerMediaRoutes(
  route: RouteRegistrar,
  context: ServerContext,
  server: FastifyInstance,
): void {
  const { dir, store } = context.runtime;
  route(
    'GET',
    '/media/:id/waveform',
    (request) => {
      const media = store.get('media', params(request).id, runtimeRecordDecoders.media);
      if (!media) failure(404, '音频不存在');
      return waveformPeaks(dir, media!, { signal: requestSignal(request) });
    },
    { processingTimeoutMs: 125_000 },
  );
  server.get('/api/v1/media/:id', async (request: FastifyRequest, reply) => {
    const media = store.get('media', params(request).id, runtimeRecordDecoders.media);
    if (!media) failure(404, '音频不存在');
    return sendPlaybackFile(request, reply, join(dir, 'media', media!.filename), media!.mimeType);
  });
}
