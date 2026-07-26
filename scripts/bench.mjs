/**
 * Perf benchmark for the README table: measures FPS for every demo at every
 * quality level under headless SwiftShader (SOFTWARE rendering — real GPUs
 * are dramatically faster; these numbers are a conservative floor).
 * Run: node scripts/bench.mjs
 */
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
  readFile(join(distDir, p))
    .then((b) => { res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' }); res.end(b); })
    .catch(() => res.writeHead(404).end());
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await import('playwright');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));
await page.goto(`${origin}/#/`);
await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 30000 });

const demoIds = await page.evaluate(() => window.__showcase.demoIds);
const levels = ['low', 'medium', 'high', 'ultra'];
const rows = [];
for (const id of demoIds) {
  const cells = [];
  for (const level of levels) {
    await page.evaluate((q) => window.__showcase.setQuality(q), level);
    await page.evaluate((h) => { location.hash = h; }, `#/${id}`);
    try {
      await page.waitForFunction((w) => window.__showcase.demoId === w, id, { timeout: 60000 });
    } catch {
      cells.push('mount-timeout');
      continue;
    }
    await page.waitForTimeout(2500); // warm-up: workers, compile, accumulation
    const fps = await page.evaluate(() => window.__showcase.fps());
    cells.push(fps.toFixed(1));
    console.log(`[bench] ${id} @ ${level}: ${fps.toFixed(1)} fps`);
  }
  rows.push(`| ${id} | ${cells.join(' | ')} |`);
}
console.log('\n| demo | low | medium | high | ultra |\n|---|---|---|---|---|');
for (const r of rows) console.log(r);
await browser.close();
server.close();
