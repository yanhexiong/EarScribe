import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackendPendingError,
  ProposedApiError,
  translationApi,
  type RevisionTranslations,
  type SegmentTranslation,
} from '../../api/proposed';
import { useTask } from './use-task';

export type ReviewTranslationSaveState = {
  state: 'dirty' | 'saving' | 'saved' | 'error';
  message?: string;
};

export function useReviewTranslations(revisionId: string | null) {
  const [data, setData] = useState<RevisionTranslations | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [dirtyDrafts, setDirtyDrafts] = useState<Record<string, string>>({});
  const [rowStates, setRowStates] = useState<Record<string, ReviewTranslationSaveState>>({});
  const [error, setError] = useState('');
  const [taskId, setTaskId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const requestGeneration = useRef(0);
  const revisionRef = useRef(revisionId);
  const taskIdRef = useRef(taskId);
  const taskRevisionRef = useRef<string | null>(revisionId);
  const draftsRef = useRef<Record<string, string>>({});
  const dirtyDraftsRef = useRef<Record<string, string>>({});
  const dirtyRef = useRef(new Set<string>());
  const inFlight = useRef(new Map<string, Promise<boolean>>());
  revisionRef.current = revisionId;
  taskIdRef.current = taskId;
  const taskState = useTask(taskId);

  const load = useCallback(
    async (requestedRevisionId = revisionId) => {
      if (!requestedRevisionId) return;
      const generation = ++requestGeneration.current;
      try {
        const result = await translationApi.list(requestedRevisionId);
        if (generation !== requestGeneration.current || revisionRef.current !== requestedRevisionId)
          return;
        setData(result);
        setLoaded(true);
        const serverDrafts = Object.fromEntries(
          result.items.map((item) => [item.segmentId, item.text]),
        );
        for (const segmentId of dirtyRef.current) {
          if (segmentId in draftsRef.current)
            serverDrafts[segmentId] = draftsRef.current[segmentId]!;
        }
        draftsRef.current = serverDrafts;
        setDrafts(serverDrafts);
        setError('');
      } catch (reason) {
        if (generation !== requestGeneration.current || revisionRef.current !== requestedRevisionId)
          return;
        if (reason instanceof BackendPendingError) {
          setLoaded(true);
          setError('当前版本暂不支持句子译文。');
        } else {
          setLoaded(false);
          setError(reason instanceof Error ? reason.message : '读取句子译文失败。');
        }
      }
    },
    [revisionId],
  );

  useEffect(() => {
    setData(null);
    setLoaded(false);
    draftsRef.current = {};
    dirtyDraftsRef.current = {};
    setDrafts({});
    setDirtyDrafts({});
    setRowStates({});
    dirtyRef.current = new Set();
    inFlight.current.clear();
    setError('');
    const keepTask = Boolean(taskIdRef.current && taskRevisionRef.current === revisionId);
    if (!keepTask) {
      setTaskId(null);
      taskRevisionRef.current = revisionId;
    }
    void load(revisionId);
    return () => {
      requestGeneration.current += 1;
    };
  }, [load, revisionId]);

  useEffect(() => {
    if (taskState.task?.status === 'succeeded') void load(taskRevisionRef.current ?? revisionId);
    if (taskState.task && ['failed', 'cancelled'].includes(taskState.task.status))
      setError(taskState.task.error || '翻译任务未完成。');
  }, [taskState.task?.id, taskState.task?.status, load, revisionId]);

  const bySegmentId = useMemo(
    () => new Map(data?.items.map((item) => [item.segmentId, item])),
    [data],
  );

  function change(segmentId: string, text: string) {
    draftsRef.current = { ...draftsRef.current, [segmentId]: text };
    dirtyRef.current.add(segmentId);
    setDrafts((current) => ({ ...current, [segmentId]: text }));
    dirtyDraftsRef.current = { ...dirtyDraftsRef.current, [segmentId]: text };
    setDirtyDrafts((current) => ({ ...current, [segmentId]: text }));
    setRowStates((current) => ({ ...current, [segmentId]: { state: 'dirty' } }));
  }

  function replaceSegmentDrafts(
    segments: readonly { id: string; translationDraft?: string }[],
    forceIds: readonly string[] = [],
  ) {
    const forced = new Set(forceIds);
    const nextDrafts = Object.fromEntries(
      segments.map((segment) => [
        segment.id,
        segment.translationDraft ?? bySegmentId.get(segment.id)?.text ?? '',
      ]),
    );
    const nextDirtyDrafts: Record<string, string> = {};
    const nextRowStates: Record<string, ReviewTranslationSaveState> = {};
    for (const [segmentId, text] of Object.entries(nextDrafts)) {
      const saved = bySegmentId.get(segmentId)?.text ?? '';
      if (text.trim() !== saved.trim() || forced.has(segmentId)) {
        nextDirtyDrafts[segmentId] = text;
        nextRowStates[segmentId] = { state: 'dirty' };
      } else if (bySegmentId.has(segmentId)) {
        nextRowStates[segmentId] = { state: 'saved' };
      }
    }
    draftsRef.current = nextDrafts;
    dirtyDraftsRef.current = nextDirtyDrafts;
    dirtyRef.current = new Set(Object.keys(nextDirtyDrafts));
    setDrafts(nextDrafts);
    setDirtyDrafts(nextDirtyDrafts);
    setRowStates(nextRowStates);
  }

  const save = useCallback(
    async (segmentId: string): Promise<boolean> => {
      const activeRevision = revisionId;
      if (!activeRevision || !data) return false;
      const ongoing = inFlight.current.get(segmentId);
      if (ongoing) return ongoing;
      const current = bySegmentId.get(segmentId);
      const rawText = draftsRef.current[segmentId] ?? '';
      const text = rawText.trim();
      if (text === (current?.text ?? '')) {
        dirtyRef.current.delete(segmentId);
        draftsRef.current = { ...draftsRef.current, [segmentId]: current?.text ?? '' };
        dirtyDraftsRef.current = { ...dirtyDraftsRef.current };
        delete dirtyDraftsRef.current[segmentId];
        setDrafts((value) => ({ ...value, [segmentId]: current?.text ?? '' }));
        setDirtyDrafts((value) => {
          const next = { ...value };
          delete next[segmentId];
          return next;
        });
        setRowStates((value) => ({ ...value, [segmentId]: { state: 'saved' } }));
        return true;
      }
      setRowStates((value) => ({ ...value, [segmentId]: { state: 'saving' } }));
      const request: Promise<boolean> = Promise.resolve().then(async () => {
        try {
          const result = await translationApi.save(
            activeRevision,
            segmentId,
            text,
            current?.version ?? null,
          );
          if (revisionRef.current !== activeRevision) return false;
          setData((value) => {
            if (!value || value.revisionId !== activeRevision) return value;
            const items = value.items.filter((item) => item.segmentId !== segmentId);
            if ('segmentId' in result) items.push(result);
            return { ...value, items };
          });
          const newerDraft = draftsRef.current[segmentId] ?? '';
          if (newerDraft.trim() === text) {
            dirtyRef.current.delete(segmentId);
            draftsRef.current = {
              ...draftsRef.current,
              [segmentId]: 'segmentId' in result ? result.text : '',
            };
            setDrafts((value) => ({
              ...value,
              [segmentId]: 'segmentId' in result ? result.text : '',
            }));
            setDirtyDrafts((value) => {
              const next = { ...value };
              delete next[segmentId];
              return next;
            });
            const nextDirtyDrafts = { ...dirtyDraftsRef.current };
            delete nextDirtyDrafts[segmentId];
            dirtyDraftsRef.current = nextDirtyDrafts;
            setRowStates((value) => ({ ...value, [segmentId]: { state: 'saved' } }));
          } else {
            dirtyRef.current.add(segmentId);
            dirtyDraftsRef.current = {
              ...dirtyDraftsRef.current,
              [segmentId]: newerDraft,
            };
            setDirtyDrafts((value) => ({ ...value, [segmentId]: newerDraft }));
            setRowStates((value) => ({ ...value, [segmentId]: { state: 'dirty' } }));
          }
          setError('');
          return true;
        } catch (reason) {
          if (revisionRef.current !== activeRevision) return false;
          if (reason instanceof ProposedApiError && reason.status === 409) {
            await load();
            if (revisionRef.current !== activeRevision) return false;
            setRowStates((value) => ({
              ...value,
              [segmentId]: {
                state: 'error',
                message: '译文版本已更新，已重新载入服务端文本；你的编辑仍保留，请核对后再次保存。',
              },
            }));
            return false;
          }
          setRowStates((value) => ({
            ...value,
            [segmentId]: {
              state: 'error',
              message: reason instanceof Error ? reason.message : '保存译文失败。',
            },
          }));
          return false;
        } finally {
          if (inFlight.current.get(segmentId) === request) inFlight.current.delete(segmentId);
        }
      });
      inFlight.current.set(segmentId, request);
      return request;
    },
    [bySegmentId, data, load, revisionId],
  );

  const flush = useCallback(
    async (segmentIds?: readonly string[]) => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const allowed = segmentIds ? new Set(segmentIds) : null;
        const dirtyIds = [...dirtyRef.current].filter((id) => !allowed || allowed.has(id));
        if (!dirtyIds.length) return true;
        const results = await Promise.all(dirtyIds.map((segmentId) => save(segmentId)));
        if (results.some((result) => !result)) return false;
      }
      return segmentIds
        ? [...dirtyRef.current].every((id) => !segmentIds.includes(id))
        : dirtyRef.current.size === 0;
    },
    [save],
  );

  const awaitInFlight = useCallback(async () => {
    const requests = [...inFlight.current.values()];
    if (!requests.length) return true;
    const results = await Promise.all(requests);
    return results.every(Boolean);
  }, []);

  const acknowledgePersistedDrafts = useCallback(() => {
    dirtyRef.current.clear();
    dirtyDraftsRef.current = {};
    setDirtyDrafts({});
    setRowStates((current) =>
      Object.fromEntries(
        Object.entries(current).map(([id, row]) => [
          id,
          row.state === 'dirty' || row.state === 'saving' ? { state: 'saved' } : row,
        ]),
      ),
    );
    void load();
  }, [load]);

  async function generateMissing(segmentIds: string[], targetRevisionId = revisionId) {
    if (!targetRevisionId || !data?.model.configured || starting || !segmentIds.length) return;
    if (targetRevisionId === revisionId && !(await flush())) {
      setError('请先解决未保存的句子译文，再开始批量翻译。');
      return;
    }
    setStarting(true);
    setError('');
    try {
      const task = await translationApi.generate(targetRevisionId, {
        scope: 'missing',
        segmentIds,
      });
      taskRevisionRef.current = targetRevisionId;
      setTaskId(task.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法开始批量翻译。');
    } finally {
      setStarting(false);
    }
  }

  return {
    data,
    loaded,
    bySegmentId,
    drafts,
    dirtyDrafts,
    getDirtyDrafts: () => ({ ...dirtyDraftsRef.current }),
    rowStates,
    error: error || taskState.error,
    task: taskState.task,
    starting,
    change,
    replaceSegmentDrafts,
    save,
    flush,
    awaitInFlight,
    acknowledgePersistedDrafts,
    load,
    generateMissing,
    cancel: taskState.cancel,
  };
}
