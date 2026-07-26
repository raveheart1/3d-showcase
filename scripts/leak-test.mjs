/**
 * Leak test (Phase 1 gate).
 *
 * Serves the built dist/ from a tiny static server, drives headless Chromium
 * (SwiftShader WebGL2) through 10 mount/unmount cycles of every registered
 * demo, and asserts:
 *   - renderer.info.memory.geometries / .textures return to baseline ±0
 *   - performance.memory.usedJSHeapSize grows <= 15% over the run
 *   - smoke: the first registered demo renders non-black pixels with zero console errors
 *
 * Run: npm run test:leak --cache ./.npm-cache
 */
process.env.PLAYWRIGHT_BROWSERS_PATH = '0'; // browsers live under node_modules

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const CYCLES = 10;

const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.error(`  FAIL ${msg}`);
};
const ok = (msg) => console.log(`  ok   ${msg}`);

/* --------------------------------- build -------------------------------- */

if (!existsSync(join(distDir, 'index.html'))) {
  console.log('[leak] dist/ missing — building…');
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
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
console.log(`[leak] serving dist/ on ${origin}`);

/* -------------------------------- browser ------------------------------- */

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error(
    '[leak] FAIL: playwright is not installed.\n' +
      '       npm install -D playwright --cache ./.npm-cache\n' +
      '       PLAYWRIGHT_BROWSERS_PATH=0 npx --cache ./.npm-cache playwright install chromium',
  );
  process.exit(1);
}

let browser;
try {
  browser = await chromium.launch({
    args: [
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--js-flags=--expose-gc',
    ],
  });
} catch (err) {
  console.error(
    '[leak] FAIL: could not launch chromium. Install it inside the project with:\n' +
      '       PLAYWRIGHT_BROWSERS_PATH=0 npx --cache ./.npm-cache playwright install chromium\n' +
      String(err),
  );
  process.exit(1);
}

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(String(err)));

  await page.goto(`${origin}/#/`);
  await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 20_000 });
  ok('shell booted, __showcase present');

  const demoIds = await page.evaluate(() => window.__showcase.demoIds);
  console.log(`[leak] registered demos: ${demoIds.join(', ')}`);

  const gotoHash = async (hash, expectId) => {
    await page.evaluate((h) => {
      location.hash = h;
    }, hash);
    // First mount of a demo recompiles all its programs — under SwiftShader
    // that can take ~10s per demo. 30s keeps the gate about memory, not compilers.
    await page.waitForFunction((id) => window.__showcase.demoId === id, expectId, {
      timeout: 30_000,
    });
  };
  const gc = async () => {
    await page.evaluate(() => window.gc && window.gc());
    await page.waitForTimeout(120);
    await page.evaluate(() => window.gc && window.gc());
  };
  const info = () => page.evaluate(() => window.__showcase.rendererInfo());
  const heap = () => page.evaluate(() => window.__showcase.heapUsed());

  /* ------------------------------- smoke --------------------------------- */

  const smokeId = demoIds[0];
  console.log(`[smoke] #/${smokeId} renders`);
  await gotoHash(`#/${smokeId}`, smokeId);
  await page.waitForTimeout(2000);
  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  const fps = await page.evaluate(() => window.__showcase.fps());
  console.log(`[smoke] mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}, fps ~${fps.toFixed(1)}`);
  if (sample.mean < 2 || sample.max < 40) {
    fail(`canvas looks black (mean ${sample.mean.toFixed(2)}, max ${sample.max.toFixed(0)})`);
  } else {
    ok('canvas non-black');
  }
  if (consoleErrors.length > 0) {
    fail(`console errors during smoke: ${consoleErrors.join(' | ')}`);
  } else {
    ok('no console errors');
  }

  /* ------------------------------- warm-up -------------------------------- */

  console.log('[leak] warm-up cycle');
  for (const id of demoIds) {
    await gotoHash(`#/${id}`, id);
    await page.waitForTimeout(600);
  }
  await gotoHash('#/', null);
  await page.waitForTimeout(400);
  await gc();
  const baseline = await info();
  const heap0 = await heap();
  console.log(
    `[leak] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures` +
      (heap0 !== null ? `, heap ${(heap0 / 1048576).toFixed(1)} MB` : ''),
  );

  /* -------------------------------- cycles -------------------------------- */

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    for (const id of demoIds) {
      await gotoHash(`#/${id}`, id);
      await page.waitForTimeout(500);
    }
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[leak] cycle ${String(cycle).padStart(2)}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  if (drift) fail('renderer.info.memory did not return to baseline ±0');
  else ok('geometries/textures back to baseline on every cycle');

  /* --------------------------------- heap --------------------------------- */

  await gc();
  const heap1 = await heap();
  if (heap0 !== null && heap1 !== null) {
    const growth = (heap1 - heap0) / heap0;
    console.log(
      `[leak] heap: ${(heap0 / 1048576).toFixed(1)} MB -> ${(heap1 / 1048576).toFixed(1)} MB (${(growth * 100).toFixed(1)}%)`,
    );
    if (growth > 0.15) fail(`JS heap grew ${(growth * 100).toFixed(1)}% (> 15%)`);
    else ok('heap growth within 15%');
  } else {
    console.log('[leak] performance.memory unavailable — heap check skipped');
  }

  if (consoleErrors.length > 0) {
    fail(`console errors across run:\n    ${consoleErrors.join('\n    ')}`);
  } else {
    ok('no console errors across run');
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length > 0) {
  console.error(`\n[leak] FAILED (${failures.length} assertion${failures.length > 1 ? 's' : ''})`);
  process.exit(1);
}
console.log('\n[leak] PASSED');
