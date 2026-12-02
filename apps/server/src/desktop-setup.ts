import { z } from 'zod';
import { INFERENCE_PROFILES } from '@listening/contracts';
import {
  MEDIA_TOOLS,
  resolveMediaTool,
  localSpeechConfiguration,
  queueComponentInstall,
  queueLocalRuntimeInstall,
  installedRuntimePath,
  supportedRuntimePlatform,
  readLocalInferenceSettings,
  saveLocalInferenceSettings,
  type Runtime,
} from '@listening/runtime';
import { learningPreferencesSchema } from './settings-routes.js';

const actionSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/),
    preferences: learningPreferencesSchema.optional().nullable(),
    media: z.boolean(),
    localRuntime: z.boolean(),
    runtimeProfiles: z.array(z.enum(INFERENCE_PROFILES)).max(INFERENCE_PROFILES.length).optional(),
  })
  .strict();
type SetupAction = z.infer<typeof actionSchema>;

export function readDesktopSetup(launch: boolean, env = process.env) {
  if (!launch || env.LISTENING_DESKTOP !== '1') return { desktop: false };
  const raw = env.LISTENING_DESKTOP_INITIAL_ACTION;
  const setup = raw ? actionSchema.parse(JSON.parse(raw)) : undefined;
  return { desktop: true, setup, initialPreferences: setup?.preferences ?? undefined };
}

export async function applyDesktopSetup(runtime: Runtime, setup: SetupAction) {
  const { store } = runtime;
  if (store.get('desktopSetupActions', setup.id)) return;
  const media = setup.media && !MEDIA_TOOLS.every((tool) => resolveMediaTool(tool, runtime.dir));
  const speech = setup.localRuntime && !(await localSpeechConfiguration()).configured;
  const selected = setup.localRuntime
    ? (setup.runtimeProfiles ?? []).filter((profile) => supportedRuntimePlatform(profile))
    : [];
  if (selected.length) {
    const current = readLocalInferenceSettings(runtime.dir);
    saveLocalInferenceSettings(runtime.dir, {
      ...current,
      selectedProfiles: [...new Set([...current.selectedProfiles, ...selected])],
    });
  }
  store.transaction(() => {
    if (store.get('desktopSetupActions', setup.id)) return;
    if (media) queueComponentInstall(runtime, 'ffmpeg');
    for (const profile of selected)
      if (!installedRuntimePath(profile)) queueLocalRuntimeInstall(runtime, profile);
    if (speech && !selected.length) queueComponentInstall(runtime, 'local-runtime');
    store.put('desktopSetupActions', setup.id, { queuedAt: new Date().toISOString() });
  });
}
