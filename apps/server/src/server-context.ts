import type { LearningPreferences, ServiceSettings, SessionDetail } from '@listening/contracts';
import {
  configuredTextParser,
  materialMediaIds,
  resolveExerciseVersionId,
  runtimeRecordDecoders,
  MEDIA_TOOLS,
  resolveMediaTool,
  hasLocalAlignment,
  type Runtime,
} from '@listening/runtime';
import { createDefaultTextParser } from '@listening/materials';

export interface RequestActivity {
  updateReservedUntil?: number;
  activeWrites: Set<string>;
  activeHandlers: Set<string>;
}
export interface ServerContext {
  runtime: Runtime;
  parser: ReturnType<typeof configuredTextParser>;
  activity: RequestActivity;
  enrichSession(detail: SessionDetail): SessionDetail & { mediaId: string | null | undefined };
  exerciseVersionId(id: string): string;
  settings(): ReturnType<typeof readSettingsView>;
}
export const defaultPreferences: LearningPreferences = {
  playbackRate: 1,
  reviewBatchSize: 20,
  defaultClozeRatio: 0.2,
  autoSave: true,
};
export function readSettingsView(runtime: Runtime): ServiceSettings {
  return {
    preferences: {
      ...defaultPreferences,
      ...runtime.store.get('preferences', 'local', runtimeRecordDecoders.preferences),
    },
    runtime: {
      ffmpegAvailable: MEDIA_TOOLS.every((tool) => resolveMediaTool(tool, runtime.dir)),
      ...(runtime.desktop ? { localAlignmentAvailable: hasLocalAlignment(runtime.dir) } : {}),
    },
  };
}
export function createServerContext(runtime: Runtime): ServerContext {
  return {
    runtime,
    parser: configuredTextParser(runtime, createDefaultTextParser()),
    activity: { activeWrites: new Set(), activeHandlers: new Set() },
    enrichSession: (detail) => ({
      ...detail,
      mediaId: materialMediaIds(runtime, [detail.exercise.materialId]).get(
        detail.exercise.materialId,
      ),
    }),
    exerciseVersionId: (id) => resolveExerciseVersionId(runtime, id),
    settings: () => readSettingsView(runtime),
  };
}
