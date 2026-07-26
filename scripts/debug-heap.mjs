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
await page.goto(`${origin}/#/`);
await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 30000 });
const gc = async () => { await page.evaluate(() => window.gc && window.gc()); await page.waitForTimeout(100); await page.evaluate(() => window.gc && window.gc()); };

// reproduce: medium -> high -> medium on particles, then unmount
await page.evaluate(() => window.__showcase.setQuality('medium'));
await page.evaluate(() => { location.hash = '#/particles'; });
await page.waitForFunction(() => window.__showcase?.demoId === 'particles', null, { timeout: 90000 });
await page.waitForTimeout(300);
await page.evaluate(() => window.__showcase.setQuality('high'));
await page.waitForTimeout(600);
await page.evaluate(() => window.__showcase.setQuality('medium'));
await page.waitForTimeout(600);
await page.evaluate(() => { location.hash = '#/'; });
await page.waitForTimeout(300);
await gc();
const info = await page.evaluate(() => window.__showcase.rendererInfo());
console.log('after unmount:', JSON.stringify(info));

const cdp = await page.context().newCDPSession(page);
let raw = '';
cdp.on('HeapProfiler.addHeapSnapshotChunk', (e) => { raw += e.chunk; });
await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
const snap = JSON.parse(raw);
const meta = snap.snapshot.meta;
const nodeFields = meta.node_fields;
const typeIdx = nodeFields.indexOf('type');
const nameIdx = nodeFields.indexOf('name');
const sizeIdx = nodeFields.indexOf('self_size');
const idIdx = nodeFields.indexOf('id');
const types = meta.node_types[typeIdx];
const stride = nodeFields.length;
const hist = new Map();
for (let i = 0; i < snap.nodes.length; i += stride) {
  const t = types[snap.nodes[i + typeIdx]];
  if (t !== 'object') continue;
  const name = snap.strings[snap.nodes[i + nameIdx]];
  if (/Texture|RenderTarget|WebGL/i.test(name)) {
    const key = name;
    const cur = hist.get(key) ?? { count: 0, bytes: 0 };
    cur.count++;
    cur.bytes += snap.nodes[i + sizeIdx];
    hist.set(key, cur);
  }
}
console.log('--- heap objects matching /Texture|RenderTarget|WebGL/ ---');
for (const [k, v] of [...hist.entries()].sort((a, b) => b[1].bytes - a[1].bytes)) {
  console.log(`${k}: ${v.count} objs, ${(v.bytes / 1048576).toFixed(2)} MB`);
}
await browser.close(); server.close();
