import { testConnection } from '../api/connection';
import { normalizeServerUrl, type ApiTransport, type TransportConnection } from '../api/transport';
import type { PlatformStorage } from './storage';

export type PlatformKind = 'web' | 'android' | 'windows';

export interface PlatformBridge {
  kind: PlatformKind;
  capabilities: {
    isTouchPrimary: boolean;
    isMobileShell: boolean;
    supportsLocalInference: boolean;
  };
  settingsInNewTab: boolean;
  openSettings(hash?: string): void;
  openExternalUrl(url: string): void;
  downloadFile(url: string, filename?: string): Promise<void>;
  storage: PlatformStorage;
  serverConnection: {
    current: TransportConnection | null;
    save(connection: TransportConnection | null): void;
    test: typeof testConnection;
  };
}

export function settingsUrl(hash?: string) {
  return '/settings' + (hash ? '#' + encodeURIComponent(hash.replace(/^#/, '')) : '');
}

interface BridgeOptions {
  kind: PlatformKind;
  touch: boolean;
  standalone: boolean;
  storage: PlatformStorage;
  transport: ApiTransport;
  connection: PlatformBridge['serverConnection'];
  navigate(path: string): void;
  openTab(url: string): void;
  nativeOpen?(url: string): Promise<void>;
  saveFile(url: string, filename?: string): void;
  origin: string;
}

export function createPlatformBridge(options: BridgeOptions): PlatformBridge {
  const { kind, touch, standalone, storage, connection, transport } = options;
  const isMobileShell = kind === 'android' || (standalone && touch);
  const settingsInNewTab = kind === 'web' && !standalone && !touch;
  const assertSupportedConnection = (next: TransportConnection) => {
    if (kind === 'android' && !normalizeServerUrl(next.baseUrl).startsWith('https://'))
      throw new Error('Android 伴侣需要 HTTPS 服务地址。');
  };
  return {
    kind,
    storage,
    capabilities: {
      isMobileShell,
      isTouchPrimary: touch,
      supportsLocalInference: !isMobileShell && !touch && !connection.current,
    },
    settingsInNewTab,
    serverConnection: {
      current: connection.current,
      save(next) {
        if (next) assertSupportedConnection(next);
        connection.save(next);
      },
      async test(next, signal) {
        assertSupportedConnection(next);
        return connection.test(next, signal);
      },
    },
    openSettings(hash) {
      const url = settingsUrl(hash);
      if (settingsInNewTab) options.openTab(url);
      else options.navigate(url);
    },
    openExternalUrl(url) {
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        return;
      }
      if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password)
        return;
      if (options.nativeOpen)
        void options.nativeOpen(target.href).catch(() => options.openTab(target.href));
      else options.openTab(target.href);
    },
    async downloadFile(url, filename) {
      const target = new URL(url, options.origin);
      if (
        target.origin !== (transport.baseUrl || options.origin) ||
        target.username ||
        target.password
      )
        throw new Error('下载地址与当前听写间服务不一致。');
      const prefix = transport.resolveApiUrl('/');
      const absolutePrefix = new URL(prefix, options.origin).href;
      if (!target.href.startsWith(absolutePrefix) || target.search || target.hash)
        throw new Error('无效的下载地址。');
      const path = '/' + target.href.slice(absolutePrefix.length);
      const authorized = await transport.resolveDownloadUrl(path);
      if (options.nativeOpen) await options.nativeOpen(new URL(authorized, options.origin).href);
      else options.saveFile(authorized, filename);
    },
  };
}
