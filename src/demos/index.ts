/**
 * Demo registry — order defines the 1-9,0 keybindings and gallery order.
 * Exactly the ten demos from the spec, in spec order. The Phase 1 `cube`
 * shell fixture stays in the tree (src/demos/cube/) but is not registered.
 */
import type { Demo } from '../core/contract';
import { pathTracerDemo } from './path-tracer';
import { particlesDemo } from './particles';
import { planetDemo } from './planet';
import { voxelDemo } from './voxel';
import { flightDemo } from './flight';
import { physicsDemo } from './physics';
import { fluidDemo } from './fluid';
import { metaballsDemo } from './metaballs';
import { reactionDiffusionDemo } from './reaction-diffusion';
import { cityDemo } from './city';

export const registry: readonly Demo[] = [
  pathTracerDemo,
  particlesDemo,
  planetDemo,
  voxelDemo,
  flightDemo,
  physicsDemo,
  fluidDemo,
  metaballsDemo,
  reactionDiffusionDemo,
  cityDemo,
];

export function findDemo(id: string): Demo | undefined {
  return registry.find((d) => d.id === id);
}
