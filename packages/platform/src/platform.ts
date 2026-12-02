import { accessSync, chmodSync, constants, existsSync, fchmodSync, statSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';

export interface PlatformContext {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

export function dataDirectory(context: PlatformContext = {}): string {
  const { platform = process.platform, env = process.env, home = homedir() } = context;
  if (env.LISTENING_DATA_DIR) return resolvePath(platform, env.LISTENING_DATA_DIR);

  if (platform === 'win32') {
    return win32.resolve(
      joinPath(
        platform,
        env.LOCALAPPDATA ?? joinPath(platform, home, 'AppData', 'Local'),
        'Listening',
      ),
    );
  }
  if (platform === 'darwin')
    return resolvePath(
      platform,
      joinPath(platform, home, 'Library', 'Application Support', 'Listening'),
    );
  return resolvePath(
    platform,
    joinPath(
      platform,
      env.XDG_DATA_HOME ?? joinPath(platform, home, '.local', 'share'),
      'listening',
    ),
  );
}

export function cacheDirectory(context: PlatformContext = {}): string {
  const { platform = process.platform, env = process.env, home = homedir() } = context;
  if (env.LISTENING_CACHE_DIR) return resolvePath(platform, env.LISTENING_CACHE_DIR);
  if (platform === 'win32') {
    return win32.resolve(
      joinPath(
        platform,
        env.LOCALAPPDATA ?? joinPath(platform, home, 'AppData', 'Local'),
        'Listening',
        'Cache',
      ),
    );
  }
  if (platform === 'darwin')
    return resolvePath(platform, joinPath(platform, home, 'Library', 'Caches', 'Listening'));
  return resolvePath(
    platform,
    joinPath(platform, env.XDG_CACHE_HOME ?? joinPath(platform, home, '.cache'), 'listening'),
  );
}

export function extensionsDirectory(context: PlatformContext = {}): string {
  const { platform = process.platform, env = process.env, home = homedir() } = context;
  const configured = env.LISTENING_EXTENSIONS_DIR || env.LISTENING_CACHE_DIR;
  if (configured) return resolvePath(platform, configured);
  if (env.LISTENING_DATA_DIR) return joinPath(platform, dataDirectory(context), 'Extensions');
  if (platform === 'win32') {
    return resolvePath(
      platform,
      joinPath(
        platform,
        env.LOCALAPPDATA ?? joinPath(platform, home, 'AppData', 'Local'),
        'ListeningExtensions',
      ),
    );
  }
  return joinPath(platform, cacheDirectory(context), 'extensions');
}

export function legacyCacheDirectories(dir = dataDirectory()): string[] {
  return [...new Set([join(dir, 'Cache'), cacheDirectory()])];
}

export function managedEchogardenDirectory(dataDir = dataDirectory()): string {
  const current = join(extensionsDirectory(), 'echogarden');
  const legacy = join(dataDir, 'runtime-components', 'echogarden');
  return [current, legacy].find((dir) => existsSync(join(dir, 'installed.json'))) ?? current;
}

export function extensionInstallerEnvironment(env = process.env): NodeJS.ProcessEnv {
  const root = extensionsDirectory();
  return {
    ...env,
    PIP_NO_CACHE_DIR: '1',
    UV_CACHE_DIR: join(root, '.cache', 'uv'),
    UV_PYTHON_INSTALL_DIR: join(root, '.python'),
  };
}

/** New installs use one root, while readers can still recognize existing environments. */
export function localRuntimeDirectory(legacy = true): string {
  if (process.env.LISTENING_LOCAL_INFERENCE_ENV)
    return resolvePath(process.platform, process.env.LISTENING_LOCAL_INFERENCE_ENV);
  const root = extensionsDirectory();
  const current = inferenceRuntimeDirectory('cpu');
  if (!legacy) return current;
  return (
    [
      current,
      join(root, 'local-inference'),
      join(root, 'local-runtime'),
      ...legacyCacheDirectories().map((dir) => join(dir, 'local-inference')),
    ].find((dir) => existsSync(venvPythonPath(dir))) ?? current
  );
}

export function inferenceRuntimeDirectory(
  profile: 'cpu' | 'openvino' | 'directml' | 'cuda',
): string {
  return join(extensionsDirectory(), 'runtimes', profile);
}

export function venvPythonPath(environmentDirectory: string, platform = process.platform): string {
  return platform === 'win32'
    ? win32.join(environmentDirectory, 'Scripts', 'python.exe')
    : posix.join(environmentDirectory, 'bin', 'python');
}

export interface ExecutableSearchOptions extends PlatformContext {
  env?: NodeJS.ProcessEnv;
  home?: string;
  exists?: (path: string) => boolean;
  isExecutable?: (path: string) => boolean;
  allowedExtensions?: string[];
}

export function findExecutable(
  name: string,
  extraDirs: string[] = [],
  options: ExecutableSearchOptions = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const exists = options.exists ?? existsSync;
  const isExecutable = options.isExecutable ?? defaultExecutableCheck(platform);
  const pathVariable = env.PATH ?? env.Path ?? '';
  const directories = unique([
    ...pathVariable.split(delimiterFor(platform)).filter(Boolean),
    ...extraDirs,
    ...executableSearchDirectories({ platform, env, home }),
  ]);
  const extensions = options.allowedExtensions ?? executableExtensions(platform, env.PATHEXT);
  const suppliedExtension = extensions.some((extension) => name.toLowerCase().endsWith(extension));
  const candidates = suppliedExtension ? [name] : extensions.map((extension) => name + extension);

  if (name.includes('/') || name.includes('\\')) {
    for (const candidate of candidates) {
      if (exists(candidate) && isExecutable(candidate)) return candidate;
    }
  }

  for (const directory of directories) {
    for (const candidate of candidates) {
      const path = joinPath(platform, directory, candidate);
      if (exists(path) && isExecutable(path)) return path;
    }
  }

  return null;
}

export function restrictFilePermissions(
  target: number | string,
  mode = 0o600,
  platform = process.platform,
): void {
  if (platform === 'win32') return;
  if (typeof target === 'number') fchmodSync(target, mode);
  else chmodSync(target, mode);
}

export interface WindowsProcessTreeOptions {
  platform?: NodeJS.Platform;
  taskkillPath?: string;
  timeoutMs?: number;
  spawnProcess?: typeof spawn;
}

/** Terminate a Windows process and its descendants with the built-in system utility. */
export function terminateWindowsProcessTree(
  pid: number,
  options: WindowsProcessTreeOptions = {},
): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return Promise.resolve(false);
  const command =
    options.taskkillPath ?? findExecutable('taskkill', [], { platform }) ?? 'taskkill.exe';
  const spawnProcess = options.spawnProcess ?? spawn;
  const timeoutMs = options.timeoutMs ?? 5000;

  return new Promise((resolveResult) => {
    let settled = false;
    let killer: ChildProcess | undefined;
    const finish = (success: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(success);
    };
    const timer = setTimeout(() => {
      killer?.kill();
      finish(false);
    }, timeoutMs);
    try {
      killer = spawnProcess(command, ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.once('error', () => finish(false));
      killer.once('close', (code) => finish(code === 0));
    } catch {
      finish(false);
    }
  });
}

function defaultExecutableCheck(platform: NodeJS.Platform): (path: string) => boolean {
  return (path) => {
    try {
      if (!statSync(path).isFile()) return false;
      if (platform !== 'win32') accessSync(path, constants.F_OK | constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
}

function executableExtensions(platform: NodeJS.Platform, pathExt: string | undefined): string[] {
  if (platform !== 'win32') return [''];
  return [
    ...new Set(
      (pathExt ?? '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .filter(Boolean)
        .map((ext) => ext.toLowerCase()),
    ),
  ];
}

function delimiterFor(platform: NodeJS.Platform): string {
  return platform === 'win32' ? ';' : ':';
}

function joinPath(platform: NodeJS.Platform, ...parts: string[]): string {
  return platform === 'win32' ? win32.join(...parts) : posix.join(...parts);
}

function resolvePath(platform: NodeJS.Platform, path: string): string {
  return platform === 'win32' ? win32.resolve(path) : posix.resolve(path);
}

export function executableSearchDirectories(context: PlatformContext = {}): string[] {
  const platform = context.platform ?? process.platform;
  const env = context.env ?? process.env;
  const home = context.home ?? homedir();
  const localAppData = env.LOCALAPPDATA ?? joinPath(platform, home, 'AppData', 'Local');
  return [
    ...toolSearchDirectories(context),
    ...(platform === 'win32'
      ? [
          joinPath(platform, env.SystemRoot ?? 'C:\\Windows', 'System32'),
          joinPath(platform, localAppData, 'Microsoft', 'WindowsApps'),
          joinPath(platform, localAppData, 'Microsoft', 'Edge', 'Application'),
          joinPath(platform, localAppData, 'Google', 'Chrome', 'Application'),
          ...[
            env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
            env.ProgramFiles ?? 'C:\\Program Files',
          ].flatMap((programFiles) => [
            joinPath(platform, programFiles, 'Microsoft', 'Edge', 'Application'),
            joinPath(platform, programFiles, 'Google', 'Chrome', 'Application'),
          ]),
        ]
      : []),
  ];
}

export function toolSearchDirectories(context: PlatformContext = {}): string[] {
  const platform = context.platform ?? process.platform;
  const env = context.env ?? process.env;
  const home = context.home ?? homedir();
  const localAppData = env.LOCALAPPDATA ?? joinPath(platform, home, 'AppData', 'Local');
  const appData = env.APPDATA ?? joinPath(platform, home, 'AppData', 'Roaming');
  const homeTools = [
    joinPath(platform, home, '.local', 'bin'),
    joinPath(platform, home, '.cargo', 'bin'),
  ];
  if (platform !== 'win32') return homeTools;
  return [
    ...homeTools,
    joinPath(platform, home, 'scoop', 'shims'),
    joinPath(platform, localAppData, 'Microsoft', 'WinGet', 'Links'),
    joinPath(platform, localAppData, 'Programs', 'uv'),
    joinPath(platform, appData, 'Python', 'Scripts'),
    ...['310', '311', '312', '313', '314'].map((version) =>
      joinPath(platform, localAppData, 'Programs', 'Python', `Python${version}`),
    ),
  ];
}

function unique(paths: string[]): string[] {
  return [...new Set(paths)];
}
