import type { Locale } from '../i18n/messages';
import type { Appearance } from '../theme/palettes';

export type StorageKind = 'data' | 'extensions';

export interface DesktopStorage {
  dataDir: string;
  extensionsDir: string;
  dataLocked: boolean;
  extensionsLocked: boolean;
  systemDrive: string;
  locale: Locale;
  version: string;
}

export interface DesktopStorageUsage {
  dataBytes: number | null;
  extensionsBytes: number | null;
}

interface NativeWindow extends Window {
  __TAURI__?: { core?: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> } };
}

export function desktopInvoke() {
  if (typeof window === 'undefined' || window.location.hostname !== '127.0.0.1') return null;
  return (window as NativeWindow).__TAURI__?.core?.invoke ?? null;
}

export function desktopWindow() {
  const invoke = desktopInvoke();
  if (!invoke) return null;
  return {
    minimize: () => invoke<void>('window_minimize'),
    toggleMaximize: () => invoke<boolean>('window_toggle_maximize'),
    close: () => invoke<void>('window_close'),
    startDragging: () => invoke<void>('window_start_dragging'),
    isMaximized: () => invoke<boolean>('window_is_maximized'),
  };
}

export function desktopSettings() {
  const invoke = desktopInvoke();
  if (!invoke) return null;
  return {
    get: () => invoke<DesktopStorage>('get_desktop_storage'),
    usage: () => invoke<DesktopStorageUsage>('get_desktop_storage_usage'),
    pick: (kind: StorageKind) => invoke<string | null>('pick_desktop_directory', { kind }),
    open: (kind: StorageKind) => invoke<void>('open_desktop_directory', { kind }),
    openLogs: () => invoke<void>('open_desktop_logs'),
    reopenSetup: () => invoke<void>('reopen_desktop_setup'),
    update: (update: { dataDir?: string; extensionsDir?: string; restartNow: boolean }) =>
      invoke<DesktopStorage>('update_desktop_storage', { update }),
    setLocale: (locale: Locale) => invoke<void>('set_desktop_locale', { locale }),
    setAppearance: (appearance: Appearance) =>
      invoke<void>('set_desktop_appearance', { appearance }),
  };
}
