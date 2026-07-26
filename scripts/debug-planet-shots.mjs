/**
 * Debug helper for DEMO 3 visual tuning: temporarily registers the planet
 * demo, builds, serves dist/, and shoots a matrix of sun angles / camera
 * zooms into scratch-shot-*.png at 960x540 (quality pinned LOW). Restores
 * the registry and rebuilds clean afterwards. No assertions — for human/agent
 * eyeballing only.
 *
 * Run: node scripts/debug-planet-shots.mjs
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

// [name, sunAzimuth, sunElevation, wheelDelta]
const SHOTS = [
  ['day', 35, 20, 260],
  ['terminator', 136, 2, 0],
  ['night', 226, 18, 0],
];

const original = await readFile(registryPath, 'utf8');
if (original.includes('planetDemo')) {
  console.error('[shots] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { planetDemo } from './planet';",
  )
  .replace('  cubeDemo,\n];', '  planetDemo,\n  cubeDemo,\n];');
await writeFile(registryPath, patched);
console.log('[shots] demo registered temporarily');

let browser;
let server;
let code = 1;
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
  await page.addInitScript(() => {
    try {
      localStorage.setItem('showcase.quality.v1', JSON.stringify({ level: 'low', manual: true }));
    } catch {
      /* ignore */
    }
  });
  page.on('pageerror', (e) => console.error('[shots] page error:', String(e)));

  await page.goto(`${origin}/#/planet?rotationSpeed=0&s=7`);
  await page.waitForFunction(() => window.__showcase?.demoId === 'planet', null, {
    timeout: 60_000,
  });
  await page.keyboard.press('h'); // hide chrome
  await page.mouse.move(480, 270);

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

  let zoomed = false;
  for (const [name, az, el, wheel] of SHOTS) {
    if (!zoomed && wheel) {
      await page.mouse.wheel(0, wheel);
      zoomed = true;
      await page.waitForTimeout(1200);
    } else if (zoomed && wheel) {
      await page.mouse.wheel(0, wheel);
      await page.waitForTimeout(1200);
    }
    await setSlider('sun azimuth', az);
    await setSlider('sun elevation', el);
    await page.waitForTimeout(1200);
    await page.screenshot({ path: join(root, `scratch-shot-${name}.png`) });
    console.log(`[shots] scratch-shot-${name}.png (az=${az} el=${el})`);
  }
  code = 0;
} catch (err) {
  console.error('[shots] error:', err);
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  console.log('[shots] registry restored, clean dist rebuilt');
}
process.exit(code);
