import { mkdtempSync, openSync, closeSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cacheDirectory,
  dataDirectory,
  extensionsDirectory,
  findExecutable,
  restrictFilePermissions,
  terminateWindowsProcessTree,
  venvPythonPath,
} from './index.js';
import { EventEmitter } from 'node:events';
import { vi } from 'vitest';

let temporaryDirectory: string | undefined;

afterEach(() => {
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
  temporaryDirectory = undefined;
});

describe('platform paths', () => {
  it('gives the extension location priority over legacy cache and keeps the Windows defaults separate', () => {
    const env = {
      LOCALAPPDATA: 'C:\\Local',
      LISTENING_DATA_DIR: 'D:\\Study',
      LISTENING_CACHE_DIR: 'G:\\LegacyCache',
      LISTENING_EXTENSIONS_DIR: 'D:\\Models',
    };
    expect(extensionsDirectory({ platform: 'win32', env })).toBe('D:\\Models');
    expect(
      extensionsDirectory({
        platform: 'win32',
        env: { ...env, LISTENING_EXTENSIONS_DIR: undefined },
      }),
    ).toBe('G:\\LegacyCache');
    expect(
      extensionsDirectory({ platform: 'win32', env: { LOCALAPPDATA: env.LOCALAPPDATA } }),
    ).toBe('C:\\Local\\ListeningExtensions');
  });

  it('uses the configured data directory on every platform', () => {
    expect(
      dataDirectory({ platform: 'win32', env: { LISTENING_DATA_DIR: 'D:\\ListeningData' } }),
    ).toBe('D:\\ListeningData');
  });

  it('resolves the default data and cache directories by platform', () => {
    const home = '/home/example';
    expect(dataDirectory({ platform: 'linux', env: {}, home })).toBe(
      '/home/example/.local/share/listening',
    );
    expect(dataDirectory({ platform: 'linux', env: { XDG_DATA_HOME: '/data' }, home })).toBe(
      '/data/listening',
    );
    expect(dataDirectory({ platform: 'darwin', env: {}, home })).toBe(
      '/home/example/Library/Application Support/Listening',
    );
    const windowsHome = 'C:\\Users\\example';
    expect(dataDirectory({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Local' }, home })).toBe(
      'C:\\Local\\Listening',
    );
    expect(dataDirectory({ platform: 'win32', env: {}, home: windowsHome })).toBe(
      'C:\\Users\\example\\AppData\\Local\\Listening',
    );

    expect(cacheDirectory({ platform: 'linux', env: {}, home })).toBe(
      '/home/example/.cache/listening',
    );
    expect(cacheDirectory({ platform: 'linux', env: { XDG_CACHE_HOME: '/cache' }, home })).toBe(
      '/cache/listening',
    );
    expect(cacheDirectory({ platform: 'darwin', env: {}, home })).toBe(
      '/home/example/Library/Caches/Listening',
    );
    expect(
      cacheDirectory({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Local' }, home: windowsHome }),
    ).toBe('C:\\Local\\Listening\\Cache');
    expect(cacheDirectory({ platform: 'win32', env: {}, home: windowsHome })).toBe(
      'C:\\Users\\example\\AppData\\Local\\Listening\\Cache',
    );
  });

  it('chooses the Windows virtual environment interpreter path', () => {
    expect(venvPythonPath('C:\\Listening\\venv', 'win32')).toBe(
      'C:\\Listening\\venv\\Scripts\\python.exe',
    );
    expect(venvPythonPath('/tmp/venv', 'linux')).toBe('/tmp/venv/bin/python');
  });
});

describe('executable discovery', () => {
  it('searches Windows PATHEXT and common uv installation directories', () => {
    const candidate = 'C:\\Users\\learner\\.cargo\\bin\\uv.exe';
    const resolved = findExecutable('uv', [], {
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32', USERPROFILE: 'C:\\Users\\learner' },
      home: 'C:\\Users\\learner',
      exists: (path) => path === candidate,
      isExecutable: () => true,
    });
    expect(resolved).toBe(candidate);
  });

  it('honors an injected Windows extension list and executable directory', () => {
    const candidate = 'C:\\tools\\custom.cmd';
    expect(
      findExecutable('custom', ['C:\\tools'], {
        platform: 'win32',
        env: { PATH: '', PATHEXT: '.CMD;.EXE' },
        home: 'C:\\Users\\learner',
        exists: (path) => path === candidate,
        isExecutable: () => true,
      }),
    ).toBe(candidate);
  });

  it('can restrict Windows process launch discovery to directly spawnable executables', () => {
    const executable = 'C:\\tools\\uv.exe';
    const shim = 'C:\\tools\\uv.cmd';
    expect(
      findExecutable('uv', ['C:\\tools'], {
        platform: 'win32',
        env: { PATH: '', PATHEXT: '.CMD;.EXE' },
        home: 'C:\\Users\\learner',
        exists: (path) => path === executable || path === shim,
        isExecutable: () => true,
        allowedExtensions: ['.exe'],
      }),
    ).toBe(executable);
  });

  it('finds Python in a standard per-user Windows installation directory', () => {
    const candidate = 'C:\\Users\\learner\\AppData\\Local\\Programs\\Python\\Python312\\python.exe';
    expect(
      findExecutable('python', [], {
        platform: 'win32',
        env: { PATH: '', LOCALAPPDATA: 'C:\\Users\\learner\\AppData\\Local' },
        home: 'C:\\Users\\learner',
        exists: (path) => path === candidate,
        isExecutable: () => true,
      }),
    ).toBe(candidate);
  });

  it('requires execute permission for POSIX binaries', () => {
    const path = '/usr/bin/python';
    let executable = false;
    expect(
      findExecutable('python', [], {
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        home: '/home/example',
        exists: (candidate) => candidate === path,
        isExecutable: () => executable,
      }),
    ).toBeNull();
    executable = true;
    expect(
      findExecutable('python', [], {
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        home: '/home/example',
        exists: (candidate) => candidate === path,
        isExecutable: () => executable,
      }),
    ).toBe(path);
  });

  it('includes per-user browser install folders in Windows discovery', () => {
    const candidate = 'C:\\Users\\learner\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
    expect(
      findExecutable('chrome', [], {
        platform: 'win32',
        env: { PATH: '', LOCALAPPDATA: 'C:\\Users\\learner\\AppData\\Local' },
        home: 'C:\\Users\\learner',
        exists: (path) => path === candidate,
        isExecutable: () => true,
      }),
    ).toBe(candidate);
  });
});

describe('file permissions', () => {
  it('applies POSIX permissions and safely skips chmod on Windows', () => {
    expect(() => restrictFilePermissions(-1, 0o600, 'win32')).not.toThrow();
    if (process.platform === 'win32') return;
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'listening-platform-permissions-'));
    const file = join(temporaryDirectory, 'private.json');
    const descriptor = openSync(file, 'w', 0o644);
    try {
      expect(() => restrictFilePermissions(descriptor, 0o600, 'win32')).not.toThrow();
      restrictFilePermissions(descriptor, 0o600, 'linux');
      expect(statSync(file).mode & 0o777).toBe(0o600);
      restrictFilePermissions(file, 0o640, 'linux');
      expect(statSync(file).mode & 0o777).toBe(0o640);
      expect(() => restrictFilePermissions(file, 0o600, 'win32')).not.toThrow();
    } finally {
      closeSync(descriptor);
    }
  });
});

describe('Windows child process cleanup', () => {
  it('uses taskkill with the process tree flags', async () => {
    const taskkill = new EventEmitter() as EventEmitter & { kill: () => void };
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => taskkill.emit('close', 0));
      return taskkill;
    });

    await expect(
      terminateWindowsProcessTree(4321, {
        platform: 'win32',
        taskkillPath: 'C:\\Windows\\System32\\taskkill.exe',
        spawnProcess: spawnProcess as never,
      }),
    ).resolves.toBe(true);
    expect(spawnProcess).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\taskkill.exe',
      ['/PID', '4321', '/T', '/F'],
      { windowsHide: true, stdio: 'ignore' },
    );
  });

  it('returns false when the process tree command fails', async () => {
    const taskkill = new EventEmitter() as EventEmitter & { kill: () => void };
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => taskkill.emit('close', 1));
      return taskkill;
    });
    await expect(
      terminateWindowsProcessTree(4321, {
        platform: 'win32',
        taskkillPath: 'taskkill.exe',
        spawnProcess: spawnProcess as never,
      }),
    ).resolves.toBe(false);
  });
});
