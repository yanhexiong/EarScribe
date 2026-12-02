import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findExecutable } from '../packages/platform/src/platform.ts';
import { launchServices } from './service-launcher.mjs';
import { watchBrowserApp } from './watch-browser-app.mjs';

if (process.platform !== 'win32') throw new Error('Windows 便携启动器只能在 Windows 上运行。');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profile = await mkdtemp(join(tmpdir(), 'listening-app-'));
let browser;
let services;
let cleaning = false;

const cleanup = async (code = 0) => {
  if (cleaning) return;
  cleaning = true;
  services?.stop(code);
  if (browser && browser.exitCode == null && browser.signalCode == null) browser.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() =>
    console.error('浏览器仍在使用临时窗口目录，未能清理。'),
  );
};

services = launchServices({
  root,
  serverEnv: {
    ...process.env,
    LISTENING_HOST: '127.0.0.1',
    LISTENING_PORT: '0',
    LISTENING_WORKER_MODE: 'on-demand',
  },
  onServerReady: ({ host, port }) => {
    const browserPath = resolveBrowser();
    if (!browserPath)
      throw new Error('找不到 Microsoft Edge 或 Google Chrome，请安装其中一个浏览器。');
    if (typeof host !== 'string' || !Number.isInteger(port) || port < 1)
      throw new Error('服务未报告可用的监听地址。');
    const location = `http://${formatHost(host)}:${port}/?platform=windows`;
    browser = spawn(
      browserPath,
      [
        `--app=${location}`,
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        '--remote-debugging-pipe',
      ],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: false },
    );
    browser.once('error', (error) => {
      console.error(`无法打开浏览器：${error.message}`);
      void cleanup(1);
    });
    browser.once('exit', (code) => void cleanup(code ?? 0));
    watchBrowserApp(browser.stdio[3], browser.stdio[4], location, () => void cleanup());
  },
  onError: (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    void cleanup(1);
  },
});

process.once('SIGINT', () => void cleanup(0));
process.once('SIGTERM', () => void cleanup(0));

function resolveBrowser() {
  return findExecutable('msedge.exe') ?? findExecutable('chrome.exe');
}

function formatHost(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}
