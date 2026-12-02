import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  defaultTransport,
  readConnection,
  saveConnection,
  testConnection,
  setTransportConnection,
} from '../api/connection';
import type { TransportConnection } from '../api/transport';
import { createPlatformBridge, type PlatformBridge, type PlatformKind } from './bridge';
import { browserStorage, safeStorage } from './storage';

interface NativePlatform {
  getPlatform?(): string;
  isNativePlatform?(): boolean;
  nativePromise?(plugin: string, method: string, input: { url: string }): Promise<void>;
}

const PlatformContext = createContext<PlatformBridge | null>(null);
const browserSession = safeStorage(() => window.sessionStorage);
const shellKey = 'listening.window-platform';

function nativePlatform(): NativePlatform | undefined {
  return (globalThis as { Capacitor?: NativePlatform }).Capacitor;
}

export function browserPlatform(): PlatformKind {
  const capacitor = nativePlatform();
  if (capacitor?.getPlatform?.() === 'android' && capacitor.isNativePlatform?.()) return 'android';
  if (typeof window === 'undefined') return 'web';
  if (new URLSearchParams(window.location.search).get('platform') === 'windows')
    browserSession.set(shellKey, 'windows');
  return browserSession.get(shellKey) === 'windows' ? 'windows' : 'web';
}

function saveFile(url: string, filename?: string) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename ?? '';
  anchor.referrerPolicy = 'no-referrer';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

function browserBridge(input: {
  kind: PlatformKind;
  navigate: (path: string) => void;
  connection: PlatformBridge['serverConnection'];
  touch?: boolean;
}) {
  const capacitor = nativePlatform();
  const nativeOpen =
    capacitor?.nativePromise && input.kind === 'android'
      ? (url: string) => capacitor.nativePromise!('ListeningPlatform', 'openExternalUrl', { url })
      : undefined;
  return createPlatformBridge({
    ...input,
    touch: input.touch ?? Boolean(window.matchMedia?.('(pointer: coarse)').matches),
    standalone: Boolean(window.matchMedia?.('(display-mode: standalone)').matches),
    storage: browserStorage,
    transport: defaultTransport,
    openTab: (url) => {
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    nativeOpen,
    saveFile,
    origin: window.location.origin,
  });
}

export function PlatformProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [kind] = useState(browserPlatform);
  const [connection, setConnection] = useState(() => readConnection(browserStorage) ?? null);
  const [revision, setRevision] = useState(0);
  const platform = useMemo(
    () =>
      browserBridge({
        kind,
        navigate,
        connection: {
          current: connection,
          save(next) {
            saveConnection(browserStorage, next);
            const saved = readConnection(browserStorage) ?? null;
            setTransportConnection(saved);
            setConnection(saved);
            setRevision((value) => value + 1);
          },
          test: testConnection,
        },
      }),
    [kind, navigate, connection],
  );

  useEffect(() => {
    if (!connection) return;
    const transport = defaultTransport;
    const renew = () => {
      if (!document.hidden) void transport.refreshMediaTicket().catch(() => undefined);
    };
    renew();
    const timer = window.setInterval(renew, 60_000);
    document.addEventListener('visibilitychange', renew);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', renew);
    };
  }, [connection]);

  return (
    <PlatformContext.Provider key={revision} value={platform}>
      {children}
    </PlatformContext.Provider>
  );
}

export function usePlatform() {
  const platform = useContext(PlatformContext);
  if (!platform) throw new Error('PlatformProvider is required');
  return platform;
}
