import { join, dirname, resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export { dataDirectory } from '@listening/platform';
export {
  defaultModelSettings,
  featureModelStatus,
  getModelSettingsView,
  modelFeatureReferences,
  readModelSettings,
  resolveFeatureModel,
  saveModelSettings,
  validateModelFeatureAssignments,
} from './model-settings.js';
export type {
  LegacyProviderValue,
  ModelFeatureStatus,
  ModelFeatureReference,
  ResolvedFeatureModelBase,
  ResolvedSpeechFeatureModel,
  ResolvedTextFeatureModel,
} from './model-settings.js';

declare const __LISTENING_STATIC_BACKEND__: boolean | undefined;

export function projectRoot(): string {
  if (typeof __LISTENING_STATIC_BACKEND__ !== 'undefined' && __LISTENING_STATIC_BACKEND__) {
    return fileURLToPath(new URL('..', import.meta.url));
  }
  let dir = dirname(fileURLToPath(import.meta.url));
  while (dirname(dir) !== dir) {
    if (existsSync(join(dir, 'package.json'))) {
      try {
        if (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name === 'listening')
          return dir;
      } catch {}
    }
    dir = dirname(dir);
  }
  return process.cwd();
}
export function ensureDataDir(dir: string): void {
  for (const sub of ['', 'media', 'documents', 'backups', 'restores', 'tmp'])
    mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
}
