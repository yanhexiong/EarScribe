import { describe, expect, it } from 'vitest';
import { findCrossPackageSourceImports } from '../../../scripts/cross-package-boundaries.mjs';

describe('cross-package source import boundary', () => {
  it('rejects relative imports into another package source tree', () => {
    const violations = findCrossPackageSourceImports(
      '/repo/apps/web/src/lib/use-audio.ts',
      "import { audioSkipTarget } from '../../../../packages/domain/src/audio-playback';",
    );

    expect(violations).toEqual([
      {
        specifier: '../../../../packages/domain/src/audio-playback',
        targetUnit: 'packages/domain',
      },
    ]);
  });

  it('rejects imports across apps and allows imports within one app', () => {
    const crossAppViolations = findCrossPackageSourceImports(
      '/repo/apps/server/src/routes.ts',
      "import { JobRunner } from '../../worker/src/runner.js';",
    );

    expect(crossAppViolations).toEqual([
      {
        specifier: '../../worker/src/runner.js',
        targetUnit: 'apps/worker',
      },
    ]);

    const sameAppViolations = findCrossPackageSourceImports(
      '/repo/apps/server/src/routes/materials.ts',
      "import { routeError } from '../route-error.js';",
    );

    expect(sameAppViolations).toEqual([]);
  });

  it('allows same-package imports and package aliases', () => {
    const violations = findCrossPackageSourceImports(
      '/repo/packages/runtime/src/routes.ts',
      [
        "import { parse } from './parser.js';",
        "import { DomainError } from '@listening/domain';",
        'const help = "import(\'../../packages/domain/src/index.js\')";',
      ].join('\n'),
    );

    expect(violations).toEqual([]);
  });

  it('checks re-exports and dynamic imports', () => {
    const violations = findCrossPackageSourceImports(
      '/repo/apps/server/src/routes.ts',
      [
        "export { DomainError } from '../../../packages/domain/src/errors.js';",
        "void import('../../../packages/runtime/src/local-speech.js');",
        "const helper = require('../../../packages/materials/src/parse.js');",
        "type Parsed = import('../../../packages/sources/src/index.js').Parsed;",
      ].join('\n'),
    );

    expect(violations.map((item) => item.targetUnit)).toEqual([
      'packages/domain',
      'packages/runtime',
      'packages/materials',
      'packages/sources',
    ]);
  });
});
