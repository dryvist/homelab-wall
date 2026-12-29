import { expect, test } from '@playwright/test';
import { mockFeeds } from './fixture';

type Probe = { gl: WebGLRenderingContext | null };
type Win = { __glProbes: Probe[] };

// The rotator keeps every slide loaded, and Chromium drops the oldest WebGL context past 16 live
// ones. hardwareGL() (site/lib/stage.js) must therefore probe once per page and release its probe
// context at once, rather than hold it until garbage collection.
test('hardwareGL probes once per page and releases its probe context', async ({ page }) => {
  await page.addInitScript(() => {
    const probes: Probe[] = [];
    (window as unknown as Win).__glProbes = probes;
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      const ctx = (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
      if (type === 'webgl') probes.push({ gl: (ctx as WebGLRenderingContext | null) ?? null });
      return ctx;
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
  await mockFeeds(page);
  // ?gl=2d short-circuits the page's own hardwareGL() call, so this test makes the first one.
  await page.goto('/mc5/?gl=2d');

  const result = await page.evaluate(async () => {
    const probes = (window as unknown as Win).__glProbes;
    const before = probes.length;
    const url = '/lib/stage.js';
    const { hardwareGL } = await import(url);
    const first = hardwareGL();
    const second = hardwareGL();
    const mine = probes.slice(before);
    return {
      same: first === second,
      attempts: mine.length,
      // A browser without WebGL returns no context: nothing is held, which also passes.
      held: mine.filter((p) => p.gl && !p.gl.isContextLost()).length,
    };
  });

  expect(result.same).toBe(true);
  expect(result.attempts).toBe(1);
  expect(result.held).toBe(0);
});

// WebKit reports "Apple GPU" on every machine, so on Linux the name says nothing about the renderer.
for (const [platform, hardware] of [['Linux x86_64', false], ['MacIntel', true]] as const) {
  test(`hardwareGL is ${hardware} for an "Apple GPU" on ${platform}`, async ({ page }) => {
    await page.addInitScript((name) => {
      Object.defineProperty(navigator, 'platform', { get: () => name });
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        if (type === 'webgl') return { getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 1, loseContext() {} }), getParameter: () => 'Apple GPU' };
        return (original as (...a: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof HTMLCanvasElement.prototype.getContext;
    }, platform);
    await mockFeeds(page);
    await page.goto('/mc5/?gl=2d');
    const stage = await page.evaluate(async (url) => {
      const { hardwareGL, adaptiveDpr } = await import(url);
      return { hardware: hardwareGL(), ratio: adaptiveDpr() };
    }, '/lib/stage.js');
    expect(stage.hardware).toBe(hardware);
    if (!hardware) expect(stage.ratio, 'software starts at pixel ratio 1').toBe(1);
  });
}

// Software renderers get the 2D scenes, so the 3D ones are asked for by name.
for (const slide of ['mc2', 'mc3', 'mc4', 'mc5']) {
  test(`${slide} paints its 3D scene when asked for it`, async ({ page, browserName }) => {
    test.skip(browserName !== 'webkit', 'one engine is enough: software 3D is slow');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(() => {
      const gl = WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
      for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
        const original = gl[name];
        gl[name] = function (...args) { (window as unknown as { __drawn: boolean }).__drawn = true; return original.apply(this, args); };
      }
    });
    await mockFeeds(page);
    await page.goto(`/${slide}/?gl=3d`);
    await page.waitForFunction(() => (window as unknown as { __drawn?: boolean }).__drawn);
    expect(errors).toEqual([]);
  });
}
