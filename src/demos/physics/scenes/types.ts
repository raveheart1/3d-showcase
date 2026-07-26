/**
 * Scene contract for DEMO 6 — one implementation per playground setup.
 * Scenes own their Rapier bodies (created against the sim's world) and
 * their three.js resources (via SceneResources); dispose() must release
 * every GPU resource but leaves body cleanup to sim.resetWorld().
 */
import type { Vector3 } from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { DemoContext } from '../../../core/contract';
import type { QualityLevel } from '../../../core/quality';
import type { Rng } from '../../../core/rng';
import type { ContactEventInfo, PhysicsSim } from '../sim';

export interface SceneBuild {
  ctx: DemoContext;
  sim: PhysicsSim;
  rng: Rng;
  quality: QualityLevel;
  /** live view of the demo params (shell mutates ctx.params in place) */
  params: DemoContext['params'];
}

export interface CameraHint {
  target: [number, number, number];
  radius: number;
  theta: number;
  phi: number;
}

export interface SceneStats {
  bodies: number;
  /** scene-specific extras for the debug hook (e.g. broken shards) */
  extra?: Record<string, number>;
}

export interface PhysicsScene {
  readonly name: string;
  readonly cameraHint: CameraHint;
  build(b: SceneBuild): void;
  /** before each substep */
  preStep?(h: number): void;
  /** drained contact-force events after a substep (only when implemented) */
  onContacts?(events: ContactEventInfo[]): void;
  /** write interpolated transforms into meshes */
  sync(alpha: number): void;
  stats(): SceneStats;
  /** signature action behind the debug hook's launch() */
  launch?(): void;
  /** return false to veto a pick (default: allow) */
  onDragStart?(body: RAPIER.RigidBody): boolean;
  /** per frame while a body is dragged (band / arc rendering) */
  onDragUpdate?(body: RAPIER.RigidBody, anchor: Vector3): void;
  /** release velocity override, or null for pointer velocity */
  onDragEnd?(body: RAPIER.RigidBody, anchor: Vector3): { x: number; y: number; z: number } | null;
  dispose(): void;
}
