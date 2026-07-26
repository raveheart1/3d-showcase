// Points fragment shader: procedural soft sprite (radial falloff from
// gl_PointCoord — no sprite texture), colored by a 5-stop gradient ramp
// indexed by speed. Additive blending: rgb premultiplied into alpha=falloff.
uniform vec3 uRamp[5];
uniform float uBoost;

varying float vSpeed;
varying float vLife;
varying float vSeed;

void main() {
  vec2 pc = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(pc, pc);
  if (r2 > 1.0) discard;
  float fall = 1.0 - r2;
  fall *= fall; // (1 - r^2)^2: bright core, soft edge

  float x = clamp(vSpeed, 0.0, 1.0) * 4.0;
  int i = min(int(x), 3);
  vec3 col = mix(uRamp[i], uRamp[i + 1], x - float(i));

  float tw = 0.8 + 0.2 * sin(6.2831853 * vLife + vSeed * 6.2831853);
  gl_FragColor = vec4(col * (uBoost * tw), fall);
}
