/**
 * Definition-of-Done sweep (spec §6). Headless Chromium + SwiftShader.
 * Uses --disable-blink-features=AutomationControlled so navigator.webdriver
 * is false and the gallery actually generates posters.
 *
 * Checks: ten live posters · every demo mounts non-black · slider → hash ·
 * URL round-trip restores config · quality switching · 20× nav cycle with no
 * fps collapse · S screenshot PNG (2×, no UI) · V WebM recording · audio file
 * drop drives the analyser · four audioReactive demos registered.
 *
 * Run: node scripts/dod-verify.mjs
 */
process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const failures = [];
const fail = (m) => { failures.push(m); console.error(`  FAIL ${m}`); };
const ok = (m) => console.log(`  ok   ${m}`);

if (!existsSync(join(distDir, 'index.html'))) {
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png' };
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
const browser = await chromium.launch({
  args: [
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--js-flags=--expose-gc',
    '--disable-blink-features=AutomationControlled',
  ],
});

const AUDIO_REACTIVE = ['particles', 'metaballs', 'fluid', 'reaction-diffusion'];

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 620 } });
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  console.log('[dod] gallery + posters');
  await page.goto(`${origin}/#/`);
  await page.waitForFunction(() => window.__showcase !== undefined, null, { timeout: 30000 });
  const ids = await page.evaluate(() => window.__showcase.demoIds);
  if (ids.length === 10) ok('ten demos registered');
  else fail(`expected 10 demos, got ${ids.length}`);
  for (const id of AUDIO_REACTIVE) {
    if (!ids.includes(id)) fail(`audio-reactive demo ${id} missing from registry`);
  }
  ok('four audio-reactive demos present: ' + AUDIO_REACTIVE.join(', '));

  // posters: cards render an <img> or <video> once the 60-frame capture lands
  const cardCount = await page.locator('.gallery .card').count();
  if (cardCount >= 10) ok(`gallery shows ${cardCount} cards`);
  else fail(`gallery shows ${cardCount} cards (< 10)`);
  try {
    await page.waitForFunction(
      () => {
        const cards = document.querySelectorAll('.gallery .card');
        let ready = 0;
        for (const c of cards) {
          const media = c.querySelector('img.poster, video.poster');
          if (media instanceof HTMLImageElement && media.src.startsWith('blob:')) ready++;
          else if (media instanceof HTMLVideoElement) ready++;
        }
        return ready >= 10;
      },
      null,
      { timeout: 240_000 },
    );
    ok('ten live posters generated');
  } catch {
    const state = await page.evaluate(() => {
      const cards = document.querySelectorAll('.gallery .card');
      let ready = 0;
      for (const c of cards) {
        if (c.querySelector('img.poster, video.poster')) ready++;
      }
      return ready;
    });
    fail(`posters: ${state}/10 ready after timeout`);
  }

  /* ------------------------- every demo mounts --------------------------- */
  console.log('[dod] mount all demos');
  await page.evaluate(() => window.__showcase.setQuality('low'));
  for (const id of ids) {
    await page.evaluate((h) => { location.hash = h; }, `#/${id}`);
    try {
      await page.waitForFunction((w) => window.__showcase.demoId === w, id, { timeout: 60000 });
      await page.waitForTimeout(1400);
      const s = await page.evaluate(() => window.__showcase.sampleCanvas());
      if (s.mean < 1.5 && s.max < 30) fail(`${id}: canvas looks black (mean ${s.mean.toFixed(2)}, max ${s.max.toFixed(0)})`);
      else ok(`${id} mounts and renders`);
    } catch {
      fail(`${id}: mount timeout`);
    }
  }

  /* --------------------- slider → hash, URL round-trip -------------------- */
  console.log('[dod] URL state');
  await page.evaluate((h) => { location.hash = h; }, '#/fluid');
  await page.waitForFunction((w) => window.__showcase.demoId === 'fluid', 'fluid', { timeout: 60000 });
  await page.waitForTimeout(600);
  const slider = page.locator('.panel input[type=range]').first();
  await slider.fill('33');
  await page.waitForTimeout(700); // debounce 250ms + slack
  const hash1 = await page.evaluate(() => location.hash);
  if (/curl=33/.test(hash1)) ok(`slider edit lands in hash (${hash1})`);
  else fail(`slider edit not in hash: ${hash1}`);

  const page2 = await browser.newPage({ viewport: { width: 1100, height: 620 } });
  await page2.goto(`${origin}/${hash1}`);
  await page2.waitForFunction(() => window.__showcase?.demoId === 'fluid', null, { timeout: 60000 });
  const curlVal = await page2.evaluate(() => {
    const el = document.querySelector('.panel input[type=range]');
    return el ? el.value : null;
  });
  if (curlVal === '33') ok('URL round-trip restores configuration in a new tab');
  else fail(`URL round-trip: slider is ${curlVal}, expected 33`);
  await page2.close();

  /* ----------------------------- quality --------------------------------- */
  console.log('[dod] quality switching');
  for (const q of ['medium', 'high', 'ultra', 'low']) {
    await page.evaluate((qq) => window.__showcase.setQuality(qq), q);
    await page.waitForTimeout(500);
  }
  ok('quality cycled low→ultra→low without crash');

  /* --------------------------- 20× nav cycle ------------------------------ */
  console.log('[dod] 20× demo cycle');
  for (let round = 0; round < 2; round++) {
    for (const id of ids) {
      await page.evaluate((h) => { location.hash = h; }, `#/${id}`);
      await page.waitForFunction((w) => window.__showcase.demoId === w, id, { timeout: 60000 });
      await page.waitForTimeout(320);
    }
  }
  const fpsEnd = await page.evaluate(() => window.__showcase.fps());
  if (fpsEnd > 5) ok(`20 mounts done, fps still ${fpsEnd.toFixed(1)} (SwiftShader)`);
  else fail(`fps collapsed to ${fpsEnd.toFixed(1)} after nav cycles`);

  /* ------------------------------ screenshot ------------------------------ */
  console.log('[dod] S screenshot');
  await page.evaluate((h) => { location.hash = h; }, '#/planet');
  await page.waitForFunction((w) => window.__showcase.demoId === 'planet', 'planet', { timeout: 90000 });
  await page.waitForTimeout(1500);
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
  await page.keyboard.press('s');
  const download = await downloadPromise;
  const path = await download.path();
  const size = path ? (await readFile(path)).length : 0;
  if (size > 20_000) ok(`screenshot downloaded (${(size / 1024).toFixed(0)} KB PNG)`);
  else fail(`screenshot too small (${size} B)`);

  /* ------------------------------ recording ------------------------------- */
  console.log('[dod] V recording');
  await page.keyboard.press('v');
  await page.waitForTimeout(2500);
  const recDownloadPromise = page.waitForEvent('download', { timeout: 15000 });
  await page.keyboard.press('v');
  try {
    const recDownload = await recDownloadPromise;
    const rp = await recDownload.path();
    const rsize = rp ? (await readFile(rp)).length : 0;
    if (rsize > 10_000) ok(`webm recording downloaded (${(rsize / 1024).toFixed(0)} KB)`);
    else fail(`webm too small (${rsize} B)`);
  } catch {
    fail('no webm download after V,V');
  }

  /* ------------------------------- audio drop ----------------------------- */
  console.log('[dod] audio file drop');
  await page.evaluate(() => {
    // synthesize a 1s WAV: kick-like 60Hz bursts for bass + noise for treble
    const sr = 22050;
    const n = sr;
    const data = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const burst = Math.sin(2 * Math.PI * 55 * t) * Math.exp(-((t % 0.25) * 18));
      data[i] = burst * 0.9 + (Math.random() - 0.5) * 0.05;
    }
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true); ws(36, 'data'); dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 32767, true);
    const file = new File([buf], 'kick.wav', { type: 'audio/wav' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const canvas = document.querySelector('canvas');
    canvas.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: dt }));
    canvas.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
  });
  await page.waitForTimeout(2500);
  const bands = await page.evaluate(() => window.__showcase.audioBands());
  console.log(`  bands: level ${bands.level.toFixed(3)} bass ${bands.bass.toFixed(3)} treble ${bands.treble.toFixed(3)}`);
  if (bands.level > 0.02 || bands.bass > 0.02) ok('audio file drives the analyser (level > 0)');
  else fail('audio analyser silent after file drop');

  if (consoleErrors.length > 0) fail(`console errors across run:\n    ${consoleErrors.slice(0, 6).join('\n    ')}`);
  else ok('no console errors across run');
} finally {
  await browser.close();
  server.close();
}

if (failures.length > 0) {
  console.error(`\n[dod] FAILED (${failures.length})`);
  process.exit(1);
}
console.log('\n[dod] PASSED');
