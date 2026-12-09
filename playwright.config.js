// playwright.config.js
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  webServer: {
    command: 'npm run dev',
    port: 3000,
    timeout: 120 * 1000,
    reuseExistingServer: !process.env.CI,
    waitUntil: 'networkidle',
  },
  use: {
    baseURL: 'http://localhost:3000',
  },
});
