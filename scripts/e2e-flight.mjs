/**
 * E2E for DEMO 5 (flight).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2), then restores the registry and rebuilds a clean dist/. Checks:
 *   - mount at LOW quality 640x360; tiles keep streaming in around spawn
 *   - canvas non-black, zero console errors
 *   - debug hook: quaternion stays normalized to 1e-6
 *   - throttle-up + takeoff: teleport low at 35 m/s, full throttle ->
 *     airspeed and altitude both climb (state-driven waits: SwiftShader
 *     runs the sim slower than wall-clock)
 *   - >3G pull (contrail trigger), crash on terrain contact, respawn
 *   - quality change adjusts LOD (ring grids + fog far change); worker
 *     regeneration never blocks the main thread (rAF keeps ticking)
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline +-0
 *     (worker pool terminated on dispose)
 * Screenshots: scratch-flight-{a,b,c}.png (chase / cockpit mid-bank /
 * contrails + rings).
 *
 * Run: node scripts/e2e-flight.mjs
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
if (original.includes('flightDemo')) {
  console.error('[fl-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { flightDemo } from './flight';",
  )
  .replace('  cubeDemo,\n];', '  flightDemo,\n  cubeDemo,\n];');
if (patched === original || !patched.includes('flightDemo')) {
  console.error('[fl-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[fl-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[fl-e2e] building with demo registered…');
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
  console.log(`[fl-e2e] serving dist/ on ${origin}`);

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

  const flightState = () => page.evaluate(() => window.__flight?.state() ?? null);
  const waitFlight = () =>
    page.waitForFunction(() => window.__flight !== undefined, null, { timeout: 60_000 });
  // toggle the class directly: a focused widget can eat the 'h' keypress
  const hideUi = async (hide) => {
    await page.evaluate(
      (h) => document.getElementById('app')?.classList.toggle('ui-hidden', h),
      hide,
    );
  };

  /* -------- 1. mount; tiles stream from workers, main thread stays live ---- */

  await page.goto(`${origin}/#/flight?s=11`);
  // install a rAF counter before the demo finishes mounting
  await page.evaluate(() => {
    window.__rafCount = 0;
    const tick = () => {
      window.__rafCount++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // while the demo is still mounting (warmup tiles in workers), the main
  // thread must keep ticking rAF — that is the non-blocking guarantee
  let rafDuringMount = 0;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 60_000) {
      const st = await flightState();
      if (st !== null) break;
      rafDuringMount = await page.evaluate(() => window.__rafCount ?? 0);
      await page.waitForTimeout(50);
    }
  }
  const stMount = await flightState();
  check('demo mounts and exposes debug hook', stMount !== null);
  void rafDuringMount; // mount is too fast at LOW to sample reliably; the
  // non-blocking property is checked during the quality-change regen below
  // streaming: tile count keeps growing after mount until the rings fill
  let st1 = stMount;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 45_000) {
      st1 = await flightState();
      if (st1.tilesLoaded >= 60) break;
      await page.waitForTimeout(120);
    }
  }
  check('terrain tiles generate around spawn (>=60 loaded)', st1.tilesLoaded >= 60);
  check('scatter populated (trees/rocks)', st1.trees > 50 && st1.rocks > 0);
  console.log(
    `[fl-e2e] spawn state: alt ${st1.altitude.toFixed(0)} m, terrain ${st1.terrainH.toFixed(0)} m, ` +
      `ias ${st1.airspeed.toFixed(1)} m/s, tiles ${st1.tilesLoaded}+${st1.tilesPending}, ` +
      `trees ${st1.trees}, rocks ${st1.rocks}`,
  );
  check('spawns above terrain in trimmed flight', st1.altitude > st1.terrainH + 200 && Math.abs(st1.g) < 2);

  /* --------------------- 2. 2s run, canvas non-black ------------------------ */

  await page.waitForTimeout(2000);
  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[fl-e2e] chase view: mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}`,
  );
  check('canvas non-black', sample.mean >= 2 && sample.max >= 40);

  /* --------------- 3. quaternion stays normalized through flight ------------ */

  const stG = await flightState();
  check('quaternion normalized (1e-6)', Math.abs(stG.quatNorm - 1) < 1e-6);

  /* ---------- 4. throttle-up + takeoff via debug hook (also: teleport) ------- */

  const ground = stG.terrainH;
  const okTele = await page.evaluate(
    ([g]) => window.__flight.teleport(0, g + 55, -200, 0, 35),
    [ground],
  );
  check('teleport to low level succeeds', okTele === true);
  await page.evaluate(() => window.__flight.setControls({ throttle: 1 }));
  const t0s = await flightState();
  // SwiftShader runs the sim slower than wall-clock (dt is capped), so wait
  // on the STATE, not the clock: full throttle must accelerate + climb
  let t1s = t0s;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 45_000) {
      t1s = await flightState();
      if (t1s.airspeed >= t0s.airspeed + 8 && t1s.altitude >= t0s.altitude + 10) break;
      if (t1s.crashed) break;
      await page.waitForTimeout(150);
    }
  }
  console.log(
    `[fl-e2e] takeoff: ias ${t0s.airspeed.toFixed(1)} -> ${t1s.airspeed.toFixed(1)} m/s, ` +
      `alt ${t0s.altitude.toFixed(1)} -> ${t1s.altitude.toFixed(1)} m`,
  );
  check('full throttle accelerates the aircraft', t1s.airspeed >= t0s.airspeed + 8);
  check('aircraft climbs away (takeoff)', t1s.altitude >= t0s.altitude + 10);
  check('still not crashed', t1s.crashed === false);

  // fresh fast cruise, then a firm pull: g meter should exceed 3
  await page.evaluate(([g]) => window.__flight.teleport(0, g + 400, 0, 0, 65), [ground]);
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__flight.setControls({ throttle: 1, elevator: 0.5, aileron: 0 }));
  let maxG = 0;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000) {
      const st = await flightState();
      maxG = Math.max(maxG, st.g);
      if (maxG > 3 || st.crashed) break;
      await page.waitForTimeout(80);
    }
  }
  console.log(`[fl-e2e] hard pull: max g ${maxG.toFixed(2)}`);
  check('>3G pull (contrail trigger)', maxG > 3);
  const stPull = await flightState();
  check('quaternion still normalized after the pull', Math.abs(stPull.quatNorm - 1) < 1e-6);
  await page.evaluate(() => window.__flight.clearControls());

  /* ---------------- 4b. crash detection + respawn ---------------------------- */

  await page.evaluate(([g]) => window.__flight.teleport(0, g + 40, 0, 0, 55), [ground]);
  await page.waitForTimeout(300);
  // dive into the ground: full forward stick, no power
  await page.evaluate(() => window.__flight.setControls({ throttle: 0, elevator: -1 }));
  let stCrash = null;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000) {
      const st = await flightState();
      if (st.crashed) {
        stCrash = st;
        break;
      }
      await page.waitForTimeout(100);
    }
  }
  check('terrain contact crashes the aircraft', stCrash !== null && stCrash.crashed === true);
  await page.evaluate(() => {
    window.__flight.clearControls();
    window.__flight.respawn();
  });
  const stResp = await flightState();
  check('respawn restores flight above terrain', stResp.crashed === false && stResp.altitude > stResp.terrainH + 100);

  /* --------------------- 5. screenshots a (chase) --------------------------- */

  // low over the terrain so trees/rocks/water read in the frame
  await page.evaluate(([g]) => window.__flight.teleport(0, g + 130, 0, 0, 55), [ground]);
  await page.waitForTimeout(2500);
  await hideUi(true);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(root, 'scratch-flight-a.png') });
  await hideUi(false);

  /* ------------- 6. screenshot b (cockpit, mid-bank, panel + HUD) ----------- */

  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.widget')];
    const row = rows.find((r) => r.querySelector('label')?.textContent === 'camera');
    const select = row?.querySelector('select');
    if (select) {
      select.value = 'cockpit';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  // roll into a moderate RIGHT bank, then neutralize: ~35-45° bank held.
  // (a right bank rolls the panel out from behind the shell's side panel)
  await page.evaluate(() => window.__flight.setControls({ aileron: -0.6, throttle: 0.6 }));
  await page.waitForTimeout(900);
  await page.evaluate(() => window.__flight.setControls({ aileron: 0, elevator: 0.15, throttle: 0.65 }));
  await page.waitForTimeout(1200);
  const stBank = await flightState();
  console.log(`[fl-e2e] cockpit mode: ${stBank.camera}, banking g ${stBank.g.toFixed(2)}`);
  check('cockpit camera active', stBank.camera === 'cockpit');
  // hide the DOM chrome so the 3D instrument panel reads unobstructed
  await hideUi(true);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(root, 'scratch-flight-b.png') });
  await hideUi(false);

  /* ------------- 7. screenshot c (contrails + rings course) ----------------- */

  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.widget')];
    const row = rows.find((r) => r.querySelector('label')?.textContent === 'camera');
    const select = row?.querySelector('select');
    if (select) {
      select.value = 'chase';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  // line up on the first ring (course runs ahead of spawn along +z), pull
  // hard for a few seconds to lay a trail, then ease off so the chase cam
  // catches up — screenshot with the ribbons arcing behind
  await page.evaluate(([alt]) => window.__flight.teleport(0, alt, -250, 0, 75), [st1.altitude]);
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.__flight.setControls({ throttle: 1, elevator: 0.85 }));
  let maxGc = 0;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 3000) {
      const st = await flightState();
      maxGc = Math.max(maxGc, st.g);
      await page.waitForTimeout(100);
    }
  }
  await page.evaluate(() => window.__flight.setControls({ elevator: 0.1, throttle: 0.8 }));
  await page.waitForTimeout(1200);
  const stC = await flightState();
  console.log(`[fl-e2e] contrail shot: g ${stC.g.toFixed(2)} (max ${maxGc.toFixed(2)}), next ring ${stC.nextRing}`);
  await hideUi(true);
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(root, 'scratch-flight-c.png') });
  await hideUi(false);
  check('contrail conditions met (>3G held)', maxGc > 3);
  await page.evaluate(() => window.__flight.clearControls());

  /* ------------------- 8. quality change adjusts LOD ------------------------ */

  const gridsLow = st1.ringGrids;
  const fogLow = st1.fogFar;
  await page.evaluate(() => window.__showcase.setQuality('medium'));
  // regeneration clears and rebuilds every tile in the worker pool — the
  // main thread must keep ticking rAF throughout (non-blocking generation).
  // SwiftShader frames are slow, so the bar is "not frozen", not 60 fps.
  const raf0 = await page.evaluate(() => window.__rafCount ?? 0);
  await page.waitForTimeout(1500);
  const raf1 = await page.evaluate(() => window.__rafCount ?? 0);
  check('main thread responsive during terrain regeneration (rAF ticking)', raf1 - raf0 >= 4);
  const stMed = await flightState();
  console.log(
    `[fl-e2e] quality: low grids [${gridsLow}] fog ${fogLow} -> medium grids [${stMed.ringGrids}] fog ${stMed.fogFar}`,
  );
  check('quality change adjusts LOD distances', stMed.ringGrids !== gridsLow && stMed.fogFar > fogLow);
  // let some medium tiles land, then back to low
  await page.waitForTimeout(2500);
  const stMed2 = await flightState();
  check('terrain regenerates at medium', stMed2.tilesLoaded > 10);
  await page.evaluate(() => window.__showcase.setQuality('low'));
  await page.waitForTimeout(1500);

  /* -------------------- 9. mount/unmount leak cycles ------------------------ */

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

  console.log('[fl-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gotoHash('#/flight?s=11', 'flight');
  await page.waitForTimeout(500);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(
    `[fl-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/flight?s=11', 'flight');
    await page.waitForTimeout(500);
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[fl-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[fl-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[fl-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[fl-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nFLIGHT E2E FAILED (${failed.length})` : '\nFLIGHT E2E PASSED');
process.exit(code);
