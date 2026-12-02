import { randomUUID } from 'node:crypto';
import { COMPONENT_IDS } from '@listening/contracts';
import {
  componentViews,
  importCapabilityViews,
  queueComponentInstall,
  removeComponent,
  readComponentSettings,
  saveFfmpegSource,
  type Runtime,
} from '@listening/runtime';
import { z } from 'zod';
import { HttpFailure } from './http-failure.js';
import { markRequestCommitted, requestSignal } from './request-scope.js';
import type { RouteRegistrar } from './route-adapter.js';
import { isLocalRequest } from './server-access.js';

const params = z.object({ id: z.enum(COMPONENT_IDS) });

export function registerComponentRoutes(route: RouteRegistrar, runtime: Runtime) {
  route('GET', '/components/settings', () => readComponentSettings(runtime.dir));
  route('PUT', '/components/settings/ffmpeg-source', (request) => {
    if (!isLocalRequest(request)) throw new HttpFailure(403, '请在运行听写间的电脑上更改下载源。');
    const { ffmpegSource } = z
      .object({ ffmpegSource: z.string().max(2048) })
      .strict()
      .parse(request.body);
    const settings = saveFfmpegSource(runtime.dir, ffmpegSource);
    markRequestCommitted(request);
    return settings;
  });
  route('GET', '/components/capabilities', (request) =>
    importCapabilityViews(runtime, requestSignal(request)),
  );

  route('GET', '/components', (request) =>
    componentViews(
      runtime,
      isLocalRequest(request) && (request.query as { status?: string }).status !== '1',
      requestSignal(request),
    ),
  );
  route('POST', '/components/:id/install', (request) => {
    if (!isLocalRequest(request)) throw new HttpFailure(403, '请在运行听写间的电脑上安装组件。');
    const { id } = params.parse(request.params);
    const jobId = queueComponentInstall(runtime, id);
    markRequestCommitted(request);
    return { jobId };
  });
  route('DELETE', '/components/:id', async (request) => {
    if (!isLocalRequest(request)) throw new HttpFailure(403, '请在运行听写间的电脑上清理组件。');
    const { id } = params.parse(request.params);
    const removed = await removeComponent(runtime, id, randomUUID(), requestSignal(request));
    markRequestCommitted(request);
    return removed;
  });
}
