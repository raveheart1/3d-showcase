/**
 * Debug helper for DEMO 6 visual tuning: temporarily registers the physics
 * demo, builds, serves dist/, and shoots the scenes the mandatory e2e
 * screenshots do not cover (marbles flow, chain swing, ragdoll crumple) into
 * scratch-physics-debug-*.png at 960x540 (quality pinned LOW). Restores the
 * registry and rebuilds clean afterwards. No assertions — for human/agent
 * eyeballing only.
 *
 * Run: node scripts/debug-physics-shots.mjs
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
if (original.includes('physicsDemo')) {
  console.error('[ph-shots] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { physicsDemo } from './physics';",
  )
  .replace('  cubeDemo,\n];', '  physicsDemo,\n  cubeDemo,\n];');
await writeFile(registryPath, patched);
console.log('[ph-shots] demo registered temporarily');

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
  console.log(`[ph-shots] serving dist/ on ${origin}`);

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.addInitScript(() => {
    try {
      localStorage.setItem('showcase.quality.v1', JSON.stringify({ level: 'low', manual: true }));
    } catch {
      /* storage unavailable */
    }
  });
  page.on('pageerror', (e) => console.error('[ph-shots] page error:', String(e)));

  const info = () => page.evaluate(() => window.__physics?.sceneInfo() ?? null);
  const until = async (fn, ms, step = 200) => {
    const t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < ms) {
      last = await fn();
      if (last) return last;
      await page.waitForTimeout(step);
    }
    return last;
  };
  const hideUi = async (hide) => {
    await page.evaluate(
      (h) => document.getElementById('app')?.classList.toggle('ui-hidden', h),
      hide,
    );
    await page.waitForTimeout(hide ? 450 : 0); // let the CSS fade finish
  };
  const setScene = async (name) => {
    await page.evaluate((n) => {
      const rows = [...document.querySelectorAll('.widget')];
      const row = rows.find((r) => r.querySelector('label')?.textContent === 'scene');
      const select = row?.querySelector('select');
      if (select) {
        select.value = n;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, name);
    await page.waitForFunction((n) => window.__physics?.sceneInfo().scene === n, name, {
      timeout: 20_000,
    });
  };

  await page.goto(`${origin}/#/physics?s=11`);
  await page.waitForFunction(() => window.__physics !== undefined, null, { timeout: 60_000 });

  // marbles: wait for the full LOW complement, let them flow into the basin
  await setScene('marbles');
  await until(async () => {
    const st = await info();
    return st.spawned >= st.target ? st : null;
  }, 90_000, 300);
  await page.waitForTimeout(6000); // flow through the track, pile in the basin
  const stM = await info();
  console.log(`[ph-shots] marbles: spawned ${stM.spawned}, awake ${stM.active}`);
  await hideUi(true);
  await page.screenshot({ path: join(root, 'scratch-physics-debug-marbles.png') });
  await hideUi(false);

  // chain: hanging with the gentle build-time sway (no kick — reads as a chain)
  await setScene('chain');
  await page.waitForTimeout(3500);
  await hideUi(true);
  await page.screenshot({ path: join(root, 'scratch-physics-debug-chain.png') });
  await hideUi(false);

  // ragdoll: settled after the drop
  await setScene('ragdoll');
  await until(async () => {
    const p = await page.evaluate(() => window.__physics?.bodyPos('pelvis') ?? null);
    return p !== null && p[1] < 1.6 ? p : null;
  }, 30_000);
  await page.waitForTimeout(2500); // crumple + settle
  await hideUi(true);
  await page.screenshot({ path: join(root, 'scratch-physics-debug-ragdoll.png') });
  await hideUi(false);

  console.log('[ph-shots] done');
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[ph-shots] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[ph-shots] clean rebuild failed — run npm run build manually');
  }
}
