import type {
  AppState,
  Bookshelf,
  BookshelfDetail,
  BookshelfSummary,
  Clock,
  CollectionCategory,
  CreateShelfInput,
  DailyPlan,
  DailyPlanSettings,
  DailyPlanTask,
  DailyPlanTaskView,
  DailyPlanView,
  EntityId,
  ExerciseVersion,
  IdGenerator,
  IdKind,
  LibraryApplicationPort,
  LibraryMaterialOption,
  LibraryState,
  MaterialRevision,
  ShelfEntry,
  ShelfEntryView,
  ShelfKind,
  StudySession,
  UnitOfWork,
  StateQuery,
} from '@listening/contracts';
import {
  COLLECTION_CATEGORIES,
  COLLECTION_COVER_STYLES,
  WORKLOAD_DEFAULTS,
  WORKLOAD_PRESETS,
  DAILY_REVIEW_MAX,
  DAILY_DICTATION_MAX,
} from '@listening/contracts';
import { conflict, expectVersion, invalid, notFound } from './errors.js';

export interface LibraryApplicationDependencies {
  unitOfWork: UnitOfWork;
  clock: Clock;
  ids: IdGenerator;
  learnerId: string;
}

const DEFAULT_SETTINGS: Omit<DailyPlanSettings, 'version'> = {
  dailyMinutes: 20,
  shelfIds: [],
  includeReviews: true,
  prioritizeOverdueErrors: true,
  workloadPreset: 'standard',
  ...WORKLOAD_DEFAULTS.standard,
};

export class LibraryApplication implements LibraryApplicationPort {
  constructor(private readonly deps: LibraryApplicationDependencies) {}

  listShelves(): BookshelfSummary[] {
    return this.read(
      (state, library) =>
        library.shelves
          .filter((shelf) => shelf.learnerId === this.deps.learnerId)
          .sort(compareShelves)
          .map((shelf) => this.shelfSummary(state, library, shelf)),
      { aggregate: 'library', learnerId: this.deps.learnerId, view: 'shelves' },
    );
  }

  getShelf(id: EntityId): BookshelfDetail {
    return this.read(
      (state, library) => this.shelfDetail(state, library, this.shelf(library, id)),
      {
        aggregate: 'library',
        learnerId: this.deps.learnerId,
        view: 'shelf',
        shelfId: id,
      },
    );
  }

