import { useCallback, useEffect, useState } from 'react';
import type { ClozeLevelView } from '@listening/contracts';
import { isDerivedRebuilding } from '../../api/http-api';
import { useApi } from '../../api/context';
import { useDerivedRebuildRefresh } from '../../lib/use-derived-rebuild-refresh';

export type ClozeLevelState =
  | { status: 'loading' }
  | { status: 'ready'; view: ClozeLevelView }
  | { status: 'rebuilding'; message: string }
  | { status: 'error'; message: string };

/** Reads the learner level once, and keeps retrying while statistics are being rebuilt. */
export function useClozeLevel(): ClozeLevelState {
  const api = useApi();
  const [state, setState] = useState<ClozeLevelState>({ status: 'loading' });
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setState({ status: 'ready', view: await api.getClozeLevel() });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '难度暂时无法读取';
      setState(
        isDerivedRebuilding(reason)
          ? { status: 'rebuilding', message }
          : { status: 'error', message },
      );
    } finally {
      setLoading(false);
    }
  }, [api]);
  useEffect(() => {
    void load();
  }, [load]);
  useDerivedRebuildRefresh(load, state.status === 'rebuilding', loading);
  return state;
}

/** Same 1–10 scale the server reports as step, for levels stored on generated exercises. */
export function levelStep(level: number): number {
  return Math.round(Math.min(1, Math.max(0, level)) * 9) + 1;
}

/** Share of blanks answered right in one session, as a whole percentage. */
export function sessionAccuracy(miss: number): number {
  return Math.round((1 - miss) * 100);
}
