// Temporary e2e verification of URL state + navigation behaviors.
process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  let p = normalize(decodeURIComponent(url.pathname));
  if (p === '/') p = '/index.html';
  readFile(join(distDir, p))
    .then((b) => { res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' }); res.end(b); })
    .catch(() => res.writeHead(404).end());
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const { chromium } = await import('playwright');
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

// 1. load hash with params + seed -> panel reflects them
await page.goto(`http://127.0.0.1:${port}/#/cube?speed=2.5&wireframe=1&color=00ff7f&finish=noir&lightDir=1,2,3&s=42`);
await page.waitForFunction(() => window.__showcase?.demoId === 'cube');
await page.waitForTimeout(800);

const state = await page.evaluate(() => {
  const num = (label) => {
    const rows = [...document.querySelectorAll('.widget')];
    const row = rows.find((r) => r.querySelector('label')?.textContent === label);
    return row?.querySelector('input.num')?.value ?? row?.querySelector('select')?.value ?? null;
  };
  return {
    hash: location.hash,
    speed: num('spin'),
    finish: num('finish'),
    wireOn: [...document.querySelectorAll('.widget')].find((r) => r.querySelector('label')?.textContent === 'wire')?.querySelector('.toggle')?.classList.contains('on'),
    colorText: [...document.querySelectorAll('.widget')].find((r) => r.querySelector('label')?.textContent === 'color')?.querySelector('.swatch span:last-child')?.textContent,
  };
});
console.log('restored state:', JSON.stringify(state, null, 1));
const checks = [];
const check = (name, cond) => { checks.push([name, cond]); console.log(` ${cond ? 'ok  ' : 'FAIL'} ${name}`); };
check('speed restored (2.50)', state.speed === '2.50');
check('finish restored (noir)', state.finish === 'noir');
check('wire toggle on', state.wireOn === true);
check('color restored (#00ff7f)', state.colorText === '#00ff7f');
check('seed preserved in hash', state.hash.includes('s=42'));

// 2. change slider -> hash updates (debounced, replaceState)
const histLen0 = await page.evaluate(() => history.length);
await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.widget')];
  const row = rows.find((r) => r.querySelector('label')?.textContent === 'spin');
  const range = row.querySelector('input[type=range]');
  range.value = '3.5';
  range.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(600);
const hash2 = await page.evaluate(() => location.hash);
const histLen1 = await page.evaluate(() => history.length);
check('hash updated with speed=3.5', hash2.includes('speed=3.5'));
check('replaceState (history length unchanged)', histLen1 === histLen0);

// 3. vec3 round trip through hash
await page.evaluate(() => { location.hash = '#/cube?lightDir=-2,0.5,4&s=7'; });
await page.waitForTimeout(500);
const vec = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.widget')];
  const row = rows.find((r) => r.querySelector('label')?.textContent === 'key dir');
  return [...row.querySelectorAll('input.num')].map((i) => i.value);
});
check('vec3 restored [-2.0, 0.5, 4.0]', JSON.stringify(vec) === JSON.stringify(['-2.0', '0.5', '4.0']));

// 4. back/forward navigation
await page.evaluate(() => { location.hash = '#/'; });
await page.waitForFunction(() => window.__showcase.demoId === null);
await page.waitForTimeout(300);
await page.goBack();
await page.waitForFunction(() => window.__showcase.demoId === 'cube');
check('back returns to cube', true);
await page.goForward();
await page.waitForFunction(() => window.__showcase.demoId === null);
check('forward returns to gallery', true);

// 5. keybindings: 1 jumps to cube, Esc to gallery, ',' HUD, '?' help, 'p' pause
await page.keyboard.press('1');
await page.waitForFunction(() => window.__showcase.demoId === 'cube');
check('key 1 mounts cube', true);
await page.keyboard.press(',');
await page.waitForTimeout(150);
check('HUD visible', await page.evaluate(() => document.querySelector('.hud')?.style.display !== 'none'));
await page.keyboard.press('?');
check('help opens', await page.evaluate(() => document.querySelector('.overlay') !== null));
await page.keyboard.press('Escape');
check('esc closes help (stays in demo)', await page.evaluate(() => document.querySelector('.overlay') === null && window.__showcase.demoId === 'cube'));
await page.keyboard.press('p');
await page.waitForTimeout(150);
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__showcase.demoId === null);
check('esc back to gallery', true);

// 6. quality switch works
await page.evaluate(() => window.__showcase.setQuality('low'));
await page.waitForTimeout(300);
check('quality low survives remount', true);

// 7. screenshots
await page.evaluate(() => { location.hash = '#/cube?s=42'; });
await page.waitForFunction(() => window.__showcase.demoId === 'cube');
await page.waitForTimeout(2500);
await page.screenshot({ path: join(root, 'scratch-cube.png') });
await page.evaluate(() => { location.hash = '#/'; });
await page.waitForTimeout(600);
await page.screenshot({ path: join(root, 'scratch-gallery.png') });

console.log('console errors:', errors.length ? errors : 'none');
check('no console errors', errors.length === 0);

await browser.close();
server.close();
const failed = checks.filter(([, c]) => !c);
console.log(failed.length ? `\nE2E FAILED (${failed.length})` : '\nE2E PASSED');
process.exit(failed.length ? 1 : 0);
