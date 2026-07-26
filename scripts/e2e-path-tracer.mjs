/**
 * E2E for DEMO 1 (path-tracer).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2), then restores the registry and rebuilds a clean dist/. Checks:
 *   - mount from a param hash; widgets reflect URL values
 *   - accumulation converges (HUD sample counter climbs), canvas non-black
 *   - a slider edit lands in location.hash (debounced replaceState)
 *   - the rng debug toggle renders raw noise (band-free static)
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline ±0
 * SwiftShader is slow for path tracing: quality is pinned to low, the
 * viewport is 480x270 and ~90s of accumulation leads to the final screenshot
 * scratch-path-tracer.png (visual check: a converging Cornell box).
 *
 * Run: node scripts/e2e-path-tracer.mjs
 */
process.env.PLAYWRIGHT_BROWSERS_PATH = '0'; // browsers live under node_modules

import { execSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const registryPath = join(root, 'src', 'demos', 'index.ts');
const CYCLES = 5;
const FINAL_SCREENSHOT_AT_MS = 90_000;

const checks = [];
const check = (name, cond) => {
  checks.push([name, Boolean(cond)]);
  console.log(` ${cond ? 'ok  ' : 'FAIL'} ${name}`);
};

/* --------------------- temporary registry registration -------------------- */

const original = await readFile(registryPath, 'utf8');
if (original.includes('pathTracerDemo')) {
  console.error('[pt-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { pathTracerDemo } from './path-tracer';",
  )
  .replace('  cubeDemo,\n];', '  cubeDemo,\n  pathTracerDemo,\n];');
if (patched === original || !patched.includes('pathTracerDemo')) {
  console.error('[pt-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[pt-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[pt-e2e] building with demo registered…');
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });

  /* ------------------------------ static server ---------------------------- */

  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
  };
  server = createServer((req, res) => {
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
  console.log(`[pt-e2e] serving dist/ on ${origin}`);

  /* -------------------------------- browser ------------------------------- */

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
  });
  const page = await browser.newPage({ viewport: { width: 480, height: 270 } });
  // pin quality to low: 1spp/frame, 4 bounces — fast enough for SwiftShader
  await page.addInitScript(() => {
    try {
      localStorage.setItem('showcase.quality.v1', JSON.stringify({ level: 'low', manual: true }));
    } catch {
      /* storage unavailable */
    }
  });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));

  const widgetNum = (label) =>
    page.evaluate((l) => {
      const rows = [...document.querySelectorAll('.widget')];
      const row = rows.find((r) => r.querySelector('label')?.textContent === l);
      return row?.querySelector('input.num')?.value ?? null;
    }, label);
  const samplesSoFar = () =>
    page.evaluate(() => {
      const m = /samples (\d+) spp/.exec(document.body.textContent);
      return m === null ? 0 : Number(m[1]);
    });

  /* --------------------------- 1. mount from hash -------------------------- */

  await page.goto(`${origin}/#/path-tracer?metalRough=0.4&s=42`);
  await page.waitForFunction(() => window.__showcase?.demoId === 'path-tracer', null, {
    timeout: 20_000,
  });
  check('demo mounts from hash', true);
  const mountedAt = Date.now();
  await page.keyboard.press(','); // perf HUD starts hidden; show it for the sample counter
  await page.waitForTimeout(600);

  check('metalRough restored (0.4)', Number(await widgetNum('metal roughness')) === 0.4);
  const hash1 = await page.evaluate(() => location.hash);
  check('seed preserved in hash', hash1.includes('s=42'));

  /* --------------- 2. accumulate ~60 frames, canvas non-black --------------- */

  await page.waitForFunction(
    () => {
      const m = /samples (\d+) spp/.exec(document.body.textContent);
      return m !== null && Number(m[1]) >= 60;
    },
    null,
    { timeout: 150_000 },
  );
  const samples60 = await samplesSoFar();
  console.log(`[pt-e2e] accumulated ${samples60} spp in ${((Date.now() - mountedAt) / 1000).toFixed(0)}s`);
  check('accumulation converges (>= 60 spp)', samples60 >= 60);

  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  const fps = await page.evaluate(() => window.__showcase.fps());
  console.log(
    `[pt-e2e] mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}, fps ~${fps.toFixed(1)}`,
  );
  check('canvas non-black', sample.mean >= 2 && sample.max >= 40);

  /* --------------------- 3. slider edit -> location.hash -------------------- */

  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.widget')];
    const row = rows.find((r) => r.querySelector('label')?.textContent === 'aperture');
    const range = row.querySelector('input[type=range]');
    range.value = '0.03';
    range.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(600);
  const hash2 = await page.evaluate(() => location.hash);
  const apMatch = /[?&]aperture=([^&]*)/.exec(hash2);
  check(
    'slider edit lands in hash',
    apMatch !== null && Math.abs(Number(apMatch[1]) - 0.03) < 1e-9,
  );

  /* ------------------ 4. rng debug toggle: raw noise view ------------------- */

  const clickToggle = (label) =>
    page.evaluate((l) => {
      const rows = [...document.querySelectorAll('.widget')];
      const row = rows.find((r) => r.querySelector('label')?.textContent === l);
      row?.querySelector('button.toggle')?.click();
    }, label);

  await clickToggle('rng debug');
  await page.waitForTimeout(800);
  const hash3 = await page.evaluate(() => location.hash);
  check('rng debug toggle -> hash rngDebug=1', hash3.includes('rngDebug=1'));
  const noise = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[pt-e2e] rng view: mean ${noise.mean.toFixed(1)}/255, max ${noise.max.toFixed(0)}`,
  );
  check('rng debug renders raw noise', noise.mean >= 30 && noise.max >= 120);
  await page.screenshot({ path: join(root, 'scratch-path-tracer-rng.png') });

  await clickToggle('rng debug');
  await page.waitForTimeout(600);
  const hash4 = await page.evaluate(() => location.hash);
  check('rng debug off -> default omitted from hash', !hash4.includes('rngDebug=1'));

  /* ------------- 5. ~90s of accumulation -> visual-check screenshot --------- */

  const remaining = FINAL_SCREENSHOT_AT_MS - (Date.now() - mountedAt);
  if (remaining > 0) {
    console.log(`[pt-e2e] accumulating ${(remaining / 1000).toFixed(0)}s more for the screenshot…`);
    await page.waitForTimeout(remaining);
  }
  console.log(`[pt-e2e] final: ${await samplesSoFar()} spp accumulated`);
  await page.keyboard.press('h'); // hide chrome for the clean visual-check capture
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(root, 'scratch-path-tracer.png') });
  await page.keyboard.press('h');
  check('screenshot captured', true);

  /* -------------------- 6. mount/unmount leak cycles ------------------------ */

  const gc = async () => {
    await page.evaluate(() => window.gc && window.gc());
    await page.waitForTimeout(120);
    await page.evaluate(() => window.gc && window.gc());
  };
  const info = () => page.evaluate(() => window.__showcase.rendererInfo());
  const gotoHash = async (hash, expectId) => {
    await page.evaluate((h) => {
      location.hash = h;
    }, hash);
    await page.waitForFunction((id) => window.__showcase.demoId === id, expectId, {
      timeout: 15_000,
    });
  };

  console.log('[pt-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gotoHash('#/path-tracer?s=7', 'path-tracer');
  await page.waitForTimeout(600);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(
    `[pt-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/path-tracer?s=7', 'path-tracer');
    await page.waitForTimeout(500);
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[pt-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[pt-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[pt-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[pt-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nPT E2E FAILED (${failed.length})` : '\nPT E2E PASSED');
process.exit(code);
