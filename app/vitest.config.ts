import { defineConfig } from "vitest/config";

process.env.TZ = "Asia/Taipei";

export default defineConfig({
  cacheDir: ".look/vitest-cache",
  test: {
    fsModuleCachePath: ".look/vitest-modules",
    include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"],
    css: { include: [/report-page\.css/] },
    maxWorkers: process.env.CI ? 3 : undefined,
  },
});
