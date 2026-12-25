import { defineConfig } from '@playwright/test'

// Needs a built demo: npm run build:demo -- --base=/rift/
const site = 'http://localhost:4180/rift/'
export default defineConfig({
  testDir: 'test',
  testMatch: 'demo.pages.ts',
  timeout: 60_000,
  fullyParallel: true,
  use: {
    baseURL: site,
    viewport: { width: 1280, height: 800 },
    screenshot: 'only-on-failure',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  webServer: { command: 'npx vite preview --config vite.demo.config.ts --base=/rift/ --port 4180 --strictPort', url: site },
})
