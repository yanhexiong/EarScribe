import { decodeShortcutOverrides } from '@listening/contracts';
import { z } from 'zod';
import type { RouteRegistrar } from './route-adapter.js';
import type { ServerContext } from './server-context.js';
import { body, failure } from './server-route-input.js';
import { isLocalRequest } from './server-access.js';

export const learningPreferencesSchema = z
  .object({
    playbackRate: z.number().min(0.5).max(2),
    reviewBatchSize: z.number().int().min(1).max(100),
    defaultClozeRatio: z.number().min(0.05).max(0.6),
    autoSave: z.boolean(),
  })
  .strict();

export function registerSettingsRoutes(
  route: RouteRegistrar,
  context: ServerContext,
  desktop = false,
): void {
  const { store } = context.runtime;
  const { settings } = context;
  const view = (request: Parameters<typeof isLocalRequest>[0]) => ({
    ...settings(),
    ...(desktop && isLocalRequest(request)
      ? { desktop: { dataDirectory: context.runtime.dir } }
      : {}),
  });
  route(
    'GET',
    '/settings/shortcuts',
    () => decodeShortcutOverrides(store.get('shortcuts', 'local')) ?? {},
  );
  route('PUT', '/settings/shortcuts', (request) => {
    const overrides = decodeShortcutOverrides(body(request));
    if (!overrides) failure(400, '快捷键设置包含无效或冲突的绑定。');
    store.put('shortcuts', 'local', overrides);
    return overrides;
  });
  route('GET', '/settings', view);
  route('PATCH', '/settings', (request) => {
    const input = body(request);
    if (Object.hasOwn(input, 'providers')) failure(400, '服务商设置已迁移，请使用模型设置接口');
    if (input.preferences) {
      const prefs = learningPreferencesSchema.partial().parse(input.preferences);
      store.put('preferences', 'local', { ...settings().preferences, ...prefs });
    }
    return view(request);
  });
}
