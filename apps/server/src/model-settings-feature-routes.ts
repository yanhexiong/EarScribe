import { readModelSettings, type Runtime } from '@listening/runtime';
import type { RouteRegistrar } from './route-adapter.js';
import { markRequestCommitted } from './request-scope.js';
import {
  documentParserSchema,
  featureUpdateSchema,
  type DocumentParserInput,
  type FeatureUpdateInput,
} from './model-settings-schemas.js';
import { saveSettings } from './model-settings-shared.js';

export function registerModelFeatureRoutes(route: RouteRegistrar, runtime: Runtime): void {
  route('PUT', '/settings/features', (request) => {
    const input: FeatureUpdateInput = featureUpdateSchema.parse(request.body ?? {});
    const settings = readModelSettings(runtime.dir);
    const view = saveSettings(runtime.dir, { ...settings, features: input.features });
    markRequestCommitted(request);
    return view;
  });

  route('PUT', '/settings/document-parser', (request) => {
    const input: DocumentParserInput = documentParserSchema.parse(request.body ?? {});
    const settings = readModelSettings(runtime.dir);
    const apiKey =
      input.apiKey !== undefined
        ? input.apiKey
        : input.clearApiKey === true
          ? ''
          : settings.documentParser.apiKey;
    const view = saveSettings(runtime.dir, {
      ...settings,
      documentParser: { baseURL: input.baseURL, model: input.model, apiKey },
    });
    markRequestCommitted(request);
    return view;
  });
}
