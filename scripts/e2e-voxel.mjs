/**
 * E2E for DEMO 4 (voxel world).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2), then restores the registry and rebuilds a clean dist/. Checks:
 *   - mount from a param hash; chunks generate + mesh around spawn
 *     (HUD: loaded/meshed > 0); canvas non-black; no console errors
 *   - screenshots: terrain with AO, cave interior, break particles +
 *     wireframe highlight (scratch-voxel-{a,b,c}.png) via the window.__voxel
 *     debug hook (pointer lock does not exist headless)
 *   - programmatic edit through __voxel.breakAt/placeAt: remesh happens
 *     (meshesInstalled bumps), edit persists to IndexedDB, reload with the
 *     same seed keeps it
 *   - quality change adjusts render distance
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline +-0
 *     (worker pool terminated on dispose)
 * Quality is pinned LOW (render distance 4) so SwiftShader can keep up.
 *
 * Run: node scripts/e2e-voxel.mjs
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
if (original.includes('voxelDemo')) {
  console.error('[vx-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { voxelDemo } from './voxel';",
  )
  .replace('  cubeDemo,\n];', '  voxelDemo,\n  cubeDemo,\n];');
if (patched === original || !patched.includes('voxelDemo')) {
  console.error('[vx-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[vx-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[vx-e2e] building with demo registered…');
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
  console.log(`[vx-e2e] serving dist/ on ${origin}`);

  /* -------------------------------- browser ------------------------------- */

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
  });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  // pin quality low: render distance 4 keeps SwiftShader frames fast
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

  const stats = () => page.evaluate(() => window.__voxel?.stats() ?? null);
  const waitMounted = () =>
    page.waitForFunction(() => window.__showcase?.demoId === 'voxel' && !!window.__voxel, null, {
      timeout: 60_000,
    });
  const waitMeshed = (min = 10) =>
    page.waitForFunction((m) => (window.__voxel?.stats().meshed ?? 0) >= m, min, {
      timeout: 120_000,
    });

  const hudText = () => page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');

  /* ------------------------- 1. mount, clean edits ------------------------- */

  await page.goto(`${origin}/#/voxel?s=7`);
  await waitMounted();
  // start from a clean edit store, then reload so nothing stale applies
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const req = indexedDB.deleteDatabase('voxel-edits');
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
      }),
  );
  await page.reload();
  await waitMounted();
  await waitMeshed(10);
  check('demo mounts; chunks mesh around spawn', true);

  await page.keyboard.press(','); // perf HUD drives the demo lines
  await page.waitForFunction(
    () => /chunks \d+ loaded · \d+ meshed/.test(document.querySelector('.hud')?.textContent ?? ''),
    null,
    { timeout: 30_000 },
  );
  const hud = await hudText();
  const m = /chunks (\d+) loaded · (\d+) meshed · (\d+) queued · rd (\d+)/.exec(hud);
  check('hud shows loaded/meshed/queued/render-distance', m !== null);
  check(
    'hud loaded/meshed > 0 at rd 4',
    m !== null && Number(m[1]) > 0 && Number(m[2]) > 0 && m[4] === '4',
  );

  await page.waitForTimeout(2500);
  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[vx-e2e] spawn view: mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}`,
  );
  check('canvas non-black', sample.mean >= 2 && sample.max >= 40);

  /* ------------------------- 2. screenshots (a/b/c) ------------------------ */

  const hideUi = async (hide) => {
    const hidden = await page.evaluate(() =>
      document.getElementById('app')?.classList.contains('ui-hidden'),
    );
    if (hidden !== hide) await page.keyboard.press('h');
  };
  const settle = () => page.waitForTimeout(700);

  // (a) terrain vista with AO in the creases
  const spawn = await page.evaluate(() => window.__voxel.pos());
  await page.evaluate(
    ([x, y, z]) => {
      window.__voxel.setFly(true);
      window.__voxel.teleport(x + 13, y + 15, z + 13);
      window.__voxel.lookAt(x, y + 1, z);
    },
    [...spawn],
  );
  await settle();
  await hideUi(true);
  await page.screenshot({ path: join(root, 'scratch-voxel-a.png') });
  await hideUi(false);

  // (b) inside a cave, looking up — dark with emissive ores
  const cave = await page.evaluate(() => window.__voxel.findCave());
  check('cave found for screenshot b', cave !== null);
  if (cave !== null) {
    await page.evaluate(
      ([x, y, z]) => {
        window.__voxel.teleport(x, y, z);
        window.__voxel.lookAt(x + 2.5, y + 5, z + 2.5);
      },
      [...cave],
    );
    await settle();
    await hideUi(true);
    await page.screenshot({ path: join(root, 'scratch-voxel-b.png') });
    await hideUi(false);
  }

  // (c) break particles + wireframe highlight on the targeted block
  await page.evaluate(
    ([x, y, z]) => {
      window.__voxel.teleport(x + 4, y + 4, z + 4);
      window.__voxel.lookAt(x, y + 1, z);
    },
    [...spawn],
  );
  await settle();
  const hitBlock = await page.evaluate(() => {
    const p = window.__voxel.pos();
    // the block the camera is pointed at (scan down the spawn column)
    const bx = Math.floor(p[0]) - 4;
    const by = Math.floor(p[1]) - 4;
    const bz = Math.floor(p[2]) - 4;
    for (let y = by; y > by - 12; y--) {
      if (window.__voxel.getBlock(bx, y, bz) !== 0) return [bx, y, bz];
    }
    return null;
  });
  check('target block found for screenshot c', hitBlock !== null);
  if (hitBlock !== null) {
    await page.evaluate(
      ([x, y, z]) => {
        window.__voxel.teleport(x + 2.5, y + 3.2, z + 2.5);
        window.__voxel.lookAt(x + 0.5, y + 0.5, z + 0.5);
        window.__voxel.burstAt(x + 0.5, y + 0.9, z + 0.5, window.__voxel.getBlock(x, y, z));
      },
      [...hitBlock],
    );
    await page.waitForTimeout(120); // catch the burst mid-flight
    await hideUi(true);
    await page.screenshot({ path: join(root, 'scratch-voxel-c.png') });
    await hideUi(false);
  }

  /* ---------------- 3. programmatic edit: remesh + persist ---------------- */

  const before = await stats();
  const editBlock = await page.evaluate(() => {
    const p = window.__voxel.pos();
    const bx = Math.floor(p[0]);
    const bz = Math.floor(p[2]);
    for (let y = Math.floor(p[1]) - 2; y > 0; y--) {
      if (window.__voxel.getBlock(bx, y, bz) !== 0) return [bx, y, bz];
    }
    return null;
  });
  check('solid block under player to edit', editBlock !== null);
  let broke = false;
  if (editBlock !== null) {
    broke = await page.evaluate(([x, y, z]) => window.__voxel.breakAt(x, y, z), [...editBlock]);
  }
  check('breakAt performs the edit', broke);
  await page.waitForFunction(
    (n) => window.__voxel.stats().meshesInstalled > n,
    before.meshesInstalled,
    { timeout: 30_000 },
  );
  check('edit remeshes the affected chunk', true);
  await page.waitForFunction(() => window.__voxel.stats().persisted >= 1, null, {
    timeout: 15_000,
  });
  check('edit persisted to IndexedDB', true);

  // place + re-break: exercises both edit paths through the same block
  let placed = false;
  if (editBlock !== null) {
    placed = await page.evaluate(([x, y, z]) => window.__voxel.placeAt(x, y, z, 13), [...editBlock]);
    check('placeAt performs the edit', placed);
    const rb = await page.evaluate(([x, y, z]) => window.__voxel.breakAt(x, y, z), [...editBlock]);
    check('re-break after place', rb);
    await page.waitForFunction(() => window.__voxel.stats().persisted >= 3, null, {
      timeout: 15_000,
    });
    check('all edits persisted', true);
  }

  /* ---------------- 4. reload same seed: edit still there ----------------- */

  await page.reload();
  await waitMounted();
  await waitMeshed(10);
  if (editBlock !== null) {
    const after = await page.evaluate(([x, y, z]) => window.__voxel.getBlock(x, y, z), [
      ...editBlock,
    ]);
    check('edit survives reload with the same seed', after === 0);
  }

  /* ------------------- 5. quality change: render distance ----------------- */

  await page.evaluate(() => window.__showcase.setQuality('medium'));
  await page.waitForFunction(() => window.__voxel.stats().renderDistance === 6, null, {
    timeout: 15_000,
  });
  check('quality change adjusts render distance to 6', true);
  const meshedLow = (await stats()).meshed;
  await page
    .waitForFunction((n) => window.__voxel.stats().meshed > n, meshedLow, { timeout: 60_000 })
    .catch(() => {});
  check('more chunks stream in at medium', (await stats()).meshed > meshedLow);
  await page.evaluate(() => window.__showcase.setQuality('low'));
  await page.waitForFunction(() => window.__voxel.stats().renderDistance === 4, null, {
    timeout: 15_000,
  });
  await page.waitForTimeout(600);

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

  console.log('[vx-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gotoHash('#/voxel?s=7', 'voxel');
  await page.waitForTimeout(500);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(
    `[vx-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/voxel?s=7', 'voxel');
    await page.waitForTimeout(500);
    await gotoHash('#/', null);
    await page.waitForTimeout(300);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[vx-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[vx-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[vx-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[vx-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nVOXEL E2E FAILED (${failed.length})` : '\nVOXEL E2E PASSED');
process.exit(code);
