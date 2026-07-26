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
  const f = join(distDir, p);
  readFile(f).then((b) => { res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' }); res.end(b); }).catch(() => res.writeHead(404).end());
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await import('playwright');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('console', (m) => console.log(`[console:${m.type()}]`, m.text().slice(0, 300)));
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 500)));

await page.goto(`${origin}/#/cube`);
await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 20000 });
console.log('booted, demoId =', await page.evaluate(() => window.__showcase.demoId));
await page.waitForTimeout(1500);

for (const id of ['fluid', 'reaction-diffusion', 'cube']) {
  const t0 = Date.now();
  await page.evaluate((h) => { location.hash = h; }, `#/${id}`);
  try {
    await page.waitForFunction((want) => window.__showcase.demoId === want, id, { timeout: 15000 });
    console.log(`-> ${id}: mounted in ${Date.now() - t0}ms`);
  } catch {
    console.log(`-> ${id}: TIMEOUT after ${Date.now() - t0}ms, demoId =`, await page.evaluate(() => window.__showcase.demoId));
  }
}
await browser.close();
server.close();
