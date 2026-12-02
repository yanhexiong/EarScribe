import { createInterface } from 'node:readline';

export const SHUTDOWN_MESSAGE = { type: 'listening-shutdown', protocol: 1 } as const;

function isControlMessage(message: unknown, type: string): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === type &&
    'protocol' in message &&
    message.protocol === 1
  );
}

export function watchProcessControl(
  stop: () => void,
  { stdio, start }: { stdio: boolean; start?: () => void },
): () => void {
  const onMessage = (message: unknown) => {
    if (isControlMessage(message, SHUTDOWN_MESSAGE.type)) stop();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('disconnect', stop);
  process.on('message', onMessage);
  const input = stdio ? process.stdin : undefined;
  const lines = input && createInterface({ input, crlfDelay: Infinity });
  lines?.on('line', (line) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    onMessage(message);
    if (start && isControlMessage(message, 'listening-start')) start();
  });
  lines?.on('close', stop);
  lines?.on('error', stop);
  input?.on('end', stop);
  input?.on('close', stop);
  input?.on('error', stop);
  return () => {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    process.removeListener('disconnect', stop);
    process.removeListener('message', onMessage);
    lines?.removeListener('close', stop);
    lines?.close();
    input?.removeListener('end', stop);
    input?.removeListener('close', stop);
    input?.removeListener('error', stop);
    input?.destroy();
    if (process.connected) process.disconnect?.();
  };
}
