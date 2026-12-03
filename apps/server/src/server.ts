import { registerUpdateRoutes } from './update-routes.js';
import { registerLearningClozeRoutes } from './learning-cloze-routes.js';
import { registerCompanionRoutes } from './companion-routes.js';
import { AssetTickets } from './companion-tickets.js';
import { readServerAccessConfiguration, type ServerAccessConfiguration } from './server-access.js';
import multipart from '@fastify/multipart';
import staticFiles from '@fastify/static';
import type { SubtitleOcrEngine } from '@listening/runtime';
import type { LearningPreferences } from '@listening/contracts';
import { createRuntime, projectRoot, type Runtime } from '@listening/runtime';
import Fastify from 'fastify';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { registerAudioRegionRoutes } from './audio-region-routes.js';
import { registerAuthoringRoutes } from './authoring-routes.js';
import { registerBackupRoutes } from './backup-routes.js';
import { registerComponentRoutes } from './component-routes.js';
import { registerDocumentParseRoutes } from './document-parse-routes.js';
import { registerErrorHandler } from './error-handler.js';
import { registerExerciseRoutes } from './exercise-routes.js';
import { registerHealthRoutes } from './health-routes.js';
import { registerHelpRoutes } from './help-routes.js';
import { registerIngestionRoutes } from './ingestion-routes.js';
import { registerLearningHistoryRoutes } from './learning-history-routes.js';
import { registerLibraryRoutes } from './library-routes.js';
import { registerLocalImportRoutes } from './local-import-routes.js';
import { registerLocalSpeechRoutes } from './local-speech-routes.js';
import { registerInferenceRoutes } from './inference-routes.js';
import { registerMaterialCatalogRoutes } from './material-catalog-routes.js';
import { registerMaterialContentRoutes } from './material-content-routes.js';
import { registerMaterialDeletionRoutes } from './material-deletion-routes.js';
import { registerMaterialGenerationRoutes } from './material-generation-routes.js';
import { registerMaterialRevisionRoutes } from './material-revision-routes.js';
import { registerMaterialUploadRoutes } from './material-upload-routes.js';
import { registerMediaRoutes } from './media-routes.js';
import { registerModelSettingsRoutes } from './model-settings-routes.js';
import { registerNetworkProxyRoutes } from './proxy-routes.js';
import { registerReviewRoutes } from './review-routes.js';
import { createServerContext } from './server-context.js';
import { createRouteRegistrar, installServerHooks } from './server-lifecycle.js';
import { registerSessionRoutes } from './session-routes.js';
import { registerSettingsRoutes } from './settings-routes.js';
import { registerSourceRoutes } from './source-routes.js';
import { deleteTaskAssets } from './task-asset-cleanup.js';
import { registerTaskRoutes } from './task-routes.js';
import { registerTextProcessingRoutes } from './text-processing-routes.js';
import { registerTranscriptImportRoutes } from './transcript-import-routes.js';
import { registerTtsRoutes } from './tts-routes.js';

export { HttpFailure } from './http-failure.js';
export async function buildServer(
  options: {
    dataDir?: string;
    desktop?: boolean;
    initialPreferences?: LearningPreferences;
    access?: ServerAccessConfiguration;
    runtime?: Runtime;
    serveWeb?: boolean;
    subtitleOcrEngine?: SubtitleOcrEngine;
    cleanupVideoUpload?: (path: string) => Promise<void>;
  } = {},
) {
  const access = options.access ?? readServerAccessConfiguration();
  const tickets = new AssetTickets();
  const runtime = options.runtime ?? (await createRuntime(options.dataDir, options));
  const { store } = runtime;
  const server = Fastify({
    logger: false,
    bodyLimit: 8 * 1024 * 1024,
    requestTimeout: 11 * 60_000,
  });
  const context = createServerContext(runtime);
  await server.register(multipart, {
    limits: { fileSize: 256 * 1024 * 1024, files: 2, fields: 20, fieldSize: 4 * 1024 * 1024 },
  });
  installServerHooks(server, context, access, tickets);
  registerErrorHandler(server);
  const route = createRouteRegistrar(server, context);
  registerHealthRoutes(route, context);
  registerUpdateRoutes(route, context);
  registerCompanionRoutes(route, access, tickets);
  registerMaterialCatalogRoutes(route, runtime);
  registerLocalSpeechRoutes(route, runtime);
  registerInferenceRoutes(route, runtime);
  registerMaterialContentRoutes(route, context);
  registerMaterialUploadRoutes(route, context);
  registerDocumentParseRoutes(route, context);
  registerMaterialRevisionRoutes(route, context);
  registerMaterialGenerationRoutes(route, context);
  registerExerciseRoutes(route, context);
  registerLibraryRoutes(route, runtime);
  registerAuthoringRoutes(route, server, runtime, options.subtitleOcrEngine, {
    cleanupVideoUpload: options.cleanupVideoUpload,
  });
  registerIngestionRoutes(route, runtime);
  registerLocalImportRoutes(route, runtime);
  registerTextProcessingRoutes(route, runtime);
  registerAudioRegionRoutes(route, runtime);
  registerTranscriptImportRoutes(route, runtime);
  registerSessionRoutes(route, context);
  registerLearningHistoryRoutes(route, context);
  registerReviewRoutes(route, context);
  registerTtsRoutes(route, runtime);
  registerLearningClozeRoutes(route, context);
  registerSourceRoutes(route, context);
  registerMaterialDeletionRoutes(route, runtime);
  registerNetworkProxyRoutes(route, runtime);
  registerTaskRoutes(route, runtime, { onDelete: (task) => deleteTaskAssets(runtime, task) });
  registerModelSettingsRoutes(route, runtime);
  registerSettingsRoutes(route, context, options.desktop);
  registerComponentRoutes(route, runtime);
  registerBackupRoutes(route, context, server);
  registerMediaRoutes(route, context, server);
  registerHelpRoutes(server);
  if (options.serveWeb !== false && existsSync(join(projectRoot(), 'apps/web/dist/index.html'))) {
    await server.register(staticFiles, { root: join(projectRoot(), 'apps/web/dist'), prefix: '/' });
    server.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/')
        ? reply
            .code(404)
            .send({ error: { code: 'not_found', message: '接口不存在' }, requestId: req.id })
        : reply.sendFile('index.html'),
    );
  }
  server.addHook('onClose', async () => {
    if (!options.runtime) store.close();
  });
  return { server, runtime };
}
