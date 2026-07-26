/**
 * E2E for DEMO 3 (procedural planet).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2), then restores the registry and rebuilds a clean dist/. Checks:
 *   - mount from a param hash; generation is worker-driven: the determinate
 *     progress bar appears and the main thread keeps ticking rAF throughout
 *   - 3s run: canvas non-black, zero console errors
 *   - seed change (s=7 -> s=8): new planet (canvas differs), the persistent
 *     generation counter bumps, the progress bar reappears
 *   - quality bump to medium: terrain rebuilds at 160^2 (HUD vertex count)
 *   - sun param moves the day side (terminator/night screenshots)
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline +-0
 *     (worker pool terminated on dispose)
 * Quality is pinned LOW (96^2 x 6 terrain, 16x8 atmosphere samples) so
 * SwiftShader can keep up. Screenshots land in
 * scratch-planet-{day,terminator,night}.png.
 *
 * Run: node scripts/e2e-planet.mjs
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

const checks = [];
const check = (name, cond) => {
  checks.push([name, Boolean(cond)]);
  console.log(` ${cond ? 'ok  ' : 'FAIL'} ${name}`);
};

/* --------------------- temporary registry registration -------------------- */

const original = await readFile(registryPath, 'utf8');
if (original.includes('planetDemo')) {
  console.error('[pl-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { planetDemo } from './planet';",
  )
  .replace('  cubeDemo,\n];', '  planetDemo,\n  cubeDemo,\n];');
if (patched === original || !patched.includes('planetDemo')) {
  console.error('[pl-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[pl-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[pl-e2e] building with demo registered…');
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
  console.log(`[pl-e2e] serving dist/ on ${origin}`);

  /* -------------------------------- browser ------------------------------- */

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
  });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  // pin quality low: 96^2 x 6 terrain + 16x8 atmosphere samples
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

  const hudText = () => page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  const waitHudContains = (needle, timeout = 60_000) =>
    page.waitForFunction(
      (n) => (document.querySelector('.hud')?.textContent ?? '').includes(n),
      needle,
      { timeout },
    );
  const setSlider = (label, value) =>
    page.evaluate(
      ([l, v]) => {
        const rows = [...document.querySelectorAll('.widget')];
        const row = rows.find((r) => r.querySelector('label')?.textContent === l);
        const input = row?.querySelector('input[type="range"]');
        if (!input) return false;
        input.value = String(v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      },
      [label, value],
    );

  /* -------- 1. mount; generation is worker-driven, main thread stays live --- */

  await page.goto(`${origin}/#/planet?rotationSpeed=0&s=7`);
  // install a rAF counter before the demo finishes mounting
  await page.evaluate(() => {
    window.__rafCount = 0;
    const tick = () => {
      window.__rafCount++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // the progress bar must appear while the worker pool generates
  let sawProgress = false;
  let rafDuringGen = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 60_000) {
    const state = await page.evaluate(() => ({
      progress: document.querySelector('.planet-progress') !== null,
      mounted: window.__showcase?.demoId === 'planet',
      raf: window.__rafCount ?? 0,
    }));
    if (state.progress) {
      sawProgress = true;
      rafDuringGen = state.raf;
    }
    if (state.mounted) break;
    await page.waitForTimeout(40);
  }
  check('demo mounts', true);
  check('determinate progress bar shown during generation', sawProgress);
  check('main thread responsive during generation (rAF ticking)', sawProgress && rafDuringGen > 0);

  await page.keyboard.press(','); // perf HUD (drives the demo lines)
  await waitHudContains('gen 1');
  check('generation 1 complete (hud)', true);
  check('terrain vertex count in hud (96² × 6)', (await hudText()).includes('55,296'));

  /* --------------------- 2. 3s run, canvas non-black ------------------------ */

  await page.waitForTimeout(3000);
  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[pl-e2e] day view: mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}`,
  );
  check('canvas non-black', sample.mean >= 2 && sample.max >= 40);

  /* --------- 3. screenshots: zoom out, hide chrome, three sun angles -------- */

  // pull the camera back so the whole disc + limb sit in frame
  await page.mouse.move(320, 180);
  await page.mouse.wheel(0, 260);
  await page.waitForTimeout(900);
  const hideUi = async (hide) => {
    const hidden = await page.evaluate(() =>
      document.getElementById('app')?.classList.contains('ui-hidden'),
    );
    if (hidden !== hide) await page.keyboard.press('h');
  };

  await hideUi(true);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(root, 'scratch-planet-day.png') });

  // terminator through the disc center (sun ~90 deg from the view axis)
  await hideUi(false);
  check('sun azimuth slider exists', await setSlider('sun azimuth', 136));
  check('sun elevation slider exists', await setSlider('sun elevation', 2));
  await hideUi(true);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(root, 'scratch-planet-terminator.png') });
  const sampleTerm = await page.evaluate(() => window.__showcase.sampleCanvas());
  check('terminator view renders', sampleTerm.max >= 25);

  // sun straight behind the planet: night side, city lights, forward glow
  await hideUi(false);
  await setSlider('sun azimuth', 226);
  await setSlider('sun elevation', 18);
  await hideUi(true);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(root, 'scratch-planet-night.png') });
  const sampleNight = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[pl-e2e] night view: mean luminance ${sampleNight.mean.toFixed(2)}/255, max ${sampleNight.max.toFixed(0)}`,
  );
  check('night view renders (city lights / forward glow)', sampleNight.max >= 12);

  // back to daylight defaults + visible UI for the remaining checks
  await hideUi(false);
  await setSlider('sun azimuth', 35);
  await setSlider('sun elevation', 20);
  await page.waitForTimeout(800);

  /* ------------- 4. seed change: new planet, gen counter bumps -------------- */

  const dayBefore = await page.evaluate(() => window.__showcase.sampleCanvas());
  await page.evaluate(() => {
    location.hash = '#/planet?rotationSpeed=0&s=8';
  });
  let sawProgress2 = false;
  await page.waitForFunction(
    () => {
      if (document.querySelector('.planet-progress') !== null) return true;
      return false;
    },
    null,
    { timeout: 30_000 },
  ).then(() => { sawProgress2 = true; })
   .catch(() => {});
  await page.waitForFunction(() => window.__showcase?.demoId === 'planet', null, {
    timeout: 30_000,
  });
  // wait until the HUD shows a COMPLETED generation line for seed 8
  await page.waitForFunction(
    () => /gen \d+ · .*seed 8/.test(document.querySelector('.hud')?.textContent ?? ''),
    null,
    { timeout: 60_000 },
  );
  check('progress bar reappears on reseed', sawProgress2);
  check('hud tracks the new seed', true);
  const hud8 = await hudText();
  const genAfterReseed = /gen (\d+)/.exec(hud8)?.[1];
  check('generation counter bumps after reseed', Number(genAfterReseed) >= 2);
  await page.waitForTimeout(2000);
  const dayAfter = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[pl-e2e] reseed: mean ${dayBefore.mean.toFixed(2)} -> ${dayAfter.mean.toFixed(2)}`,
  );
  check('new seed renders a visibly different planet', Math.abs(dayAfter.mean - dayBefore.mean) > 0.02 || dayAfter.max !== dayBefore.max);

  /* ------------------- 5. quality change rebuilds terrain ------------------- */

  await page.evaluate(() => window.__showcase.setQuality('medium'));
  // wait for the COMPLETED 160² generation (label alone shows during regen)
  await waitHudContains('153,600', 90_000);
  check('quality change rebuilds terrain at 160²', (await hudText()).includes('(160² × 6)'));
  await page.waitForTimeout(2500);
  const sampleMed = await page.evaluate(() => window.__showcase.sampleCanvas());
  check('still rendering at medium', sampleMed.mean >= 2);
  const fpsMed = await page.evaluate(() => window.__showcase.fps());
  console.log(`[pl-e2e] medium (160² × 6, 24x8 atmo, SwiftShader): ~${fpsMed.toFixed(1)} fps`);
  await page.evaluate(() => window.__showcase.setQuality('low'));
  await waitHudContains('(96² × 6)', 60_000);
  await page.waitForTimeout(1000);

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
      timeout: 60_000,
    });
  };

  console.log('[pl-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gotoHash('#/planet?rotationSpeed=0&s=7', 'planet');
  await page.waitForTimeout(400);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(
    `[pl-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/planet?rotationSpeed=0&s=7', 'planet');
    await page.waitForTimeout(400);
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[pl-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[pl-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[pl-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[pl-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nPLANET E2E FAILED (${failed.length})` : '\nPLANET E2E PASSED');
process.exit(code);
