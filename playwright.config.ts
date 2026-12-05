import { defineConfig, devices } from '@playwright/test';

// WALL_URL points the suite at a live site instead of the local fixture server.
// WALL_PROXY (e.g. socks5://127.0.0.1:1088) routes the browser through it.
// WALL_STATE is an optional storageState file for an already-authenticated session.
const wallUrl = process.env.WALL_URL;

export default defineConfig({
  testDir: 'tests',
  // Specs only: the node:test unit files (*.test.js, *.test.mjs) run under `node --test`.
  testMatch: '**/*.spec.ts',
  testIgnore: ['**/wall.live.spec.ts'],
  timeout: 60_000,
  // CI renders WebGL and DPR 2 pages in software on a shared 4-vCPU runner, so a poll's render can take
  // longer than locally; assertions still have to pass, only the wait is longer.
  expect: { timeout: process.env.CI ? 10_000 : 5_000 },
  // Shards split by test, not by file, so ci-gate.yml's three shards per project stay balanced.
  fullyParallel: true,
  // ci-gate.yml runs a third of one Playwright project per job (its own runner) instead of the full 8-project
  // matrix on one runner — that's what fixed the resource contention (see ci-gate.yml). Each shard's
  // tests still get the CPU-based default worker count, same as a local run.
  use: {
    baseURL: wallUrl || 'http://127.0.0.1:4173',
    viewport: { width: 1920, height: 1080 },
    ...(process.env.WALL_PROXY ? { launchOptions: { proxy: { server: process.env.WALL_PROXY } } } : {}),
    ...(process.env.WALL_STATE ? { storageState: process.env.WALL_STATE } : {}),
  },
  // The kiosk itself only ever runs in Chromium, but the wall is viewed and debugged in Safari
  // too (WebKit) — its layout engine differs enough (grid track sizing, containment) that a
  // Chromium-only suite has missed real regressions there. Both engines run at the Mac Studio's
  // own size (1920x1080) at DPR 1 and 2 (the WebKit growth bug only showed at DPR 2); the two
  // other sizes each get one project per engine to keep the matrix lean.
  //
  // Chromium projects only get `--disable-dev-shm-usage`: the MC2/MC4 WebGL+bloom scenes fill
  // Chromium's default 64MB /dev/shm inside the GH Actions container, surfacing as a
  // page.screenshot Protocol error ("Unable to capture screenshot") on exactly those pages —
  // never locally, where /dev/shm is much larger. WebKit doesn't take Chromium flags, so this
  // must stay scoped to the Chromium projects, not the shared `use` block above.
  projects: [
    { name: 'chromium-1920x1080@1', use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, launchOptions: { args: ['--disable-dev-shm-usage'] } } },
    { name: 'chromium-1920x1080@2', use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2, launchOptions: { args: ['--disable-dev-shm-usage'] } } },
    { name: 'webkit-1920x1080@1', use: { ...devices['Desktop Safari'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
    { name: 'webkit-1920x1080@2', use: { ...devices['Desktop Safari'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 } },
    { name: 'chromium-2560x1440', use: { ...devices['Desktop Chrome'], viewport: { width: 2560, height: 1440 }, launchOptions: { args: ['--disable-dev-shm-usage'] } } },
    { name: 'webkit-2560x1440', use: { ...devices['Desktop Safari'], viewport: { width: 2560, height: 1440 } } },
    { name: 'chromium-1440x900', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, launchOptions: { args: ['--disable-dev-shm-usage'] } } },
    { name: 'webkit-1440x900', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
    {
      name: 'live',
      testIgnore: [],
      testMatch: '**/wall.live.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1920, height: 1080 },
        launchOptions: {
          args: ['--use-gl=angle', '--use-angle=default', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'],
        },
      },
    },
  ],
  webServer: wallUrl ? undefined : {
    command: 'python3 -m http.server 4173 --bind 127.0.0.1 --directory site',
    url: 'http://127.0.0.1:4173/mc1/',
    reuseExistingServer: true,
  },
});
