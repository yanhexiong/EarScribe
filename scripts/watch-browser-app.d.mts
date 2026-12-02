import type { Readable, Writable } from 'node:stream';

export function watchBrowserApp(
  commands: Writable,
  events: Readable,
  location: string,
  onClose: () => void,
): void;
