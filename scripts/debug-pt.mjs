/**
 * Scratch debug for the path tracer: patch registry, build, mount, dump
 * console + HUD state + canvas stats, screenshot after ~25s. Restores the
 * registry afterwards. NOT part of the verification suite.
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
if (original.includes('pathTracerDemo')) {
  console.error('[debug-pt] registry already patched — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { pathTracerDemo } from './path-tracer';",
  )
  .replace('  cubeDemo,\n];', '  cubeDemo,\n  pathTracerDemo,\n];');
await writeFile(registryPath, patched);

let browser;
let server;
try {
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });

  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  server = createServer((req, res) => {
    let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (p === '/') p = '/index.html';
    const f = join(distDir, p);
    readFile(f)
      .then((b) => {
        res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' });
        res.end(b);
      })
      .catch(() => res.writeHead(404).end());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 480, height: 270 } });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('showcase.quality.v1', JSON.stringify({ level: 'low', manual: true }));
    } catch { /* noop */ }
  });
  page.on('console', (m) => console.log(`[console:${m.type()}]`, m.text().slice(0, 2000)));
  page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 2000)));

  const query = process.argv[2] ?? 's=42';
  const waitS = Number(process.argv[3] ?? 25);
  await page.goto(`${origin}/#/path-tracer?${query}`);
  await page.waitForFunction(() => window.__showcase?.demoId === 'path-tracer', null, {
    timeout: 20_000,
  });
  console.log('mounted');
  await page.keyboard.press(','); // show the perf HUD (it starts hidden)

  const iters = Math.max(1, Math.round(waitS / 5));
  for (let i = 0; i < iters; i++) {
    await page.waitForTimeout(5000);
    const state = await page.evaluate(() => {
      const m = /samples (\d+) spp/.exec(document.body.textContent ?? '');
      const hudEl = [...document.querySelectorAll('div')].find((d) =>
        /spp\/s/.test(d.textContent ?? ''),
      );
      return {
        samples: m ? m[1] : null,
        fps: window.__showcase.fps(),
        sample: window.__showcase.sampleCanvas(),
        hudText: hudEl?.textContent?.slice(0, 120) ?? null,
      };
    });
    console.log(
      `t=${(i + 1) * 5}s samples=${state.samples} fps=${state.fps.toFixed(2)} ` +
        `mean=${state.sample.mean.toFixed(1)} max=${state.sample.max.toFixed(0)}`,
    );
  }
  await page.keyboard.press('h'); // hide chrome for a clean capture
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(root, 'scratch-pt-debug.png') });
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('registry restored');
}
