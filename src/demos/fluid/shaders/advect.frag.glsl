// Semi-Lagrangian advection: trace backward p - v*dt, bilinear sample,
// dissipate. Used for velocity (source = velocity) and dye (source = dye).
// Velocity is stored in grid-cells/second, so the back-trace converts to uv
// through uTexelV.
#include "./common.glsl"

varying vec2 vUv;

uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform sampler2D uObstacles;
uniform vec2 uTexelV; // texel of velocity + obstacles (sim res)
uniform vec2 uTexelS; // texel of source (sim or dye res)
uniform float uDt;
uniform float uDissipation; // multiplicative factor, 1 / (1 + dt * decay)
uniform float uMaskObstacle; // 1 for dye (solids soak dye), 0 for velocity

void main() {
  vec2 vel = fluidSample(uVelocity, vUv, uTexelV).xy;
  vec2 coord = vUv - vel * uDt * uTexelV;
  vec4 result = fluidSample(uSource, coord, uTexelS) * uDissipation;
  float solid = fluidSample(uObstacles, vUv, uTexelV).x;
  result *= 1.0 - solid * uMaskObstacle;
  gl_FragColor = result;
}
