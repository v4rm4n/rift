import { defineConfig } from '@playwright/test'

// Needs a built client (npm run build) and an empty database it may write to.
const port = 3100
export default defineConfig({
  testDir: 'test',
  testMatch: '*.e2e.ts',
  timeout: 30_000,
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 1280, height: 800 },
    screenshot: 'only-on-failure',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  webServer: {
    command: 'node server/index.ts',
    url: `http://localhost:${port}/healthz`,
    env: {
      PORT: String(port),
      DATABASE_URL: process.env.TEST_E2E_DATABASE_URL ?? 'postgres://rift:rift@localhost:5432/rift_e2e',
      RIFT_ADMIN_EMAIL: 'admin@test.dev',
      RIFT_ADMIN_PASSWORD: 'admin-password',
      RIFT_RATE_LIMIT: 'off',
      // Nothing answers there until the test about GitLab puts its stand-in in place.
      RIFT_GITLAB_KEY: 'only for these tests',
      RIFT_GITLAB_URL: 'http://127.0.0.1:3199',
    },
  },
})
