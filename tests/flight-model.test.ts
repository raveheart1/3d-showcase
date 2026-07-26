/**
 * DEMO 5 flight-model tests — the same pure-TS module the demo runs.
 *   (a) at Newton-polished trim the aircraft holds altitude within 1 m over
 *       60 simulated seconds of open-loop flight (no autopilot)
 *   (b) the orientation quaternion stays within 1e-6 of unit norm over 1e5
 *       integration steps (exact axis-angle composition, no renormalization)
 *   (c) stall is real: past αstall the lift curve breaks, the wing stalls,
 *       and relaxing back under αstall recovers
 */
import { describe, expect, it } from 'vitest';
import {
  CL0,
  CL_ALPHA,
  FlightModel,
  liftCoefficient,
  quatNorm,
  solveTrim,
  type AircraftConfig,
  type ControlInput,
} from '../src/demos/flight/model';

const CONFIG: AircraftConfig = {
  mass: 1200,
  wingArea: 16,
  maxThrust: 6000,
  cd0: 0.03,
  stallAngle: (15 * Math.PI) / 180,
  controlAuthority: 1,
};

const DT = 1 / 240;

describe('flight model: trim', () => {
  it('holds altitude within 1 m over 60 s at trim, open loop', () => {
    const model = new FlightModel({ ...CONFIG });
    const altitude = 1200;
    const speed = 65;
    const trim = solveTrim(model.config, speed, altitude);
    expect(trim).not.toBeNull();
    const t = trim!;

    const ok = model.setTrimmedFlight(0, altitude, 0, 0, speed);
    expect(ok).toBe(true);
    expect(model.trimThrottle).toBeGreaterThan(0);
    expect(model.trimThrottle).toBeLessThan(1);

    const ctrl: ControlInput = {
      elevator: t.elevator,
      aileron: 0,
      rudder: 0,
      throttle: t.throttle,
    };
    let minAlt = altitude;
    let maxAlt = altitude;
    const steps = Math.round(60 / DT);
    for (let i = 0; i < steps; i++) {
      model.step(ctrl, DT);
      minAlt = Math.min(minAlt, model.state.py);
      maxAlt = Math.max(maxAlt, model.state.py);
    }
    expect(maxAlt - altitude).toBeLessThan(1);
    expect(altitude - minAlt).toBeLessThan(1);
    // still in straight, level, unstalled flight afterwards
    expect(Math.abs(model.state.loadFactor)).toBeGreaterThan(0.5);
    expect(model.state.stalled).toBe(false);
    expect(model.state.airspeed).toBeGreaterThan(0.8 * speed);
    expect(model.state.airspeed).toBeLessThan(1.2 * speed);
  });

  it('trim solve is infeasible below the wing', () => {
    // 15 m/s needs far more than Cl(max) at this wing loading
    expect(solveTrim({ ...CONFIG }, 15, 1000)).toBeNull();
  });
});

describe('flight model: quaternion', () => {
  it('stays within 1e-6 of unit norm over 1e5 steps', () => {
    const model = new FlightModel({ ...CONFIG });
    model.setTrimmedFlight(0, 1000, 0, 0, 65);
    const trim = solveTrim(model.config, 65, 1000)!;
    let maxDev = 0;
    for (let i = 0; i < 100_000; i++) {
      // exercise the attitude dynamics: slow control wiggles through the
      // whole envelope, including rolls
      const ph = i * DT;
      const ctrl: ControlInput = {
        elevator: trim.elevator + 0.5 * Math.sin(ph * 0.9),
        aileron: Math.sin(ph * 0.31),
        rudder: 0.3 * Math.sin(ph * 0.17),
        throttle: trim.throttle,
      };
      model.step(ctrl, DT);
      if (i % 97 === 0) maxDev = Math.max(maxDev, Math.abs(quatNorm(model.state) - 1));
    }
    expect(maxDev).toBeLessThan(1e-6);
  });
});

describe('flight model: stall', () => {
  it('Cl breaks at αstall, decays toward 0.6·peak, and is continuous', () => {
    const aStall = CONFIG.stallAngle;
    const peak = CL0 + CL_ALPHA * aStall;
    // linear below the break
    expect(liftCoefficient(0, aStall)).toBeCloseTo(CL0, 12);
    expect(liftCoefficient(aStall * 0.5, aStall)).toBeCloseTo(CL0 + CL_ALPHA * aStall * 0.5, 12);
    // continuous across the break
    expect(liftCoefficient(aStall + 1e-9, aStall)).toBeCloseTo(peak, 6);
    // deep stall settles near 0.6·peak
    expect(liftCoefficient(aStall * 3, aStall)).toBeLessThan(peak * 0.65);
    expect(liftCoefficient(aStall * 3, aStall)).toBeGreaterThan(peak * 0.55);
    // symmetric about (0, Cl0): Cl(-a) = 2·Cl0 - Cl(a)
    expect(liftCoefficient(-aStall * 0.5, aStall)).toBeCloseTo(
      2 * CL0 - liftCoefficient(aStall * 0.5, aStall),
      12,
    );
  });

  it('a full-aft-stick hold stalls the wing, relaxing recovers it', () => {
    const model = new FlightModel({ ...CONFIG });
    model.setTrimmedFlight(0, 1500, 0, 0, 65);
    const trim = solveTrim(model.config, 65, 1500)!;
    // hold full aft stick: pitch up, speed bleeds, α blows through the break
    const pull: ControlInput = { elevator: 1, aileron: 0, rudder: 0, throttle: 0 };
    let sawStall = false;
    for (let i = 0; i < Math.round(12 / DT); i++) {
      model.step(pull, DT);
      if (model.state.stalled) sawStall = true;
    }
    expect(sawStall).toBe(true);
    // relax to a nose-down attitude with power: the wing reattaches
    const recover: ControlInput = {
      elevator: -0.4,
      aileron: 0,
      rudder: 0,
      throttle: 0.8,
    };
    let recovered = false;
    for (let i = 0; i < Math.round(20 / DT); i++) {
      model.step(recover, DT);
      if (
        !model.state.stalled &&
        model.state.airspeed > 40 &&
        Math.abs(model.state.alpha) < CONFIG.stallAngle * 0.8
      ) {
        recovered = true;
        break;
      }
    }
    expect(recovered).toBe(true);
  });
});
