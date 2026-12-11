import { defineConfig, devices } from '@playwright/test';

// Own ports so a running dev stack (3000/5173) is never reused: every run starts on a freshly seeded in-memory DB.
const API_PORT = 3100;
const WEB_PORT = 5180;
export const E2E_API_TOKEN = 'e2e-service-token-not-secret';

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.e2e.ts',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false, // one shared in-memory DB; specs stay independent but run in order
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    // Locally drive the installed Edge (no browser download); CI installs Playwright's Chromium.
    ...devices['Desktop Chrome'],
    channel: process.env.CI ? undefined : 'msedge',
  },
  webServer: [
    {
      command: 'node src/dev-lite.js',
      cwd: '../backend',
      url: `http://localhost:${API_PORT}/health`,
      env: { PORT: String(API_PORT), API_TOKEN: E2E_API_TOKEN, LOG_LEVEL: 'warn' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `node node_modules/vite/bin/vite.js --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      env: { VITE_API_PROXY: `http://localhost:${API_PORT}` },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
