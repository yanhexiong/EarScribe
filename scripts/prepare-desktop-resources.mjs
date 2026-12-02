import { spawnSync } from 'node:child_process';
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDesktopBackend } from './build-desktop-backend.mjs';
import { stageWindowsDesktopFiles } from './windows-package-files.mjs';

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw new Error('Build the Windows x64 desktop package on a Windows x64 host.');

const root = fileURLToPath(new URL('..', import.meta.url));
const desktop = join(root, 'apps/desktop');
const tauri = join(desktop, 'src-tauri');
const resources = join(tauri, 'resources');
const resourceName = 'listening-backend';
const backend = join(resources, resourceName);
const target = 'x86_64-pc-windows-msvc';
const artifacts = resolve(
  root,
  process.env.LISTENING_WINDOWS_ARTIFACTS_DIR || 'artifacts/windows-tauri',
);
const portableOverride = process.env.LISTENING_PORTABLE_DIR;

function publishPortable(binary, binaryName, destination) {
  // Windows refuses write access to a running executable. Check before moving its resources.
  for (const name of [binaryName, 'Listening.exe']) {
    const installedBinary = join(destination, name);
    if (existsSync(installedBinary)) closeSync(openSync(installedBinary, 'r+'));
  }

  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, '.earscribe-portable-stage-'));
  const next = join(staging, 'next');
  const previous = join(staging, 'previous');
  let replacing = false;
  let published = false;
  try {
    mkdirSync(next);
    cpSync(binary, join(next, binaryName));
    cpSync(backend, join(next, resourceName), { recursive: true });
    if (existsSync(destination)) {
      renameSync(destination, previous);
      replacing = true;
    }
    try {
      renameSync(next, destination);
      published = true;
    } catch (error) {
      if (replacing) {
        renameSync(previous, destination);
        replacing = false;
      }
      throw error;
    }
  } finally {
    if (!replacing || published) {
      try {
        rmSync(staging, { recursive: true, force: true });
      } catch (error) {
        if (!published) throw error;
        console.warn(`Could not remove previous staging files at ${staging}: ${error.message}`);
      }
    }
  }
}

const node = resolve(process.env.LISTENING_NODE_BIN || process.execPath);
const probe = spawnSync(
  node,
  ['-p', '[process.versions.node.split(".")[0], process.platform, process.arch].join("/")'],
  { env: { ...process.env, NODE_OPTIONS: '' }, encoding: 'utf8', windowsHide: true, timeout: 5000 },
);
if (probe.status !== 0 || probe.stdout.trim() !== '24/win32/x64')
  throw new Error('LISTENING_NODE_BIN or the build process must provide Windows x64 Node.js 24.');

mkdirSync(resources, { recursive: true });
const staged = mkdtempSync(join(resources, 'listening-desktop-stage-'));
try {
  stageWindowsDesktopFiles(root, staged);
  await buildDesktopBackend(root, staged);
  if (
    readdirSync(staged, { recursive: true, withFileTypes: true }).some(
      (entry) => entry.name === 'node_modules',
    )
  ) {
    throw new Error('The static desktop backend must not contain node_modules.');
  }
  cpSync(node, join(staged, 'node.exe'));
  rmSync(backend, { recursive: true, force: true });
  renameSync(staged, backend);
  console.log(`Desktop backend staged at ${backend}`);
} finally {
  rmSync(staged, { recursive: true, force: true });
}

const bundle = process.argv.includes('--bundle');
const portableOnly = process.argv.includes('--portable');
if (bundle && portableOnly) throw new Error('Choose either --bundle or --portable.');
if (bundle || portableOnly) {
  const config = JSON.parse(readFileSync(join(tauri, 'tauri.conf.json'), 'utf8'));
  const binaryName = `${config.mainBinaryName}.exe`;
  const require = createRequire(join(desktop, 'package.json'));
  const cli = join(dirname(require.resolve('@tauri-apps/cli')), 'tauri.js');
  const build = spawnSync(
    process.execPath,
    [
      cli,
      'build',
      '--target',
      target,
      '--config',
      'src-tauri/tauri.production.conf.json',
      ...(portableOnly ? ['--no-bundle'] : []),
      ...(process.argv.includes('--offline-webview')
        ? [
            '--config',
            '{"bundle":{"windows":{"webviewInstallMode":{"type":"offlineInstaller","silent":true}}}}',
          ]
        : []),
      '--',
      '--locked',
    ],
    { cwd: desktop, stdio: 'inherit', windowsHide: true },
  );
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
  const release = resolve(tauri, process.env.CARGO_TARGET_DIR || 'target', target, 'release');
  const binary = join(release, binaryName);
  if (!existsSync(binary)) throw new Error(`Missing the desktop executable at ${binary}`);
  mkdirSync(artifacts, { recursive: true });
  let portable = portableOverride
    ? resolve(portableOverride)
    : join(artifacts, 'earscribe-portable');
  try {
    publishPortable(binary, binaryName, portable);
  } catch (error) {
    if (portableOverride || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
    portable = join(artifacts, 'earscribe-portable-next');
    publishPortable(binary, binaryName, portable);
  }
  console.log(`Desktop portable directory created at ${portable}`);
  if (portableOnly) process.exit(0);
  const installer = `${config.productName}_${config.version}_x64-setup.exe`;
  const nsis = join(release, 'bundle/nsis');
  if (!readdirSync(nsis).includes(installer))
    throw new Error(`Missing the NSIS installer at ${join(nsis, installer)}`);
  cpSync(join(nsis, installer), join(artifacts, installer));
  const zip = join(artifacts, 'earscribe-windows-x64.zip');
  rmSync(zip, { force: true });
  const archive = spawnSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference = 'Stop'; [IO.Compression.ZipFile]::CreateFromDirectory($env:LISTENING_PACKAGE_DIRECTORY, $env:LISTENING_PACKAGE_ARCHIVE)",
    ],
    {
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...process.env,
        LISTENING_PACKAGE_DIRECTORY: portable,
        LISTENING_PACKAGE_ARCHIVE: zip,
      },
    },
  );
  if (archive.error) throw archive.error;
  if (archive.status !== 0) throw new Error('Could not write the Windows portable ZIP.');
  console.log(`Desktop NSIS installer copied to ${join(artifacts, installer)}`);
}
