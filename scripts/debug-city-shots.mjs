/**
 * Quick visual-iteration helper for DEMO 10 (night city) — NOT part of the
 * verification suite (that is scripts/e2e-city.mjs). Temporarily registers
 * the demo, builds, serves dist/, and captures the three review screenshots
 * at 960x540 so the look can be judged faster than a full e2e run.
 *
 * Run: node scripts/debug-city-shots.mjs [quality]   (default: low)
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
const quality = process.argv[2] ?? 'low';

const original = await readFile(registryPath, 'utf8');
if (original.includes('cityDemo')) {
  console.error('[ct-shots] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { cityDemo } from './city';",
  )
  .replace('  cubeDemo,\n];', '  cityDemo,\n  cubeDemo,\n];');
await writeFile(registryPath, patched);

let browser;
let server;
let code = 1;
try {
  console.log('[ct-shots] building…');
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
  const origin = `http://127.0.0.1:${server.address().port}`;

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.addInitScript((q) => {
    try {
      localStorage.setItem('showcase.quality.v1', JSON.stringify({ level: q, manual: true }));
    } catch {
      /* ignore */
    }
  }, quality);
  page.on('pageerror', (e) => console.error('[ct-shots] page error:', String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('[ct-shots] console error:', m.text());
  });

  const hideUi = (hide) =>
    page.evaluate((h) => document.getElementById('app')?.classList.toggle('ui-hidden', h), hide);

  await page.goto(`${origin}/#/city?s=11`);
  await page.waitForFunction(() => window.__city !== undefined, null, { timeout: 60_000 });

  // a: street-level dolly
  await page.evaluate(() => window.__city.setT(0.08));
  await page.waitForTimeout(1800);
  await hideUi(true);
  await page.waitForTimeout(500); // let the .chrome opacity transition finish
  await page.screenshot({ path: join(root, 'scratch-city-a.png') });

  // diagnostic dolly samples (iteration only — the e2e keeps a/b/c)
  for (const [i, t] of [1, 2, 3].entries()) {
    await page.evaluate((tt) => window.__city.setT(tt), 0.25 + t * 0.22);
    await page.waitForTimeout(1200);
    await page.screenshot({ path: join(root, `scratch-city-d${i}.png`) });
  }

  // b: aerial (3/4 elevated view over downtown — facades + grid + fog)
  await page.evaluate(() => window.__city.setPose(-380, 170, 380, -Math.PI / 4, -0.3));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(root, 'scratch-city-b.png') });

  // c: on-road close-up with heavy rain
  await page.evaluate(() => {
    const [x, y, z, yaw, pitch] = window.__city.roadCam();
    window.__city.setPose(x, y, z, yaw, pitch);
  });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(root, 'scratch-city-c.png') });
  await hideUi(false);
  const st = await page.evaluate(() => window.__city.state());
  console.log('[ct-shots] state:', JSON.stringify(st));
  code = 0;
} catch (err) {
  console.error('[ct-shots] error:', err);
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[ct-shots] registry restored; rebuilding clean dist…');
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
}
process.exit(code);
