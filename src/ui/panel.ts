/**
 * Control panel — auto-generated from a demo's ParamSchema.
 * Widgets: slider (numeric entry + drag-to-scrub label, shift = fine),
 * toggle, select, color (custom HSV picker, never <input type=color>),
 * button, vec3, preset dropdown. No UI libraries.
 */
import type { Demo, ParamDef, ParamValue, ParamValues, Vec3 } from '../core/contract';

export interface PanelCallbacks {
  onParam(key: string, value: ParamValue): void;
  onPreset(name: string): void;
}

/* ------------------------------ color math ------------------------------- */

export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r: number, g: number, b: number;
  switch (((i % 6) + 6) % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    default: r = v; g = p; b = q; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  return [h, max === 0 ? 0 : d / max, max];
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1] as string, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/* ------------------------------- helpers --------------------------------- */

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

function decimalsFor(step: number): number {
  if (step >= 1) return 0;
  const s = step.toExponential().split('e')[1];
  return Math.min(6, Math.abs(Number(s ?? -2)));
}

/* -------------------------------- panel ---------------------------------- */

export class ControlPanel {
  private root: HTMLDivElement;
  private body: HTMLDivElement;
  private getValues: () => Readonly<ParamValues>;
  private cb: PanelCallbacks;
  private refreshers: (() => void)[] = [];
  private hsvPop: HTMLDivElement | null = null;
  private lifetime = new AbortController();

