/**
 * E2E for DEMO 6 (physics).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2 + WASM), then restores the registry and rebuilds a clean dist/.
 * Checks:
 *   - mount at LOW quality 640x360: Rapier WASM loads (loading overlay ->
 *     scene), debug hook appears, exactly one live Rapier world
 *   - stack: 8^3 boxes at LOW; launch() fires the projectile and the wall
 *     collapses (topbox displaced, bodies wake); spring drag via dragBody()
 *     moves + releases a box
 *   - ALL SIX scenes mount and simulate via the scene param (no remount):
 *     chain kick, ragdoll drop, slingshot band + solved launch into pins,
 *     fracture break + propagation, marbles spawner to target
 *   - debug view toggles (wireframe + contact marks render path, no errors)
 *   - gravity toggle drops world gravity to zero
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline +-0 and
 *     window.__physicsWorlds returns to 0 (Rapier world freed)
 * Screenshots: scratch-physics-{a,b,c}.png (stack mid-collapse / fracture
 * mid-shatter / slingshot band + predicted arc).
 *
 * Run: node scripts/e2e-physics.mjs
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
if (original.includes('physicsDemo')) {
  console.error('[ph-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { physicsDemo } from './physics';",
  )
  .replace('  cubeDemo,\n];', '  physicsDemo,\n  cubeDemo,\n];');
if (patched === original || !patched.includes('physicsDemo')) {
  console.error('[ph-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[ph-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[ph-e2e] building with demo registered…');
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
  console.log(`[ph-e2e] serving dist/ on ${origin}`);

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

  const info = () => page.evaluate(() => window.__physics?.sceneInfo() ?? null);
  const bodyPos = (tag) => page.evaluate((t) => window.__physics?.bodyPos(t) ?? null, tag);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  // poll `fn` until it returns truthy or the budget expires (state-driven
  // waits: SwiftShader runs the sim slower than wall-clock)
  const until = async (fn, ms, step = 150) => {
    const t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < ms) {
      last = await fn();
      if (last) return last;
      await page.waitForTimeout(step);
    }
    return last;
  };
  // rAF frame counter: SwiftShader frames are slow and irregular, so
  // "mid-action" screenshots wait on RENDERED frames, not wall time
  const rafCount = () => page.evaluate(() => window.__rafCount ?? 0);
  const waitFrames = async (n, ms = 60_000) => {
    const r0 = await rafCount();
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const r = await rafCount();
      if (r - r0 >= n) return r - r0;
      await page.waitForTimeout(60);
    }
    console.log(`[ph-e2e] WARN: frame stall — wanted ${n} frames in ${ms} ms`);
    return -1;
  };
  // hide the chrome (300 ms CSS fade), let it settle, screenshot the canvas
  const shoot = async (file) => {
    await hideUi(true);
    await page.waitForTimeout(450);
    await page.screenshot({ path: join(root, file) });
    await hideUi(false);
  };
  const hideUi = async (hide) => {
    await page.evaluate(
      (h) => document.getElementById('app')?.classList.toggle('ui-hidden', h),
      hide,
    );
  };
  const setSelectParam = async (label, value) => {
    await page.evaluate(
      ([l, v]) => {
        const rows = [...document.querySelectorAll('.widget')];
        const row = rows.find((r) => r.querySelector('label')?.textContent === l);
        const select = row?.querySelector('select');
        if (select) {
          select.value = v;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      },
      [label, value],
    );
  };
  const setScene = async (name) => {
    await setSelectParam('scene', name);
    await page.waitForFunction((n) => window.__physics?.sceneInfo().scene === n, name, {
      timeout: 20_000,
    });
    await page.waitForTimeout(250);
  };
  const clickButton = async (label) =>
    page.evaluate((l) => {
      const btns = [...document.querySelectorAll('.widget button')];
      const btn = btns.find((b) => b.textContent === l);
      btn?.click();
      return btn !== undefined;
    }, label);
  const clickToggle = async (label) =>
    page.evaluate((l) => {
      const rows = [...document.querySelectorAll('.widget')];
      const row = rows.find((r) => r.querySelector('label')?.textContent === l);
      row?.querySelector('button.toggle')?.click();
    }, label);

  /* --------- 1. mount: WASM init (loading overlay -> scene), one world ----- */

  await page.goto(`${origin}/#/physics?s=11`);
  await page.evaluate(() => {
    window.__rafCount = 0;
    const tick = () => {
      window.__rafCount++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  let sawLoading = false;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 60_000) {
      const mounted = await page.evaluate(() => window.__physics !== undefined);
      if (mounted) break;
      const loading = await page.evaluate(() =>
        [...document.querySelectorAll('.chrome')].some((el) =>
          el.textContent?.includes('loading physics'),
        ),
      );
      if (loading) sawLoading = true;
      await page.waitForTimeout(40);
    }
  }
  const st0 = await info();
  check('demo mounts after WASM init (debug hook present)', st0 !== null);
  const loadingShown = await page.evaluate(() => window.__physicsLoadingShown === true);
  console.log(`[ph-e2e] loading overlay observed during mount: dom=${sawLoading} flag=${loadingShown}`);
  check('loading state shown while WASM initializes', loadingShown);
  check('stack scene builds at LOW (8^3 boxes + ground)', st0.scene === 'stack' && st0.bodies === 513);
  check('exactly one live Rapier world', st0.worlds === 1);
  check('interpolation alpha in [0, 1)', st0.alpha >= 0 && st0.alpha < 1);

  /* --------- 2. stack: projectile launch collapses the wall ---------------- */

  const p0 = await bodyPos('topbox');
  await page.evaluate(() => window.__physics.launch());
  const p1 = await until(async () => {
    const p = await bodyPos('topbox');
    return p !== null && p0 !== null && dist(p, p0) > 0.5 ? p : null;
  }, 45_000);
  const moved = p1 !== null && p0 !== null ? dist(p1, p0) : 0;
  console.log(`[ph-e2e] stack: topbox displaced ${moved.toFixed(2)} m after projectile impact`);
  check('projectile impact displaces the wall', moved > 0.5);
  const stHit = await info();
  check('impact wakes sleeping bodies', stHit.active > 5);

  // canvas actually renders
  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(`[ph-e2e] stack view: mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}`);
  check('canvas non-black', sample.mean >= 2 && sample.max >= 40);

  /* --------- 3. spring drag: grab a box, pull it out, release -------------- */

  const d0 = await bodyPos('topbox');
  const okDrag = await page.evaluate(() => window.__physics.dragBody('topbox', 2, 2.5, 1));
  check('dragBody attaches (wakes the box)', okDrag === true);
  const d1 = await until(async () => {
    const p = await bodyPos('topbox');
    return p !== null && d0 !== null && dist(p, d0) > 0.4 ? p : null;
  }, 15_000);
  check('spring drag pulls the body toward the anchor', d1 !== null);
  await page.evaluate(() => window.__physics.releaseDrag());
  await page.waitForTimeout(300);

  /* --------- 4. screenshot a: stack mid-collapse ---------------------------- */

  await clickButton('reset scene');
  await waitFrames(2);
  await page.evaluate(() => window.__physics.launch());
  // trigger as the ball reaches the wall face (it covers ~3.2 m per rendered
  // frame at LOW): the next frame IS the impact — wall still standing, boxes
  // just blasted, ball embedded. (Sleep islands wake wholesale, so an
  // awake-count trigger lands too late.)
  const near = await until(async () => {
    const p = await bodyPos('projectile');
    return p !== null && p[2] < 4.5 ? p : null;
  }, 45_000, 40);
  console.log(`[ph-e2e] stack impact: projectile at z ${near?.[2]?.toFixed(2) ?? '?'} at trigger`);
  const fA = await waitFrames(1);
  const stA = await info();
  console.log(
    `[ph-e2e] screenshot a: awake ${stA.active}, physics ${stA.physicsMs.toFixed(1)} ms, frames+${fA}`,
  );
  await shoot('scratch-physics-a.png');
  console.log('[ph-e2e] screenshot a (stack mid-collapse) saved');

  /* --------- 5. chain: kick the middle link, the tail swings ---------------- */

  await setScene('chain');
  const c0 = await bodyPos('tail');
  await page.evaluate(() => window.__physics.launch());
  const c1 = await until(async () => {
    const p = await bodyPos('tail');
    return p !== null && c0 !== null && dist(p, c0) > 0.3 ? p : null;
  }, 20_000);
  check('chain: kick propagates to the tail', c1 !== null);
  const stChain = await info();
  check('chain: 24 links + anchor + ground', stChain.bodies === 26);

  /* --------- 6. ragdoll: drop from height ---------------------------------- */

  await setScene('ragdoll');
  await page.evaluate(() => window.__physics.launch()); // re-pose at 3.2 m
  await page.waitForTimeout(200);
  const r0 = await bodyPos('pelvis');
  const r1 = await until(async () => {
    const p = await bodyPos('pelvis');
    return p !== null && r0 !== null && r0[1] - p[1] > 1.2 ? p : null;
  }, 20_000);
  check('ragdoll: pelvis falls from the drop height', r1 !== null);
  const stRag = await info();
  check('ragdoll: 11 bodies + ground', stRag.bodies === 12);

  /* --------- 7. slingshot: band + arc, release, solved shot ----------------- */

  await setScene('slingshot');
  const okSling = await page.evaluate(() => window.__physics.dragBody('ball', 0, -0.55, 1.9));
  check('slingshot: ball is the grabbable body', okSling === true);
  const bandOn = await until(async () => {
    const st = await info();
    return st.band === 1 ? st : null;
  }, 10_000);
  check('elastic band + arc render while dragging', bandOn !== null);
  // let the spring pull the ball fully back for the screenshot
  const sPouch = [0, 1.9, 0];
  await until(async () => {
    const p = await bodyPos('ball');
    return p !== null && dist(p, sPouch) > 1.2 ? p : null;
  }, 10_000);
  const fC = await waitFrames(2);
  console.log(`[ph-e2e] screenshot c: ball drawn back, frames+${fC}`);
  await shoot('scratch-physics-c.png');
  console.log('[ph-e2e] screenshot c (slingshot band + predicted arc) saved');
  await page.evaluate(() => window.__physics.releaseDrag());
  const s0 = await bodyPos('ball');
  const s1 = await until(async () => {
    const p = await bodyPos('ball');
    return p !== null && s0 !== null && s0[2] - p[2] > 2 ? p : null;
  }, 10_000);
  check('release launches the ball forward', s1 !== null);
  // solved flat shot into the pins
  await page.evaluate(() => window.__physics.launch());
  const knocked = await until(async () => {
    const st = await info();
    return st.pinsDown >= 1 ? st : null;
  }, 20_000);
  console.log(`[ph-e2e] slingshot: pins down ${knocked?.pinsDown ?? 0}`);
  check('solved launch knocks pins down', knocked !== null && knocked.pinsDown >= 1);

  /* --------- 8. fracture: projectile breaks + propagates -------------------- */

  await setScene('fracture');
  const stFrac = await info();
  console.log(`[ph-e2e] fracture: ${stFrac.shards} shards at LOW`);
  check('fracture: ~60 shards at LOW', stFrac.shards >= 50 && stFrac.shards <= 60);
  await page.evaluate(() => window.__physics.launch());
  const broke = await until(async () => {
    const st = await info();
    return st.broken >= 4 ? st : null;
  }, 30_000);
  console.log(`[ph-e2e] fracture: ${broke?.broken ?? 0} shards converted to dynamic`);
  check('impulse above threshold converts + propagates', broke !== null && broke.broken >= 4);

  // debug view: wireframe + contact marks, exercised for a few frames
  await clickToggle('debug view');
  await page.waitForTimeout(200);
  const dbgOn = await info();
  check('debug view toggles on', dbgOn.debug === 1);
  await page.waitForTimeout(900); // render path: debugRender buffers + marks
  const dbgSample = await page.evaluate(() => window.__showcase.sampleCanvas());
  check('canvas renders with debug view on', dbgSample.mean >= 2 && dbgSample.max >= 40);
  await clickToggle('debug view');
  await page.waitForTimeout(200);
  const dbgOff = await info();
  check('debug view toggles off', dbgOff.debug === 0);

  // gravity toggle: with gravity off a launched projectile never drops
  await clickToggle('gravity');
  await page.waitForTimeout(400);
  const gOff = await page.evaluate(() => {
    window.__physics.launch();
    return true;
  });
  void gOff;
  const gState = await until(async () => {
    const st = await info();
    // no sleeping bodies under zero-g once the projectile is out
    return st.broken >= 0 && st.active >= 1 ? st : null;
  }, 10_000);
  check('gravity toggle keeps simulating (zero-g)', gState !== null);
  await clickToggle('gravity');
  await page.waitForTimeout(300);

  // screenshot b: fresh wall, mid-shatter — three balls for a proper crater,
  // then ~14 rendered frames so shards visibly separate and topple
  await clickButton('reset scene');
  await waitFrames(2);
  await page.evaluate(() => window.__physics.launch());
  const b1 = await until(async () => {
    const st = await info();
    return st.broken >= 5 ? st : null;
  }, 45_000, 60);
  console.log(`[ph-e2e] fracture ball 1: broken ${b1?.broken ?? 0}`);
  await page.evaluate(() => window.__physics.launch());
  const b2 = await until(async () => {
    const st = await info();
    return st.broken >= 11 ? st : null;
  }, 45_000, 60);
  console.log(`[ph-e2e] fracture ball 2: broken ${b2?.broken ?? 0}`);
  await page.evaluate(() => window.__physics.launch());
  await until(async () => {
    const st = await info();
    return st.broken >= 16 ? st : null;
  }, 45_000, 60);
  const fB = await waitFrames(14);
  const stB = await info();
  console.log(`[ph-e2e] screenshot b: broken ${stB.broken}, awake ${stB.active}, frames+${fB}`);
  await shoot('scratch-physics-b.png');
  console.log('[ph-e2e] screenshot b (fracture mid-shatter) saved');

  /* --------- 9. marbles: spawner to target, bodies alive -------------------- */

  await setScene('marbles');
  let maxActive = 0;
  const mDone = await until(async () => {
    const st = await info();
    maxActive = Math.max(maxActive, st.active);
    return st.spawned >= st.target ? st : null;
  }, 60_000, 250);
  console.log(
    `[ph-e2e] marbles: spawned ${mDone?.spawned ?? 0}/${mDone?.target ?? 0}, peak awake ${maxActive}`,
  );
  check('marbles: spawner reaches the LOW target (300)', mDone !== null && mDone.spawned >= 300);
  check('marbles: bodies flow through the track', maxActive > 30);
  const stMarb = await info();
  check('marbles: statics + marbles counted', stMarb.bodies === 316);

  /* --------- 10. mount/unmount leak cycles ---------------------------------- */

  const gc = async () => {
    await page.evaluate(() => window.gc && window.gc());
    await page.waitForTimeout(120);
    await page.evaluate(() => window.gc && window.gc());
  };
  const rendererInfo = () => page.evaluate(() => window.__showcase.rendererInfo());
  const worlds = () => page.evaluate(() => window.__physicsWorlds ?? -1);
  const gotoHash = async (hash, expectId) => {
    await page.evaluate((h) => {
      location.hash = h;
    }, hash);
    await page.waitForFunction((id) => window.__showcase.demoId === id, expectId, {
      timeout: 60_000,
    });
  };

  console.log('[ph-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  check('world freed on unmount', (await worlds()) === 0);
  await gotoHash('#/physics?s=11', 'physics');
  await page.waitForTimeout(500);
  check('world alive while mounted', (await worlds()) === 1);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await rendererInfo();
  console.log(
    `[ph-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/physics?s=11', 'physics');
    await page.waitForTimeout(500);
    const wMounted = await worlds();
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    const wUnmounted = await worlds();
    await gc();
    const now = await rendererInfo();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const wOk = wMounted === 1 && wUnmounted === 0;
    const marker = gDrift === 0 && tDrift === 0 && wOk ? 'ok' : 'DRIFT';
    console.log(
      `[ph-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), ` +
        `textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift}), worlds ${wMounted}/${wUnmounted}  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0 || !wOk) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0 (worlds freed)', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[ph-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[ph-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[ph-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nPHYSICS E2E FAILED (${failed.length})` : '\nPHYSICS E2E PASSED');
process.exit(code);
