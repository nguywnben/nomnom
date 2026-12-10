import { defineConfig, devices } from '@playwright/test';

// E2E against the production build (`vite preview`) plus a real API.
// The API + MySQL are provisioned by CI (quality-gate `e2e` job) or by the
// developer locally (see docs/RELEASE_RUNBOOK.md). The preview server
// proxies /api via vite.config.js (VITE_API_PROXY_TARGET, default :3000).
const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:4173';

export default defineConfig({
  testDir: './e2e',
  // Seeded accounts share one database, so keep runs serial and isolated.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // Force a production build: NODE_ENV=test (set by CI/verify-release for
    // the API) otherwise leaks into `vite build`, shipping development
    // React whose StrictMode double effects break session restore.
    // `env` (not a POSIX `NODE_ENV=...` shell prefix) keeps this working
    // on Windows PowerShell too.
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4173',
    env: { NODE_ENV: 'production' },
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
  },
});
