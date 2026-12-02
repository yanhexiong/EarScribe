import { getModelSettingsView, type Runtime } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { registerModelFeatureRoutes } from './model-settings-feature-routes.js';
import { registerModelProviderRoutes } from './model-settings-provider-routes.js';
import { registerDocumentParserTestRoute } from './document-parser-test-route.js';
import { registerModelProfileRoutes } from './model-settings-profiles.js';

export function registerModelSettingsRoutes(route: RouteRegistrar, runtime: Runtime): void {
  route('GET', '/settings/models', () => getModelSettingsView(runtime.dir));
  registerModelProviderRoutes(route, runtime);
  registerModelProfileRoutes(route, runtime);
  registerModelFeatureRoutes(route, runtime);
  registerDocumentParserTestRoute(route, runtime);
}
