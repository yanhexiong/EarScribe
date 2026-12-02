import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  findCrossPackageSourceImports,
  relativeWorkspacePath,
} from './cross-package-boundaries.mjs';
import { checkStorageBoundaries } from './storage-boundaries.ts';
import { findPlatformBoundaryViolations } from './platform-boundaries.mjs';
const failures = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (/\.[tj]sx?$/.test(path) && !/\.test\./.test(path)) {
      const source = await readFile(path, 'utf8');
      for (const match of source.matchAll(/(?:from\s+|import\s*\()(['"])([^'"]+)\1/g)) {
        if (
          /^(node:|fastify|react|@listening\/(storage|sources|providers|materials|platform|runtime)|better-sqlite3)/.test(
            match[2],
          )
        )
          failures.push(`${path}: domain imports adapter ${match[2]}`);
      }
    }
  }
}
await walk('packages/domain/src');
failures.push(...(await checkStorageBoundaries(process.cwd())));

async function checkCrossPackageImports(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        !['node_modules', 'dist', '.gradle', 'target'].includes(entry.name) &&
        path !== join('apps', 'desktop', 'src-tauri', 'resources')
      )
        await checkCrossPackageImports(path);
    } else if (
      /\.(?:[cm]?ts|tsx|jsx?|mts)$/.test(path) &&
      !/\.test\./.test(path) &&
      !/\.spec\./.test(path)
    ) {
      const source = await readFile(path, 'utf8');
      for (const issue of findPlatformBoundaryViolations(path, source)) {
        failures.push(
          `${relativeWorkspacePath(process.cwd(), path)}:${issue.line}: ${issue.message}`,
        );
      }
      for (const violation of findCrossPackageSourceImports(path, source)) {
        failures.push(
          `${relativeWorkspacePath(process.cwd(), path)}: relative import ${violation.specifier} enters ${violation.targetUnit}/src; use its public entry point`,
        );
      }
    }
  }
}

await checkCrossPackageImports('apps');
await checkCrossPackageImports('packages');
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('Domain dependency boundary: OK');
console.log('Full snapshot boundary: OK');
console.log('Cross-package source import boundary: OK');
console.log('Web API and OS platform boundaries: OK');
