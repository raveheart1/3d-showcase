/**
 * E2E for DEMO 8 (marching-cubes metaballs).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2), then restores the registry and rebuilds a clean dist/. Checks:
 *   - mount from a param hash; HUD shows grid 32³ and a positive tri count
 *   - canvas non-black, zero console errors
 *   - all four materials render non-black; screenshots saved for review
 *     (scratch-metaballs-{a,b,c,d}.png = iridescent, chrome, glass, matcap)
 *   - moving the pointer moves the mouse ball (HUD tri count changes)
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline ±0
 * Quality is pinned LOW (32³ grid — SwiftShader is software rendering).
 *
 * Run: node scripts/e2e-metaballs.mjs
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
if (original.includes('metaballsDemo')) {
  console.error('[mb-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { metaballsDemo } from './metaballs';",
  )
  .replace('  cubeDemo,\n];', '  metaballsDemo,\n  cubeDemo,\n];');
if (patched === original || !patched.includes('metaballsDemo')) {
  console.error('[mb-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[mb-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[mb-e2e] building with demo registered…');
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
  console.log(`[mb-e2e] serving dist/ on ${origin}`);

  /* -------------------------------- browser ------------------------------- */

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
  });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  // pin quality to low: 32³ grid keeps SwiftShader frames fast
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

  const setSelect = (label, value) =>
    page.evaluate(
      ([l, v]) => {
        const rows = [...document.querySelectorAll('.widget')];
        const row = rows.find((r) => r.querySelector('label')?.textContent === l);
        const sel = row?.querySelector('select');
        if (!sel) return false;
        sel.value = v;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return sel.value === v;
      },
      [label, value],
    );
  const hudText = () =>
    page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  const hudTris = async () => {
    const t = await hudText();
    const m = t.match(/·\s*([\d,]+)\s*tris/);
    return m ? Number(m[1].replace(/,/g, '')) : -1;
  };
  const waitHudContains = (needle, timeout = 30_000) =>
    page.waitForFunction(
      (n) => (document.querySelector('.hud')?.textContent ?? '').includes(n),
      needle,
      { timeout },
    );

  /* ------------------------------ 1. mount -------------------------------- */

  await page.goto(`${origin}/#/metaballs?s=7`);
  await page.waitForFunction(() => window.__showcase?.demoId === 'metaballs', null, {
    timeout: 20_000,
  });
  check('demo mounts from hash', true);
  await page.keyboard.press(','); // show the perf HUD (drives the demo lines)
  await waitHudContains('grid 32³');
  check('hud shows 32³ grid', true);
  await page.waitForTimeout(1500); // let a few worker replies land
  const tris0 = await hudTris();
  console.log(`[mb-e2e] mounted: ${tris0.toLocaleString('en-US')} tris`);
  check('triangles > 0 in HUD', tris0 > 0);

  /* -------------------- 2. all four materials non-black -------------------- */

  const shots = [
    ['iridescent', 'scratch-metaballs-a.png'],
    ['chrome', 'scratch-metaballs-b.png'],
    ['glass', 'scratch-metaballs-c.png'],
    ['matcap', 'scratch-metaballs-d.png'],
  ];
  for (const [material, file] of shots) {
    check(`select ${material}`, await setSelect('material', material));
    await page.waitForTimeout(1500); // a few frames + worker replies
    const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
    console.log(
      `[mb-e2e] ${material}: mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}, tris ${await hudTris()}`,
    );
    check(`canvas non-black (${material})`, sample.mean >= 2 && sample.max >= 40);
    await page.screenshot({ path: join(root, file) });
  }

  /* ------------------- 3. mouse ball moves the field ---------------------- */

  await setSelect('material', 'iridescent');
  await page.waitForTimeout(800);
  await page.mouse.move(80, 300); // far corner — mouse ball follows
  await page.waitForTimeout(250);
  const trisA = await hudTris();
  await page.mouse.move(560, 60, { steps: 8 });
  await page.waitForTimeout(1200); // a couple of polygonize round-trips
  const trisB = await hudTris();
  console.log(`[mb-e2e] mouse move: tris ${trisA} -> ${trisB}`);
  check('mouse-ball moves field (tri count changed)', trisA > 0 && trisB > 0 && trisA !== trisB);

  /* -------------------- 4. mount/unmount leak cycles ----------------------- */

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

  console.log('[mb-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gotoHash('#/metaballs?s=7', 'metaballs');
  await page.waitForTimeout(600);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(
    `[mb-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/metaballs?s=7', 'metaballs');
    await page.waitForTimeout(500);
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[mb-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[mb-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[mb-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[mb-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nMETABALLS E2E FAILED (${failed.length})` : '\nMETABALLS E2E PASSED');
process.exit(code);
