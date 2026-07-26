/**
 * Boot: capability check -> quality detect -> router -> gallery/demo mount ->
 * RAF loop (fixed-cap dt, pause) -> post chain render -> perf HUD sampling ->
 * keybindings -> audio drag-and-drop.
 */
import './ui/ui.css';
import { AudioService } from './core/audio';
import type { Demo, ParamValue } from './core/contract';
import { buildHash, Router } from './core/router';
import { parseParams, paramDefaults, serializeParams } from './core/params';
import { DPR_CAPS, QUALITY_LEVELS, QualityManager, type QualityLevel } from './core/quality';
import { createRenderer, detectCapabilities, missingCapabilities } from './core/renderer';
import { randomSeed } from './core/rng';
import { DemoRuntime } from './core/runtime';
import { GpuTimer } from './core/gpuTimer';
import { findDemo, registry } from './demos';
import { Gallery } from './ui/gallery';
import { HelpOverlay } from './ui/help';
import { PerfHud, type HudStats } from './ui/hud';
import { ControlPanel } from './ui/panel';
import { installAudioDrop } from './ui/audioDrop';
import { showToast } from './ui/toast';

const DEFAULT_ACCENT = '#8ecfff';

interface DebugHandle {
  rendererInfo(): { geometries: number; textures: number };
  readonly demoId: string | null;
  demoIds: string[];
  setQuality(level: QualityLevel): void;
  heapUsed(): number | null;
  sampleCanvas(): { mean: number; max: number };
  fps(): number;
  audioBands(): {
    bass: number;
    lowMid: number;
    mid: number;
    treble: number;
    level: number;
    beat: boolean;
  };
}

declare global {
  interface Window {
    __showcase?: DebugHandle;
  }
}

function fatal(message: string): void {
  const el = document.createElement('div');
  el.className = 'fatal';
  el.textContent = message;
  document.getElementById('app')?.append(el);
}

