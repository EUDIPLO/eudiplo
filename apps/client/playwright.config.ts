import { defineConfig, devices } from '@playwright/test';
import { hasAuthCredentials, resolvedE2EConfig } from './e2e/support/e2e-config';

const { baseURL, backendURL, useBuild } = resolvedE2EConfig;

// E2E_USE_BUILD=true (CI) runs the built backend against a fresh database and
// serves the production client build; build both first. Otherwise the dev
// servers start, or already running ones are reused.
const webServer = useBuild
  ? [
      {
        command: 'node e2e/support/start-backend.mjs',
        url: backendURL,
        timeout: 120 * 1000,
        reuseExistingServer: false,
      },
      {
        command: 'node e2e/support/serve-dist.mjs',
        url: baseURL,
        timeout: 30 * 1000,
        reuseExistingServer: false,
      },
    ]
  : [
      {
        command: 'pnpm run dev',
        cwd: '../backend',
        url: backendURL,
        timeout: 180 * 1000,
        reuseExistingServer: !process.env['CI'],
      },
      {
        command: 'pnpm exec ng serve --host 127.0.0.1 --port 4200',
        cwd: '.',
        url: baseURL,
        timeout: 180 * 1000,
        reuseExistingServer: !process.env['CI'],
      },
    ];

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 2 : 0,
  // GitHub's ubuntu-latest runner has 4 vCPUs, shared by Chromium, the
  // backend and the static server. 3 workers ran the suite in 4.4 minutes,
  // 2 in 5.4 and 1 in 8.3, without flaky tests.
  workers: process.env['CI'] ? 3 : undefined,
  reporter: process.env['CI'] ? [['github'], ['html', { open: 'never' }]] : 'html',
  // E2E_COVERAGE=true writes the client's coverage to coverage/e2e.
  globalSetup: './e2e/support/coverage-global-setup.ts',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  webServer,
  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        storageState: hasAuthCredentials ? 'playwright/.auth/user.json' : undefined,
      },
      dependencies: ['setup'],
      testIgnore: /auth\.setup\.ts/,
    },
  ],
});
