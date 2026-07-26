/**
 * The Demo contract — every demo implements exactly this interface, plus the
 * optional extensions declared here (help, accent, onQualityChange,
 * renderScale). Anything a demo needs from the shell arrives via DemoContext.
 */
import type { PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import type { Rng } from './rng';
import type { QualityLevel } from './quality';
import type { ResourceTracker } from './tracker';
import type { PostStack } from '../post/PostStack';
import type { AudioAnalyser } from './audio';

export type { AudioAnalyser } from './audio';

export type Capability = 'webgl2' | 'float-render' | 'float-linear' | 'wasm';

/* ------------------------------ param schema ----------------------------- */

export type Vec3 = [number, number, number];
export type ParamValue = number | boolean | string | Vec3;

interface ParamBase {
  /** stable key, used in URL state */
  key: string;
  label: string;
}

export interface SliderParam extends ParamBase {
  kind: 'slider';
  min: number;
  max: number;
  step: number;
  default: number;
  /** unit suffix shown in the widget, e.g. 'x', 'rad/s' */
  unit?: string;
}

export interface ToggleParam extends ParamBase {
  kind: 'toggle';
  default: boolean;
}

export interface SelectParam extends ParamBase {
  kind: 'select';
  options: readonly { value: string; label: string }[];
  default: string;
}

/** stored as '#rrggbb' */
export interface ColorParam extends ParamBase {
  kind: 'color';
  default: string;
}

/** fires onParamChange(key, true) when pressed; holds no state */
export interface ButtonParam extends ParamBase {
  kind: 'button';
}

/** free-text string (URL-encoded in the hash, clamped to maxLength) */
export interface TextParam extends ParamBase {
  kind: 'text';
  default: string;
  maxLength?: number;
}

export interface Vec3Param extends ParamBase {
  kind: 'vec3';
  default: Vec3;
  min?: number;
  max?: number;
  step?: number;
}

export type ParamDef =
  | SliderParam
  | ToggleParam
  | SelectParam
  | ColorParam
  | ButtonParam
  | TextParam
  | Vec3Param;

export type ParamValues = Record<string, ParamValue>;

export interface Preset {
  name: string;
  values: ParamValues;
}

export interface ParamSchema {
  params: readonly ParamDef[];
  presets?: readonly Preset[];
}

/* ------------------------------ demo context ----------------------------- */

export interface DemoContext {
  /** the shared renderer (do not change its global state; post stack owns it) */
  renderer: WebGLRenderer;
  /** fresh scene, torn down with the demo */
  scene: Scene;
  /** fresh perspective camera owned by this demo */
  camera: PerspectiveCamera;
  /** post-processing stack; mutate `post.settings` freely */
  post: PostStack;
  /** active quality level */
  quality: QualityLevel;
  audio: AudioAnalyser;
  /** seeded stream — the only randomness allowed in setup */
  rng: Rng;
  /** fires on dispose: hang workers, RAFs, listeners off it */
  signal: AbortSignal;
  /** all three.js resources must be allocated through this */
  tracker: ResourceTracker;
  /** current param values (live — mutated by the shell on edits) */
  params: Readonly<ParamValues>;
}

/* --------------------------------- demo ---------------------------------- */

export interface DemoHelp {
  /** one paragraph explaining the algorithm behind the demo */
  description: string;
  /** repo-relative path of the most relevant source file */
  source: string;
}

export interface Demo {
  readonly id: string; // url slug
  readonly title: string;
  readonly blurb: string; // one line for the gallery
  readonly tags: readonly string[];
  readonly requires: readonly Capability[];
  readonly audioReactive: boolean;

  params: ParamSchema; // declarative, drives the GUI and URL state
  init(ctx: DemoContext): Promise<void>;
  update(dt: number, elapsed: number, frame: number): void;
  resize(w: number, h: number, dpr: number): void;
  onParamChange(key: string, value: unknown): void;
  dispose(): void;
  hudLines?(): string[]; // per-demo readouts for the perf panel

  /* ---- optional shell extensions ---- */
  /** UI accent color ('#rrggbb'), pulled from the demo's palette */
  readonly accent?: string;
  readonly help?: DemoHelp;
  /** per-level internal resolution scale (multiplied with the level DPR cap) */
  readonly renderScale?: Readonly<Record<QualityLevel, number>>;
  /** re-initialize only what the level change invalidates */
  onQualityChange?(level: QualityLevel): void;
}
