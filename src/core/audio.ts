/**
 * Shared audio analysis service (Web Audio AnalyserNode, fftSize 2048,
 * smoothingTimeConstant 0.8). Sources: microphone (graceful on deny) or a
 * local file dropped onto the canvas — audio is never fetched.
 *
 * Bands: bass 20-250Hz, lowMid 250-500, mid 500-2k, treble 2k-16k,
 * normalized 0-1 with attack/release smoothing. level = RMS. beat = spectral
 * flux pulse with adaptive threshold (running mean + 1.5 stddev over a
 * 43-frame window) and a 200ms refractory.
 */

export interface AudioAnalyser {
  readonly bass: number;
  readonly lowMid: number;
  readonly mid: number;
  readonly treble: number;
  readonly level: number;
  /** true only on the frame a beat fires */
  readonly beat: boolean;
  /** rise/fall time constants in seconds */
  attack: number;
  release: number;
  readonly active: boolean;
  readonly sourceName: string | null;
  /** false means permission denied or unavailable */
  startMicrophone(): Promise<boolean>;
  playFile(file: File): Promise<boolean>;
  stop(): void;
  update(dt: number): void;
}

interface BandDef {
  lo: number;
  hi: number;
}

const BANDS = {
  bass: { lo: 20, hi: 250 },
  lowMid: { lo: 250, hi: 500 },
  mid: { lo: 500, hi: 2000 },
  treble: { lo: 2000, hi: 16000 },
} as const satisfies Record<string, BandDef>;

const FLUX_WINDOW = 43;
const FLUX_STDDEV_K = 1.5;
const BEAT_REFRACTORY_MS = 200;

export class AudioService implements AudioAnalyser {
  attack = 0.02;
  release = 0.12;

  bass = 0;
  lowMid = 0;
  mid = 0;
  treble = 0;
  level = 0;
  beat = false;
  sourceName: string | null = null;

  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private prevSpectrum: Float32Array | null = null;
  private fluxHistory: number[] = [];
  private lastBeatAt = Number.NEGATIVE_INFINITY;
  private mediaStream: MediaStream | null = null;
  private mediaSource: AudioNode | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private objectUrl: string | null = null;

  get active(): boolean {
    return this.analyser !== null && this.sourceName !== null;
  }

  private ensureContext(): AudioContext {
    if (this.ctx === null) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.8;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeData = new Uint8Array(this.analyser.fftSize);
    }
    return this.ctx;
  }

  private detachSource(): void {
    if (this.mediaSource !== null) {
      try {
        this.mediaSource.disconnect();
      } catch {
        /* already disconnected */
      }
      this.mediaSource = null;
    }
    if (this.mediaStream !== null) {
      for (const track of this.mediaStream.getTracks()) track.stop();
      this.mediaStream = null;
    }
    if (this.audioEl !== null) {
      this.audioEl.pause();
      this.audioEl.src = '';
      this.audioEl = null;
    }
    if (this.objectUrl !== null) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.sourceName = null;
  }

  async startMicrophone(): Promise<boolean> {
    try {
      const ctx = this.ensureContext();
      await ctx.resume();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false },
      });
      this.detachSource();
      this.mediaStream = stream;
      this.mediaSource = ctx.createMediaStreamSource(stream);
      this.mediaSource.connect(this.analyser as AnalyserNode);
      this.sourceName = 'microphone';
      return true;
    } catch {
      this.detachSource();
      return false;
    }
  }

  async playFile(file: File): Promise<boolean> {
    try {
      const ctx = this.ensureContext();
      await ctx.resume();
      this.detachSource();
      const url = URL.createObjectURL(file);
      const el = new Audio();
      el.src = url;
      el.loop = true;
      el.crossOrigin = 'anonymous';
      const src = ctx.createMediaElementSource(el);
      src.connect(this.analyser as AnalyserNode);
      this.analyser?.connect(ctx.destination); // audible playback
      await el.play();
      this.objectUrl = url;
      this.audioEl = el;
      this.mediaSource = src;
      this.sourceName = file.name;
      return true;
    } catch {
      this.detachSource();
      return false;
    }
  }

  stop(): void {
    this.detachSource();
    this.analyser?.disconnect();
  }

  private bandEnergy(def: BandDef, binHz: number): number {
    const data = this.freqData;
    if (data === null) return 0;
    const lo = Math.max(1, Math.floor(def.lo / binHz));
    const hi = Math.min(data.length - 1, Math.ceil(def.hi / binHz));
    if (hi <= lo) return 0;
    let sum = 0;
    for (let i = lo; i < hi; i++) sum += data[i] ?? 0;
    return sum / ((hi - lo) * 255);
  }

  private smooth(current: number, target: number, dt: number): number {
    const tau = target > current ? this.attack : this.release;
    const k = 1 - Math.exp(-dt / Math.max(tau, 1e-4));
    return current + (target - current) * k;
  }

  update(dt: number): void {
    this.beat = false;
    const analyser = this.analyser;
    if (analyser === null || this.sourceName === null || this.freqData === null) {
      // decay toward silence
      this.bass = this.smooth(this.bass, 0, dt);
      this.lowMid = this.smooth(this.lowMid, 0, dt);
      this.mid = this.smooth(this.mid, 0, dt);
      this.treble = this.smooth(this.treble, 0, dt);
      this.level = this.smooth(this.level, 0, dt);
      return;
    }

    const sampleRate = analyser.context.sampleRate;
    const binHz = sampleRate / analyser.fftSize;

    analyser.getByteFrequencyData(this.freqData);
    if (this.timeData !== null) analyser.getByteTimeDomainData(this.timeData);

    this.bass = this.smooth(this.bass, this.bandEnergy(BANDS.bass, binHz), dt);
    this.lowMid = this.smooth(this.lowMid, this.bandEnergy(BANDS.lowMid, binHz), dt);
    this.mid = this.smooth(this.mid, this.bandEnergy(BANDS.mid, binHz), dt);
    this.treble = this.smooth(this.treble, this.bandEnergy(BANDS.treble, binHz), dt);

    // RMS level from the time domain
    if (this.timeData !== null) {
      let sum = 0;
      for (let i = 0; i < this.timeData.length; i++) {
        const v = ((this.timeData[i] ?? 128) - 128) / 128;
        sum += v * v;
      }
      this.level = this.smooth(this.level, Math.sqrt(sum / this.timeData.length), dt);
    }

    // spectral flux beat detection
    const n = this.freqData.length;
    if (this.prevSpectrum === null || this.prevSpectrum.length !== n) {
      this.prevSpectrum = new Float32Array(n);
    }
    let flux = 0;
    for (let i = 0; i < n; i++) {
      const v = (this.freqData[i] ?? 0) / 255;
      const d = v - this.prevSpectrum[i]!;
      if (d > 0) flux += d;
      this.prevSpectrum[i] = v;
    }
    flux /= n;

    this.fluxHistory.push(flux);
    if (this.fluxHistory.length > FLUX_WINDOW) this.fluxHistory.shift();
    if (this.fluxHistory.length === FLUX_WINDOW) {
      const mean = this.fluxHistory.reduce((a, b) => a + b, 0) / FLUX_WINDOW;
      let varSum = 0;
      for (const f of this.fluxHistory) varSum += (f - mean) * (f - mean);
      const std = Math.sqrt(varSum / FLUX_WINDOW);
      const now = performance.now();
      if (
        flux > mean + FLUX_STDDEV_K * std &&
        flux > 0.001 &&
        now - this.lastBeatAt > BEAT_REFRACTORY_MS
      ) {
        this.beat = true;
        this.lastBeatAt = now;
      }
    }
  }
}
