// runs N mount/unmount cycles of #/particles against dist and reports drift
process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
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
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));
await page.goto(`${origin}/#/particles`);
await page.waitForFunction(() => window.__showcase?.demoId === 'particles', null, { timeout: 90000 });
await page.waitForTimeout(700);
await page.evaluate(() => { location.hash = '#/'; });
await page.waitForTimeout(300);
const gc = async () => { await page.evaluate(() => window.gc && window.gc()); await page.waitForTimeout(80); await page.evaluate(() => window.gc && window.gc()); };
await gc();
const base = await page.evaluate(() => window.__showcase.rendererInfo());
console.log('baseline', JSON.stringify(base));
for (let c = 1; c <= 10; c++) {
  await page.evaluate(() => { location.hash = '#/particles'; });
  await page.waitForFunction(() => window.__showcase?.demoId === 'particles', null, { timeout: 90000 });
  const mounted = await page.evaluate(() => window.__showcase.rendererInfo());
  await page.waitForTimeout(400);
  const ran = await page.evaluate(() => window.__showcase.rendererInfo());
  await page.evaluate(() => { location.hash = '#/'; });
  await page.waitForTimeout(200);
  await gc();
  const now = await page.evaluate(() => window.__showcase.rendererInfo());
  const dg = now.geometries - base.geometries, dt = now.textures - base.textures;
  console.log(`cycle ${c}: mounted ${mounted.textures}t/${mounted.geometries}g → run ${ran.textures}t → unmounted ${now.textures}t (drift ${dg}g/${dt}t)`);
}
await browser.close(); server.close();
