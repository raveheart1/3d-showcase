/**
 * Debug helper for DEMO 4 visuals — NOT part of the e2e suite. Temporarily
 * registers the demo, builds, serves dist/, then takes screenshots under
 * different camera/lighting setups so lighting/worldgen can be tuned quickly.
 * Restores the registry and rebuilds clean on exit.
 *
 * Run: node scripts/debug-voxel-shots.mjs
 */
process.env.PLAYWRIGHT_BROWSERS_PATH = '0';

import { execSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const registryPath = join(root, 'src', 'demos', 'index.ts');

const original = await readFile(registryPath, 'utf8');
if (original.includes('voxelDemo')) {
  console.error('[dbg] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { voxelDemo } from './voxel';",
  )
  .replace('  cubeDemo,\n];', '  voxelDemo,\n  cubeDemo,\n];');
await writeFile(registryPath, patched);
console.log('[dbg] demo registered temporarily');

let browser;
let server;
try {
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });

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
    readFile(file)
      .then((buf) => {
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(buf);
      })
      .catch(() => res.writeHead(404).end('not found'));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
  });
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('showcase.quality.v1', JSON.stringify({ level: 'medium', manual: true }));
    } catch {}
    indexedDB.deleteDatabase('voxel-edits');
  });
  page.on('pageerror', (e) => console.log('[pageerror]', String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[console.error]', m.text());
  });

  await page.goto(`${origin}/#/voxel?s=7`);
  await page.waitForFunction(() => window.__showcase?.demoId === 'voxel' && !!window.__voxel, null, {
    timeout: 60_000,
  });
  await page.waitForFunction(() => window.__voxel.stats().meshed >= 40, null, { timeout: 120_000 });

  // --- does 'h' hide the chrome?
  const before = await page.evaluate(() => document.getElementById('app')?.className ?? '');
  await page.keyboard.press('h');
  await page.waitForTimeout(150);
  const after = await page.evaluate(() => document.getElementById('app')?.className ?? '');
  console.log(`[dbg] app class before='${before}' after-h='${after}'`);
  await page.keyboard.press('h');
  await page.waitForTimeout(150);

  const shot = async (name, fn, settleMs = 900) => {
    await page.evaluate(fn);
    await page.waitForTimeout(settleMs);
    await hideChrome();
    await page.screenshot({ path: join(root, name) });
    await showChrome();
    console.log(`[dbg] saved ${name}`);
  };
  const hideChrome = async () => {
    const hidden = await page.evaluate(() =>
      document.getElementById('app')?.classList.contains('ui-hidden'),
    );
    if (!hidden) await page.keyboard.press('h');
    await page.waitForTimeout(120);
  };
  const showChrome = async () => {
    const hidden = await page.evaluate(() =>
      document.getElementById('app')?.classList.contains('ui-hidden'),
    );
    if (hidden) await page.keyboard.press('h');
    await page.waitForTimeout(120);
  };

  // wide vista from high up
  await shot('dbg-voxel-vista.png', () => {
    const p = window.__voxel.pos();
    window.__voxel.setFly(true);
    window.__voxel.teleport(p[0] - 26, p[1] + 22, p[2] - 26);
    window.__voxel.lookAt(p[0], p[1], p[2]);
  });

  // ground-level view across the terrain
  await shot('dbg-voxel-ground.png', () => {
    const p = window.__voxel.pos();
    window.__voxel.teleport(p[0] - 8, p[1] + 3, p[2] - 8);
    window.__voxel.lookAt(p[0] + 10, p[1] + 1, p[2] + 6);
  });

  // cave interior
  await shot('dbg-voxel-cave.png', () => {
    const c = window.__voxel.findCave();
    if (c) {
      window.__voxel.teleport(c[0], c[1], c[2]);
      window.__voxel.lookAt(c[0] + 3, c[1] + 4, c[2] + 3);
    }
  });

  // night
  await shot('dbg-voxel-night.png', () => {
    const p = window.__voxel.pos();
    location.hash = '#/voxel?s=7&sunElevation=-14';
  }, 100);
  await page.waitForFunction(() => window.__showcase?.demoId === 'voxel' && !!window.__voxel, null, {
    timeout: 60_000,
  });
  await page.waitForFunction(() => window.__voxel.stats().meshed >= 40, null, { timeout: 120_000 });
  await page.evaluate(() => {
    const p = window.__voxel.pos();
    window.__voxel.setFly(true);
    window.__voxel.teleport(p[0] - 12, p[1] + 6, p[2] - 12);
    window.__voxel.lookAt(p[0] + 8, p[1], p[2] + 8);
  });
  await page.waitForTimeout(900);
  await hideChrome();
  await page.screenshot({ path: join(root, 'dbg-voxel-night.png') });
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[dbg] registry restored; rebuilding clean dist…');
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
}
