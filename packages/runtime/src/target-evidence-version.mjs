import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dependencyNames = ['compromise', 'dictionary-en', 'nspell', 'diff', 'fastest-levenshtein'];

const sourceNames = [
  'packages/domain/src/adapters/library-linguistics.ts',
  'packages/domain/src/error-analysis.ts',
  'packages/domain/src/ports/linguistics.ts',
  'packages/domain/src/target-evidence.ts',
  'packages/domain/src/text-normalization.ts',
  'packages/runtime/src/target-evidence.ts',
  'packages/runtime/src/target-evidence-inputs.ts',
  'packages/runtime/src/derived-data.ts',
  'packages/runtime/src/history-index/targets.ts',
  'packages/runtime/src/history-index/index.ts',
  'packages/runtime/src/history-index/successes.ts',
  'packages/runtime/src/history-index/source-readers.ts',
  'packages/runtime/src/history-index/source-references.ts',
  'packages/runtime/src/history-index/batches.ts',
  'packages/runtime/src/statistics-projection.ts',
  'packages/runtime/src/target-evidence-version.mjs',
];

export function readTargetEvidenceAnalyzerVersionInputs(rootDir = defaultRootDir()) {
  const packageVersions = Object.fromEntries(
    dependencyNames.map((name) => [name, readInstalledPackageVersion(rootDir, name)]),
  );
  const sourceContents = Object.fromEntries(
    sourceNames.map((name) => [
      name,
      readFileSync(resolve(rootDir, name), 'utf8').replace(/\r\n?/g, '\n'),
    ]),
  );
  return { packageVersions, sourceContents };
}

export function computeTargetEvidenceAnalyzerVersion({ packageVersions, sourceContents }) {
  const dependencies = Object.fromEntries(
    Object.entries(packageVersions).sort(([left], [right]) => compareCodePoints(left, right)),
  );
  const sources = Object.fromEntries(
    Object.entries(sourceContents)
      .sort(([left], [right]) => compareCodePoints(left, right))
      .map(([name, content]) => [name, createHash('sha256').update(content).digest('hex')]),
  );
  const inputs = JSON.stringify({ dependencies, sources });
  return `target-evidence-v2:${createHash('sha256').update(inputs).digest('hex')}`;
}

export function getTargetEvidenceAnalyzerVersion(rootDir) {
  return computeTargetEvidenceAnalyzerVersion(readTargetEvidenceAnalyzerVersionInputs(rootDir));
}

function readInstalledPackageVersion(rootDir, packageName) {
  const requireFromRoot = createRequire(join(rootDir, 'package.json'));
  let directory = dirname(requireFromRoot.resolve(packageName));
  while (directory !== dirname(directory)) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
      if (manifest.name === packageName && typeof manifest.version === 'string') {
        return manifest.version;
      }
    } catch {
      // Continue walking up from package entry points inside nested directories.
    }
    directory = dirname(directory);
  }
  throw new Error(`无法读取已安装依赖版本：${packageName}`);
}

function defaultRootDir() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
}

function compareCodePoints(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
