import { expect, it } from 'vitest';
import { workerEnvironment } from '../../../scripts/worker-environment.mjs';
it('limits the worker allocation budget without mutating the parent environment', () => {
  const original = { NODE_OPTIONS: '--enable-source-maps', PATH: '/bin' };
  expect(workerEnvironment(original)).toEqual({
    ...original,
    NODE_OPTIONS: '--enable-source-maps --max-old-space-size=192 --max-semi-space-size=4',
  });
  expect(original.NODE_OPTIONS).toBe('--enable-source-maps');
});
it.each([
  '--max-old-space-size=512 --max-semi-space-size=16',
  '--max_old_space_size 768 --max_semi_space_size 8',
])('preserves explicit memory configuration: %s', (NODE_OPTIONS) => {
  const env = { NODE_OPTIONS, MALLOC_ARENA_MAX: '4', MALLOC_TRIM_THRESHOLD_: '262144' };
  expect(workerEnvironment(env)).toEqual(env);
});
it('adds only the heap limit the operator left unset', () => {
  expect(workerEnvironment({ NODE_OPTIONS: '--max-old-space-size=512' }).NODE_OPTIONS).toBe(
    '--max-old-space-size=512 --max-semi-space-size=4',
  );
});
it('leaves native inference allocation at its default unless the operator configured it', () => {
  const env = workerEnvironment({});
  expect(env.MALLOC_ARENA_MAX).toBeUndefined();
  expect(env.MALLOC_TRIM_THRESHOLD_).toBeUndefined();
});
