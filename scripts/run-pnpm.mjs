import { spawn, spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';

function pnpmInvocation(args, options) {
  const env = options.env ?? process.env;
  const pnpm = env.npm_execpath;
  if (pnpm && isAbsolute(pnpm) && /[/\\]pnpm\.[cm]?js$/i.test(pnpm)) {
    return [process.execPath, [pnpm, ...args], options];
  }
  if (process.platform === 'win32') {
    return [
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'corepack pnpm @(ConvertFrom-Json $env:LISTENING_PNPM_ARGS); exit $LASTEXITCODE',
      ],
      { ...options, env: { ...env, LISTENING_PNPM_ARGS: JSON.stringify(args) } },
    ];
  }
  return ['pnpm', args, options];
}

export function spawnPnpm(args, options) {
  return spawn(...pnpmInvocation(args, options));
}

export function runPnpm(args) {
  const result = spawnSync(...pnpmInvocation(args, { stdio: 'inherit', windowsHide: true }));
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
