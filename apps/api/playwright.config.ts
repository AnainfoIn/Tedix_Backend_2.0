import { defineConfig } from '@playwright/test';

/**
 * API tests over HTTP against the built server and a throwaway Postgres database (README, "Playwright API tests").
 * playwright/support/start-server.ts recreates the database, fills it and starts dist/main.js.
 */
const PORT = Number(process.env.PLAYWRIGHT_API_PORT ?? 4100);

export default defineConfig({
  testDir: 'playwright/tests',
  outputDir: 'reports/playwright/artifacts',
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  webServer: {
    command: 'npm run build && node -r ts-node/register/transpile-only playwright/support/start-server.ts',
    url: `http://127.0.0.1:${PORT}/healthcheck/db`,
    env: { PORT: String(PORT) },
    timeout: 240_000,
    reuseExistingServer: false,
  },
  reporter: [
    ['list'],
    ['html', { outputFolder: 'reports/playwright/html', open: 'never' }],
    ['junit', { outputFile: 'reports/playwright/junit.xml' }],
    ['json', { outputFile: 'reports/playwright/results.json' }],
    ['./playwright/support/feature-reporter.ts'],
  ],
});
