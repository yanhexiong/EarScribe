import { basename, join } from 'node:path';
import { existsSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { DomainError } from '@listening/domain';
import { runtimeRecordDecoders, videoDirectory, type Runtime } from '@listening/runtime';
import { z } from 'zod';
import { sendPlaybackFile } from './file-playback.js';

/** Video picture and audio share the workspace clock; this file contains no audio track. */
export function registerVideoPlaybackRoutes(server: FastifyInstance, runtime: Runtime) {
  server.get('/api/v1/materials/:id/video-source/playback', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const { material } = runtime.app.getMaterialDetail(id);
    if (material.archivedAt) throw new DomainError('not_found', '材料已删除', { entityId: id });
    const video = runtime.store.get('videoSources', id, runtimeRecordDecoders.videoSources);
    if (!video || basename(video.filename) !== video.filename)
      throw new DomainError('not_found', '视频画面尚未就绪，请先下载或上传画面。', {
        entityId: id,
      });
    const path = join(videoDirectory(runtime, id), video.filename);
    if (!existsSync(path))
      throw new DomainError('not_found', '视频画面文件不存在，请重新下载或上传。', {
        entityId: id,
      });
    return sendPlaybackFile(
      request,
      reply,
      path,
      video.filename.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4',
    );
  });
}
