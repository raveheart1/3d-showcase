/**
 * Gallery posters: generated once by running the demo headless at 320x180 —
 * 60 frames for the still, then ~2s MediaRecorder capture for the hover
 * loop — cached in IndexedDB keyed by demo id + version, and never
 * regenerated on subsequent visits.
 *
 * Under automation (navigator.webdriver, i.e. the leak/smoke tests)
 * generation is skipped entirely: cards fall back to a static placeholder.
 */
import { WebGLRenderer } from 'three';
import type { Demo } from '../core/contract';
import { AudioService } from '../core/audio';
import { configureRenderer } from '../core/renderer';
import { DemoRuntime } from '../core/runtime';
import { idbGetBlob, idbPutBlob } from './idb';

const POSTER_VERSION = 1;
const POSTER_W = 320;
const POSTER_H = 180;
const STILL_FRAMES = 60;
const CLIP_SECONDS = 2;

export interface Poster {
  stillUrl: string;
  clipUrl: string | null;
}

export async function loadOrCreatePoster(demo: Demo, seed = 0x5eed): Promise<Poster | null> {
  if (navigator.webdriver) return null;

  const key = `${demo.id}:v${POSTER_VERSION}`;
  const cachedStill = await idbGetBlob(`${key}:still`).catch(() => null);
  if (cachedStill) {
    const cachedClip = await idbGetBlob(`${key}:clip`).catch(() => null);
    return {
      stillUrl: URL.createObjectURL(cachedStill),
      clipUrl: cachedClip ? URL.createObjectURL(cachedClip) : null,
    };
  }

  const generated = await generatePoster(demo, seed).catch(() => null);
  if (!generated) return null;
  void idbPutBlob(`${key}:still`, generated.still).catch(() => undefined);
  if (generated.clip) void idbPutBlob(`${key}:clip`, generated.clip).catch(() => undefined);
  return {
    stillUrl: URL.createObjectURL(generated.still),
    clipUrl: generated.clip ? URL.createObjectURL(generated.clip) : null,
  };
}

async function generatePoster(
  demo: Demo,
  seed: number,
): Promise<{ still: Blob; clip: Blob | null } | null> {
  const canvas = document.createElement('canvas');
  canvas.width = POSTER_W;
  canvas.height = POSTER_H;
  const renderer = new WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  configureRenderer(renderer);
  renderer.setSize(POSTER_W, POSTER_H, false);
  renderer.info.autoReset = true; // standalone renderer, default behavior

  try {
    const runtime = await DemoRuntime.mount({
      demo,
      renderer,
      quality: 'medium',
      seed,
      audio: new AudioService(), // silent analyser
      width: POSTER_W,
      height: POSTER_H,
      dpr: 1,
    });

    try {
      for (let f = 0; f < STILL_FRAMES; f++) {
        runtime.update(1 / 60, f / 60, f);
        runtime.render(f / 60);
      }
      const still = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png'),
      );
      if (!still) return null;

      const clip = await recordClip(canvas, runtime).catch(() => null);
      return { still, clip };
    } finally {
      runtime.dispose();
    }
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }
}

/** ~2s WebM via MediaRecorder on the canvas stream, paced on RAF. */
function recordClip(canvas: HTMLCanvasElement, runtime: DemoRuntime): Promise<Blob | null> {
  if (typeof MediaRecorder === 'undefined' || !('captureStream' in canvas)) {
    return Promise.resolve(null);
  }
  const stream = canvas.captureStream(30);
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';
  return new Promise((resolve) => {
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_500_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      resolve(chunks.length > 0 ? new Blob(chunks, { type: mime }) : null);
    };
    recorder.start();

    let frame = STILL_FRAMES;
    const total = STILL_FRAMES + CLIP_SECONDS * 60;
    const tick = () => {
      runtime.update(1 / 60, frame / 60, frame);
      runtime.render(frame / 60);
      frame++;
      if (frame < total) requestAnimationFrame(tick);
      else recorder.stop();
    };
    requestAnimationFrame(tick);
  });
}
