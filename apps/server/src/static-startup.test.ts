import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('loads static serving without querying every CPU counter at module startup', () => {
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import os from 'node:os';
       os.cpus = () => { throw new Error('unexpected eager CPU enumeration'); };
       const { default: plugin } = await import('@fastify/static');
       if (typeof plugin !== 'function') throw new Error('static plugin unavailable');
       console.log('static serving loaded');`,
    ],
    { cwd: fileURLToPath(new URL('../../../', import.meta.url)), encoding: 'utf8' },
  );
  expect(result.trim()).toBe('static serving loaded');
});
