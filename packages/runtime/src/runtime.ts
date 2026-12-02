import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEmptyState, type AppState, type LearningPreferences } from '@listening/contracts';
import {
  ListeningApplication,
  LibraryApplication,
  createFsrsScheduler,
  createLibraryLinguisticAnalyzer,
  deriveStatsFromProjection,
  type StatisticsReadPort,
} from '@listening/domain';
import { englishSpellChecker } from '@listening/materials';
import { SqliteStore, createSqliteStatisticsReadModel } from '@listening/storage';
import { ensureDataDir, dataDirectory } from './config.js';
import { JobQueue } from './jobs.js';
import { BackupService } from './backup.js';
import { runtimeRecordDecoders } from './record-codecs/index.js';
import { createHistoryIndex } from './history-index/index.js';
import { createSqliteTargetEvidenceSource } from './target-evidence.js';
import { createAlignmentRecordHooks } from './alignment-record-hooks.js';
import { createDerivedDefinitions } from './derived-data.js';
import { ensureDerivedRebuildJob } from './derived-rebuild-jobs.js';
export async function createRuntime(
  dir = dataDirectory(),
  options: { desktop?: boolean; initialPreferences?: LearningPreferences } = {},
) {
  ensureDataDir(dir);
  const spellChecker = englishSpellChecker();
  const linguistics = createLibraryLinguisticAnalyzer({
    correct: (word) => spellChecker.correct(word),
  });
  const history = createHistoryIndex();
  const store = new SqliteStore<AppState>(
    join(dir, 'listening.sqlite'),
    () =>
      createEmptyState({
        id: 'local',
        timeZone: 'Asia/Shanghai',
        createdAt: new Date().toISOString(),
      }),
    {
      recordDecoders: runtimeRecordDecoders,
      initializeFreshDerived: options.desktop,
      initialRecords: options.initialPreferences
        ? [{ collection: 'preferences', id: 'local', value: options.initialPreferences }]
        : [],
      derivedDefinitions: createDerivedDefinitions(linguistics),
      ...createAlignmentRecordHooks(),
    },
  );
  const targetEvidenceSource = createSqliteTargetEvidenceSource(store.db, linguistics);
  const statisticsReadModel = createSqliteStatisticsReadModel(store.db);
  store.transaction(() => {
    const marker = store.get('maintenance', 'active', runtimeRecordDecoders.maintenance);
    if (
      typeof marker?.processId === 'number' &&
      Number.isSafeInteger(marker.processId) &&
      marker.processId > 0
    ) {
      try {
        process.kill(marker.processId, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH')
          store.remove('maintenance', 'active');
      }
    }
  });
  const app = new ListeningApplication({
    unitOfWork: store,
    clock: { now: () => new Date().toISOString() },
    ids: { next: (kind) => kind + '_' + randomUUID() },
    scheduler: createFsrsScheduler(),
    linguistics,
    targetEvidenceSource,
    statisticsRead: {
      getStats: (query, now) =>
        store.readTransaction(() => {
          store.derivedRegistry.requireReady(store.db, ['statistics']);
          return deriveStatsFromProjection(query, statisticsReadModel.load(query, now));
        }),
    } satisfies StatisticsReadPort,
    errorHistory: {
      getGroups: (query) =>
        store.readTransaction(() => {
          store.derivedRegistry.requireReady(store.db, ['history']);
          return history.getGroups(store.db, query);
        }),
      getGroupsForKeys: (learnerId, keys) =>
        store.readTransaction(() => {
          store.derivedRegistry.requireReady(store.db, ['history']);
          return history.getGroupsForKeys(store.db, learnerId, keys);
        }),
    },
    learnerId: 'local',
  });
  const library = new LibraryApplication({
    unitOfWork: store,
    clock: { now: () => new Date().toISOString() },
    ids: { next: (kind) => kind + '_' + randomUUID() },
    learnerId: 'local',
  });
  const runtime = {
    dir,
    desktop: options.desktop === true,
    store,
    derivedRegistry: store.derivedRegistry,
    targetEvidenceSource,
    app,
    library,
    jobs: new JobQueue(store),
    backups: new BackupService(dir, store),
  };
  ensureDerivedRebuildJob(runtime);
  return runtime;
}
export type Runtime = Awaited<ReturnType<typeof createRuntime>>;
