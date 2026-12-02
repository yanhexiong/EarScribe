import { useEffect, useRef, useState } from 'react';
import { hasChinese, type MaterialDetail } from '@listening/contracts';
import { ApiFailure, type ListeningApi } from '../api/http-api';
import type { EditableTranscriptSegment as EditableSegment } from '../features/transcript-workspace/review-workspace-types';
import type { AutosaveStatus } from '../features/transcript-workspace/review-autosave-status';
import type { ResolvedSegmentTiming } from '../lib/segment-timing';
import { revisionSegmentInputs, segmentsDifferFromSaved } from './revision-segment-inputs';
import { autosaveConflict, autosaveForks } from './transcript-autosave';
import {
  clearLocalDraft,
  localDraftRecovery,
  readLocalDraft,
  writeLocalDraft,
  type LocalTranscriptDraft,
} from './transcript-local-draft';

/** Quiet time after the last edit; a drag or a typed word lands before the save starts. */
export const AUTOSAVE_DELAY_MS = 1200;
const RETRY_DELAY_MS = 8000;
/** The local copy trails the editor by at most this much; leaving the page writes it at once. */
const LOCAL_COPY_DELAY_MS = 250;

export interface AutosaveSaved {
  /** The saved material as the server now has it. */
  detail: MaterialDetail;
  /** The editor sentences the request was built from. */
  sent: EditableSegment[];
  /** Old → new sentence ids when this save forked a working draft. */
  idMap: Record<string, string>;
  forked: boolean;
}

export interface TranscriptAutosaveOptions {
  api: Pick<ListeningApi, 'autosaveRevision' | 'getMaterial'>;
  materialId: string;
  detail: MaterialDetail | null;
  segments: EditableSegment[];
  resolvedSegments: ResolvedSegmentTiming<EditableSegment>[];
  /** False while an explicit save, recognition or processing owns the transcript. */
  enabled: boolean;
  /** Set when edits here must be saved by hand; shown instead of autosaving. */
  manualReason: string | null;
  hasTranslationDrafts: () => boolean;
  awaitTranslations: () => Promise<boolean>;
  onSaved: (saved: AutosaveSaved) => void;
  /** This browser held unsaved edits for the opened revision; they go back into the editor. */
  onRestoreLocal: (segments: EditableSegment[], changed: number) => void;
}

/** A local copy the learner has to decide on, because the revision changed after it was made. */
export interface LocalDraftChoice {
  savedAt: number;
  changed: number;
}

/**
 * Saves the transcript draft a moment after each edit. Requests run one at a time on the version
 * the previous one returned; a conflict pauses autosave instead of overwriting someone else's
 * change. Exercises are never rebased and nothing is published here — that stays with the
 * explicit save and confirm actions.
 */
export function useTranscriptAutosave(options: TranscriptAutosaveOptions) {
  const latest = useRef(options);
  latest.current = options;
  const [status, setStatus] = useState<AutosaveStatus>({ state: 'idle' });
  const [recovery, setRecovery] = useState<LocalDraftChoice | null>(null);
  const [controller] = useState(() =>
    createAutosaveController(() => latest.current, setStatus, setRecovery),
  );
  const revisionId = options.detail?.revision?.id ?? null;
  useEffect(() => {
    controller.changed();
  }, [controller, options.segments, options.detail, options.enabled, revisionId]);
  useEffect(() => {
    controller.copyLocally();
  }, [controller, options.segments, options.detail]);
  useEffect(() => {
    const leave = () => controller.leave();
    const hide = () => {
      if (document.visibilityState === 'hidden') controller.leave();
    };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hide);
      controller.dispose();
    };
  }, [controller]);
  return {
    status,
    flush: controller.flush,
    idle: controller.idle,
    recovery,
    restoreLocal: controller.restoreLocal,
    discardLocal: controller.discardLocal,
  };
}

