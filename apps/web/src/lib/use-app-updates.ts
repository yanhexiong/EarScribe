import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import type { UpdatePreferences, UpdateStatus } from '@listening/contracts';
import { appUpdate, type UpdateAction } from '../api/app-updates';

export function useAppUpdates() {
  const [status, set] = useState<UpdateStatus | null>(null),
    [fault, setFault] = useState(''),
    [working, setWorking] = useState(false);
  const op = useRef(0);
  const run = useCallback(
    async (action: UpdateAction, tag?: string, patch?: Partial<UpdatePreferences>) => {
      const id = ++op.current;
      setWorking(true);
      setFault('');
      try {
        if (action === 'install') {
          await appUpdate(action, tag);
          set((s) => (s ? { ...s, phase: 'installing' } : s));
          return;
        }
        const next = await appUpdate(action, tag, patch);
        if (id === op.current) set(next);
        return next;
      } catch (e) {
        if (id === op.current) setFault(String(e).includes('busy') ? 'busy' : 'network');
      } finally {
        if (id === op.current) setWorking(false);
      }
    },
    [],
  );
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    void run('status').then((s) => {
      if (live && s?.preferences.autoCheck)
        timer = setTimeout(() => {
          void run('auto');
        }, 1800);
    });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [run]);
  useEffect(() => {
    if (!status || !['downloading', 'verifying'].includes(status.phase)) return;
    let live = true;
    let pending = false;
    const timer = setInterval(async () => {
      if (pending) return;
      pending = true;
      const id = op.current;
      try {
        const s = await appUpdate('status');
        if (live && id === op.current) set(s);
      } catch {
        if (live) setFault('network');
      } finally {
        pending = false;
      }
    }, 250);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [status?.phase]);
  const [, tick] = useState(0);
  useEffect(() => {
    const expiry = status?.preferences.snoozedUntil;
    if (!expiry || expiry <= Date.now()) return;
    const t = setTimeout(() => tick((v) => v + 1), Math.min(expiry - Date.now() + 10, 2147483647));
    return () => clearTimeout(t);
  }, [status?.preferences.snoozedUntil]);
  const badge = Boolean(
    status?.candidate &&
    status.preferences.skippedVersion !== status.candidate.version &&
    !(Number(status.preferences.snoozedUntil) > Date.now()),
  );
  return { status, run, fault, working, badge };
}
export const UpdatesContext = createContext<ReturnType<typeof useAppUpdates> | null>(null);
