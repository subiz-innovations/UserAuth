import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'dist/e2e',
  testMatch: '*.spec.js',
  globalSetup: './dist/e2e/setup.js',
  workers: 1,
  timeout: 60_000,
  outputDir: 'test-results',
  use: { baseURL: 'http://localhost:3101', viewport: { width: 1440, height: 900 }, trace: 'retain-on-failure', launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined } },
});
