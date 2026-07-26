process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (p === '/') p = '/index.html';
  readFile(join(distDir, p)).then((b) => { res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' }); res.end(b); }).catch(() => res.writeHead(404).end());
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await import('playwright');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'] });
const page = await browser.newPage({ viewport: { width: 480, height: 270 } });
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
await page.goto(`${origin}/#/`);
await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 20000 });

const demoIds = await page.evaluate(() => window.__showcase.demoIds);
const gc = async () => { await page.evaluate(() => window.gc && window.gc()); await page.waitForTimeout(100); await page.evaluate(() => window.gc && window.gc()); };
const info = () => page.evaluate(() => window.__showcase.rendererInfo());
const goto = async (hash, id) => {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForFunction((w) => window.__showcase.demoId === w, id, { timeout: 30000 });
};

for (const id of demoIds) {
  // warm-up mount (first compiles), then measure
  await goto(`#/${id}`, id); await page.waitForTimeout(700);
  await goto('#/', null); await page.waitForTimeout(300); await gc();
  const base = await info();
  let worst = 0;
  for (let c = 1; c <= 8; c++) {
    await goto(`#/${id}`, id); await page.waitForTimeout(500);
    await goto('#/', null); await page.waitForTimeout(250); await gc();
    const now = await info();
    const dg = now.geometries - base.geometries, dt = now.textures - base.textures;
    worst = Math.max(worst, dg + dt);
    if (dg !== 0 || dt !== 0) console.log(`  ${id} cycle ${c}: geo ${dg >= 0 ? '+' : ''}${dg}, tex ${dt >= 0 ? '+' : ''}${dt}`);
  }
  console.log(`${id}: ${worst === 0 ? 'CLEAN' : 'DRIFT'} (baseline ${base.geometries}g/${base.textures}t)`);
}
await browser.close(); server.close();
