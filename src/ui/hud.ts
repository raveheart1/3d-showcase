/**
 * Perf HUD (toggle with ','): FPS + 120-frame sparkline, frame ms, CPU vs
 * GPU split (GPU via EXT_disjoint_timer_query_webgl2, absent otherwise),
 * draw calls, triangles, texture memory, demo hudLines(), quality select.
 */
import { QUALITY_LEVELS, type QualityLevel, type QualityManager } from '../core/quality';

export interface HudStats {
  fps: number;
  frameMs: number;
  cpuMs: number;
  gpuMs: number | null;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  heapBytes: number | null;
}

const SPARK_LEN = 120;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function row(label: string): { rowEl: HTMLDivElement; val: HTMLSpanElement } {
  const rowEl = el('div', 'row');
  const val = el('span', 'val');
  rowEl.append(el('span', '', label), val);
  return { rowEl, val };
}

export class PerfHud {
  private root: HTMLDivElement;
  private spark: HTMLCanvasElement;
  private history: number[] = [];
  private visible = false;

  private fpsVal: HTMLSpanElement;
  private msVal: HTMLSpanElement;
  private cpuVal: HTMLSpanElement;
  private gpuVal: HTMLSpanElement;
  private callsVal: HTMLSpanElement;
  private trisVal: HTMLSpanElement;
  private memVal: HTMLSpanElement;
  private heapVal: HTMLSpanElement;
  private demoBox: HTMLDivElement;
  private qualitySelect: HTMLSelectElement;

  constructor(
    parent: HTMLElement,
    quality: QualityManager,
    onQuality: (level: QualityLevel) => void,
  ) {
    this.root = el('div', 'hud chrome');
    this.root.style.display = 'none';

    const title = el('div', 'row');
    title.append(el('span', 'accent', 'perf'));

    this.qualitySelect = el('select');
    for (const level of QUALITY_LEVELS) {
      const opt = el('option', '', level) as HTMLOptionElement;
      opt.value = level;
      this.qualitySelect.append(opt);
    }
    this.qualitySelect.value = quality.level;
    this.qualitySelect.title = quality.manual
      ? 'manual override'
      : 'auto — picking a level sticks forever';
    this.qualitySelect.addEventListener('change', () => {
      onQuality(this.qualitySelect.value as QualityLevel);
    });
    title.append(this.qualitySelect);
    this.root.append(title);

    this.spark = el('canvas') as HTMLCanvasElement;
    this.spark.width = SPARK_LEN * 2;
    this.spark.height = 36;
    this.spark.style.width = `${SPARK_LEN * 2}px`;
    this.spark.style.height = '36px';
    this.root.append(this.spark);

    const fpsRow = row('fps');
    this.fpsVal = fpsRow.val;
    const msRow = row('frame');
    this.msVal = msRow.val;
    const cpuRow = row('cpu');
    this.cpuVal = cpuRow.val;
    const gpuRow = row('gpu');
    this.gpuVal = gpuRow.val;
    const callsRow = row('draw calls');
    this.callsVal = callsRow.val;
    const trisRow = row('triangles');
    this.trisVal = trisRow.val;
    const memRow = row('gpu mem');
    this.memVal = memRow.val;
    const heapRow = row('js heap');
    this.heapVal = heapRow.val;
    this.root.append(
      fpsRow.rowEl,
      msRow.rowEl,
      cpuRow.rowEl,
      gpuRow.rowEl,
      callsRow.rowEl,
      trisRow.rowEl,
      memRow.rowEl,
      heapRow.rowEl,
    );

    this.demoBox = el('div');
    this.demoBox.style.marginTop = '6px';
    this.demoBox.style.color = 'var(--accent)';
    this.root.append(this.demoBox);

    parent.append(this.root);
  }

  setQualityLevel(level: QualityLevel): void {
    this.qualitySelect.value = level;
  }

  toggle(): boolean {
    this.visible = !this.visible;
    this.root.style.display = this.visible ? 'block' : 'none';
    return this.visible;
  }

  get isVisible(): boolean {
    return this.visible;
  }

  update(stats: HudStats, demoLines: string[]): void {
    if (!this.visible) return;

    this.history.push(stats.fps);
    if (this.history.length > SPARK_LEN) this.history.shift();

    const ctx = this.spark.getContext('2d');
    if (ctx) {
      const w = this.spark.width;
      const h = this.spark.height;
      ctx.clearRect(0, 0, w, h);
      const maxFps = 120;
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.beginPath();
      const y60 = h - (60 / maxFps) * h;
      ctx.moveTo(0, y60);
      ctx.lineTo(w, y60);
      ctx.stroke();
      ctx.strokeStyle = getComputedStyle(this.root).getPropertyValue('--accent') || '#8ecfff';
      ctx.beginPath();
      const barW = w / SPARK_LEN;
      this.history.forEach((fps, i) => {
        const y = h - Math.min(1, fps / maxFps) * h;
        const x = i * barW;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    this.fpsVal.textContent = stats.fps.toFixed(0);
    this.msVal.textContent = `${stats.frameMs.toFixed(2)} ms`;
    this.cpuVal.textContent = `${stats.cpuMs.toFixed(2)} ms`;
    this.gpuVal.textContent = stats.gpuMs === null ? 'n/a' : `${stats.gpuMs.toFixed(2)} ms`;
    this.callsVal.textContent = String(stats.drawCalls);
    this.trisVal.textContent = stats.triangles.toLocaleString();
    this.memVal.textContent = `${stats.geometries} geo · ${stats.textures} tex`;
    this.heapVal.textContent =
      stats.heapBytes === null ? 'n/a' : `${(stats.heapBytes / 1048576).toFixed(0)} MB`;
    this.demoBox.textContent = demoLines.join('\n');
  }

  dispose(): void {
    this.root.remove();
  }
}
