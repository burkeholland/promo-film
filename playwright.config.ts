import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const port = Number(process.env.E2E_PORT ?? 3100);
const baseURL = `http://localhost:${port}`;
const edgePath =
  process.env.PLAYWRIGHT_CHROMIUM ??
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

export default defineConfig({
  testDir: "./e2e",
  // Traces are written while the page runs. Inside the project, the dev server's file watcher
  // sees each write and reloads the page, which writes more trace: keep them outside.
  outputDir: path.join(tmpdir(), "promo-studio-e2e"),
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    launchOptions: existsSync(edgePath) ? { executablePath: edgePath } : undefined,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run dev",
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NODE_ENV: "development",
      PORT: String(port),
      PREVIEW_PORT: String(port + 1),
      GATEWAY_PORT: String(port + 2),
      PROMO_STUDIO_HOST: "127.0.0.1",
      PROMO_PREVIEW_HOST: "127.0.0.1",
      PROMO_GATEWAY_HOST: "127.0.0.1",
      PROMO_STUDIO_URL: baseURL,
      PROMO_PREVIEW_URL: `http://127.0.0.1:${port + 1}`,
      PROMO_DEV_AUTH: "1",
      PROMO_ADMIN_LOGINS: "burke,sara",
      AUTH_SECRET: "playwright-test-secret-playwright-test-secret",
      PGLITE_DATA_DIR: "memory://",
      GITHUB_MOCK: "1",
      PROMO_VIDEO_DIR: ".data/e2e-videos",
      GITHUB_MOCK_SHA: "1111111111111111111111111111111111111111",
    },
  },
});
