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
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
page.on('console', (m) => { if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 200)); });
await page.goto(`${origin}/#/`);
await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 30000 });
const gc = async () => { await page.evaluate(() => window.gc && window.gc()); await page.waitForTimeout(80); await page.evaluate(() => window.gc && window.gc()); };
const info = () => page.evaluate(() => window.__showcase.rendererInfo());

for (const seq of [['medium', 'low'], ['low', 'medium'], ['medium', 'high'], ['low', 'low']]) {
  await page.evaluate((q) => window.__showcase.setQuality(q), seq[0]);
  await page.evaluate(() => { location.hash = '#/particles'; });
  await page.waitForFunction(() => window.__showcase?.demoId === 'particles', null, { timeout: 90000 });
  await page.waitForTimeout(300);
  await gc();
  const base = await info();
  // force quality switch(es) mid-run
  await page.evaluate((q) => window.__showcase.setQuality(q), seq[1]);
  await page.waitForTimeout(600);
  await page.evaluate((q) => window.__showcase.setQuality(q), seq[0]);
  await page.waitForTimeout(600);
  const mid = await info();
  await page.evaluate(() => { location.hash = '#/'; });
  await page.waitForTimeout(250);
  await gc();
  const after = await info();
  console.log(`${seq[0]}→${seq[1]}→${seq[0]}: base ${base.textures}t/${base.geometries}g, mid ${mid.textures}t, after-unmount ${after.textures}t/${after.geometries}g ${after.textures === 0 && after.geometries === 0 ? 'CLEAN' : 'DRIFT+' + after.textures + 't/' + after.geometries + 'g'}`);
}
await browser.close(); server.close();
