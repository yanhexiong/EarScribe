import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployWindowsPackage, stageWindowsPackage } from './windows-package-files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputArgument = process.argv.indexOf('--out');
const outputPath =
  outputArgument >= 0 ? process.argv[outputArgument + 1] : 'artifacts/windows/listening';
if (!outputPath) throw new Error('--out requires an output directory.');
const output = resolve(root, outputPath);
const relativeOutput = relative(root, output);
const firstOutputDirectory = relativeOutput.split(sep)[0];
if (['apps', 'packages', 'scripts', '.github'].includes(firstOutputDirectory))
  throw new Error('Windows package output must not be inside source directories.');
if (existsSync(output)) throw new Error(`Output already exists. Choose another path: ${output}`);
for (const required of ['dist/server.js', 'dist/worker.js', 'apps/web/dist/index.html']) {
  if (!existsSync(join(root, required))) throw new Error(`Missing build output: ${required}`);
}

mkdirSync(dirname(output), { recursive: true });
const staging = mkdtempSync(join(dirname(output), 'listening-windows-stage-'));
try {
  stageWindowsPackage(root, staging, { browserLauncher: true });
  deployWindowsPackage(staging, output);

  writeFileSync(
    join(output, 'README-Windows.txt'),
    [
      'EarScribe portable desktop app',
      '',
      'Requirements: Node.js 24 and Microsoft Edge or Google Chrome.',
      'Start: double-click Listening.cmd.',
      'For PDF handout export, open a terminal in this folder and run:',
      '  node --experimental-strip-types scripts/setup-export-documents.mjs',
      'For local speech and subtitle recognition, use the in-app Install local runtime action.',
      'The app binds only to 127.0.0.1 and chooses an available port.',
      'User data is stored in %LOCALAPPDATA%\\Listening unless LISTENING_DATA_DIR is set.',
      'The server starts its worker when there are jobs and stops it after it becomes idle.',
      'Closing the app window shuts down the service and any active worker.',
      '',
    ].join('\r\n'),
  );
  console.log(`Windows portable package created at ${output}`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
