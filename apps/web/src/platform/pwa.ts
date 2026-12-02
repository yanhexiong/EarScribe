import { browserPlatform } from './context';

export function registerAppShell() {
  if (!window.isSecureContext || !('serviceWorker' in navigator) || browserPlatform() === 'android')
    return;
  // The packaged Android shell already has these assets. Browsers gain the same offline shell.
  void navigator.serviceWorker
    .register('/sw.js', { updateViaCache: 'none' })
    .catch(() => undefined);
}
