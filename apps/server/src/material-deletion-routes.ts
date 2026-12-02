import type { RouteRegistrar as Route } from './route-adapter.js';
import type { FastifyRequest } from 'fastify';
import type { Runtime } from '@listening/runtime';
import { deleteMaterial, previewMaterialDeletion } from '@listening/runtime';

const materialId = (request: FastifyRequest) => (request.params as Record<string, string>).id;

export function registerMaterialDeletionRoutes(route: Route, runtime: Runtime): void {
  route('GET', '/materials/:id/deletion-impact', (request) =>
    previewMaterialDeletion(runtime, materialId(request)),
  );
  route('DELETE', '/materials/:id', (request) => deleteMaterial(runtime, materialId(request)));
}
