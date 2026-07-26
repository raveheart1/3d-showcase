/**
 * DEMO 5 HUD — flight instruments on a single 2D canvas under #app, drawn
 * in the shell's instrument aesthetic (mono, near-black glass, one accent).
 *   attitude indicator (real artificial horizon: rotates with roll, slides
 *   with pitch — works inverted), airspeed + altitude tapes, heading strip,
 *   vertical-speed strip, throttle bar, G meter, ring-course readout,
 *   flashing stall warning, crash overlay.
 * The audible half of the stall warning is StallBeeper — a tiny oscillator
 * pair created only after a real user gesture, torn down on dispose.
 */

export interface HudData {
  ias: number; // m/s
  alt: number; // m
  vsi: number; // m/s
  hdg: number; // rad, 0 = +z ("N"), positive toward +x ("E")
  roll: number; // rad
  pitch: number; // rad
  throttle: number; // 0..1
  g: number;
  stalled: boolean;
  crashed: boolean;
  ringNext: number;
  ringTotal: number;
  ringTime: number;
  ringBest: number | null;
  cameraMode: string;
}

const W = 620;
const H = 172;
const ACCENT = '#ffc76a';
const FG = '#d8d8dc';
const DIM = '#7a7a82';

export class FlightHud {
  private el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private c: CanvasRenderingContext2D;
  private dpr = 1;
  private visible = true;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'flight-hud chrome';
    this.el.style.cssText =
      'position:absolute;left:50%;bottom:12px;transform:translateX(-50%);' +
      'background:rgba(14,14,18,0.72);border:1px solid rgba(255,255,255,0.09);' +
      'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);z-index:9;';
    this.canvas = document.createElement('canvas');
    this.canvas.style.display = 'block';
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    this.el.append(this.canvas);
    parent.append(this.el);
    const ctx = this.canvas.getContext('2d');
    if (ctx === null) throw new Error('2d context unavailable');
    this.c = ctx;
    this.setDpr(this.dpr);
  }

  setDpr(dpr: number): void {
    this.dpr = Math.max(1, Math.min(2, dpr));
    this.canvas.width = Math.round(W * this.dpr);
    this.canvas.height = Math.round(H * this.dpr);
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.el.style.display = v ? '' : 'none';
  }

  dispose(): void {
    this.el.remove();
  }

  update(d: HudData): void {
    if (!this.visible) return;
    const c = this.c;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    c.font = '10px ui-monospace, Menlo, monospace';
    c.textBaseline = 'middle';

    const ax = 150; // attitude center
    const ay = 96;
    const ar = 62;

    this.drawAirspeed(c, ax - ar - 46, ay, d.ias);
    this.drawAttitude(c, ax, ay, ar, d.roll, d.pitch);
    this.drawAltitude(c, ax + ar + 14, ay, d.alt);
    this.drawVsi(c, ax + ar + 60, ay, d.vsi);
    this.drawHeading(c, ax, 14, d.hdg);
    this.drawThrottle(c, ax - ar - 46, H - 22, d.throttle);
    this.drawG(c, ax + ar + 60, 30, d.g);

    // --- right column: rings + meta
    c.textAlign = 'left';
    c.fillStyle = DIM;
    c.fillText('RING', 320, 24);
    c.fillStyle = FG;
    c.font = '12px ui-monospace, Menlo, monospace';
    c.fillText(
      d.ringNext > d.ringTotal ? `${d.ringTotal}/${d.ringTotal} done` : `${Math.min(d.ringNext, d.ringTotal)}/${d.ringTotal}`,
      356, 24,
    );
    c.font = '10px ui-monospace, Menlo, monospace';
    c.fillStyle = DIM;
    c.fillText('TIME', 320, 42);
    c.fillStyle = FG;
    c.fillText(fmtTime(d.ringTime), 356, 42);
    c.fillStyle = DIM;
    c.fillText('BEST', 320, 58);
    c.fillStyle = ACCENT;
    c.fillText(d.ringBest === null ? '—' : fmtTime(d.ringBest), 356, 58);
    c.fillStyle = DIM;
    c.fillText(`cam ${d.cameraMode}  ·  c cycle`, 320, H - 22);
    c.fillText('arrows fly · a/d rudder · w/x thr', 320, H - 36);

    // --- stall warning (flashing)
    if (d.stalled && !d.crashed && Math.floor(performance.now() / 280) % 2 === 0) {
      c.fillStyle = 'rgba(190,30,26,0.92)';
      c.fillRect(ax - 44, 30, 88, 22);
      c.fillStyle = '#ffffff';
      c.font = 'bold 13px ui-monospace, Menlo, monospace';
      c.textAlign = 'center';
      c.fillText('STALL', ax, 41);
    }

    // --- crash overlay
    if (d.crashed) {
      c.fillStyle = 'rgba(10,10,12,0.55)';
      c.fillRect(0, 0, W, H);
      c.fillStyle = '#e0483e';
      c.font = 'bold 20px ui-monospace, Menlo, monospace';
      c.textAlign = 'center';
      c.fillText('CRASHED', W / 2, H / 2 - 12);
      c.fillStyle = FG;
      c.font = '11px ui-monospace, Menlo, monospace';
      c.fillText('space to respawn', W / 2, H / 2 + 12);
    }
  }

  private drawAttitude(
    c: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    roll: number,
    pitch: number,
  ): void {
    c.save();
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.clip();
    c.translate(x, y);
    c.rotate(-roll);
    const px = (pitch / (Math.PI / 2)) * r * 1.2; // pitch to pixels
    c.translate(0, clamp(px, -r * 1.5, r * 1.5));
    // sky / ground
    c.fillStyle = '#4d7cb3';
    c.fillRect(-r * 2, -r * 4, r * 4, r * 4);
    c.fillStyle = '#6b5136';
    c.fillRect(-r * 2, 0, r * 4, r * 4);
    // horizon
    c.strokeStyle = '#e8e8e8';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(-r * 2, 0);
    c.lineTo(r * 2, 0);
    c.stroke();
    // pitch ladder (every 10°)
    c.strokeStyle = 'rgba(255,255,255,0.75)';
    c.lineWidth = 1;
    const deg10 = ((10 * Math.PI) / 180 / (Math.PI / 2)) * r * 1.2;
    for (const n of [-3, -2, -1, 1, 2, 3]) {
      const w = n % 2 === 0 ? 9 : 16;
      c.beginPath();
      c.moveTo(-w, -n * deg10);
      c.lineTo(w, -n * deg10);
      c.stroke();
    }
    c.restore();

    // roll arc ticks + pointer
    c.save();
    c.translate(x, y);
    c.strokeStyle = 'rgba(255,255,255,0.5)';
    c.lineWidth = 1;
    for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
      const rad = ((a - 90) * Math.PI) / 180;
      const inner = a === 0 || Math.abs(a) === 45 || Math.abs(a) === 60 ? r - 8 : r - 5;
      c.beginPath();
      c.moveTo(Math.cos(rad) * inner, Math.sin(rad) * inner);
      c.lineTo(Math.cos(rad) * (r + 1), Math.sin(rad) * (r + 1));
      c.stroke();
    }
    // moving roll pointer (attached to the horizon)
    c.rotate(-roll);
    c.fillStyle = ACCENT;
    c.beginPath();
    c.moveTo(0, -r + 2);
    c.lineTo(-5, -r + 11);
    c.lineTo(5, -r + 11);
    c.closePath();
    c.fill();
    c.restore();

    // fixed aircraft reference
    c.strokeStyle = ACCENT;
    c.lineWidth = 2.5;
    c.beginPath();
    c.moveTo(x - 30, y);
    c.lineTo(x - 10, y);
    c.lineTo(x, y + 8);
    c.lineTo(x + 10, y);
    c.lineTo(x + 30, y);
    c.stroke();
    // bezel
    c.strokeStyle = 'rgba(255,255,255,0.22)';
    c.lineWidth = 1;
    c.beginPath();
    c.arc(x, y, r + 1.5, 0, Math.PI * 2);
    c.stroke();
  }

  private drawAirspeed(c: CanvasRenderingContext2D, x: number, y: number, ias: number): void {
    this.tape(c, x, y, 34, ias, 5, 10, (v) => `${Math.round(v)}`, 'IAS');
  }

  private drawAltitude(c: CanvasRenderingContext2D, x: number, y: number, alt: number): void {
    this.tape(c, x, y, 34, alt, 20, 100, (v) => `${Math.round(v)}`, 'ALT');
  }

  /** shared vertical-tape renderer: center value, ticks every `minor` */
  private tape(
    c: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    value: number,
    minor: number,
    major: number,
    label: (v: number) => string,
    name: string,
  ): void {
    const h = 104;
    const pxPerUnit = 3.2 / minor;
    c.save();
    c.beginPath();
    c.rect(x - w / 2, y - h / 2, w, h);
    c.clip();
    c.fillStyle = 'rgba(255,255,255,0.04)';
    c.fillRect(x - w / 2, y - h / 2, w, h);
    c.textAlign = 'center';
    const first = Math.ceil((value - h / 2 / pxPerUnit) / minor) * minor;
    for (let v = first; v * pxPerUnit < value * pxPerUnit + h / 2 + minor; v += minor) {
      const ty = y - (v - value) * pxPerUnit;
      const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6;
      c.strokeStyle = 'rgba(255,255,255,0.35)';
      c.beginPath();
      c.moveTo(x - w / 2, ty);
      c.lineTo(x - w / 2 + (isMajor ? 9 : 5), ty);
      c.stroke();
      if (isMajor && v >= 0) {
        c.fillStyle = DIM;
        c.fillText(label(v), x + 4, ty);
      }
    }
    c.restore();
    // current-value box
    c.strokeStyle = 'rgba(255,255,255,0.25)';
    c.strokeRect(x - w / 2, y - 8, w, 16);
    c.fillStyle = ACCENT;
    c.textAlign = 'center';
    c.fillText(label(Math.max(0, value)), x, y);
    c.fillStyle = DIM;
    c.fillText(name, x, y - h / 2 - 8);
  }

  private drawVsi(c: CanvasRenderingContext2D, x: number, y: number, vsi: number): void {
    const h = 104;
    c.strokeStyle = 'rgba(255,255,255,0.2)';
    c.beginPath();
    c.moveTo(x, y - h / 2);
    c.lineTo(x, y + h / 2);
    c.stroke();
    c.fillStyle = DIM;
    c.textAlign = 'center';
    c.fillText('VSI', x, y - h / 2 - 8);
    for (const v of [-10, -5, 0, 5, 10]) {
      const ty = y - (v / 10) * (h / 2 - 6);
      c.strokeStyle = 'rgba(255,255,255,0.35)';
      c.beginPath();
      c.moveTo(x - 3, ty);
      c.lineTo(x + 3, ty);
      c.stroke();
    }
    const v = clamp(vsi, -10, 10);
    const ty = y - (v / 10) * (h / 2 - 6);
    c.fillStyle = ACCENT;
    c.beginPath();
    c.moveTo(x - 6, ty);
    c.lineTo(x, ty - 4);
    c.lineTo(x, ty + 4);
    c.closePath();
    c.fill();
    c.fillStyle = FG;
    c.fillText(`${vsi >= 0 ? '+' : ''}${vsi.toFixed(0)}`, x, y + h / 2 + 8);
  }

  private drawHeading(c: CanvasRenderingContext2D, x: number, y: number, hdg: number): void {
    const w = 200;
    const deg = (((hdg * 180) / Math.PI) % 360 + 360) % 360;
    const pxPerDeg = 2.4;
    c.save();
    c.beginPath();
    c.rect(x - w / 2, y - 8, w, 16);
    c.clip();
    c.textAlign = 'center';
    for (let a = -45; a <= 45; a += 5) {
      const v = deg + a;
      const ty = x + a * pxPerDeg;
      const norm = ((v % 360) + 360) % 360;
      const isMajor = Math.abs(norm / 30 - Math.round(norm / 30)) < 0.02;
      c.strokeStyle = 'rgba(255,255,255,0.4)';
      c.beginPath();
      c.moveTo(ty, y + 3);
      c.lineTo(ty, y + (isMajor ? 8 : 5));
      c.stroke();
      if (isMajor) {
        c.fillStyle = DIM;
        const pt = Math.round(norm / 10) % 36;
        const name = norm === 0 ? 'N' : norm === 90 ? 'E' : norm === 180 ? 'S' : norm === 270 ? 'W' : `${pt}`;
        c.fillText(name, ty, y - 2);
      }
    }
    c.restore();
    // center caret + readout
    c.fillStyle = ACCENT;
    c.beginPath();
    c.moveTo(x, y + 9);
    c.lineTo(x - 4, y + 14);
    c.lineTo(x + 4, y + 14);
    c.closePath();
    c.fill();
  }

  private drawThrottle(c: CanvasRenderingContext2D, x: number, y: number, thr: number): void {
    const w = 130;
    c.fillStyle = DIM;
    c.textAlign = 'left';
    c.fillText('THR', x - 2, y);
    c.strokeStyle = 'rgba(255,255,255,0.25)';
    c.strokeRect(x + 26, y - 5, w, 10);
    c.fillStyle = ACCENT;
    c.fillRect(x + 26, y - 5, w * clamp(thr, 0, 1), 10);
    c.fillStyle = FG;
    c.fillText(`${Math.round(thr * 100)}%`, x + 30 + w, y);
  }

  private drawG(c: CanvasRenderingContext2D, x: number, y: number, g: number): void {
    const hot = Math.abs(g) > 3;
    c.fillStyle = hot ? '#e0483e' : DIM;
    c.textAlign = 'center';
    c.font = 'bold 12px ui-monospace, Menlo, monospace';
    c.fillText(`${g >= 0 ? '+' : ''}${g.toFixed(1)} g`, x + 6, y);
    c.font = '10px ui-monospace, Menlo, monospace';
    // bar from -2..6
    const w = 56;
    c.strokeStyle = 'rgba(255,255,255,0.25)';
    c.strokeRect(x - w / 2, y + 9, w, 6);
    const k = clamp((g + 2) / 8, 0, 1);
    c.fillStyle = hot ? '#e0483e' : ACCENT;
    c.fillRect(x - w / 2, y + 9, w * k, 6);
  }
}

