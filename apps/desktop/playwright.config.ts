import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.EXEC_E2E_PORT || 4173);
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e/specs',
  globalSetup: './e2e/fixtures/global-setup.ts',
  globalTeardown: './e2e/fixtures/global-teardown.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // One retry on hosted runners only. A retried pass is reported as "flaky" in the run output, so it stays visible.
  // Evidence for it: hosted WebKit stalled 49 s mid-drag with no page error (08c-canvas-drawing), which no product change addresses.
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: process.env.CI
    ? [['html', { outputFolder: 'playwright-report', open: 'never' }], ['list']]
    : [['list']],
  use: {
    baseURL: BASE_URL,
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 20_000,
  },
  webServer: {
    command: 'node e2e/scripts/serve-dist.mjs',
    url: `${BASE_URL}/__e2e_health__`,
    reuseExistingServer: false,
    // The bundle build runs once per shard on shared runners, so CI needs far more headroom than a warm local run.
    timeout: process.env.CI ? 900_000 : 240_000,
  },
  projects: [
    {
      name: 'webkit',
      use: {
        ...devices['Desktop Safari'],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});
