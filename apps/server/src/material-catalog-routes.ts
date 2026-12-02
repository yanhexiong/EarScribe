import type { Runtime } from '@listening/runtime';
import { projectMaterialCatalog } from '@listening/domain';
import type { RouteRegistrar } from './route-adapter.js';
import { z } from 'zod';

type MaterialCatalogRuntime = Pick<Runtime, 'store'>;

export function registerMaterialCatalogRoutes(
  route: RouteRegistrar,
  runtime: MaterialCatalogRuntime,
): void {
  route('GET', '/materials', (request) => {
    const { q } = z.object({ q: z.string().optional() }).passthrough().parse(request.query);
    return projectMaterialCatalog(runtime.store.readMaterialCatalog(), q);
  });
}
