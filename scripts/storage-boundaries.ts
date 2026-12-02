import ts from 'typescript';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const fullSnapshotMethods = new Set([
  'readFullSnapshot',
  'runFullSnapshot',
  'loadFullSnapshot',
  'exportData',
  'replaceData',
]);
const archiveModules = new Set([
  'packages/storage/src/index.ts',
  'packages/storage/src/state-repository.ts',
  'packages/runtime/src/backup.ts',
  // This synthetic-only harness measures the archive API on historical commits.
  'scripts/benchmark-history.ts',
]);
const isTest = (path: string) =>
  /(?:^|\/)(?:test|tests|fixtures)(?:\/)|\.(?:test|spec)\.[cm]?[tj]sx?$/u.test(path);

/** Inspect references as well as calls so aliases cannot silently bypass the archive boundary. */
export function forbiddenSnapshotReferences(source: string, path: string): string[] {
  const normalizedPath = path.replaceAll('\\', '/');
  if (isTest(normalizedPath) || archiveModules.has(normalizedPath)) return [];
  const file = ts.createSourceFile(normalizedPath, source, ts.ScriptTarget.Latest, true);
  const failures: string[] = [];
  const reject = (node: ts.Node, method: string) => {
    if (fullSnapshotMethods.has(method))
      failures.push(
        `${normalizedPath}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}: full snapshot ${method} is reserved for storage/archive modules`,
      );
  };
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node)) reject(node, node.name.text);
    if (ts.isImportSpecifier(node)) reject(node, (node.propertyName ?? node.name).text);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression))
      reject(node, node.expression.text);
    if (
      ts.isElementAccessExpression(node) &&
      node.argumentExpression &&
      ts.isStringLiteralLike(node.argumentExpression)
    )
      reject(node, node.argumentExpression.text);
    if (ts.isBindingElement(node)) {
      const key = node.propertyName ?? node.name;
      if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) reject(node, key.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return failures;
}

export async function checkStorageBoundaries(root: string): Promise<string[]> {
  const failures: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', 'target'].includes(entry.name)) continue;
      const path = join(directory, entry.name);
      if (path === join(root, 'apps', 'desktop', 'src-tauri', 'resources')) continue;
      if (entry.isDirectory()) await walk(path);
      else if (/\.[cm]?[tj]sx?$/u.test(entry.name))
        failures.push(
          ...forbiddenSnapshotReferences(await readFile(path, 'utf8'), relative(root, path)),
        );
    }
  };
  for (const directory of ['apps', 'packages', 'scripts']) await walk(join(root, directory));
  return failures;
}
