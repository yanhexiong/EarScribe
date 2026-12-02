import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';
import type { ShortcutAction, ShortcutOverrides } from '@listening/contracts';
import { defaultTransport } from '../api/connection';
import { matchShortcut } from './shortcuts';

const empty: ShortcutOverrides = {};
const listeners = new Set<() => void>();
let overrides = empty;
let revision = 0;
let request: Promise<ShortcutOverrides> | undefined;
let transport = defaultTransport;
let hasLoaded = false;

function currentTransport() {
  if (transport !== defaultTransport) {
    transport = defaultTransport;
    overrides = empty;
    request = undefined;
    hasLoaded = false;
    revision++;
  }
  return transport;
}

function update(next: ShortcutOverrides) {
  overrides = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  currentTransport();
  return overrides;
}

export function refreshShortcuts(force = false) {
  const api = currentTransport();
  if (force) {
    request = undefined;
    revision++;
  }
  if (request) return request;
  const version = revision;
  const pending = api
    .request<ShortcutOverrides>('/settings/shortcuts')
    .then((next) => {
      if (version === revision && api === defaultTransport) {
        hasLoaded = true;
        update(next);
      }
      return next;
    })
    .finally(() => {
      if (request === pending) request = undefined;
    });
  request = pending;
  return pending;
}

export async function saveShortcuts(next: ShortcutOverrides) {
  const api = currentTransport();
  const version = ++revision;
  request = undefined;
  const saved = await api.request<ShortcutOverrides>('/settings/shortcuts', {
    method: 'PUT',
    body: JSON.stringify(next),
  });
  if (version === revision && api === defaultTransport) {
    revision++;
    request = undefined;
    hasLoaded = true;
    update(saved);
  }
  return saved;
}

export function useShortcutOverrides() {
  const current = useSyncExternalStore(subscribe, getSnapshot, () => empty);
  const api = defaultTransport;
  useEffect(() => {
    currentTransport();
    if (!hasLoaded) void refreshShortcuts().catch(() => undefined);
  }, [api]);
  return current;
}

export function useWindowShortcuts(
  actions: Partial<Record<ShortcutAction, () => void>>,
  enabled = true,
) {
  const current = useShortcutOverrides();
  const handle = useEffectEvent((event: KeyboardEvent) => {
    const action = matchShortcut(event, current, Object.keys(actions) as ShortcutAction[]);
    if (action) {
      event.preventDefault();
      actions[action]?.();
    }
  });
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [enabled]);
}
