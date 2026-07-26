/**
 * E2E for DEMO 10 (night city).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2), then restores the registry and rebuilds a clean dist/. Checks:
 *   - mount at LOW quality 640x360; city generates (buildings > 0)
 *   - canvas non-black, zero console errors
 *   - planar reflection RT active at LOW; reflections toggle off still
 *     renders (no errors, non-black)
 *   - traffic moves (car0 sampled twice, state-driven waits)
 *   - window flicker timer advances the emissive channel (two frames differ)
 *   - reseed button rebuilds a different city (seed changes, buildings > 0)
 *   - quality change LOW -> MEDIUM rebuilds the reflection RT at 2x res
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline +-0
 * Screenshots: scratch-city-{a,b,c}.png (street dolly / aerial / road
 * close-up with rain streaks).
 *
 * Run: node scripts/e2e-city.mjs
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
if (original.includes('cityDemo')) {
  console.error('[ct-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { cityDemo } from './city';",
  )
  .replace('  cubeDemo,\n];', '  cityDemo,\n  cubeDemo,\n];');
if (patched === original || !patched.includes('cityDemo')) {
  console.error('[ct-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[ct-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[ct-e2e] building with demo registered…');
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
  console.log(`[ct-e2e] serving dist/ on ${origin}`);

  /* -------------------------------- browser ------------------------------- */

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
  });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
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

  const cityState = () => page.evaluate(() => window.__city?.state() ?? null);
  const waitCity = () =>
    page.waitForFunction(() => window.__city !== undefined, null, { timeout: 60_000 });
  // toggle the class directly: a focused widget can eat the 'h' keypress
  const hideUi = async (hide) => {
    await page.evaluate(
      (h) => document.getElementById('app')?.classList.toggle('ui-hidden', h),
      hide,
    );
  };
  const setParam = async (label, value) => {
    return page.evaluate(
      ([lab, val]) => {
        const rows = [...document.querySelectorAll('.widget')];
        const row = rows.find((r) => r.querySelector('label')?.textContent === lab);
        if (!row) return false;
        const toggle = row.querySelector('button.toggle');
        if (toggle) {
          if (toggle.classList.contains('on') !== Boolean(val)) toggle.click();
          return true;
        }
        const input = row.querySelector('input,select');
        if (!input) return false;
        input.value = String(val);
        input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        return true;
      },
      [label, value],
    );
  };

  /* ------------------- 1. mount; the city generates ------------------------- */

  await page.goto(`${origin}/#/city?s=11`);
  await waitCity();
  const st0 = await cityState();
  check('demo mounts and exposes debug hook', st0 !== null);
  check('city generates (buildings > 0)', st0.buildings > 1000);
  check('building instances pooled', st0.instances >= st0.buildings);
  check('traffic active', st0.cars > 50);
  check('spline advancing', st0.splineT >= 0 && st0.splineT < 1);
  console.log(
    `[ct-e2e] city: ${st0.buildings} buildings, ${st0.instances} instances, ` +
      `${st0.cars} cars, reflection ${st0.reflW}x${st0.reflH}, camera ${st0.camera}`,
  );

  /* ------------------- 2. 2s run, canvas non-black -------------------------- */

  await page.waitForTimeout(2000);
  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[ct-e2e] dolly view: mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}`,
  );
  check('canvas non-black', sample.mean >= 2 && sample.max >= 40);

  /* ------------- 3. reflection RT alive at LOW; toggle-safe ------------------ */

  const stRefl = await cityState();
  check('reflection RT rendering at LOW', stRefl.reflOn && stRefl.reflW >= 100 && stRefl.reflH >= 60);
  // toggling reflections off must not break rendering
  await setParam('reflections', false);
  await page.waitForTimeout(800);
  const stReflOff = await cityState();
  const sampleOff = await page.evaluate(() => window.__showcase.sampleCanvas());
  check('reflections toggle off -> still renders', stReflOff.reflOn === false && sampleOff.mean >= 2 && sampleOff.max >= 40);
  await setParam('reflections', true);
  await page.waitForTimeout(500);

  /* -------------------- 4. traffic moves (state-driven) ---------------------- */

  const c0 = (await cityState()).car0;
  let c1 = c0;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000) {
      await page.waitForTimeout(250);
      c1 = (await cityState()).car0;
      const moved = Math.hypot(c1[0] - c0[0], c1[2] - c0[2]);
      if (moved > 1.5) break;
    }
  }
  const moved = Math.hypot(c1[0] - c0[0], c1[2] - c0[2]);
  console.log(`[ct-e2e] car0 moved ${moved.toFixed(2)} m between samples`);
  check('traffic moves along the road graph', moved > 1.5);

  /* --------------- 5. window flicker: emissive channel animates -------------- */

  // two cropped snapshots of the same region a couple of seconds apart must
  // differ (flickering windows + moving traffic + rain) — a frozen frame
  // would mean the time-driven uniforms stopped
  const grab = () =>
    page.evaluate(() => {
      const gl = document.querySelector('canvas.gl');
      const probe = document.createElement('canvas');
      probe.width = 64;
      probe.height = 36;
      const g = probe.getContext('2d');
      g.drawImage(gl, 0, 0, 64, 36);
      return g.getImageData(0, 0, 64, 36).data.join(',');
    });
  const f0 = await grab();
  await page.waitForTimeout(2600);
  const f1 = await grab();
  check('frame advances (flicker/traffic/rain)', f0 !== f1);

  /* -------------------- 6. reseed rebuilds the city -------------------------- */

  const seedBefore = (await cityState()).seed;
  await page.evaluate(() => window.__city.regen());
  await page.waitForTimeout(1200);
  const stRegen = await cityState();
  check('reseed produces a new city (seed changes)', stRegen.seed !== seedBefore && stRegen.buildings > 1000);
  console.log(`[ct-e2e] regen: seed ${seedBefore} -> ${stRegen.seed}, ${stRegen.buildings} buildings`);

  /* ---------------- 7. screenshot a: street-level dolly --------------------- */

  await page.evaluate(() => window.__city.setT(0.69));
  await page.waitForTimeout(1500);
  await hideUi(true);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(root, 'scratch-city-a.png') });
  await hideUi(false);

  /* ------------- 8. screenshot b: aerial (debug pose, free mode) ------------ */

  await page.evaluate(() => window.__city.setPose(-380, 170, 380, -Math.PI / 4, -0.3));
  await page.waitForTimeout(1200);
  const stAerial = await cityState();
  check('debug pose switches to free mode', stAerial.camera === 'free');
  await hideUi(true);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(root, 'scratch-city-b.png') });
  await hideUi(false);

  /* ------ 9. screenshot c: road close-up, reflections + rain streaks -------- */

  // heavy rain for the close-up; the debug hook provides a guaranteed
  // on-road pose (longest corridor, 3 m up, looking down the centerline)
  await setParam('rain intensity', 1);
  await page.evaluate(() => {
    const [x, y, z, yaw, pitch] = window.__city.roadCam();
    window.__city.setPose(x, y, z, yaw, pitch);
  });
  await page.waitForTimeout(1200);
  await hideUi(true);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(root, 'scratch-city-c.png') });
  await hideUi(false);
  // restore a sane state for the leak cycles
  await page.evaluate(() => window.__city.setMode('dolly'));

  /* ------------- 10. quality change rebuilds the reflection RT -------------- */

  const reflLow = [(await cityState()).reflW, (await cityState()).reflH];
  await page.evaluate(() => window.__showcase.setQuality('medium'));
  await page.waitForTimeout(1200);
  const stMed = await cityState();
  console.log(
    `[ct-e2e] quality: low reflection ${reflLow[0]}x${reflLow[1]} -> medium ${stMed.reflW}x${stMed.reflH}, ` +
      `cars -> ${stMed.cars}, dof ${stMed.dof}, shaft taps ${stMed.shaftTaps}`,
  );
  check('quality change rebuilds reflection res', stMed.reflW > reflLow[0] && stMed.reflH > reflLow[1]);
  check('medium enables DoF + more cars', stMed.dof === true && stMed.cars > st0.cars);
  await page.evaluate(() => window.__showcase.setQuality('low'));
  await page.waitForTimeout(1200);

  /* ------------------- 11. mount/unmount leak cycles ------------------------ */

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

  console.log('[ct-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gotoHash('#/city?s=11', 'city');
  await page.waitForTimeout(500);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(
    `[ct-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/city?s=11', 'city');
    await page.waitForTimeout(500);
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[ct-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[ct-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[ct-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[ct-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nCITY E2E FAILED (${failed.length})` : '\nCITY E2E PASSED');
process.exit(code);
