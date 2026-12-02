import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import chromium from '@sparticuz/chromium';
const externalServer = process.env.LISTENING_E2E_BASE_URL;
// Playwright loads this config again in each worker. Share the runner's temporary
// directories and port so workers target the server that the runner started.
const scratch = (process.env.LISTENING_E2E_RUN_ROOT ??= mkdtempSync(
  join(tmpdir(), 'listening-e2e-'),
));
const port = externalServer
  ? null
  : (process.env.LISTENING_E2E_RUN_PORT ??= String(await loopbackPort()));
const baseURL = externalServer ?? `http://127.0.0.1:${port}`;

async function loopbackPort() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address() as AddressInfo;
  await new Promise<void>((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: process.env.LISTENING_E2E_OUTPUT_DIR ?? join(scratch, 'results'),
  fullyParallel: false,
  workers: 1,
  timeout: 60000,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL,
    headless: true,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 1000 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath:
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
        (process.platform === 'win32' ? undefined : await chromium.executablePath()),
      args: chromium.args.filter(
        (arg) =>
          ![
            '--single-process',
            '--disable-web-security',
            '--allow-running-insecure-content',
          ].includes(arg),
      ),
    },
  },
  webServer: externalServer
    ? undefined
    : {
        command: 'node scripts/start.mjs',
        url: baseURL + '/api/v1/health',
        reuseExistingServer: false,
        timeout: 60000,
        env: {
          LISTENING_HOST: '127.0.0.1',
          LISTENING_PORT: String(port),
          LISTENING_DATA_DIR: process.env.LISTENING_E2E_DATA_DIR ?? join(scratch, 'data'),
          LISTENING_EXTENSIONS_DIR: join(scratch, 'extensions'),
          LISTENING_CACHE_DIR: join(scratch, 'cache'),
          LISTENING_DESKTOP_CONFIG_DIR: join(scratch, 'desktop-config'),
        },
      },
});
