import type { RouteRegistrar } from './route-adapter.js';
import type { ServerContext } from './server-context.js';

export function registerHealthRoutes(route: RouteRegistrar, context: ServerContext): void {
  route('GET', '/health', () => ({
    status: 'ok',
    database: 'ready',
    schemaVersion: (
      context.runtime.store.db.prepare('PRAGMA user_version').get() as {
        user_version: number;
      }
    ).user_version,
  }));
}