  constructor(
    parent: HTMLElement,
    demo: Demo,
    getValues: () => Readonly<ParamValues>,
    cb: PanelCallbacks,
  ) {
    this.getValues = getValues;
    this.cb = cb;

    this.root = el('div', 'panel chrome');
    const head = el('div', 'panel-head');
    head.append(el('span', 'name', demo.title), el('span', 'chev', '–'));
    head.addEventListener('click', () => {
      this.closeHsv();
      this.root.classList.toggle('collapsed');
      head.querySelector('.chev')!.textContent = this.root.classList.contains('collapsed')
        ? '+'
        : '–';
    });
    this.body = el('div', 'panel-body');

    if (demo.params.presets && demo.params.presets.length > 0) {
      this.body.append(this.buildPresetRow(demo));
    }
    for (const def of demo.params.params) {
      const row = this.buildWidget(def);
      if (row) this.body.append(row);
    }

    this.root.append(head, this.body);
    parent.append(this.root);

    // close the color popover on outside click
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (this.hsvPop && !this.hsvPop.contains(e.target as Node)) this.closeHsv();
      },
      { signal: this.lifetime.signal },
    );
  }

  refresh(): void {
    for (const fn of this.refreshers) fn();
  }

  dispose(): void {
    this.lifetime.abort();
    this.root.remove();
  }

  /* ------------------------------ widgets -------------------------------- */

  private buildPresetRow(demo: Demo): HTMLElement {
    const row = el('div', 'preset-row');
    const select = el('select');
    const placeholder = el('option', '', 'preset…') as HTMLOptionElement;
    placeholder.value = '';
    select.append(placeholder);
    for (const p of demo.params.presets ?? []) {
      const opt = el('option', '', p.name) as HTMLOptionElement;
      opt.value = p.name;
      select.append(opt);
    }
    select.addEventListener('change', () => {
      if (select.value) this.cb.onPreset(select.value);
      select.value = '';
    });
    row.append(select);
    return row;
  }

  private buildWidget(def: ParamDef): HTMLElement | null {
    switch (def.kind) {
      case 'slider':
        return this.buildSlider(def);
      case 'toggle':
        return this.buildToggle(def);
      case 'select':
        return this.buildSelect(def);
      case 'text':
        return this.buildText(def);
      case 'color':
        return this.buildColor(def);
      case 'button':
        return this.buildButton(def);
      case 'vec3':
        return this.buildVec3(def);
      default:
        return null;
    }
  }

  private buildSlider(def: Extract<ParamDef, { kind: 'slider' }>): HTMLElement {
    const row = el('div', 'widget');
    const label = el('label', '', def.label);
    label.title = `${def.label} — drag to scrub (shift = fine)`;
    const range = el('input') as HTMLInputElement;
    range.type = 'range';
    range.min = String(def.min);
    range.max = String(def.max);
    range.step = String(def.step);
    const num = el('input', 'num') as HTMLInputElement;
    num.type = 'number';
    num.min = String(def.min);
    num.max = String(def.max);
    num.step = String(def.step);

    const decimals = decimalsFor(def.step);
    const clamp = (v: number) => Math.min(def.max, Math.max(def.min, v));
    const snap = (v: number) => Math.round(v / def.step) * def.step;

    const commit = (v: number) => {
      this.cb.onParam(def.key, clamp(snap(v)));
    };

    const read = () => Number(this.getValues()[def.key] ?? def.default);
    const sync = () => {
      const v = read();
      range.value = String(v);
      num.value = v.toFixed(decimals);
    };
    this.refreshers.push(sync);

    range.addEventListener('input', () => commit(Number(range.value)));
    num.addEventListener('change', () => commit(Number(num.value)));

    // drag-to-scrub on the label
    label.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      label.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startV = read();
      const perPx = (def.max - def.min) / 200;
      const move = (ev: PointerEvent) => {
        const fine = ev.shiftKey ? 0.1 : 1;
        commit(startV + (ev.clientX - startX) * perPx * fine);
      };
      const up = () => {
        label.removeEventListener('pointermove', move);
        label.removeEventListener('pointerup', up);
      };
      label.addEventListener('pointermove', move);
      label.addEventListener('pointerup', up);
    });

    row.append(label, range, num);
    sync();
    return row;
  }

  private buildToggle(def: Extract<ParamDef, { kind: 'toggle' }>): HTMLElement {
    const row = el('div', 'widget');
    const label = el('label', '', def.label);
    const btn = el('button', 'toggle') as HTMLButtonElement;
    btn.type = 'button';
    const sync = () => {
      btn.classList.toggle('on', Boolean(this.getValues()[def.key] ?? def.default));
    };
    this.refreshers.push(sync);
    btn.addEventListener('click', () => {
      this.cb.onParam(def.key, !Boolean(this.getValues()[def.key] ?? def.default));
    });
    row.append(label, btn);
    sync();
    return row;
  }

  private buildSelect(def: Extract<ParamDef, { kind: 'select' }>): HTMLElement {
    const row = el('div', 'widget');
    const label = el('label', '', def.label);
    const select = el('select');
    for (const o of def.options) {
      const opt = el('option', '', o.label) as HTMLOptionElement;
      opt.value = o.value;
      select.append(opt);
    }
    const sync = () => {
      select.value = String(this.getValues()[def.key] ?? def.default);
    };
    this.refreshers.push(sync);
    select.addEventListener('change', () => this.cb.onParam(def.key, select.value));
    row.append(label, select);
    sync();
    return row;
  }

  private buildText(def: Extract<ParamDef, { kind: 'text' }>): HTMLElement {
    const row = el('div', 'widget');
    const label = el('label', '', def.label);
    label.style.cursor = 'default';
    const input = el('input', 'textin') as HTMLInputElement;
    input.type = 'text';
    input.maxLength = def.maxLength ?? 64;
    input.spellcheck = false;
    input.autocomplete = 'off';
    const sync = () => {
      input.value = String(this.getValues()[def.key] ?? def.default);
    };
    this.refreshers.push(sync);
    // commit on Enter/blur ('change'), not per keystroke — regens are expensive
    input.addEventListener('change', () => this.cb.onParam(def.key, input.value));
    row.append(label, input);
    sync();
    return row;
  }

  private buildColor(def: Extract<ParamDef, { kind: 'color' }>): HTMLElement {
    const row = el('div', 'widget');
    const label = el('label', '', def.label);
    const swatch = el('button', 'swatch') as HTMLButtonElement;
    swatch.type = 'button';
    const chip = el('span', 'chip');
    const hexLabel = el('span', '', '#000000');
    swatch.append(chip, hexLabel);

    const read = () => String(this.getValues()[def.key] ?? def.default);
    const sync = () => {
      const hex = read();
      chip.style.background = hex;
      hexLabel.textContent = hex;
    };
    this.refreshers.push(sync);
    swatch.addEventListener('click', () => {
      if (this.hsvPop) this.closeHsv();
      else this.openHsv(def, read(), swatch);
    });
    row.append(label, swatch);
    sync();
    return row;
  }

  private buildButton(def: Extract<ParamDef, { kind: 'button' }>): HTMLElement {
    const row = el('div', 'widget');
    const label = el('label');
    const btn = el('button', 'actbtn', def.label) as HTMLButtonElement;
    btn.type = 'button';
    btn.addEventListener('click', () => this.cb.onParam(def.key, true));
    row.append(label, btn);
    return row;
  }

  private buildVec3(def: Extract<ParamDef, { kind: 'vec3' }>): HTMLElement {
    const row = el('div', 'widget');
    const label = el('label', '', def.label);
    const wrap = el('div', 'vec3');
    const step = def.step ?? 0.1;
    const decimals = decimalsFor(step);
    const inputs: HTMLInputElement[] = [];
    const read = () => (this.getValues()[def.key] ?? def.default) as Vec3;

    for (let axis = 0; axis < 3; axis++) {
      const input = el('input', 'num') as HTMLInputElement;
      input.type = 'number';
      input.step = String(step);
      if (def.min !== undefined) input.min = String(def.min);
      if (def.max !== undefined) input.max = String(def.max);
      input.title = ['x', 'y', 'z'][axis] as string;
      input.addEventListener('change', () => {
        const v = [...read()] as Vec3;
        let n = Number(input.value);
        if (!Number.isFinite(n)) n = 0;
        if (def.min !== undefined) n = Math.max(def.min, n);
        if (def.max !== undefined) n = Math.min(def.max, n);
        v[axis] = n;
        this.cb.onParam(def.key, v);
      });
      inputs.push(input);
      wrap.append(input);
    }
    const sync = () => {
      const v = read();
      inputs.forEach((input, i) => {
        input.value = (v[i] ?? 0).toFixed(decimals);
      });
    };
    this.refreshers.push(sync);
    row.append(label, wrap);
    sync();
    return row;
  }

  /* ----------------------------- HSV picker ------------------------------- */

  private closeHsv(): void {
    this.hsvPop?.remove();
    this.hsvPop = null;
  }

  private openHsv(
    def: Extract<ParamDef, { kind: 'color' }>,
    initialHex: string,
    anchor: HTMLElement,
  ): void {
    const pop = el('div', 'hsv-pop');
    const svCanvas = el('canvas') as HTMLCanvasElement;
    svCanvas.width = 176;
    svCanvas.height = 120;
    const hueCanvas = el('canvas') as HTMLCanvasElement;
    hueCanvas.width = 176;
    hueCanvas.height = 14;
    const hexRow = el('div', 'hexrow');
    const chip = el('span', 'chip');
    const hexInput = el('input', 'num') as HTMLInputElement;
    hexInput.maxLength = 7;
    hexRow.append(chip, hexInput);
    pop.append(svCanvas, hueCanvas, hexRow);

    // position next to the anchor
    const rect = anchor.getBoundingClientRect();
    pop.style.top = `${Math.max(8, rect.top - 40)}px`;
    this.root.append(pop);
    this.hsvPop = pop;

    let [h, s, v] = rgbToHsv(...hexToRgb(initialHex));

    const drawHue = () => {
      const ctx = hueCanvas.getContext('2d');
      if (!ctx) return;
      const grad = ctx.createLinearGradient(0, 0, hueCanvas.width, 0);
      for (let i = 0; i <= 6; i++) {
        const [r, g, b] = hsvToRgb(i / 6, 1, 1);
        grad.addColorStop(i / 6, `rgb(${r},${g},${b})`);
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, hueCanvas.width, hueCanvas.height);
      ctx.strokeStyle = '#fff';
      ctx.strokeRect(h * hueCanvas.width - 1.5, 0, 3, hueCanvas.height);
    };

    const drawSv = () => {
      const ctx = svCanvas.getContext('2d');
      if (!ctx) return;
      const [r, g, b] = hsvToRgb(h, 1, 1);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, svCanvas.width, svCanvas.height);
      const white = ctx.createLinearGradient(0, 0, svCanvas.width, 0);
      white.addColorStop(0, 'rgba(255,255,255,1)');
      white.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = white;
      ctx.fillRect(0, 0, svCanvas.width, svCanvas.height);
      const black = ctx.createLinearGradient(0, 0, 0, svCanvas.height);
      black.addColorStop(0, 'rgba(0,0,0,0)');
      black.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.fillStyle = black;
      ctx.fillRect(0, 0, svCanvas.width, svCanvas.height);
      ctx.strokeStyle = v > 0.6 && s < 0.4 ? '#000' : '#fff';
      ctx.beginPath();
      ctx.arc(s * svCanvas.width, (1 - v) * svCanvas.height, 4, 0, Math.PI * 2);
      ctx.stroke();
    };

    const emit = () => {
      const hex = rgbToHex(...hsvToRgb(h, s, v));
      chip.style.background = hex;
      hexInput.value = hex;
      drawSv();
      drawHue();
      this.cb.onParam(def.key, hex);
    };

    const drag = (
      canvas: HTMLCanvasElement,
      apply: (fx: number, fy: number) => void,
    ) => {
      const handler = (e: PointerEvent) => {
        const r = canvas.getBoundingClientRect();
        apply(
          Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
          Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
        );
        emit();
      };
      canvas.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        handler(e);
        const move = (ev: PointerEvent) => handler(ev);
        const up = () => {
          canvas.removeEventListener('pointermove', move);
          canvas.removeEventListener('pointerup', up);
        };
        canvas.addEventListener('pointermove', move);
        canvas.addEventListener('pointerup', up);
      });
    };

    drag(svCanvas, (fx, fy) => {
      s = fx;
      v = 1 - fy;
    });
    drag(hueCanvas, (fx) => {
      h = fx;
    });

    hexInput.addEventListener('change', () => {
      const [r, g, b] = hexToRgb(hexInput.value);
      [h, s, v] = rgbToHsv(r, g, b);
      emit();
    });

    emit();
  }
}