function createAutosaveController(
  read: () => TranscriptAutosaveOptions,
  setStatus: (status: AutosaveStatus) => void,
  setRecovery: (choice: LocalDraftChoice | null) => void,
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let lastSentKey: string | null = null;
  let lastSavedAt: number | null = null;
  let paused = false;
  let trackedRevisionId: string | null = null;
  let autosavedRevisionId: string | null = null;
  /** material + revision whose local copy has been looked at. */
  let localCheckedKey: string | null = null;
  let localTimer: ReturnType<typeof setTimeout> | null = null;
  /** Only a copy this page wrote is dropped once the editor is clean again. */
  let wroteLocalCopy = false;
  let choice: { draft: LocalTranscriptDraft; changed: number } | null = null;

  const dirty = ({ detail, resolvedSegments }: TranscriptAutosaveOptions) =>
    Boolean(detail?.revision) && segmentsDifferFromSaved(resolvedSegments, detail!.segments);
  const settledStatus = (): AutosaveStatus =>
    lastSavedAt === null ? { state: 'idle' } : { state: 'saved', at: lastSavedAt };

  function cancel() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function schedule(delayMs = AUTOSAVE_DELAY_MS) {
    cancel();
    timer = setTimeout(() => {
      timer = null;
      void save();
    }, delayMs);
  }

  function changed() {
    const options = read();
    const revisionId = options.detail?.revision?.id ?? null;
    if (revisionId !== trackedRevisionId) {
      trackedRevisionId = revisionId;
      // Another revision was opened (not the draft this autosave forked): start over.
      if (revisionId !== autosavedRevisionId) {
        paused = false;
        lastSentKey = null;
        lastSavedAt = null;
        setStatus({ state: 'idle' });
      }
    }
    if (paused || inFlight) return;
    if (!options.enabled || !dirty(options)) {
      cancel();
      if (options.enabled) setStatus(settledStatus());
      return;
    }
    setStatus({ state: 'pending' });
    schedule();
  }

  function openedKey(options: TranscriptAutosaveOptions) {
    const revisionId = options.detail?.revision?.id;
    return revisionId ? options.materialId + '\n' + revisionId : null;
  }

  /** Runs after each render: first looks for a copy left by an earlier page, then keeps one. */
  function copyLocally() {
    const options = read();
    const key = openedKey(options);
    if (!key || !options.detail) return;
    if (key !== localCheckedKey) {
      localCheckedKey = key;
      if (choice) {
        choice = null;
        setRecovery(null);
      }
      const recovery = localDraftRecovery(readLocalDraft(options.materialId), options.detail);
      if (recovery.kind === 'discard') clearLocalDraft(options.materialId);
      if (recovery.kind === 'restore') {
        options.onRestoreLocal(recovery.draft.segments, recovery.changed);
        return;
      }
      if (recovery.kind === 'conflict') {
        choice = { draft: recovery.draft, changed: recovery.changed };
        setRecovery({ savedAt: recovery.draft.savedAt, changed: recovery.changed });
        return;
      }
    }
    if (localTimer !== null) clearTimeout(localTimer);
    localTimer = setTimeout(writeLocalCopy, LOCAL_COPY_DELAY_MS);
  }

  function writeLocalCopy() {
    if (localTimer !== null) clearTimeout(localTimer);
    localTimer = null;
    const options = read();
    const revision = options.detail?.revision;
    // The copy waiting for the learner's choice is not overwritten meanwhile.
    if (!revision || choice || openedKey(options) !== localCheckedKey) return;
    if (dirty(options)) {
      wroteLocalCopy =
        writeLocalDraft({
          materialId: options.materialId,
          revisionId: revision.id,
          baseVersion: revision.version,
          savedAt: Date.now(),
          segments: options.segments,
        }) || wroteLocalCopy;
    } else if (wroteLocalCopy) {
      clearLocalDraft(options.materialId);
      wroteLocalCopy = false;
    }
  }

  async function save(keepalive = false) {
    if (inFlight) {
      schedule();
      return;
    }
    const options = read();
    const { detail } = options;
    const revision = detail?.revision;
    if (paused || !options.enabled || !detail || !revision || !dirty(options)) return;
    const forks = autosaveForks(detail);
    if (forks && options.manualReason) {
      setStatus({ state: 'manual', message: options.manualReason });
      return;
    }
    // A fork copies saved translations; wait until unsaved rows have gone through their own save.
    if (forks && options.hasTranslationDrafts()) {
      schedule(AUTOSAVE_DELAY_MS * 2);
      return;
    }
    // An empty sentence is mid-edit, and the server would reject it.
    if (options.segments.some((segment) => !segment.text.trim())) return;
    // The server moves Chinese out of English source lines and drops lines that are only
    // Chinese; doing that under the learner's cursor would be a surprise, so the cleanup stays
    // their action and autosave waits for it.
    if (
      options.segments.some(
        (segment) => !segment.excluded && !segment.source.metadata && hasChinese(segment.text),
      )
    ) {
      setStatus({ state: 'manual', message: '原文里有中文，清理后继续自动保存' });
      return;
    }

    const sent = options.segments;
    const payload = {
      correctedText: sent.map((segment) => segment.text).join('\n'),
      segments: revisionSegmentInputs(options.resolvedSegments, detail.material.durationMs),
    };
    const key = revision.id + '\n' + JSON.stringify(payload);
    if (key === lastSentKey) return;
    lastSentKey = key;

    let finish = () => {};
    inFlight = new Promise((resolve) => (finish = resolve));
    setStatus({ state: 'saving' });
    try {
      if (forks && !(await options.awaitTranslations()))
        throw new Error('有句子译文正在保存或发生冲突，处理译文提示后会继续自动保存。');
      const result = await options.api.autosaveRevision(revision.id, revision.version, payload, {
        keepalive,
      });
      const saved = await options.api.getMaterial(options.materialId, result.revision.id);
      lastSentKey = result.revision.id + '\n' + JSON.stringify(payload);
      autosavedRevisionId = result.revision.id;
      lastSavedAt = Date.now();
      read().onSaved({
        detail: saved,
        sent,
        idMap: result.segmentIdMap,
        forked: result.forked,
      });
      setStatus({ state: 'saved', at: lastSavedAt });
    } catch (reason) {
      if (reason instanceof ApiFailure && reason.status === 409) {
        paused = true;
        setStatus({
          state: 'paused',
          message: autosaveConflict(reason.details).workingRevisionId
            ? '这份文稿已有自动保存的草稿，请从版本菜单打开它；当前改动可用「保存原文草稿」另存。'
            : '文稿已在别处更新（其他窗口或处理任务）。刷新页面后再继续编辑；当前改动可用「保存原文草稿」另存。',
        });
      } else {
        const message = reason instanceof Error ? reason.message : '自动保存失败。';
        setStatus({ state: 'failed', message });
        // Rejected input waits for the next edit; a lost connection retries on its own.
        if (!(reason instanceof ApiFailure) || reason.status >= 500) {
          lastSentKey = null;
          schedule(RETRY_DELAY_MS);
        }
      }
    } finally {
      inFlight = null;
      finish();
    }
  }

  return {
    changed,
    /** Drops a pending save and waits for the one in flight; explicit saves call this first. */
    async flush() {
      cancel();
      if (inFlight) await inFlight;
    },
    idle: () => timer === null && inFlight === null,
    copyLocally,
    /** The tab is closing or hidden: keep the copy now and send the pending save. */
    leave() {
      writeLocalCopy();
      if (timer === null) return;
      cancel();
      void save(true);
    },
    /** Puts the copy the learner chose back into the editor; autosave takes it from there. */
    restoreLocal() {
      const picked = choice;
      if (!picked) return;
      choice = null;
      setRecovery(null);
      read().onRestoreLocal(picked.draft.segments, picked.changed);
    },
    discardLocal() {
      choice = null;
      setRecovery(null);
      clearLocalDraft(read().materialId);
      wroteLocalCopy = false;
    },
    /** Leaving the page writes a pending edit at once instead of dropping it. */
    dispose() {
      writeLocalCopy();
      if (timer === null) return;
      cancel();
      void save();
    },
  };
}
