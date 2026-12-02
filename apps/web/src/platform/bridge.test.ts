import { expect, it, vi } from 'vitest';
import { createPlatformBridge, type PlatformKind } from './bridge';
import { safeStorage } from './storage';
import { ApiTransport } from '../api/transport';
import { readConnection, saveConnection, testConnection } from '../api/connection';

function fixture(kind: PlatformKind, touch = false, standalone = false) {
  const storage = safeStorage(() => {
    throw new Error('storage not available');
  });
  const transport = new ApiTransport();
  const navigate = vi.fn();
  const openTab = vi.fn();
  const nativeOpen = vi.fn(async (_url: string) => undefined);
  const saveFile = vi.fn();
  const bridge = createPlatformBridge({
    kind,
    touch,
    standalone,
    storage,
    transport,
    navigate,
    openTab,
    saveFile,
    nativeOpen: kind === 'android' ? nativeOpen : undefined,
    origin: 'https://localhost',
    connection: { current: null, save: vi.fn(), test: testConnection },
  });
  return { bridge, navigate, openTab, nativeOpen, saveFile };
}

it('opens settings in a new desktop browser tab or inside each shell', () => {
  const web = fixture('web');
  web.bridge.openSettings('models');
  expect(web.openTab).toHaveBeenCalledWith('/settings#models');
  for (const item of [fixture('windows'), fixture('android', true), fixture('web', true, true)]) {
    item.bridge.openSettings('#connection');
    expect(item.navigate).toHaveBeenCalledWith('/settings#connection');
    expect(item.openTab).not.toHaveBeenCalled();
  }
  expect(fixture('android', true).bridge.capabilities).toEqual({
    isTouchPrimary: true,
    isMobileShell: true,
    supportsLocalInference: false,
  });
});

it('handles blocked browser storage and stores/clears an explicit connection', () => {
  const { storage } = fixture('web').bridge;
  expect(storage.get('unknown')).toBeNull();
  const token = 'sample-only-fixture-1234567890abcdef';
  saveConnection(storage, { baseUrl: 'https://server.test/', token });
  expect(readConnection(storage)).toEqual({ baseUrl: 'https://server.test', token });
  saveConnection(storage, null);
  expect(readConnection(storage)).toBeUndefined();
});

it('uses the native browser for Android external links and prevents off-server download URLs', async () => {
  const { bridge, nativeOpen } = fixture('android', true);
  bridge.openExternalUrl('https://example.test/view');
  bridge.openExternalUrl('javascript:alert(1)');
  expect(nativeOpen).toHaveBeenCalledExactlyOnceWith('https://example.test/view');
  await expect(
    bridge.downloadFile('https://another.test/api/v1/exports/one/download'),
  ).rejects.toThrow();
  await bridge.downloadFile('/api/v1/exports/one/download', 'sample.zip');
  expect(nativeOpen).toHaveBeenLastCalledWith('https://localhost/api/v1/exports/one/download');
});

it('requires a secure server address in the Android shell', async () => {
  const { bridge } = fixture('android', true);
  const connection = { baseUrl: 'http://192.0.2.25', token: 'fixture' };
  expect(() => bridge.serverConnection.save(connection)).toThrow('需要 HTTPS');
  await expect(bridge.serverConnection.test(connection)).rejects.toThrow('需要 HTTPS');
});
