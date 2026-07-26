/**
 * PhysicsSim + DragController — the fixed-step accumulator, substep clamp,
 * prev/curr render interpolation, world lifecycle, and the kinematic-anchor
 * spring drag. Runs against the real Rapier WASM build (the compat package
 * embeds it as base64, so it initializes headless in node).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { DragController, PHYSICS_STEP, PhysicsSim, liveWorlds } from '../src/demos/physics/sim';

beforeAll(async () => {
  await RAPIER.init();
});

function makeSim(): PhysicsSim {
  return new PhysicsSim(RAPIER, -9.81);
}

function fallingBall(sim: PhysicsSim, y: number): RAPIER.RigidBody {
  const body = sim.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, y, 0));
  sim.world.createCollider(RAPIER.ColliderDesc.ball(0.5).setDensity(1), body);
  sim.track(body);
  return body;
}

describe('PhysicsSim stepping', () => {
  it('runs fixed 60 Hz substeps from an accumulator', () => {
    const sim = makeSim();
    sim.step(PHYSICS_STEP, {});
    expect(sim.stepsLastFrame).toBe(1);
    expect(sim.alpha).toBeCloseTo(0, 5);
    sim.step(PHYSICS_STEP / 2, {});
    expect(sim.stepsLastFrame).toBe(0); // half a step: accumulate only
    expect(sim.alpha).toBeCloseTo(0.5, 5);
    sim.step(PHYSICS_STEP / 2, {});
    expect(sim.stepsLastFrame).toBe(1);
    sim.free();
  });

  it('clamps at 5 substeps and discards the backlog (no spiral of death)', () => {
    const sim = makeSim();
    sim.step(1.0, {}); // a whole second at once
    expect(sim.stepsLastFrame).toBe(5);
    expect(sim.alpha).toBeGreaterThanOrEqual(0);
    expect(sim.alpha).toBeLessThan(1);
    sim.free();
  });

  it('interpolates render transforms between previous and current physics states', () => {
    const sim = makeSim();
    const body = fallingBall(sim, 10);
    sim.step(PHYSICS_STEP, {}); // exactly one substep -> alpha 0
    const pos = new Vector3();
    const quat = new Quaternion();
    sim.lerp(body, 1, pos, quat); // alpha 1 -> current physics state
    expect(pos.y).toBeLessThan(10);
    sim.lerp(body, 0, pos, quat); // alpha 0 -> previous state (spawn)
    expect(pos.y).toBeCloseTo(10, 5);
    // halfway between the two
    const hi = 10 - 0.5 * 9.81 * PHYSICS_STEP * PHYSICS_STEP;
    sim.lerp(body, 0.5, pos, quat);
    expect(pos.y).toBeGreaterThan(10 - (10 - hi) - 0.01);
    expect(pos.y).toBeLessThan(10);
    sim.free();
  });

  it('teleports snap interpolation state (capture kills the streak)', () => {
    const sim = makeSim();
    const body = fallingBall(sim, 10);
    sim.step(PHYSICS_STEP * 4, {});
    body.setTranslation({ x: 0, y: 20, z: 0 }, false);
    sim.capture(body);
    const pos = new Vector3();
    const quat = new Quaternion();
    for (const alpha of [0, 0.5, 1]) {
      sim.lerp(body, alpha, pos, quat);
      expect(pos.y).toBeCloseTo(20, 4);
    }
    sim.free();
  });

  it('frees the world (liveWorlds returns to baseline)', () => {
    const n0 = liveWorlds;
    const sim = makeSim();
    expect(liveWorlds).toBe(n0 + 1);
    sim.free();
    expect(liveWorlds).toBe(n0);
  });

  it('resetWorld keeps exactly one live world', () => {
    const n0 = liveWorlds;
    const sim = makeSim();
    sim.resetWorld(-9.81);
    expect(liveWorlds).toBe(n0 + 1);
    sim.free();
    expect(liveWorlds).toBe(n0);
  });
});

describe('DragController', () => {
  it('pulls the grabbed body toward the anchor', () => {
    const sim = makeSim();
    const body = fallingBall(sim, 5);
    const drag = new DragController(sim);
    drag.attach(body, 0, 5, 0, {});
    drag.setTarget(0, 5, 2);
    for (let i = 0; i < 180; i++) {
      drag.updateFrame(PHYSICS_STEP);
      sim.step(PHYSICS_STEP, { preStep: (h) => drag.applySpring(h) });
    }
    const p = body.translation();
    expect(p.z).toBeGreaterThan(1.0); // converged most of the way
    drag.detach();
    sim.free();
  });

  it('imparts the smoothed pointer velocity on release', () => {
    const sim = makeSim();
    const body = fallingBall(sim, 5);
    const drag = new DragController(sim);
    drag.attach(body, 0, 5, 0, {});
    for (let i = 0; i < 60; i++) {
      drag.setTarget(i * 0.03, 5, 0); // steady 1.8 m/s pointer motion
      drag.updateFrame(PHYSICS_STEP);
      sim.step(PHYSICS_STEP, { preStep: (h) => drag.applySpring(h) });
    }
    drag.release();
    const v = body.linvel();
    expect(v.x).toBeGreaterThan(0.5); // flung along the pointer motion
    drag.detach();
    sim.free();
  });
});
