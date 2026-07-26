import { describe, expect, it } from 'vitest';
import type { ParamSchema } from '../src/core/contract';
import { paramDefaults, parseParams, serializeParams } from '../src/core/params';

const schema: ParamSchema = {
  params: [
    { kind: 'slider', key: 'speed', label: 'speed', min: 0, max: 4, step: 0.05, default: 1 },
    { kind: 'toggle', key: 'wire', label: 'wire', default: false },
    {
      kind: 'select',
      key: 'mode',
      label: 'mode',
      options: [
        { value: 'a', label: 'a' },
        { value: 'b two', label: 'b two' },
      ],
      default: 'a',
    },
    { kind: 'color', key: 'color', label: 'color', default: '#a1b2c3' },
    { kind: 'vec3', key: 'dir', label: 'dir', default: [1, 2, 3] },
    { kind: 'button', key: 'go', label: 'go' },
  ],
};

describe('param serialization', () => {
  it('round-trips defaults losslessly (empty query)', () => {
    const values = paramDefaults(schema);
    const query = serializeParams(values, schema);
    expect(query).toBe('');
    expect(parseParams(query, schema)).toEqual(values);
  });

  it('round-trips modified values losslessly', () => {
    const values = {
      speed: 3.14159,
      wire: true,
      mode: 'b two',
      color: '#00ff7f',
      dir: [-0.5, 2.25, 1e-7] as [number, number, number],
    };
    const query = serializeParams(values, schema);
    expect(parseParams(query, schema)).toEqual(values);
  });

  it('round-trips awkward floats exactly', () => {
    const tricky = 0.1 + 0.2; // 0.30000000000000004
    const values = { ...paramDefaults(schema), speed: 0.30000000000000004 };
    const query = serializeParams(values, schema);
    expect(query).toContain(`speed=${String(tricky)}`);
    const parsed = parseParams(query, schema);
    expect(parsed['speed']).toBe(tricky);
  });

  it('omits values equal to the default and encodes compactly', () => {
    const query = serializeParams({ ...paramDefaults(schema), wire: true }, schema);
    expect(query).toBe('wire=1');
  });

  it('ignores unknown keys and rejects invalid values', () => {
    const parsed = parseParams(
      'nope=5&speed=notanumber&color=zzzzzz&mode=missing&wire=1',
      schema,
    );
    const defaults = paramDefaults(schema);
    expect(parsed['nope']).toBeUndefined();
    expect(parsed['speed']).toBe(defaults['speed']);
    expect(parsed['color']).toBe(defaults['color']);
    expect(parsed['mode']).toBe(defaults['mode']);
    expect(parsed['wire']).toBe(true);
  });

  it('clamps sliders into range', () => {
    const parsed = parseParams('speed=99', schema);
    expect(parsed['speed']).toBe(4);
  });

  it('never serializes buttons', () => {
    const query = serializeParams({ ...paramDefaults(schema), go: true }, schema);
    expect(query).toBe('');
  });

  it('parses colors with or without #', () => {
    expect(parseParams('color=00ff7f', schema)['color']).toBe('#00ff7f');
    expect(parseParams(`color=${encodeURIComponent('#00FF7F')}`, schema)['color']).toBe('#00ff7f');
  });
});
