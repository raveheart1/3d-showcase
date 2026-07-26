/**
 * Hero-shot capture for the README — retakes the demos whose development
 * screenshots were UI-covered or under-staged. 1280×720, UI hidden (H),
 * quality pinned low for SwiftShader speed, saved to docs/screenshots/.
 * Run: node scripts/hero-shots.mjs
 */
process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'docs', 'screenshots');
await mkdir(outDir, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (p === '/') p = '/index.html';
  readFile(join(root, 'dist', p))
    .then((b) => { res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' }); res.end(b); })
    .catch(() => res.writeHead(404).end());
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await import('playwright');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));
await page.addInitScript(() => {
  try { localStorage.setItem('showcase.quality.v1', JSON.stringify({ level: 'low', manual: true })); } catch {}
});
await page.goto(`${origin}/#/`);
await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 30000 });

const hideUi = async () => {
  const hidden = await page.evaluate(() => document.getElementById('app')?.classList.contains('ui-hidden'));
  if (!hidden) await page.keyboard.press('h');
  await page.waitForTimeout(120);
};
const shot = async (name) => {
  await page.screenshot({ path: join(outDir, name) });
  console.log(`[hero] saved docs/screenshots/${name}`);
};

// --- particles: lorenz butterfly, settled, UI hidden
await page.evaluate(() => { location.hash = '#/particles?shape=lorenz'; });
await page.waitForFunction(() => window.__showcase?.demoId === 'particles', null, { timeout: 90000 });
await page.waitForTimeout(14000); // morph + settle
await hideUi();
await shot('particles.png');

// --- metaballs: default iridescent blobs, UI hidden
await page.evaluate(() => { location.hash = '#/metaballs'; });
await page.waitForFunction(() => window.__showcase?.demoId === 'metaballs', null, { timeout: 90000 });
await page.waitForTimeout(6000);
await hideUi();
await shot('metaballs.png');

// --- fluid: 2d inferno with hand-stirred swirls, UI hidden
await page.evaluate(() => { location.hash = '#/fluid'; });
await page.waitForFunction(() => window.__showcase?.demoId === 'fluid', null, { timeout: 90000 });
await page.waitForTimeout(1500);
const strokes = [
  [[320, 500], [760, 260]],
  [[900, 520], [520, 300]],
  [[400, 200], [820, 480]],
];
for (const [[x0, y0], [x1, y1]] of strokes) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(x0 + ((x1 - x0) * i) / 10, y0 + ((y1 - y0) * i) / 10);
    await page.waitForTimeout(90);
  }
  await page.mouse.up();
  await page.waitForTimeout(250);
}
await page.waitForTimeout(4000); // let the swirls develop
await hideUi();
await shot('fluid.png');

// --- reaction-diffusion: coral torus, given time to develop
await page.evaluate(() => { location.hash = '#/reaction-diffusion'; });
await page.waitForFunction(() => window.__showcase?.demoId === 'reaction-diffusion', null, { timeout: 90000 });
await page.waitForTimeout(25000);
await hideUi();
await shot('reaction-diffusion.png');

await browser.close();
server.close();
console.log('[hero] done');