  createShelf(input: Parameters<LibraryApplicationPort['createShelf']>[0]): BookshelfDetail {
    return this.write(
      (state, library) => {
        const now = this.now();
        const shelf: Bookshelf = {
          id: this.id('shelf'),
          learnerId: this.deps.learnerId,
          title: requiredText(input.title, 'title'),
          ...collectionSettings(input),
          description: optionalText(input.description),
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        library.shelves.push(shelf);
        return this.shelfDetail(state, library, shelf);
      },
      { aggregate: 'creation', learnerId: this.deps.learnerId },
    );
  }

  updateShelf(
    id: EntityId,
    input: Parameters<LibraryApplicationPort['updateShelf']>[1],
  ): BookshelfDetail {
    return this.write(
      (state, library) => {
        const shelf = this.shelf(library, id);
        expectVersion('shelf', shelf.id, input.expectedVersion, shelf.version);
        shelf.title = requiredText(input.title, 'title');
        Object.assign(shelf, collectionSettings(input, shelf));
        shelf.description = optionalText(input.description);
        shelf.version += 1;
        shelf.updatedAt = this.now();
        return this.shelfDetail(state, library, shelf);
      },
      { aggregate: 'library', learnerId: this.deps.learnerId, view: 'shelf', shelfId: id },
    );
  }

  attachImportedMaterial(
    shelfId: EntityId,
    materialId: EntityId,
    sections: readonly string[] = [],
  ): void {
    this.write(
      (state, library) => {
        const shelf = this.shelf(library, shelfId);
        const material = state.materials.find(
          (item) =>
            item.id === materialId && item.learnerId === shelf.learnerId && !item.archivedAt,
        );
        if (!material) notFound('material', materialId);
        const revisions = state.materialRevisions.filter(
          (item) => item.materialId === materialId && this.isPublishedRevision(item),
        );
        const revision = revisions.sort(
          (left, right) => left.revisionNumber - right.revisionNumber,
        )[0];
        if (
          library.entries.some(
            (entry) =>
              entry.shelfId === shelf.id &&
              (entry.importedMaterialId === materialId ||
                revisions.some((item) => item.id === entry.materialRevisionId)),
          )
        )
          return;
        let parentId: EntityId | null = null;
        for (const title of sections) {
          const siblings = this.siblingEntries(library, shelf.id, parentId);
          const section = siblings.find(
            (entry) => entry.kind === 'section' && entry.title === title,
          );
          if (section) parentId = section.id;
          else {
            const id = this.id('shelf_entry');
            library.entries.push({
              id,
              shelfId,
              parentId,
              position: siblings.length,
              title,
              kind: 'section',
              materialRevisionId: null,
              exerciseVersionId: null,
              createdAt: this.now(),
            });
            parentId = id;
          }
        }
        library.entries.push({
          id: this.id('shelf_entry'),
          shelfId,
          parentId,
          position: this.siblingEntries(library, shelf.id, parentId).length,
          title: material.title,
          kind: 'unit',
          importedMaterialId: material.id,
          materialRevisionId: revision?.id ?? null,
          exerciseVersionId: revision
            ? (this.readyExercises(state, revision)[0]?.id ?? null)
            : null,
          createdAt: this.now(),
        });
        this.bumpShelf(shelf);
      },
      { aggregate: 'library', learnerId: this.deps.learnerId, view: 'shelf', shelfId, materialId },
    );
  }

  removeShelf(id: EntityId, expectedVersion: number): void {
    this.write(
      (_state, library) => {
        const shelf = this.shelf(library, id);
        expectVersion('shelf', shelf.id, expectedVersion, shelf.version);
        library.shelves = library.shelves.filter((item) => item.id !== shelf.id);
        library.entries = library.entries.filter((entry) => entry.shelfId !== shelf.id);
        for (const settings of Object.values(library.settings)) {
          if (settings.shelfIds.includes(shelf.id)) {
            settings.shelfIds = settings.shelfIds.filter((shelfId) => shelfId !== shelf.id);
            settings.version += 1;
          }
        }
      },
      { aggregate: 'library', learnerId: this.deps.learnerId, view: 'shelf', shelfId: id },
    );
  }

  listMaterialOptions(): LibraryMaterialOption[] {
    return this.read(
      (state) => {
        const materials = state.materials
          .filter((material) => material.learnerId === this.deps.learnerId && !material.archivedAt)
          .sort(
            (left, right) =>
              left.title.localeCompare(right.title) || left.id.localeCompare(right.id),
          );
        const options: LibraryMaterialOption[] = [];
        for (const material of materials) {
          const revisions = state.materialRevisions
            .filter(
              (revision) =>
                revision.materialId === material.id &&
                revision.status === 'ready' &&
                revision.publishedAt !== null &&
                revision.archivedAt === null,
            )
            .sort(
              (left, right) =>
                left.revisionNumber - right.revisionNumber || left.id.localeCompare(right.id),
            );
          for (const revision of revisions) {
            options.push({
              materialId: material.id,
              materialTitle: material.title,
              revisionId: revision.id,
              revisionNumber: revision.revisionNumber,
              exercises: this.readyExercises(state, revision).map((version) => ({
                id: version.id,
                title: version.title,
              })),
            });
          }
        }
        return options;
      },
      { aggregate: 'library', learnerId: this.deps.learnerId, view: 'materialOptions' },
    );
  }

  addEntry(
    shelfId: EntityId,
    input: Parameters<LibraryApplicationPort['addEntry']>[1],
  ): BookshelfDetail {
    return this.write(
      (state, library) => {
        const shelf = this.shelf(library, shelfId);
        expectVersion('shelf', shelf.id, input.expectedVersion, shelf.version);
        const parentId = input.parentId ?? null;
        this.validateParent(library, shelf.id, parentId, null);
        const title = requiredText(input.title, 'title');
        let revisionId: EntityId | null = null;
        let exerciseVersionId: EntityId | null = null;
        if (input.kind === 'section') {
          if (input.materialRevisionId !== undefined || input.exerciseVersionId !== undefined)
            invalid('Sections cannot reference learning materials or exercises', {
              entity: 'shelf_entry',
            });
        } else {
          if (input.kind !== 'unit')
            invalid('Entry kind must be section or unit', { field: 'kind' });
          if (!input.materialRevisionId)
            invalid('A learning unit must select a published material revision', {
              entity: 'shelf_entry',
              field: 'materialRevisionId',
            });
          const revision = this.requireReadyRevision(state, input.materialRevisionId);
          revisionId = revision.id;
          if (input.exerciseVersionId) {
            exerciseVersionId = this.requireReadyExercise(
              state,
              revision,
              input.exerciseVersionId,
            ).id;
          }
          this.assertUniqueUnit(library, shelf.id, revisionId, exerciseVersionId);
        }
        const entry: ShelfEntry = {
          id: this.id('shelf_entry'),
          shelfId: shelf.id,
          parentId,
          position: this.siblingEntries(library, shelf.id, parentId).length,
          title,
          kind: input.kind,
          materialRevisionId: revisionId,
          exerciseVersionId,
          createdAt: this.now(),
        };
        library.entries.push(entry);
        this.bumpShelf(shelf);
        return this.shelfDetail(state, library, shelf);
      },
      {
        aggregate: 'library',
        learnerId: this.deps.learnerId,
        view: 'shelf',
        shelfId,
        materialRevisionId: input.materialRevisionId,
        exerciseVersionId: input.exerciseVersionId ?? undefined,
      },
    );
  }

  updateEntry(
    shelfId: EntityId,
    entryId: EntityId,
    input: Parameters<LibraryApplicationPort['updateEntry']>[2],
  ): BookshelfDetail {
    return this.write(
      (state, library) => {
        const shelf = this.shelf(library, shelfId);
        expectVersion('shelf', shelf.id, input.expectedVersion, shelf.version);
        const entry = this.entry(library, shelf.id, entryId);
        if (input.title !== undefined) entry.title = requiredText(input.title, 'title');

        const hasParent = Object.prototype.hasOwnProperty.call(input, 'parentId');
        const nextParentId = hasParent ? (input.parentId ?? null) : entry.parentId;
        if (hasParent) this.validateParent(library, shelf.id, nextParentId, entry.id);
        const moving = nextParentId !== entry.parentId;
        if (moving || input.position !== undefined) {
          const sourceParentId = entry.parentId;
          const siblings = this.siblingEntries(library, shelf.id, nextParentId).filter(
            (candidate) => candidate.id !== entry.id,
          );
          const requestedPosition = input.position ?? (moving ? siblings.length : entry.position);
          if (
            !Number.isInteger(requestedPosition) ||
            requestedPosition < 0 ||
            requestedPosition > siblings.length
          ) {
            invalid('Entry position must be an integer within its sibling list', {
              entity: 'shelf_entry',
              entityId: entry.id,
              field: 'position',
            });
          }
          siblings.splice(requestedPosition, 0, entry);
          entry.parentId = nextParentId;
          this.reindex(siblings);
          if (moving) this.reindex(this.siblingEntries(library, shelf.id, sourceParentId));
        }

        if (Object.prototype.hasOwnProperty.call(input, 'exerciseVersionId')) {
          if (entry.kind !== 'unit' || entry.materialRevisionId === null)
            invalid('Only a learning unit can select an exercise', {
              entity: 'shelf_entry',
              entityId: entry.id,
            });
          const nextExerciseId = input.exerciseVersionId ?? null;
          const nextExercise = nextExerciseId
            ? this.requireReadyExercise(
                state,
                this.requireReadyRevision(state, entry.materialRevisionId),
                nextExerciseId,
              )
            : null;
          this.assertUniqueUnit(
            library,
            shelf.id,
            entry.materialRevisionId,
            nextExercise?.id ?? null,
            entry.id,
          );
          entry.exerciseVersionId = nextExercise?.id ?? null;
        }

        this.bumpShelf(shelf);
        return this.shelfDetail(state, library, shelf);
      },
      {
        aggregate: 'library',
        learnerId: this.deps.learnerId,
        view: 'shelf',
        shelfId,
        exerciseVersionId: input.exerciseVersionId ?? undefined,
      },
    );
  }

  removeEntry(shelfId: EntityId, entryId: EntityId, expectedVersion: number): BookshelfDetail {
    return this.write(
      (state, library) => {
        const shelf = this.shelf(library, shelfId);
        expectVersion('shelf', shelf.id, expectedVersion, shelf.version);
        const entry = this.entry(library, shelf.id, entryId);
        if (
          entry.kind === 'section' &&
          library.entries.some(
            (candidate) => candidate.shelfId === shelf.id && candidate.parentId === entry.id,
          )
        ) {
          conflict('A section containing entries cannot be removed', {
            entity: 'shelf_entry',
            entityId: entry.id,
          });
        }
        library.entries = library.entries.filter((candidate) => candidate.id !== entry.id);
        this.reindex(this.siblingEntries(library, shelf.id, entry.parentId));
        this.bumpShelf(shelf);
        return this.shelfDetail(state, library, shelf);
      },
      { aggregate: 'library', learnerId: this.deps.learnerId, view: 'shelf', shelfId },
    );
  }

  getPlanSettings(): DailyPlanSettings {
    return this.read((_state, library) => this.settings(library), {
      aggregate: 'library',
      learnerId: this.deps.learnerId,
      view: 'settings',
    });
  }

  updatePlanSettings(
    input: Parameters<LibraryApplicationPort['updatePlanSettings']>[0],
  ): DailyPlanSettings {
    return this.write(
      (_state, library) => {
        const current = this.settings(library);
        expectVersion(
          'daily_plan_settings',
          this.deps.learnerId,
          input.expectedVersion,
          current.version,
        );
        const dailyMinutes = input.dailyMinutes ?? current.dailyMinutes;
        const shelfIds = input.shelfIds ?? current.shelfIds;
        const includeReviews = input.includeReviews ?? current.includeReviews;
        const prioritizeOverdueErrors =
          input.prioritizeOverdueErrors ?? current.prioritizeOverdueErrors;
        validateDailyMinutes(dailyMinutes);
        if (!Array.isArray(shelfIds) || shelfIds.some((id) => typeof id !== 'string' || !id))
          invalid('Shelf selection must contain shelf ids', { field: 'shelfIds' });
        if (new Set(shelfIds).size !== shelfIds.length)
          invalid('Shelf selection cannot contain duplicates', { field: 'shelfIds' });
        if (input.shelfIds) for (const shelfId of shelfIds) this.shelf(library, shelfId);
        if (typeof includeReviews !== 'boolean')
          invalid('includeReviews must be boolean', { field: 'includeReviews' });
        if (typeof prioritizeOverdueErrors !== 'boolean')
          invalid('prioritizeOverdueErrors must be boolean', { field: 'prioritizeOverdueErrors' });
        validateWorkloadCount(input.dailyReviewCount, DAILY_REVIEW_MAX, 'dailyReviewCount');
        validateWorkloadCount(
          input.dailyDictationCount,
          DAILY_DICTATION_MAX,
          'dailyDictationCount',
        );
        const changesCounts =
          input.dailyReviewCount !== undefined || input.dailyDictationCount !== undefined;
        const workloadPreset =
          input.workloadPreset ?? (changesCounts ? 'custom' : current.workloadPreset);
        if (!WORKLOAD_PRESETS.includes(workloadPreset))
          invalid('Unknown workload preset', { field: 'workloadPreset' });
        const counts =
          workloadPreset === 'custom'
            ? {
                dailyReviewCount: input.dailyReviewCount ?? current.dailyReviewCount,
                dailyDictationCount: input.dailyDictationCount ?? current.dailyDictationCount,
              }
            : WORKLOAD_DEFAULTS[workloadPreset];
        const next: DailyPlanSettings = {
          version: current.version + 1,
          dailyMinutes,
          shelfIds: [...shelfIds],
          includeReviews,
          prioritizeOverdueErrors,
          workloadPreset,
          ...counts,
        };
        const stored = library.settings[this.deps.learnerId];
        // Legacy clients that only send a minute goal keep the original scheduling rules.
        const countBased =
          input.workloadPreset !== undefined ||
          changesCounts ||
          (stored ? 'workloadPreset' in stored : input.dailyMinutes === undefined);
        library.settings[this.deps.learnerId] = countBased
          ? next
          : {
              version: next.version,
              dailyMinutes,
              shelfIds: [...shelfIds],
              includeReviews,
              prioritizeOverdueErrors,
            };
        return copySettings(next);
      },
      {
        aggregate: 'library',
        learnerId: this.deps.learnerId,
        view: 'settings',
        shelfIds: input.shelfIds,
      },
    );
  }

  getTodayPlan(): DailyPlanView {
    const now = this.now();
    const current = this.read(
      (state, library) => {
        const plan = this.planForDate(library, this.today(state, now));
        return plan && (plan.settingsVersion ?? 0) === this.settings(library).version
          ? this.planView(state, library, plan)
          : null;
      },
      { aggregate: 'library', learnerId: this.deps.learnerId, view: 'today', now },
    );
    return current ?? this.scheduleTodayPlan({}, now);
  }

  generateTodayPlan(
    input: Parameters<LibraryApplicationPort['generateTodayPlan']>[0] = {},
  ): DailyPlanView {
    return this.scheduleTodayPlan(input, this.now());
  }

  private planForDate(library: LibraryState, date: string): DailyPlan | undefined {
    return library.plans.find(
      (candidate) => candidate.learnerId === this.deps.learnerId && candidate.date === date,
    );
  }

  private scheduleTodayPlan(
    input: { regenerate?: boolean; expectedVersion?: number },
    queryNow: string,
  ): DailyPlanView {
    return this.deps.unitOfWork.run(
      (state) => {
        this.requireLearner(state);
        const library = (state.library ??= emptyLibrary());
        const date = this.today(state, queryNow);
        const existing = this.planForDate(library, date);
        const settings = this.settings(library);
        const refresh = existing && (existing.settingsVersion ?? 0) !== settings.version;
        if (existing && !input.regenerate && !refresh)
          return this.planView(state, library, existing);
        if (existing && input.regenerate) {
          if (input.expectedVersion === undefined)
            invalid('Regenerating a daily plan requires its expected version', {
              entity: 'daily_plan',
              entityId: existing.id,
              field: 'expectedVersion',
            });
          expectVersion('daily_plan', existing.id, input.expectedVersion, existing.version);
        }

        const countBased = this.countBasedSettings(library);
        const shelves = this.selectedShelves(library, settings);
        const preserved = existing
          ? existing.tasks.filter((task) => this.hasStartedOrCompleted(state, task))
          : [];
        const tasks = [...preserved];
        const addTask = (task: Omit<DailyPlanTask, 'id'>) => {
          const prior = existing?.tasks.find(
            (candidate) =>
              candidate.kind === task.kind &&
              candidate.shelfId === task.shelfId &&
              candidate.entryId === task.entryId &&
              candidate.exerciseVersionId === task.exerciseVersionId &&
              candidate.reviewCardId === task.reviewCardId &&
              candidate.reviewCardVersion === task.reviewCardVersion,
          );
          tasks.push({ ...task, id: prior?.id ?? this.id('daily_plan_task') });
        };
        const existingCards = new Set(preserved.map((task) => task.reviewCardId).filter(isString));
        const existingExercises = new Set(
          preserved
            .filter((task) => task.kind === 'study')
            .map((task) => task.exerciseVersionId)
            .filter(isString),
        );
        const seenExerciseIds = new Set(
          state.exerciseVersions
            .filter((version) => existingExercises.has(version.id))
            .map((version) => version.exerciseId),
        );
        let plannedMinutes = tasks.reduce((total, task) => total + task.estimatedMinutes, 0);
        const dictationQuotaReached = () =>
          countBased && existingExercises.size >= settings.dailyDictationCount;
        const fitsStudyBudget = (minutes: number) =>
          countBased || tasks.length === 0 || plannedMinutes + minutes <= settings.dailyMinutes;

        if (
          settings.includeReviews &&
          (!countBased || existingCards.size < settings.dailyReviewCount)
        ) {
          for (const due of this.dueCards(
            state,
            shelves,
            queryNow,
            settings.shelfIds.length === 0,
            settings.prioritizeOverdueErrors,
          )) {
            if (countBased && existingCards.size >= settings.dailyReviewCount) break;
            if (!countBased && plannedMinutes + 1 > settings.dailyMinutes) break;
            if (existingCards.has(due.card.id)) continue;
            addTask({
              kind: 'review',
              title: `复习：${due.materialTitle}`,
              shelfId: due.shelfId,
              entryId: due.entryId,
              exerciseVersionId: null,
              reviewCardId: due.card.id,
              reviewCardVersion: due.card.version,
              estimatedMinutes: 1,
            });
            existingCards.add(due.card.id);
            plannedMinutes += 1;
          }
        }

        const addStudy = (
          version: ExerciseVersion,
          title: string,
          estimate: number,
          shelfId: EntityId | null,
          entryId: EntityId | null,
        ) => {
          addTask({
            kind: 'study',
            title,
            shelfId,
            entryId,
            exerciseVersionId: version.id,
            reviewCardId: null,
            reviewCardVersion: null,
            estimatedMinutes: estimate,
          });
          existingExercises.add(version.id);
          seenExerciseIds.add(version.exerciseId);
          plannedMinutes += estimate;
        };
        for (const { shelf, entries } of shelves) {
          for (const entry of entries) {
            if (dictationQuotaReached()) break;
            if (entry.kind !== 'unit') continue;
            const resolved = this.resolveEntry(state, entry);
            if (resolved.availability !== 'ready' || !resolved.exerciseVersion) continue;
            if (existingExercises.has(resolved.exerciseVersion.id)) continue;
            if (this.hasCompletedSession(state, resolved.exerciseVersion.id)) continue;
            const estimate = resolved.estimatedMinutes;
            if (!fitsStudyBudget(estimate)) break;
            addStudy(resolved.exerciseVersion, entry.title, estimate, shelf.id, entry.id);
          }
        }

        if (settings.shelfIds.length === 0 && !dictationQuotaReached() && fitsStudyBudget(1)) {
          const materials = state.materials
            .filter(
              (material) => material.learnerId === this.deps.learnerId && !material.archivedAt,
            )
            .sort(
              (left, right) =>
                left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
            );
          for (const material of materials) {
            if (dictationQuotaReached() || !fitsStudyBudget(1)) break;
            const revisions = state.materialRevisions
              .filter(
                (revision) =>
                  revision.materialId === material.id && this.isPublishedRevision(revision),
              )
              .sort((left, right) => right.revisionNumber - left.revisionNumber);
            const revision = revisions[0];
            if (!revision) continue;
            const latestByExercise = new Map<EntityId, ExerciseVersion>();
            for (const version of this.readyExercises(state, revision)) {
              const previous = latestByExercise.get(version.exerciseId);
              if (!previous || version.versionNumber > previous.versionNumber)
                latestByExercise.set(version.exerciseId, version);
            }
            for (const version of latestByExercise.values()) {
              if (dictationQuotaReached()) break;
              if (
                seenExerciseIds.has(version.exerciseId) ||
                this.hasCompletedSession(state, version.id)
              )
                continue;
              const estimate = estimateUnitMinutes(state, version);
              if (fitsStudyBudget(estimate))
                addStudy(version, version.title || material.title, estimate, null, null);
            }
          }
        }

        const now = queryNow;
        const plan: DailyPlan = existing
          ? {
              ...existing,
              version: existing.version + 1,
              targetMinutes: settings.dailyMinutes,
              settingsVersion: settings.version,
              tasks,
              updatedAt: now,
            }
          : {
              id: this.id('daily_plan'),
              learnerId: this.deps.learnerId,
              date,
              version: 1,
              targetMinutes: settings.dailyMinutes,
              settingsVersion: settings.version,
              tasks,
              createdAt: now,
              updatedAt: now,
            };
        state.stateVersion += 1;
        if (!existing) library.plans.push(plan);
        else Object.assign(existing, plan);
        return this.planView(state, library, plan);
      },
      {
        aggregate: 'library',
        learnerId: this.deps.learnerId,
        view: 'generateToday',
        now: queryNow,
      },
    );
  }

  getStudyTarget(
    shelfId: EntityId,
    entryId: EntityId,
  ): { exerciseVersionId: EntityId; activeSessionId: EntityId | null } {
    return this.read(
      (state, library) => {
        const shelf = this.shelf(library, shelfId);
        const entry = this.entry(library, shelf.id, entryId);
        if (entry.kind !== 'unit')
          invalid('Only a learning unit can be started', {
            entity: 'shelf_entry',
            entityId: entry.id,
          });
        const resolved = this.resolveEntry(state, entry);
        if (resolved.availability !== 'ready' || !resolved.exerciseVersion)
          invalid('This learning unit does not have a ready published exercise', {
            entity: 'shelf_entry',
            entityId: entry.id,
            availability: resolved.availability,
          });
        return {
          exerciseVersionId: resolved.exerciseVersion.id,
          activeSessionId: this.activeSession(state, resolved.exerciseVersion.id)?.id ?? null,
        };
      },
      {
        aggregate: 'library',
        learnerId: this.deps.learnerId,
        view: 'studyTarget',
        shelfId,
        entryId,
      },
    );
  }

  private read<T>(operation: (state: AppState, library: LibraryState) => T, scope: StateQuery): T {
    const state = this.deps.unitOfWork.read(scope);
    this.requireLearner(state);
    return operation(state, state.library ?? emptyLibrary());
  }

  private write<T>(operation: (state: AppState, library: LibraryState) => T, scope: StateQuery): T {
    return this.deps.unitOfWork.run((state) => {
      this.requireLearner(state);
      state.library ??= emptyLibrary();
      const result = operation(state, state.library);
      state.stateVersion += 1;
      return result;
    }, scope);
  }

  private requireLearner(state: AppState): void {
    if (!state.learners.some((learner) => learner.id === this.deps.learnerId))
      notFound('learner', this.deps.learnerId);
  }

  private shelf(library: LibraryState, id: EntityId): Bookshelf {
    const shelf = library.shelves.find(
      (candidate) => candidate.id === id && candidate.learnerId === this.deps.learnerId,
    );
    return shelf ?? notFound('shelf', id);
  }

  private entry(library: LibraryState, shelfId: EntityId, id: EntityId): ShelfEntry {
    const entry = library.entries.find(
      (candidate) => candidate.id === id && candidate.shelfId === shelfId,
    );
    return entry ?? notFound('shelf_entry', id);
  }

  private shelfSummary(state: AppState, library: LibraryState, shelf: Bookshelf): BookshelfSummary {
    const units = library.entries
      .filter((entry) => entry.shelfId === shelf.id && entry.kind === 'unit')
      .map((entry) => this.entryView(state, entry));
    return {
      ...shelf,
      ...collectionSettings({}, shelf),
      unitCount: units.length,
      readyUnitCount: units.filter((entry) => entry.availability === 'ready').length,
      completedUnitCount: units.filter((entry) => entry.completed).length,
    };
  }

  private shelfDetail(state: AppState, library: LibraryState, shelf: Bookshelf): BookshelfDetail {
    return {
      shelf: this.shelfSummary(state, library, shelf),
      entries: this.orderedEntries(library, shelf.id).map((entry) => this.entryView(state, entry)),
    };
  }

  private entryView(state: AppState, entry: ShelfEntry): ShelfEntryView {
    if (entry.kind === 'section') {
      return {
        ...entry,
        materialId: null,
        estimatedMinutes: 0,
        availability: 'section',
        completed: false,
        activeSessionId: null,
      };
    }
    const resolved = this.resolveEntry(state, entry);
    const completed = resolved.exerciseVersion
      ? this.hasCompletedSession(state, resolved.exerciseVersion.id)
      : false;
    const activeSessionId = resolved.exerciseVersion
      ? (this.activeSession(state, resolved.exerciseVersion.id)?.id ?? null)
      : null;
    return {
      ...entry,
      materialId: resolved.materialId,
      estimatedMinutes: resolved.estimatedMinutes,
      availability: resolved.availability,
      completed,
      activeSessionId,
    };
  }

  private resolveEntry(
    state: AppState,
    entry: ShelfEntry,
  ): {
    availability: 'ready' | 'needs_exercise' | 'pending_publication' | 'unavailable';
    materialId: EntityId | null;
    exerciseVersion: ExerciseVersion | null;
    estimatedMinutes: number;
  } {
    if (entry.kind !== 'unit' || entry.materialRevisionId === null) {
      const pending =
        entry.importedMaterialId &&
        state.materials.some(
          (item) =>
            item.id === entry.importedMaterialId &&
            item.learnerId === this.deps.learnerId &&
            !item.archivedAt,
        );
      return {
        availability: pending ? 'pending_publication' : 'unavailable',
        materialId: pending ? entry.importedMaterialId! : null,
        exerciseVersion: null,
        estimatedMinutes: 0,
      };
    }
    const revision = state.materialRevisions.find(
      (candidate) => candidate.id === entry.materialRevisionId,
    );
    if (!revision)
      return {
        availability: 'unavailable',
        materialId: null,
        exerciseVersion: null,
        estimatedMinutes: 0,
      };
    const material = state.materials.find(
      (candidate) =>
        candidate.id === revision.materialId && candidate.learnerId === this.deps.learnerId,
    );
    if (!material || material.archivedAt || !this.isPublishedRevision(revision))
      return {
        availability: 'unavailable',
        materialId: revision.materialId,
        exerciseVersion: null,
        estimatedMinutes: 0,
      };
    if (entry.exerciseVersionId === null)
      return {
        availability: 'needs_exercise',
        materialId: material.id,
        exerciseVersion: null,
        estimatedMinutes: 0,
      };
    const exerciseVersion = this.readyExercises(state, revision).find(
      (candidate) => candidate.id === entry.exerciseVersionId,
    );
    if (!exerciseVersion)
      return {
        availability: 'unavailable',
        materialId: material.id,
        exerciseVersion: null,
        estimatedMinutes: 0,
      };
    return {
      availability: 'ready',
      materialId: material.id,
      exerciseVersion,
      estimatedMinutes: estimateUnitMinutes(state, exerciseVersion),
    };
  }

  private isPublishedRevision(revision: MaterialRevision): boolean {
    return (
      revision.status === 'ready' && revision.publishedAt !== null && revision.archivedAt === null
    );
  }

  private requireReadyRevision(state: AppState, id: EntityId): MaterialRevision {
    const revision = state.materialRevisions.find((candidate) => candidate.id === id);
    if (!revision) notFound('material_revision', id);
    const material = state.materials.find(
      (candidate) =>
        candidate.id === revision.materialId && candidate.learnerId === this.deps.learnerId,
    );
    if (!material || material.archivedAt)
      invalid('Material revision must belong to an available learner material', {
        entity: 'material_revision',
        entityId: revision.id,
      });
    if (!this.isPublishedRevision(revision))
      invalid('A learning unit requires a ready published revision', {
        entity: 'material_revision',
        entityId: revision.id,
      });
    return revision;
  }

  private requireReadyExercise(
    state: AppState,
    revision: MaterialRevision,
    id: EntityId,
  ): ExerciseVersion {
    const exerciseVersion = this.readyExercises(state, revision).find(
      (candidate) => candidate.id === id,
    );
    if (!exerciseVersion)
      invalid('Exercise must be ready, published, and belong to the selected material revision', {
        entity: 'exercise_version',
        entityId: id,
      });
    return exerciseVersion;
  }

  private readyExercises(state: AppState, revision: MaterialRevision): ExerciseVersion[] {
    const material = state.materials.find((candidate) => candidate.id === revision.materialId);
    if (!material || material.learnerId !== this.deps.learnerId || material.archivedAt) return [];
    return state.exerciseVersions
      .filter((version) => {
        if (
          version.materialRevisionId !== revision.id ||
          version.status !== 'ready' ||
          version.publishedAt === null
        )
          return false;
        const exercise = state.exercises.find((candidate) => candidate.id === version.exerciseId);
        return Boolean(
          exercise &&
          exercise.learnerId === this.deps.learnerId &&
          exercise.materialId === material.id &&
          exercise.archivedAt === null,
        );
      })
      .sort(
        (left, right) => left.title.localeCompare(right.title) || left.id.localeCompare(right.id),
      );
  }

  private validateParent(
    library: LibraryState,
    shelfId: EntityId,
    parentId: EntityId | null,
    movingEntryId: EntityId | null,
  ): void {
    if (parentId === null) return;
    const parent = library.entries.find(
      (entry) => entry.id === parentId && entry.shelfId === shelfId,
    );
    if (!parent || parent.kind !== 'section')
      invalid('An entry parent must be a section in the same shelf', {
        entity: 'shelf_entry',
        entityId: parentId,
        field: 'parentId',
      });
    let cursor: ShelfEntry | undefined = parent;
    const visited = new Set<EntityId>();
    while (cursor) {
      if (cursor.id === movingEntryId)
        invalid('A section cannot be moved beneath itself or one of its descendants', {
          entity: 'shelf_entry',
          entityId: movingEntryId ?? undefined,
          field: 'parentId',
        });
      if (visited.has(cursor.id))
        conflict('The existing directory contains a cycle', {
          entity: 'shelf_entry',
          entityId: cursor.id,
        });
      visited.add(cursor.id);
      cursor = cursor.parentId
        ? library.entries.find(
            (entry) => entry.id === cursor?.parentId && entry.shelfId === shelfId,
          )
        : undefined;
    }
  }

  private assertUniqueUnit(
    library: LibraryState,
    shelfId: EntityId,
    revisionId: EntityId,
    exerciseVersionId: EntityId | null,
    exceptEntryId?: EntityId,
  ): void {
    if (
      library.entries.some(
        (entry) =>
          entry.id !== exceptEntryId &&
          entry.shelfId === shelfId &&
          entry.kind === 'unit' &&
          entry.materialRevisionId === revisionId &&
          entry.exerciseVersionId === exerciseVersionId,
      )
    ) {
      conflict('This revision and exercise are already present in the shelf', {
        entity: 'shelf_entry',
        shelfId,
        materialRevisionId: revisionId,
        exerciseVersionId,
      });
    }
  }

  private orderedEntries(library: LibraryState, shelfId: EntityId): ShelfEntry[] {
    const entries = library.entries
      .filter((entry) => entry.shelfId === shelfId)
      .sort(compareEntries);
    const children = new Map<EntityId | null, ShelfEntry[]>();
    for (const entry of entries) {
      const parent =
        entry.parentId !== null &&
        entries.some((candidate) => candidate.id === entry.parentId && candidate.kind === 'section')
          ? entry.parentId
          : null;
      const siblings = children.get(parent) ?? [];
      siblings.push(entry);
      children.set(parent, siblings);
    }
    for (const siblings of children.values()) siblings.sort(compareEntries);
    const ordered: ShelfEntry[] = [];
    const visited = new Set<EntityId>();
    const visit = (roots: ShelfEntry[]) => {
      const stack = [...roots].reverse();
      while (stack.length) {
        const current = stack.pop()!;
        if (visited.has(current.id)) continue;
        visited.add(current.id);
        ordered.push(current);
        const descendants = children.get(current.id) ?? [];
        for (let index = descendants.length - 1; index >= 0; index -= 1)
          stack.push(descendants[index]!);
      }
    };
    visit(children.get(null) ?? []);
    for (const entry of entries) if (!visited.has(entry.id)) visit([entry]);
    return ordered;
  }

  private siblingEntries(
    library: LibraryState,
    shelfId: EntityId,
    parentId: EntityId | null,
  ): ShelfEntry[] {
    return library.entries
      .filter((entry) => entry.shelfId === shelfId && entry.parentId === parentId)
      .sort(compareEntries);
  }

  private reindex(entries: ShelfEntry[]): void {
    entries.forEach((entry, index) => (entry.position = index));
  }

  private bumpShelf(shelf: Bookshelf): void {
    shelf.version += 1;
    shelf.updatedAt = this.now();
  }

  private settings(library: LibraryState): DailyPlanSettings {
    const settings = library.settings[this.deps.learnerId];
    return settings
      ? copySettings({ ...DEFAULT_SETTINGS, ...settings })
      : { version: 0, ...DEFAULT_SETTINGS, shelfIds: [] };
  }

  private countBasedSettings(library: LibraryState): boolean {
    const settings = library.settings[this.deps.learnerId];
    return !settings || 'workloadPreset' in settings;
  }

  private selectedShelves(
    library: LibraryState,
    settings: DailyPlanSettings,
  ): Array<{ shelf: Bookshelf; entries: ShelfEntry[] }> {
    const shelves = settings.shelfIds.length
      ? settings.shelfIds
          .map((id) =>
            library.shelves.find(
              (shelf) => shelf.id === id && shelf.learnerId === this.deps.learnerId,
            ),
          )
          .filter(isBookshelf)
      : library.shelves
          .filter((shelf) => shelf.learnerId === this.deps.learnerId)
          .sort(compareShelves);
    return shelves.map((shelf) => ({ shelf, entries: this.orderedEntries(library, shelf.id) }));
  }

  private today(state: AppState, now = this.now()): string {
    const learner = state.learners.find((candidate) => candidate.id === this.deps.learnerId);
    if (!learner) return notFound('learner', this.deps.learnerId);
    const timestamp = Date.parse(now);
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: learner.timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date(timestamp));
      const value = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((part) => part.type === type)?.value;
      const year = value('year');
      const month = value('month');
      const day = value('day');
      if (!year || !month || !day) throw new RangeError('Missing date component');
      return `${year}-${month}-${day}`;
    } catch {
      invalid('Learner time zone is not a valid IANA time zone', {
        entity: 'learner',
        entityId: learner.id,
        field: 'timeZone',
      });
    }
  }

  private dueCards(
    state: AppState,
    shelves: Array<{ shelf: Bookshelf; entries: ShelfEntry[] }>,
    now: string,
    includeStandalone: boolean,
    prioritizeOverdueErrors: boolean,
  ): Array<{
    card: AppState['reviewCards'][number];
    shelfId: EntityId | null;
    entryId: EntityId | null;
    materialTitle: string;
  }> {
    const links = new Map<
      EntityId,
      { shelfId: EntityId | null; entryId: EntityId | null; materialTitle: string }
    >();
    for (const { shelf, entries } of shelves) {
      for (const entry of entries) {
        if (entry.kind !== 'unit' || entry.materialRevisionId === null) continue;
        const revision = state.materialRevisions.find(
          (candidate) => candidate.id === entry.materialRevisionId,
        );
        if (!revision || !this.isPublishedRevision(revision)) continue;
        const material = state.materials.find(
          (candidate) =>
            candidate.id === revision.materialId &&
            candidate.learnerId === this.deps.learnerId &&
            !candidate.archivedAt,
        );
        if (!material) continue;
        for (const item of state.learningItems) {
          if (item.learnerId !== this.deps.learnerId || item.archivedAt || item.paused) continue;
          const itemVersion = state.exerciseVersions.find(
            (version) => version.id === item.exerciseVersionId,
          );
          if (!itemVersion || itemVersion.materialRevisionId !== revision.id) continue;
          if (entry.exerciseVersionId && entry.exerciseVersionId !== itemVersion.id) continue;
          if (!links.has(item.id))
            links.set(item.id, {
              shelfId: shelf.id,
              entryId: entry.id,
              materialTitle: material.title,
            });
        }
      }
    }
    if (includeStandalone) {
      for (const item of state.learningItems) {
        if (
          item.learnerId !== this.deps.learnerId ||
          item.archivedAt ||
          item.paused ||
          links.has(item.id)
        )
          continue;
        const version = state.exerciseVersions.find(
          (candidate) => candidate.id === item.exerciseVersionId,
        );
        const revision = state.materialRevisions.find(
          (candidate) => candidate.id === version?.materialRevisionId,
        );
        const material = state.materials.find((candidate) => candidate.id === revision?.materialId);
        if (
          revision &&
          this.isPublishedRevision(revision) &&
          material?.learnerId === this.deps.learnerId &&
          !material.archivedAt
        )
          links.set(item.id, { shelfId: null, entryId: null, materialTitle: material.title });
      }
    }
    const frequencies = new Map<EntityId, number>();
    if (prioritizeOverdueErrors) {
      for (const observation of state.errorObservations) {
        if (
          observation.learnerId !== this.deps.learnerId ||
          observation.invalidatedAt ||
          observation.deletedAt
        )
          continue;
        const id = observation.learningItemId;
        frequencies.set(id, (frequencies.get(id) ?? 0) + 1);
      }
    }
    const overdueDays = (dueAt: string) =>
      Math.floor((Date.parse(now) - Date.parse(dueAt)) / 86_400_000);
    return state.reviewCards
      .filter((card) => {
        const item = state.learningItems.find((candidate) => candidate.id === card.learningItemId);
        return Boolean(
          card.learnerId === this.deps.learnerId &&
          card.archivedAt === null &&
          !['suspended', 'archived'].includes(card.status) &&
          card.dueAt <= now &&
          item &&
          links.has(item.id),
        );
      })
      .sort(
        (left, right) =>
          (prioritizeOverdueErrors
            ? overdueDays(right.dueAt) - overdueDays(left.dueAt) ||
              (frequencies.get(right.learningItemId) ?? 0) -
                (frequencies.get(left.learningItemId) ?? 0)
            : 0) ||
          left.dueAt.localeCompare(right.dueAt) ||
          left.id.localeCompare(right.id),
      )
      .map((card) => {
        const link = links.get(card.learningItemId)!;
        return { card, ...link };
      });
  }

  private planView(state: AppState, library: LibraryState, plan: DailyPlan): DailyPlanView {
    const tasks = plan.tasks.map((task) => this.planTaskView(state, library, task));
    return {
      ...plan,
      tasks,
      estimatedMinutes: tasks.reduce((total, task) => total + task.estimatedMinutes, 0),
      completedCount: tasks.filter((task) => task.status === 'completed').length,
    };
  }

  private planTaskView(
    state: AppState,
    library: LibraryState,
    task: DailyPlanTask,
  ): DailyPlanTaskView {
    if (task.kind === 'study' && task.exerciseVersionId) {
      const sessions = state.sessions.filter(
        (session) =>
          session.learnerId === this.deps.learnerId &&
          session.exerciseVersionId === task.exerciseVersionId,
      );
      const completed = [...sessions].reverse().find((session) => session.status === 'completed');
      if (completed) return { ...task, status: 'completed', sessionId: completed.id };
      const active = latestActiveSession(sessions);
      if (active) return { ...task, status: 'in_progress', sessionId: active.id };
    } else if (task.kind === 'review' && task.reviewCardId && task.reviewCardVersion !== null) {
      const completedEvent = state.reviewEvents.find(
        (event) =>
          event.cardId === task.reviewCardId && event.priorCardVersion >= task.reviewCardVersion!,
      );
      if (completedEvent) return { ...task, status: 'completed', sessionId: null };
    }

    const entry = library.entries.find(
      (candidate) => candidate.id === task.entryId && candidate.shelfId === task.shelfId,
    );
    if (task.shelfId !== null || task.entryId !== null) {
      const shelf = library.shelves.find(
        (candidate) => candidate.id === task.shelfId && candidate.learnerId === this.deps.learnerId,
      );
      if (!entry || !shelf || entry.kind !== 'unit')
        return { ...task, status: 'unavailable', sessionId: null };
      const resolved = this.resolveEntry(state, entry);
      if (
        resolved.availability === 'unavailable' ||
        (task.kind === 'study' && task.exerciseVersionId !== resolved.exerciseVersion?.id)
      )
        return { ...task, status: 'unavailable', sessionId: null };
    }

    if (task.kind === 'study') {
      if (!entry) {
        const version = state.exerciseVersions.find(
          (candidate) => candidate.id === task.exerciseVersionId,
        );
        const revision = state.materialRevisions.find(
          (candidate) => candidate.id === version?.materialRevisionId,
        );
        const material = state.materials.find((candidate) => candidate.id === revision?.materialId);
        if (
          !revision ||
          !this.isPublishedRevision(revision) ||
          material?.learnerId !== this.deps.learnerId ||
          material.archivedAt ||
          !this.readyExercises(state, revision).some((candidate) => candidate.id === version?.id)
        )
          return { ...task, status: 'unavailable', sessionId: null };
      }
      return { ...task, status: 'pending', sessionId: null };
    }

    if (!task.reviewCardId || task.reviewCardVersion === null)
      return { ...task, status: 'unavailable', sessionId: null };
    const card = state.reviewCards.find(
      (candidate) =>
        candidate.id === task.reviewCardId && candidate.learnerId === this.deps.learnerId,
    );
    const item =
      card &&
      state.learningItems.find(
        (candidate) =>
          candidate.id === card.learningItemId && candidate.learnerId === this.deps.learnerId,
      );
    const itemVersion =
      item && state.exerciseVersions.find((version) => version.id === item.exerciseVersionId);
    const revision =
      itemVersion &&
      state.materialRevisions.find((candidate) => candidate.id === itemVersion.materialRevisionId);
    const material =
      revision && state.materials.find((candidate) => candidate.id === revision.materialId);
    if (
      !card ||
      !item ||
      item.archivedAt ||
      item.paused ||
      !itemVersion ||
      !revision ||
      (!entry &&
        (!this.isPublishedRevision(revision) ||
          material?.learnerId !== this.deps.learnerId ||
          material.archivedAt)) ||
      (entry &&
        (revision.id !== entry.materialRevisionId ||
          (entry.exerciseVersionId !== null && entry.exerciseVersionId !== itemVersion.id)))
    )
      return { ...task, status: 'unavailable', sessionId: null };

    const inProgressAttempt = state.reviewAttempts.find(
      (attempt) =>
        attempt.learnerId === this.deps.learnerId &&
        attempt.cardId === card.id &&
        attempt.cardVersion === task.reviewCardVersion &&
        !state.reviewEvents.some((event) => event.reviewAttemptId === attempt.id),
    );
    if (inProgressAttempt) return { ...task, status: 'in_progress', sessionId: null };
    if (
      card.archivedAt ||
      card.status === 'archived' ||
      card.status === 'suspended' ||
      card.version !== task.reviewCardVersion
    )
      return { ...task, status: 'unavailable', sessionId: null };
    return { ...task, status: 'pending', sessionId: null };
  }

  private hasStartedOrCompleted(state: AppState, task: DailyPlanTask): boolean {
    if (task.kind === 'study') {
      return (
        state.sessions.some(
          (session) =>
            session.learnerId === this.deps.learnerId &&
            session.exerciseVersionId === task.exerciseVersionId &&
            session.status === 'completed',
        ) || Boolean(this.activeSession(state, task.exerciseVersionId ?? ''))
      );
    }
    if (!task.reviewCardId || task.reviewCardVersion === null) return false;
    return (
      state.reviewEvents.some(
        (event) =>
          event.cardId === task.reviewCardId && event.priorCardVersion >= task.reviewCardVersion!,
      ) ||
      state.reviewAttempts.some(
        (attempt) =>
          attempt.cardId === task.reviewCardId &&
          attempt.cardVersion === task.reviewCardVersion &&
          !state.reviewEvents.some((event) => event.reviewAttemptId === attempt.id),
      )
    );
  }

  private hasCompletedSession(state: AppState, exerciseVersionId: EntityId): boolean {
    return state.sessions.some(
      (session) =>
        session.learnerId === this.deps.learnerId &&
        session.exerciseVersionId === exerciseVersionId &&
        session.status === 'completed',
    );
  }

  private activeSession(state: AppState, exerciseVersionId: EntityId): StudySession | null {
    return latestActiveSession(
      state.sessions.filter(
        (session) =>
          session.learnerId === this.deps.learnerId &&
          session.exerciseVersionId === exerciseVersionId,
      ),
    );
  }

  private id(kind: IdKind): EntityId {
    const id = this.deps.ids.next(kind);
    if (!id) invalid('IdGenerator returned an empty id', { field: 'id' });
    return id;
  }

  private now(): string {
    const now = this.deps.clock.now();
    if (!Number.isFinite(Date.parse(now)))
      invalid('Clock returned an invalid timestamp', { field: 'now' });
    return now;
  }
}

