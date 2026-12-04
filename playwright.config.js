import { defineConfig } from '@playwright/test';

/* The smoke suite is a single spec (tests/smoke.js) that serves docs/ itself,
   so there is no webServer block and it must run serially. */
export default defineConfig({
  testDir: './tests',
  testMatch: 'smoke.js',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  reporter: process.env.CI ? 'line' : 'list',
  use: {
    headless: true,
    trace: 'retain-on-failure',
  },
});
