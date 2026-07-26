/**
 * E2E verification for the fluid demo (DEMO 7).
 *
 * Serves the built dist/ from a tiny static server and drives headless
 * Chromium (SwiftShader WebGL2) through:
 *   1. smoke: 3s of the demo, zero console errors, canvas non-black
 *   2. pointer drag injects velocity+dye without errors
 *   3. obstacle mode: right-drag paints solids without errors
 *   4. view toggle 2d -> 3d slab -> 2d, non-black in both
 *   5. param -> URL serialization (set 'swirl ε' slider, read location.hash)
 *   6. quality cycling low -> ultra -> low (target rebuild path)
 *   7. leak: 5 mount/unmount cycles, renderer.info.memory back to baseline ±0
 *
 * The fluid demo must be registered in src/demos/index.ts when dist/ is
 * built (the orchestrator does this permanently; for this scratch run do it
 * temporarily and revert afterwards).
 *
 * Run: node scripts/e2e-fluid.mjs
 */
process.env.PLAYWRIGHT_BROWSERS_PATH = '0'; // browsers live under node_modules

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const LEAK_CYCLES = 5;

if (!existsSync(join(distDir, 'index.html'))) {
  console.error('[e2e-fluid] FAIL: dist/ missing — run npm run build --cache ./.npm-cache first');
  process.exit(1);
}

/* ------------------------------ static server ---------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let pathname = normalize(decodeURIComponent(url.pathname));
  if (pathname === '/') pathname = '/index.html';
  const file = join(distDir, pathname);
  if (!file.startsWith(distDir)) {
    res.writeHead(403).end();
    return;
  }
  readFile(file)
    .then((buf) => {
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(buf);
    })
    .catch(() => res.writeHead(404).end('not found'));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
console.log(`[e2e-fluid] serving dist/ on ${origin}`);

/* -------------------------------- checks --------------------------------- */

const checks = [];
const check = (name, cond, detail = '') => {
  checks.push([name, Boolean(cond)]);
  console.log(` ${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const { chromium } = await import('playwright');
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(`${origin}/#/`);
  await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 20_000 });
  const demoIds = await page.evaluate(() => window.__showcase.demoIds);
  console.log(`[e2e-fluid] registered demos: ${demoIds.join(', ')}`);
  check('fluid is registered', demoIds.includes('fluid'), demoIds.join(', '));

  const gotoHash = async (hash, expectId) => {
    await page.evaluate((h) => { location.hash = h; }, hash);
    await page.waitForFunction((id) => window.__showcase.demoId === id, expectId, { timeout: 15_000 });
  };
  const gc = async () => {
    await page.evaluate(() => window.gc && window.gc());
    await page.waitForTimeout(120);
    await page.evaluate(() => window.gc && window.gc());
  };
  const info = () => page.evaluate(() => window.__showcase.rendererInfo());
  const sample = () => page.evaluate(() => window.__showcase.sampleCanvas());
  const widgetRow = (label) => `
    [...document.querySelectorAll('.widget')].find(
      (r) => r.querySelector('label')?.textContent === ${JSON.stringify(label)}
    )`;

  /* 1. smoke: 3s of fluid, no console errors, non-black canvas */
  console.log('[smoke] #/fluid for 3s');
  await gotoHash('#/fluid?s=7', 'fluid');
  await page.waitForTimeout(3000);
  const s1 = await sample();
  console.log(`[smoke] mean luminance ${s1.mean.toFixed(2)}/255, max ${s1.max.toFixed(0)}`);
  check('canvas non-black after 3s', s1.mean > 2 && s1.max > 40, `mean ${s1.mean.toFixed(2)} max ${s1.max.toFixed(0)}`);

  /* 2. pointer drag: velocity + dye injection */
  console.log('[drag] left-drag across canvas');
  await page.mouse.move(320, 420);
  await page.mouse.down();
  await page.mouse.move(940, 300, { steps: 14 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const s2 = await sample();
  check('canvas non-black after drag', s2.mean > 2 && s2.max > 40, `mean ${s2.mean.toFixed(2)} max ${s2.max.toFixed(0)}`);

  /* 3. obstacle mode: toggle on, right-drag paints solids */
  console.log('[obstacle] right-drag paints solids');
  await page.evaluate((rowJs) => {
    const row = eval(rowJs);
    row?.querySelector('.toggle')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, widgetRow('obstacle mode'));
  await page.waitForTimeout(200);
  await page.mouse.move(560, 360);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(720, 380, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(600);
  check('obstacle painting ran without errors', errors.length === 0, errors.join(' | '));

  /* 4. view toggle: 3d slab renders, then back to 2d */
  console.log('[view] 3d slab');
  await page.evaluate((rowJs) => {
    const row = eval(rowJs);
    const sel = row?.querySelector('select');
    if (sel) {
      sel.value = '3d';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, widgetRow('view'));
  await page.waitForTimeout(1200);
  const s3 = await sample();
  check('3d slab non-black', s3.mean > 1 && s3.max > 30, `mean ${s3.mean.toFixed(2)} max ${s3.max.toFixed(0)}`);
  await page.screenshot({ path: join(root, 'scratch-fluid-3d.png') });
  await page.evaluate((rowJs) => {
    const row = eval(rowJs);
    const sel = row?.querySelector('select');
    if (sel) {
      sel.value = '2d';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, widgetRow('view'));
  await page.waitForTimeout(600);
  const s4 = await sample();
  check('2d non-black after switch back', s4.mean > 2 && s4.max > 40, `mean ${s4.mean.toFixed(2)} max ${s4.max.toFixed(0)}`);
  await page.screenshot({ path: join(root, 'scratch-fluid-2d.png') });

  /* 5. param -> URL serialization */
  console.log('[params] slider -> location.hash');
  await page.evaluate((rowJs) => {
    const row = eval(rowJs);
    const range = row?.querySelector('input[type=range]');
    if (range) {
      range.value = '33';
      range.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, widgetRow('swirl ε'));
  await page.waitForTimeout(600);
  const hash = await page.evaluate(() => location.hash);
  check('hash contains curl=33', hash.includes('curl=33'), hash);

  /* 6. quality cycling: rebuilds sim targets + slab geometry */
  console.log('[quality] low -> ultra -> low');
  await page.evaluate(() => window.__showcase.setQuality('low'));
  await page.waitForTimeout(400);
  await page.evaluate(() => window.__showcase.setQuality('ultra'));
  await page.waitForTimeout(1600);
  await page.evaluate(() => window.__showcase.setQuality('low'));
  await page.waitForTimeout(400);
  check('quality cycling ran without errors', errors.length === 0, errors.join(' | '));

  /* 7. leak: mount/unmount cycles return to baseline ±0 */
  console.log('[leak] mount/unmount cycles');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(`[leak] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`);
  let drift = false;
  for (let cycle = 1; cycle <= LEAK_CYCLES; cycle++) {
    await gotoHash('#/fluid', 'fluid');
    await page.waitForTimeout(500);
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[leak] cycle ${cycle}/${LEAK_CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('geometries/textures back to baseline every cycle', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors across run', errors.length === 0, errors.join(' | '));

  await browser.close();
  server.close();
  const failed = checks.filter(([, c]) => !c);
  console.log(failed.length ? `\nE2E-FLUID FAILED (${failed.length})` : '\nE2E-FLUID PASSED');
  process.exit(failed.length ? 1 : 0);
} catch (err) {
  console.error('[e2e-fluid] crashed:', err);
  await browser.close();
  server.close();
  process.exit(1);
}