function emptyLibrary(): LibraryState {
  return { shelves: [], entries: [], settings: {}, plans: [] };
}

function requiredText(value: string, field: string): string {
  if (typeof value !== 'string' || !value.trim())
    invalid(`${field} must be non-empty text`, { field });
  return value.trim();
}

function optionalText(value: string | undefined): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') invalid('description must be text', { field: 'description' });
  return value.trim();
}

function collectionSettings(input: Partial<CreateShelfInput>, existing?: Bookshelf) {
  const oldKind = input.kind ?? existing?.kind ?? 'collection';
  const legacyCategory: Record<ShelfKind, CollectionCategory> = {
    book: 'book',
    program: 'podcast',
    collection: 'custom',
  };
  const category =
    input.category ??
    (input.kind === undefined || input.kind === existing?.kind ? existing?.category : undefined) ??
    legacyCategory[shelfKind(oldKind)];
  if (!COLLECTION_CATEGORIES.includes(category))
    invalid('Invalid collection category', { field: 'category' });
  const cover = input.cover ?? existing?.cover ?? ({ mode: 'generated', style: 'auto' } as const);
  if (cover.mode === 'generated' && !COLLECTION_COVER_STYLES.includes(cover.style))
    invalid('Invalid collection cover style', { field: 'cover' });
  if (cover.mode === 'custom') requiredText(cover.mediaId, 'cover.mediaId');
  const kind: ShelfKind =
    category === 'book' ? 'book' : category === 'podcast' ? 'program' : 'collection';
  return { category, cover: { ...cover }, kind };
}

