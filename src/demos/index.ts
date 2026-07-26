/**
 * Demo registry — order defines the 1-9,0 keybindings and gallery order.
 * Follows the spec's demo numbering; `cube` (Phase 1 shell fixture) stays last.
 */
import type { Demo } from '../core/contract';
import { pathTracerDemo } from './path-tracer';
import { particlesDemo } from './particles';
import { planetDemo } from './planet';
import { flightDemo } from './flight';
import { fluidDemo } from './fluid';
import { metaballsDemo } from './metaballs';
import { reactionDiffusionDemo } from './reaction-diffusion';
import { cubeDemo } from './cube';

export const registry: readonly Demo[] = [
  pathTracerDemo,
  particlesDemo,
  planetDemo,
  flightDemo,
  fluidDemo,
  metaballsDemo,
  reactionDiffusionDemo,
  cubeDemo,
];

export function findDemo(id: string): Demo | undefined {
  return registry.find((d) => d.id === id);
}
