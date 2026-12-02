import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

const runtimeFiles = [
  'apps/web/dist',
  'scripts/acoustic-align.mjs',
  'scripts/windows-hardware.ps1',
  'scripts/requirements-local-inference.txt',
  'scripts/requirements-inference-accelerated.txt',
  'scripts/requirements-english-ctc-quantize.txt',
  'scripts/requirements-english-ctc.txt',
  'scripts/english-ctc-runtime.py',
  'scripts/inference_provider.py',
  'scripts/quantize-english-ctc.py',
  'scripts/alignment_normalization.py',
  'scripts/ctc_standard.py',
  'scripts/ctc_emissions.py',
  'scripts/vad_common.py',
  'scripts/subtitle_ocr_pool.py',
  'scripts/subtitle_ocr_box_reuse.py',
  'scripts/local-transcription.py',
  'scripts/vulkan-transcription.mjs',
  'scripts/subtitle-ocr.py',
  'scripts/subtitle-image-preprocess.py',
  'scripts/export-pdf.py',
  'docs/API_INTEGRATION_GUIDE.md',
  'docs/API_INTEGRATION_GUIDE.en.md',
];

export function stageWindowsDesktopFiles(root, staging) {
  for (const path of runtimeFiles) copyPackagePath(root, staging, path);
  writeFileSync(join(staging, 'package.json'), '{"type":"module"}\n');
}

export function stageWindowsPackage(root, staging, { browserLauncher = false } = {}) {
  for (const path of [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'patches/@fastify__static@8.3.0.patch',
    'dist/server.js',
    'dist/worker.js',
    'packages/platform/src/index.ts',
    'packages/platform/src/platform.ts',
    'scripts/setup-export-documents.mjs',
    ...runtimeFiles,
  ])
    copyPackagePath(root, staging, path);
  for (const workspace of ['apps', 'packages']) {
    for (const entry of readdirSync(join(root, workspace), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const packagePath = join(workspace, entry.name, 'package.json');
      if (existsSync(join(root, packagePath))) copyPackagePath(root, staging, packagePath);
    }
  }
  if (browserLauncher) {
    for (const path of [
      'dist/server.js.map',
      'dist/worker.js.map',
      'scripts/portable-launcher.mjs',
      'scripts/service-launcher.mjs',
      'scripts/watch-browser-app.mjs',
      'scripts/worker-environment.mjs',
      'Listening.cmd',
      'start-listening.ps1',
    ])
      copyPackagePath(root, staging, path);
  }
}

function copyPackagePath(root, staging, path) {
  const source = join(root, path);
  if (!existsSync(source)) throw new Error(`Required Windows package source is missing: ${path}`);
  const target = join(staging, path);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true });
}

export function deployWindowsPackage(staging, output) {
  const args = [
    '--filter=listening',
    'deploy',
    '--prod',
    '--config.inject-workspace-packages=true',
    '--config.node-linker=hoisted',
  ];
  const options = { cwd: staging, stdio: 'inherit', windowsHide: true };
  const pnpm = process.env.npm_execpath;
  let deploy;
  if (pnpm && isAbsolute(pnpm) && /[/\\]pnpm\.[cm]?js$/i.test(pnpm)) {
    deploy = spawnSync(process.execPath, [pnpm, ...args, output], options);
  } else if (process.platform === 'win32') {
    // Single-quote our static arguments and pass the output path as an environment value.
    const flags = args.map((argument) => `'${argument}'`).join(' ');
    deploy = spawnSync(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `if (Get-Command pnpm -ErrorAction SilentlyContinue) { pnpm ${flags} $env:LISTENING_PACKAGE_DESTINATION } else { corepack pnpm ${flags} $env:LISTENING_PACKAGE_DESTINATION }; exit $LASTEXITCODE`,
      ],
      { ...options, env: { ...process.env, LISTENING_PACKAGE_DESTINATION: output } },
    );
  } else {
    deploy = spawnSync('pnpm', [...args, output], options);
  }
  if (deploy.error) throw deploy.error;
  if (deploy.status !== 0) throw new Error(`pnpm deploy failed with exit code ${deploy.status}`);
}
