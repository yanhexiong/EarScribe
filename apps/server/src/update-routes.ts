import { join } from 'node:path';
import { z } from 'zod';
import { AppUpdates } from '@listening/runtime';
import type { Distribution } from '@listening/contracts';
import type { RouteRegistrar } from './route-adapter.js';
import type { ServerContext } from './server-context.js';
import { HttpFailure } from './http-failure.js';

const commands = z.strictObject({
  action: z.enum([
    'status',
    'check',
    'auto',
    'preferences',
    'download',
    'cancel',
    'prepare',
    'reserve',
    'release',
  ]),
  tag: z.string().max(104).optional(),
  preferences: z.unknown().optional(),
});
export function registerUpdateRoutes(route: RouteRegistrar, context: ServerContext) {
  const { runtime, activity } = context;
  const web = new AppUpdates({
    dir: runtime.dir,
    stateDir: join(runtime.dir, 'settings'),
    mode: 'web',
  });
  const key = process.env.LISTENING_UPDATER_KEY;
  const mode = process.env.LISTENING_UPDATER_MODE as Distribution;
  const native =
    runtime.desktop &&
    key &&
    ['windows-nsis', 'windows-portable-debug', 'dev'].includes(mode) &&
    process.env.LISTENING_UPDATER_CONFIG &&
    process.env.LISTENING_UPDATER_STAGE
      ? new AppUpdates({
          dir: runtime.dir,
          stateDir: process.env.LISTENING_UPDATER_CONFIG,
          stage: process.env.LISTENING_UPDATER_STAGE,
          mode,
        })
      : null;
  route('GET', '/updates', () => web.status);
  route('POST', '/updates/check', (r) =>
    web.check(z.strictObject({ manual: z.boolean() }).parse(r.body).manual),
  );
  route('PUT', '/updates/preferences', (r) => web.preferences(r.body));
  if (native)
    route('POST', '/updates/native', async (r) => {
      if (r.headers['x-earscribe-host'] !== key || r.headers.origin)
        throw new HttpFailure(403, 'Forbidden');
      const cmd = commands.parse(r.body);
      switch (cmd.action) {
        case 'status':
          return native.status;
        case 'auto':
        case 'check':
          return native.check(cmd.action === 'check');
        case 'preferences':
          return native.preferences(cmd.preferences);
        case 'download':
          return native.download(cmd.tag ?? '');
        case 'cancel':
          return native.cancel();
        case 'prepare':
          return native.handoff(cmd.tag ?? '');
        case 'reserve': {
          native.handoff(cmd.tag ?? '');
          if (
            [...activity.activeWrites].some((id) => id !== r.id) ||
            runtime.store.get('maintenance', 'active') ||
            runtime.jobs
              .listSummaries()
              .some((t) => t.status === 'running' || t.status === 'queued')
          )
            throw new HttpFailure(409, 'busy');
          activity.updateReservedUntil = Date.now() + 30000;
          return true;
        }
        case 'release':
          activity.updateReservedUntil = 0;
          return true;
      }
    });
}