async function boot(): Promise<void> {
  const appEl = document.getElementById('app');
  if (!appEl) return;
  const app: HTMLElement = appEl;

  // --- capability check
  const caps = detectCapabilities();
  if (!caps.webgl2) {
    fatal('WebGL2 is required. This machine or browser does not provide it.');
    return;
  }

  // --- renderer
  const canvas = document.createElement('canvas');
  canvas.className = 'gl';
  app.append(canvas);
  const renderer = createRenderer(canvas);

  // --- quality (first load: ~500ms benchmark)
  const quality = await QualityManager.detect(renderer);

  const audio = new AudioService();
  const gpuTimer = new GpuTimer(renderer);
  const help = new HelpOverlay();
  const appLifetime = new AbortController();

  // --- top bar chrome
  const topbar = document.createElement('div');
  topbar.className = 'topbar chrome';
  const crumb = document.createElement('button');
  crumb.className = 'crumb';
  crumb.textContent = 'showcase';
  const titleEl = document.createElement('span');
  titleEl.className = 'title';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  const micBtn = document.createElement('button');
  micBtn.className = 'crumb';
  micBtn.textContent = 'mic';
  micBtn.title = 'analyze microphone input';
  micBtn.addEventListener('click', () => {
    void audio.startMicrophone().then((ok) => {
      showToast(ok ? 'microphone live' : 'microphone unavailable (denied?)');
    });
  });
  const hint = document.createElement('span');
  hint.className = 'hint';
  hint.textContent = '? keys';
  topbar.append(crumb, titleEl, spacer, micBtn, hint);
  app.append(topbar);

  // --- mutable shell state
  let runtime: DemoRuntime | null = null;
  let panel: ControlPanel | null = null;
  let currentDemo: Demo | null = null;
  let currentSeed = 0;
  let paused = false;
  let simElapsed = 0;
  let frame = 0;
  let mountToken = 0;
  let recording: MediaRecorder | null = null;

  const gallery = new Gallery(app, registry, (id) => {
    router.navigate(buildHash(id, '', null));
  });
  const hud = new PerfHud(app, quality, (level) => {
    quality.setManualLevel(level);
    applyQuality(level);
    showToast(`quality: ${level} (manual)`);
  });

  // --- sizing: render at min(devicePixelRatio, cap) * demo render scale
  function effectiveDpr(): number {
    const cap = DPR_CAPS[quality.level];
    const scale = currentDemo?.renderScale?.[quality.level] ?? 1;
    return Math.min(window.devicePixelRatio || 1, cap) * scale;
  }

  function applySize(): void {
    const w = Math.max(1, app.clientWidth);
    const h = Math.max(1, app.clientHeight);
    const dpr = effectiveDpr();
    renderer.setSize(Math.round(w * dpr), Math.round(h * dpr), false);
    runtime?.resize(Math.round(w * dpr), Math.round(h * dpr), dpr);
  }

  window.addEventListener('resize', applySize, { signal: appLifetime.signal });

  function applyQuality(level: QualityLevel): void {
    applySize();
    runtime?.setQuality(level);
    hud.setQualityLevel(level);
  }

  // --- URL state sync (debounced 250ms, replaceState)
  let urlTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleUrlUpdate(): void {
    if (urlTimer !== null) clearTimeout(urlTimer);
    urlTimer = setTimeout(() => {
      urlTimer = null;
      if (!runtime || !currentDemo) return;
      const query = serializeParams(runtime.params, currentDemo.params);
      router.replace(buildHash(currentDemo.id, query, currentSeed));
    }, 250);
  }

  function applyParam(key: string, value: ParamValue): void {
    if (!runtime || !currentDemo) return;
    runtime.applyParam(key, value);
    const def = currentDemo.params.params.find((d) => d.key === key);
    if (def && def.kind !== 'button') scheduleUrlUpdate();
  }

  function applyPreset(name: string): void {
    if (!currentDemo) return;
    const preset = currentDemo.params.presets?.find((p) => p.name === name);
    if (!preset) return;
    for (const [key, value] of Object.entries(preset.values)) {
      applyParam(key, value);
    }
    panel?.refresh();
  }

  function resetParams(): void {
    if (!currentDemo) return;
    const defaults = paramDefaults(currentDemo.params);
    for (const [key, value] of Object.entries(defaults)) {
      applyParam(key, value);
    }
    panel?.refresh();
    showToast('parameters reset');
  }

  // --- mounting
  function unmountCurrent(): void {
    mountToken++;
    panel?.dispose();
    panel = null;
    runtime?.dispose();
    runtime = null;
    currentDemo = null;
    renderer.setRenderTarget(null);
  }

  async function mountDemo(id: string, query: string, seed: number | null): Promise<void> {
    unmountCurrent();
    const demo = findDemo(id);
    if (!demo) {
      showToast(`unknown demo: ${id}`);
      router.replace('#/');
      gallery.show();
      return;
    }
    const missing = missingCapabilities(caps, demo.requires);
    if (missing.length > 0) {
      showToast(`${demo.title} requires: ${missing.join(', ')}`);
      router.replace('#/');
      gallery.show();
      return;
    }

    currentSeed = seed ?? randomSeed();
    if (seed === null) {
      // pin the seed in the URL without polluting history
      router.replace(buildHash(id, query, currentSeed));
    }

    const values = parseParams(query, demo.params);
    const token = ++mountToken;
    const w = Math.max(1, app.clientWidth);
    const h = Math.max(1, app.clientHeight);
    const dpr = effectiveDpr();

    let mounted: DemoRuntime;
    try {
      mounted = await DemoRuntime.mount({
        demo,
        renderer,
        quality: quality.level,
        seed: currentSeed,
        params: values,
        audio,
        width: Math.round(w * dpr),
        height: Math.round(h * dpr),
        dpr,
      });
    } catch (err) {
      console.error('[showcase] demo init failed', err);
      showToast(`${demo.title} failed to initialize`);
      gallery.show();
      return;
    }
    if (token !== mountToken) {
      // a newer navigation happened while init was running
      mounted.dispose();
      return;
    }

    runtime = mounted;
    currentDemo = demo;
    paused = false;
    simElapsed = 0;
    frame = 0;
    fpsWindow.length = 0;
    fpsWindowSum = 0;

    document.documentElement.style.setProperty('--accent', demo.accent ?? DEFAULT_ACCENT);
    titleEl.textContent = ` / ${demo.title}`;
    gallery.hide();

    panel = new ControlPanel(app, demo, () => runtime?.params ?? {}, {
      onParam: applyParam,
      onPreset: applyPreset,
    });
    applySize();
  }

  function showGallery(): void {
    unmountCurrent();
    document.documentElement.style.setProperty('--accent', DEFAULT_ACCENT);
    titleEl.textContent = '';
    gallery.show();
  }

  // --- router
  const router = new Router(({ route, query, seed }) => {
    help.close();
    if (route.kind === 'gallery') showGallery();
    else void mountDemo(route.id, query, seed);
  });

  crumb.addEventListener('click', () => router.navigate('#/'));

  // --- screenshot (2x) & recording
  function screenshot(): void {
    if (!runtime) return;
    const w = Math.max(1, app.clientWidth);
    const h = Math.max(1, app.clientHeight);
    const dpr = effectiveDpr() * 2;
    renderer.setSize(Math.round(w * dpr), Math.round(h * dpr), false);
    runtime.resize(Math.round(w * dpr), Math.round(h * dpr), dpr);
    runtime.render(performance.now() / 1000);
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, `${currentDemo?.id ?? 'showcase'}-${Date.now()}.png`);
      applySize();
      runtime?.render(performance.now() / 1000);
    }, 'image/png');
  }

  function toggleRecording(): void {
    if (recording) {
      recording.stop();
      recording = null;
      showToast('recording saved');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      showToast('MediaRecorder unavailable');
      return;
    }
    const stream = canvas.captureStream(60);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      if (chunks.length > 0) {
        downloadBlob(new Blob(chunks, { type: mime }), `${currentDemo?.id ?? 'showcase'}-${Date.now()}.webm`);
      }
    };
    rec.start();
    recording = rec;
    showToast('recording… press V to stop');
  }

  function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // --- keybindings
  window.addEventListener(
    'keydown',
    (e) => {
      const target = e.target as HTMLElement | null;
      const editing =
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA');
      if (editing) {
        if (e.key === 'Escape') (target as HTMLInputElement).blur();
        return;
      }

      if (e.key >= '0' && e.key <= '9') {
        const index = (Number(e.key) + 9) % 10;
        const demo = registry[index];
        if (demo && demo.id !== currentDemo?.id) {
          router.navigate(buildHash(demo.id, '', null));
        }
        return;
      }

      switch (e.key) {
        case 'h':
        case 'H':
          app.classList.toggle('ui-hidden');
          break;
        case 'f':
        case 'F':
          if (document.fullscreenElement) void document.exitFullscreen();
          else void document.documentElement.requestFullscreen();
          break;
        case 'p':
        case 'P':
          if (runtime) {
            paused = !paused;
            showToast(paused ? 'paused (render continues)' : 'resumed');
          }
          break;
        case 'r':
        case 'R':
          if (!runtime || !currentDemo) break;
          if (e.shiftKey) {
            const seed = randomSeed();
            const query = serializeParams(runtime.params, currentDemo.params);
            router.navigate(buildHash(currentDemo.id, query, seed));
            showToast(`new seed ${seed}`);
          } else {
            resetParams();
          }
          break;
        case 's':
        case 'S':
          screenshot();
          break;
        case 'v':
        case 'V':
          if (runtime) toggleRecording();
          break;
        case ',':
          hud.toggle();
          break;
        case '?':
          help.toggle(currentDemo);
          break;
        case 'Escape':
          if (help.isOpen) help.close();
          else router.navigate('#/');
          break;
        default:
          break;
      }
    },
    { signal: appLifetime.signal },
  );

  installAudioDrop(app, audio, appLifetime.signal);

  // --- RAF loop: fixed-cap dt, pause support, adaptive quality, HUD sampling
  const fpsWindow: number[] = []; // frame dts covering the last ~2s
  let fpsWindowSum = 0;
  let fpsSmooth = 60;
  let frameMsSmooth = 16;
  let cpuMsSmooth = 8;
  let gpuMs: number | null = null;
  let last = performance.now();

  function loop(now: number): void {
    requestAnimationFrame(loop);
    const rawDt = Math.max(0, (now - last) / 1000);
    last = now;
    const dt = Math.min(rawDt, 1 / 30); // fixed cap: sim never steps > 33ms

    if (rawDt > 0) {
      const instFps = 1 / rawDt;
      fpsSmooth += (instFps - fpsSmooth) * 0.06;
      frameMsSmooth += (rawDt * 1000 - frameMsSmooth) * 0.06;
    }

    renderer.info.reset();
    const cpuStart = performance.now();

    audio.update(rawDt);

    if (runtime && !paused) {
      simElapsed += dt;
      frame++;
      runtime.update(dt, simElapsed, frame);
    }

    gpuTimer.beginFrame();
    runtime?.render(now / 1000);
    gpuTimer.endFrame();
    const gpuResult = gpuTimer.poll();
    if (gpuResult !== null) gpuMs = gpuResult;

    const cpuMs = performance.now() - cpuStart;
    cpuMsSmooth += (cpuMs - cpuMsSmooth) * 0.08;

    // adaptive fallback: 2s rolling-average FPS < 40 -> step down
    if (runtime && rawDt > 0) {
      fpsWindow.push(rawDt);
      fpsWindowSum += rawDt;
      while (fpsWindowSum > 2 && fpsWindow.length > 1) {
        fpsWindowSum -= fpsWindow.shift() as number;
      }
      if (fpsWindowSum >= 2) {
        const avgFps = fpsWindow.length / fpsWindowSum;
        const stepped = quality.tryAdaptiveStepDown(avgFps, now);
        if (stepped) {
          applyQuality(stepped);
          showToast(`quality lowered to ${stepped}`);
          fpsWindow.length = 0;
          fpsWindowSum = 0;
        }
      }
    }

    const stats: HudStats = {
      fps: fpsSmooth,
      frameMs: frameMsSmooth,
      cpuMs: cpuMsSmooth,
      gpuMs,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      heapBytes:
        (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
          ?.usedJSHeapSize ?? null,
    };
    hud.update(stats, runtime?.demo.hudLines?.() ?? []);
  }

  // --- debug handle for the leak/smoke tests
  window.__showcase = {
    rendererInfo: () => ({
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
    }),
    get demoId() {
      return currentDemo?.id ?? null;
    },
    demoIds: registry.map((d) => d.id),
    setQuality: (level: QualityLevel) => {
      quality.setManualLevel(level);
      applyQuality(level);
    },
    heapUsed: () =>
      (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
        ?.usedJSHeapSize ?? null,
    sampleCanvas: () => {
      const probe = document.createElement('canvas');
      probe.width = 64;
      probe.height = 36;
      const ctx = probe.getContext('2d');
      if (!ctx) return { mean: 0, max: 0 };
      ctx.drawImage(canvas, 0, 0, 64, 36);
      const data = ctx.getImageData(0, 0, 64, 36).data;
      let sum = 0;
      let max = 0;
      for (let i = 0; i < data.length; i += 4) {
        const lum = 0.2126 * (data[i] ?? 0) + 0.7152 * (data[i + 1] ?? 0) + 0.0722 * (data[i + 2] ?? 0);
        sum += lum;
        if (lum > max) max = lum;
      }
      return { mean: sum / (data.length / 4), max };
    },
    fps: () => fpsSmooth,
    audioBands: () => ({
      bass: audio.bass,
      lowMid: audio.lowMid,
      mid: audio.mid,
      treble: audio.treble,
      level: audio.level,
      beat: audio.beat,
    }),
  };

  // --- go
  applySize();
  const initial = router.current();
  if (initial.route.kind === 'gallery') gallery.show();
  else void mountDemo(initial.route.id, initial.query, initial.seed);
  requestAnimationFrame(loop);
}

void boot();
