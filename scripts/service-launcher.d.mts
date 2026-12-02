import type { EventEmitter } from 'node:events';

export interface LauncherChild extends EventEmitter {
  exitCode?: number | null;
  signalCode?: string | null;
  connected?: boolean;
  kill(signal?: string): boolean | void;
  send?(message: unknown, callback?: (error: Error | null) => void): boolean;
}

export interface LauncherSignals extends EventEmitter {
  exitCode?: number;
}

export interface ServiceLauncherOptions {
  root: string;
  serverEnv?: NodeJS.ProcessEnv;
  workerEnv?: NodeJS.ProcessEnv;
  spawnProcess?: (
    command: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; stdio: string | string[] },
  ) => LauncherChild;
  signalSource?: LauncherSignals;
  onError?: (error: unknown) => void;
  onServerReady?: (message: {
    type: string;
    protocol: number;
    host?: string;
    port?: number;
  }) => void;
}

export const SERVER_READY_MESSAGE: Readonly<{ type: 'listening-server-ready'; protocol: 1 }>;
export function launchServices(options: ServiceLauncherOptions): { stop(code?: number): void };
