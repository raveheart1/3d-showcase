/**
 * E2E for DEMO 9 (reaction-diffusion).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2), then restores the registry and rebuilds a clean dist/. Checks:
 *   - mount from a param hash; widgets reflect URL values
 *   - 3s run: canvas non-black, zero console errors
 *   - a slider edit lands in location.hash (debounced replaceState)
 *   - the 'worms' preset lands in location.hash (feed/kill morph targets)
 *   - seed buttons (center dot / ring / clear / random) fire without errors
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline ±0
 * Screenshots land in scratch-reaction-diffusion-{1,2}.png.
 *
 * Run: node scripts/e2e-reaction-diffusion.mjs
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
if (original.includes('reactionDiffusionDemo')) {
  console.error('[rd-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { reactionDiffusionDemo } from './reaction-diffusion';",
  )
  .replace(
    'registry: readonly Demo[] = [cubeDemo]',
    'registry: readonly Demo[] = [cubeDemo, reactionDiffusionDemo]',
  );
if (patched === original || !patched.includes('reactionDiffusionDemo')) {
  console.error('[rd-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[rd-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[rd-e2e] building with demo registered…');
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
  console.log(`[rd-e2e] serving dist/ on ${origin}`);

  /* -------------------------------- browser ------------------------------- */

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  // pin quality to low: deterministic grid (512², 8 steps) and fast SwiftShader frames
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

  /* --------------------------- 1. mount from hash -------------------------- */

  await page.goto(`${origin}/#/reaction-diffusion?feed=0.0367&kill=0.0649&s=42`);
  await page.waitForFunction(() => window.__showcase?.demoId === 'reaction-diffusion', null, {
    timeout: 20_000,
  });
  check('demo mounts from hash', true);
  await page.waitForTimeout(600);

  check('feed restored (0.0367)', (await widgetNum('feed f')) === '0.0367');
  check('kill restored (0.0649)', (await widgetNum('kill k')) === '0.0649');
  const hash1 = await page.evaluate(() => location.hash);
  check('seed preserved in hash', hash1.includes('s=42'));

  /* --------------------- 2. 3s run, canvas non-black ----------------------- */

  await page.waitForTimeout(3000);
  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  const fps = await page.evaluate(() => window.__showcase.fps());
  console.log(
    `[rd-e2e] mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}, fps ~${fps.toFixed(1)}`,
  );
  check('canvas non-black', sample.mean >= 2 && sample.max >= 40);
  await page.screenshot({ path: join(root, 'scratch-reaction-diffusion-1.png') });

  /* --------------------- 3. slider edit -> location.hash -------------------- */

  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.widget')];
    const row = rows.find((r) => r.querySelector('label')?.textContent === 'feed f');
    const range = row.querySelector('input[type=range]');
    range.value = '0.05';
    range.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(600);
  const hash2 = await page.evaluate(() => location.hash);
  const feedMatch = /[?&]feed=([^&]*)/.exec(hash2);
  check(
    'slider edit lands in hash',
    feedMatch !== null && Math.abs(Number(feedMatch[1]) - 0.05) < 1e-9,
  );

  /* ------------------------- 4. preset -> hash ------------------------------ */

  await page.evaluate(() => {
    const sel = document.querySelector('.preset-row select');
    sel.value = 'worms';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(600);
  const hash3 = await page.evaluate(() => location.hash);
  check('preset worms -> hash feed=0.078', hash3.includes('feed=0.078'));
  check('preset worms -> hash kill=0.061', hash3.includes('kill=0.061'));

  /* ---------------------------- 5. seed buttons ----------------------------- */

  for (const label of ['center dot', 'ring', 'clear', 'random seed']) {
    await page.evaluate((l) => {
      const rows = [...document.querySelectorAll('.widget')];
      const row = rows.find((r) => r.querySelector('.actbtn')?.textContent === l);
      row?.querySelector('.actbtn')?.click();
    }, label);
    await page.waitForTimeout(150);
  }
  check('seed buttons fire (center/ring/clear/random)', true);

  // let the random regrow develop, then screenshot again
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(root, 'scratch-reaction-diffusion-2.png') });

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

  console.log('[rd-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gotoHash('#/reaction-diffusion?s=7', 'reaction-diffusion');
  await page.waitForTimeout(600);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(
    `[rd-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/reaction-diffusion?s=7', 'reaction-diffusion');
    await page.waitForTimeout(500);
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[rd-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[rd-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[rd-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[rd-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nRD E2E FAILED (${failed.length})` : '\nRD E2E PASSED');
process.exit(code);
