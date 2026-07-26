/**
 * E2E for DEMO 2 (GPGPU particles).
 *
 * The orchestrator owns src/demos/index.ts, so this script temporarily
 * registers the demo, builds dist/, drives headless Chromium (SwiftShader
 * WebGL2), then restores the registry and rebuilds a clean dist/. Checks:
 *   - mount from a param hash (shape=helix, text=HI, s=7); widgets reflect it
 *   - 3s run: canvas non-black, zero console errors
 *   - shape select edit -> location.hash (non-default removed when reset to
 *     the default value — serializeParams omits defaults)
 *   - 'next shape' button advances the morph (asserted via HUD demo lines)
 *   - text shape with a custom string renders (screenshot reviewed manually)
 *   - quality bump to medium (512²) re-inits the sim; fps reading logged
 *   - 5 mount/unmount cycles: renderer.info.memory back to baseline ±0
 * Quality is pinned LOW (256² = 65k particles — SwiftShader is software, so
 * morphTime=0.8 in the mount hash keeps sim-time waits short; the HUD is
 * shown from the start and used to detect settled-vs-morphing state).
 * Screenshots land in scratch-particles-{1,2}.png.
 *
 * Run: node scripts/e2e-particles.mjs
 */
process.env.PLAYWRIGHT_BROWSERS_PATH = '0'; // browsers live under node_modules

import { execSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const registryPath = join(root, 'src', 'demos', 'index.ts');
const CYCLES = 5;

const checks = [];
const check = (name, cond) => {
  checks.push([name, Boolean(cond)]);
  console.log(` ${cond ? 'ok  ' : 'FAIL'} ${name}`);
};

/* --------------------- temporary registry registration -------------------- */

const original = await readFile(registryPath, 'utf8');
if (original.includes('particlesDemo')) {
  console.error('[pt-e2e] registry already references the demo — aborting');
  process.exit(1);
}
const patched = original
  .replace(
    "import { cubeDemo } from './cube';",
    "import { cubeDemo } from './cube';\nimport { particlesDemo } from './particles';",
  )
  .replace('  cubeDemo,\n];', '  particlesDemo,\n  cubeDemo,\n];');
if (patched === original || !patched.includes('particlesDemo')) {
  console.error('[pt-e2e] could not patch the registry — aborting');
  process.exit(1);
}
await writeFile(registryPath, patched);
console.log('[pt-e2e] demo registered temporarily');

let browser;
let server;
let code = 1;

try {
  console.log('[pt-e2e] building with demo registered…');
  execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });

  /* ------------------------------ static server ---------------------------- */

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
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  console.log(`[pt-e2e] serving dist/ on ${origin}`);

  /* -------------------------------- browser ------------------------------- */

  const { chromium } = await import('playwright');
  browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'],
  });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  // pin quality to low: 256² = 65k particles keeps SwiftShader frames fast
  await page.addInitScript(() => {
    try {
      localStorage.setItem('showcase.quality.v1', JSON.stringify({ level: 'low', manual: true }));
    } catch {
      /* storage unavailable */
    }
  });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));

  const selectValue = (label) =>
    page.evaluate((l) => {
      const rows = [...document.querySelectorAll('.widget')];
      const row = rows.find((r) => r.querySelector('label')?.textContent === l);
      return row?.querySelector('select')?.value ?? null;
    }, label);
  const setSelect = (label, value) =>
    page.evaluate(
      ([l, v]) => {
        const rows = [...document.querySelectorAll('.widget')];
        const row = rows.find((r) => r.querySelector('label')?.textContent === l);
        const sel = row?.querySelector('select');
        if (!sel) return false;
        sel.value = v;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return sel.value === v;
      },
      [label, value],
    );
  const clickButton = (label) =>
    page.evaluate((l) => {
      const rows = [...document.querySelectorAll('.widget')];
      const row = rows.find((r) => r.querySelector('.actbtn')?.textContent === l);
      const btn = row?.querySelector('.actbtn');
      if (!btn) return false;
      btn.click();
      return true;
    }, label);
  const hudText = () =>
    page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  /** settled on `shape`: hud shows it with no morph in flight or queued gen */
  const waitSettled = (shape, timeout = 30_000) =>
    page.waitForFunction(
      (s) => {
        const t = document.querySelector('.hud')?.textContent ?? '';
        return t.includes(`shape ${s}`) && !t.includes('morph') && !t.includes('→');
      },
      shape,
      { timeout },
    );
  const waitHudContains = (needle, timeout = 30_000) =>
    page.waitForFunction(
      (n) => (document.querySelector('.hud')?.textContent ?? '').includes(n),
      needle,
      { timeout },
    );

  /* --------------------------- 1. mount from hash -------------------------- */

  await page.goto(`${origin}/#/particles?shape=helix&text=HI&morphTime=0.8&spin=0&s=7`);
  await page.waitForFunction(() => window.__showcase?.demoId === 'particles', null, {
    timeout: 20_000,
  });
  check('demo mounts from hash', true);
  await page.keyboard.press(','); // show the perf HUD (drives the demo lines)
  await page.waitForTimeout(600);

  check('shape restored (helix)', (await selectValue('shape')) === 'helix');
  const textVal = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.widget')];
    const row = rows.find((r) => r.querySelector('label')?.textContent === 'text');
    return row?.querySelector('input.textin')?.value ?? null;
  });
  check('text restored (HI)', textVal === 'HI');
  const hash1 = await page.evaluate(() => location.hash);
  check('seed + shape preserved in hash', hash1.includes('s=7') && hash1.includes('shape=helix'));

  /* --------------------- 2. 3s run, canvas non-black ----------------------- */

  await page.waitForTimeout(3000);
  const sample = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[pt-e2e] helix: mean luminance ${sample.mean.toFixed(2)}/255, max ${sample.max.toFixed(0)}`,
  );
  check('canvas non-black (helix)', sample.mean >= 2 && sample.max >= 40);

  /* --------------------- 3. shape select -> hash + sphere ------------------ */

  await setSelect('shape', 'sphere');
  await page.waitForTimeout(600);
  const hash2 = await page.evaluate(() => location.hash);
  // sphere is the schema default, so serializeParams omits the key entirely
  check('shape edit lands in hash (default omitted)', !hash2.includes('shape='));
  await waitSettled('sphere');
  // SwiftShader runs sim-time at ~1/3 real-time: give the spring a few
  // sim-seconds to re-converge after the fast morph before photographing
  await page.waitForTimeout(9000);
  await page.screenshot({ path: join(root, 'scratch-particles-1.png') });
  const sampleSphere = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[pt-e2e] sphere: mean luminance ${sampleSphere.mean.toFixed(2)}/255, max ${sampleSphere.max.toFixed(0)}`,
  );
  check('canvas non-black (sphere)', sampleSphere.mean >= 2 && sampleSphere.max >= 40);

  /* -------------------- 4. next-shape button -> morph ---------------------- */

  check('next shape button clicks', await clickButton('next shape'));
  await waitHudContains('torusKnot'); // queued -> generated -> morphing
  check('next shape advances morph (hud: torusKnot)', true);

  /* -------------------- 5. text shape with custom string -------------------- */

  await setSelect('shape', 'text'); // text param is already 'HI'
  await page.waitForTimeout(600);
  check('text shape lands in hash', (await page.evaluate(() => location.hash)).includes('shape=text'));
  await waitSettled('text', 45_000);
  check('hud settled on text', true);
  await page.waitForTimeout(9000); // let the post-morph cloud re-converge (sim-time dilation)
  const sampleText = await page.evaluate(() => window.__showcase.sampleCanvas());
  console.log(
    `[pt-e2e] text "HI": mean luminance ${sampleText.mean.toFixed(2)}/255, max ${sampleText.max.toFixed(0)}`,
  );
  check('canvas non-black (text)', sampleText.mean >= 2 && sampleText.max >= 40);
  await page.screenshot({ path: join(root, 'scratch-particles-2.png') });

  /* ----------------- 6. medium quality (512²) fps measurement --------------- */

  await page.evaluate(() => window.__showcase.setQuality('medium'));
  await waitHudContains('512²', 30_000); // rebuildShape + reseed happened
  check('quality change re-inits at 512²', (await hudText()).includes('262,144'));
  await page.waitForTimeout(3000);
  const fpsMedium = await page.evaluate(() => window.__showcase.fps());
  console.log(
    `[pt-e2e] medium (512² = 262,144 particles, SwiftShader software): ~${fpsMedium.toFixed(1)} fps`,
  );
  check('still rendering at medium', fpsMedium > 0);
  await page.evaluate(() => window.__showcase.setQuality('low'));
  await page.waitForTimeout(1500);

  /* -------------------- 7. mount/unmount leak cycles ------------------------ */

  const gc = async () => {
    await page.evaluate(() => window.gc && window.gc());
    await page.waitForTimeout(120);
    await page.evaluate(() => window.gc && window.gc());
  };
  const info = () => page.evaluate(() => window.__showcase.rendererInfo());
  const gotoHash = async (hash, expectId) => {
    await page.evaluate((h) => {
      location.hash = h;
    }, hash);
    await page.waitForFunction((id) => window.__showcase.demoId === id, expectId, {
      timeout: 15_000,
    });
  };

  console.log('[pt-e2e] warm-up cycle');
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gotoHash('#/particles?s=7', 'particles');
  await page.waitForTimeout(600);
  await gotoHash('#/', null);
  await page.waitForTimeout(300);
  await gc();
  const baseline = await info();
  console.log(
    `[pt-e2e] baseline: ${baseline.geometries} geometries, ${baseline.textures} textures`,
  );

  let drift = false;
  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await gotoHash('#/particles?s=7', 'particles');
    await page.waitForTimeout(500);
    await gotoHash('#/', null);
    await page.waitForTimeout(250);
    await gc();
    const now = await info();
    const gDrift = now.geometries - baseline.geometries;
    const tDrift = now.textures - baseline.textures;
    const marker = gDrift === 0 && tDrift === 0 ? 'ok' : 'DRIFT';
    console.log(
      `[pt-e2e] cycle ${cycle}/${CYCLES}: geometries ${now.geometries} (${gDrift >= 0 ? '+' : ''}${gDrift}), textures ${now.textures} (${tDrift >= 0 ? '+' : ''}${tDrift})  ${marker}`,
    );
    if (gDrift !== 0 || tDrift !== 0) drift = true;
  }
  check('mount/unmount x5 returns to baseline ±0', !drift);

  console.log('console errors:', errors.length ? errors : 'none');
  check('no console errors', errors.length === 0);

  code = checks.filter(([, c]) => !c).length > 0 ? 1 : 0;
} catch (err) {
  console.error('[pt-e2e] error:', err);
  code = 1;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  await writeFile(registryPath, original);
  console.log('[pt-e2e] registry restored; rebuilding clean dist…');
  try {
    execSync('npm run build --cache ./.npm-cache', { cwd: root, stdio: 'inherit' });
  } catch {
    console.error('[pt-e2e] clean rebuild failed — run npm run build manually');
  }
}

const failed = checks.filter(([, c]) => !c);
console.log(failed.length || code !== 0 ? `\nPARTICLES E2E FAILED (${failed.length})` : '\nPARTICLES E2E PASSED');
process.exit(code);