function clamp(v: number, a: number, b: number): number {
  return Math.min(b, Math.max(a, v));
}

function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

/**
 * Audible stall warning: 950 Hz square wave gated by a 5 Hz LFO. The
 * AudioContext is only created after a real keydown (autoplay policy); all
 * nodes stop on dispose via the demo's AbortSignal. Never throws, never
 * logs.
 */
export class StallBeeper {
  private ac: AudioContext | null = null;
  private nodes: AudioNode[] = [];
  private sounding = false;
  private gestured = false;

  constructor(signal: AbortSignal) {
    window.addEventListener('keydown', () => { this.gestured = true; }, { signal });
    signal.addEventListener('abort', () => this.teardown(), { once: true });
  }

  setActive(on: boolean): void {
    if (on === this.sounding) return;
    this.sounding = on;
    if (on) this.start();
    else this.stopNodes();
  }

  private start(): void {
    if (!this.gestured) return;
    try {
      if (this.ac === null) this.ac = new AudioContext();
      void this.ac.resume().catch(() => undefined);
      const osc = this.ac.createOscillator();
      osc.type = 'square';
      osc.frequency.value = 950;
      const gain = this.ac.createGain();
      gain.gain.value = 0.5;
      const master = this.ac.createGain();
      master.gain.value = 0.035;
      const lfo = this.ac.createOscillator();
      lfo.type = 'square';
      lfo.frequency.value = 5;
      const lfoDepth = this.ac.createGain();
      lfoDepth.gain.value = 0.5;
      lfo.connect(lfoDepth);
      lfoDepth.connect(gain.gain);
      osc.connect(gain);
      gain.connect(master);
      master.connect(this.ac.destination);
      osc.start();
      lfo.start();
      this.nodes = [osc, lfo, lfoDepth, gain, master];
    } catch {
      /* audio unavailable — visual warning still works */
    }
  }

  private stopNodes(): void {
    for (const n of this.nodes) {
      try {
        if (n instanceof OscillatorNode) n.stop();
        n.disconnect();
      } catch {
        /* already stopped */
      }
    }
    this.nodes = [];
  }

  private teardown(): void {
    this.stopNodes();
    if (this.ac !== null) {
      void this.ac.close().catch(() => undefined);
      this.ac = null;
    }
  }
}
