import { expect, it } from 'vitest';
import { findPlatformBoundaryViolations as violations } from './platform-boundaries.mjs';

it('catches direct UI calls and fixed API paths across source syntax', () => {
  expect(
    violations(
      'apps/web/src/features/workspace/view.tsx',
      [
        "const a = '/api/v1/health';",
        'const b = `/api/v1/media/${id}`;',
        'window.fetch(a);',
        "globalThis['fetch'](b);",
        'fetchLocal(a);',
        '// A comment mentioning fetch and /api/v1 is fine.',
        'api.getMediaUrl(id);',
      ].join('\n'),
    ).map((issue) => issue.line),
  ).toEqual([1, 2, 3, 4, 5]);
  expect(violations('apps/web/src/api/transport.ts', "fetch('/api/v1/health');")).toEqual([]);
});

it('reserves platform-specific paths and file permission primitives for platform.ts', () => {
  const source = [
    'process.env.XDG_CACHE_HOME;',
    "process.env['XDG_DATA_HOME'];",
    "join(envDir, 'bin', 'python');",
    "paths.join(envDir, 'Scripts', 'python.exe');",
    'fchmodSync(fd, 0o600);',
    'chmodSync(path, 0o700);',
    'await chmod(path, 0o600);',
    'venvPythonPath(envDir);',
  ].join('\n');
  expect(violations('apps\\worker\\src\\runtime.ts', source).map((issue) => issue.line)).toEqual([
    1, 2, 3, 4, 5, 6, 7,
  ]);
  expect(violations('packages/platform/src/platform.ts', source)).toEqual([]);
  expect(violations('apps/worker/src/runtime.test.ts', source)).toEqual([]);
});
