/**
 * Demo registry — order defines the 1-9,0 keybindings and gallery order.
 * `cube` is the shell fixture from Phase 1; it stays last.
 */
import type { Demo } from '../core/contract';
import { fluidDemo } from './fluid';
import { reactionDiffusionDemo } from './reaction-diffusion';
import { cubeDemo } from './cube';

export const registry: readonly Demo[] = [
  fluidDemo,
  reactionDiffusionDemo,
  cubeDemo,
];

export function findDemo(id: string): Demo | undefined {
  return registry.find((d) => d.id === id);
}
