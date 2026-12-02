import type { RouteRegistrar as Route } from './route-adapter.js';
import type { FastifyInstance } from 'fastify';
import {
  createInteractiveSubtitleOcr,
  type Runtime,
  type SubtitleOcrEngine,
} from '@listening/runtime';
import { registerRevisionTranslationRoutes } from './authoring-revision-routes.js';
import { registerTranslationImportRoutes } from './authoring-translation-import-routes.js';
import { registerSubtitleExportRoutes } from './subtitle-export-routes.js';
import { registerShelfExportRoutes } from './authoring-export-routes.js';
import { registerSubtitleOcrRoutes } from './authoring-subtitle-routes.js';
import { registerVideoSourceRoutes } from './authoring-video-routes.js';
import { registerVideoPlaybackRoutes } from './video-playback-routes.js';
import { registerTranscriptWorkspaceRoutes } from './transcript-workspace-routes.js';

export function registerAuthoringRoutes(
  route: Route,
  server: FastifyInstance,
  runtime: Runtime,
  engine?: SubtitleOcrEngine,
  dependencies: { cleanupVideoUpload?: (path: string) => Promise<void> } = {},
) {
  const interactiveOcr = createInteractiveSubtitleOcr(runtime.dir, engine, runtime);
  server.addHook('onClose', async () => interactiveOcr.close());
  registerTranscriptWorkspaceRoutes(route, runtime, interactiveOcr);
  registerVideoPlaybackRoutes(server, runtime);
  registerRevisionTranslationRoutes(route, runtime);
  registerTranslationImportRoutes(route, runtime);
  registerVideoSourceRoutes(route, server, runtime, dependencies.cleanupVideoUpload);
  registerSubtitleOcrRoutes(route, runtime, interactiveOcr);
  registerShelfExportRoutes(route, server, runtime);
  registerSubtitleExportRoutes(route, server, runtime);
}
