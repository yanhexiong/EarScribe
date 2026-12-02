/** Bound the Node worker heap without changing allocators inherited by Python inference.
 * Explicit operator limits take precedence; other application processes are unaffected.
 * Plain JavaScript so the launcher does not load Node's TypeScript stripper (~17 MiB).
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function workerEnvironment(env) {
  const next = { ...env };
  const options = next.NODE_OPTIONS ?? '';
  const flags = [
    /--max[-_]old[-_]space[-_]size(?:=|\s)/.test(options) ? '' : '--max-old-space-size=192',
    /--max[-_]semi[-_]space[-_]size(?:=|\s)/.test(options) ? '' : '--max-semi-space-size=4',
  ];
  if (flags.some(Boolean))
    next.NODE_OPTIONS = [next.NODE_OPTIONS, ...flags].filter(Boolean).join(' ');
  return next;
}
