/**
 * Typed (de)serialization of demo param state to/from the URL hash query.
 * Compact: values equal to the schema default are omitted, booleans are 0/1,
 * colors are hex without '#', vec3 is 'a,b,c', text is URL-encoded.
 * Round-trip is lossless.
 */
import type { ParamDef, ParamSchema, ParamValue, ParamValues, Vec3 } from './contract';

export function paramDefaults(schema: ParamSchema): ParamValues {
  const out: ParamValues = {};
  for (const def of schema.params) {
    if (def.kind === 'button') continue; // stateless
    out[def.key] = def.kind === 'vec3' ? ([...def.default] as Vec3) : def.default;
  }
  return out;
}

function defOf(schema: ParamSchema, key: string): ParamDef | undefined {
  return schema.params.find((d) => d.key === key);
}

export function equalValues(a: ParamValue, b: ParamValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return a === b;
}

function encodeNumber(v: number): string {
  if (!Number.isFinite(v)) return '0';
  return String(v); // JS shortest round-trip representation
}

export function serializeParams(values: Readonly<ParamValues>, schema: ParamSchema): string {
  const parts: string[] = [];
  for (const def of schema.params) {
    if (def.kind === 'button') continue;
    const v = values[def.key];
    if (v === undefined) continue;
    if (equalValues(v, def.default)) continue; // compact: defaults omitted
    let s: string;
    switch (def.kind) {
      case 'slider':
        s = encodeNumber(v as number);
        break;
      case 'toggle':
        s = v ? '1' : '0';
        break;
      case 'select':
        s = encodeURIComponent(v as string);
        break;
      case 'text':
        s = encodeURIComponent(v as string);
        break;
      case 'color':
        s = (v as string).replace(/^#/, '');
        break;
      case 'vec3':
        s = (v as Vec3).map(encodeNumber).join(',');
        break;
    }
    parts.push(`${def.key}=${s}`);
  }
  return parts.join('&');
}

export function parseParams(query: string, schema: ParamSchema): ParamValues {
  const values = paramDefaults(schema);
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    const def = defOf(schema, key);
    if (!def) continue;
    switch (def.kind) {
      case 'slider': {
        const n = Number(raw);
        if (Number.isFinite(n)) values[key] = Math.min(def.max, Math.max(def.min, n));
        break;
      }
      case 'toggle':
        values[key] = raw === '1' || raw === 'true';
        break;
      case 'select': {
        const v = decodeURIComponent(raw);
        if (def.options.some((o) => o.value === v)) values[key] = v;
        break;
      }
      case 'text': {
        const v = decodeURIComponent(raw);
        values[key] = v.slice(0, def.maxLength ?? 64);
        break;
      }
      case 'color': {
        const m = /^#?([0-9a-fA-F]{6})$/.exec(decodeURIComponent(raw));
        if (m) values[key] = `#${(m[1] as string).toLowerCase()}`;
        break;
      }
      case 'vec3': {
        const nums = raw.split(',').map(Number);
        if (nums.length === 3 && nums.every(Number.isFinite)) values[key] = nums as Vec3;
        break;
      }
      case 'button':
        break;
    }
  }
  return values;
}

/** Apply a patch of values onto a copy; used by presets and reset. */
export function withPatch(values: Readonly<ParamValues>, patch: ParamValues): ParamValues {
  const out: ParamValues = { ...values };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = Array.isArray(v) ? ([...v] as Vec3) : v;
  }
  return out;
}