function shelfKind(value: ShelfKind): ShelfKind {
  if (value !== 'book' && value !== 'program' && value !== 'collection')
    invalid('Shelf kind must be book, program, or collection', { field: 'kind' });
  return value;
}

function validateDailyMinutes(value: number): void {
  if (!Number.isInteger(value) || value < 5 || value > 180)
    invalid('Daily study time must be an integer from 5 to 180 minutes', { field: 'dailyMinutes' });
}

function validateWorkloadCount(value: number | undefined, max: number, field: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > max))
    invalid('Workload count is outside its allowed range', { field, max });
}

function copySettings(settings: DailyPlanSettings): DailyPlanSettings {
  return { ...settings, shelfIds: [...settings.shelfIds] };
}

function compareShelves(left: Bookshelf, right: Bookshelf): number {
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

function compareEntries(left: ShelfEntry, right: ShelfEntry): number {
  return (
    left.position - right.position ||
    left.createdAt.localeCompare(right.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

function estimateUnitMinutes(state: AppState, version: ExerciseVersion): number {
  const selectedSegments = new Set(version.segmentIds);
  const audioMs = state.segments
    .filter(
      (segment) =>
        selectedSegments.has(segment.id) &&
        segment.revisionId === version.materialRevisionId &&
        segment.timeStartMs !== null &&
        segment.timeEndMs !== null &&
        segment.timeEndMs > segment.timeStartMs,
    )
    .reduce((total, segment) => total + segment.timeEndMs! - segment.timeStartMs!, 0);
  const blankIds = new Set(version.blankIds);
  const blankCount = state.blanks.filter(
    (blank) => blankIds.has(blank.id) && blank.exerciseVersionId === version.id,
  ).length;
  const seconds = (audioMs / 1000) * 3 + blankCount * 8;
  return Math.max(1, Math.ceil(seconds / 60));
}

function latestActiveSession(sessions: StudySession[]): StudySession | null {
  return (
    sessions
      .filter((session) => session.status === 'in_progress')
      .sort(
        (left, right) =>
          right.startedAt.localeCompare(left.startedAt) || right.id.localeCompare(left.id),
      )[0] ?? null
  );
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isBookshelf(value: Bookshelf | undefined): value is Bookshelf {
  return value !== undefined;
}
