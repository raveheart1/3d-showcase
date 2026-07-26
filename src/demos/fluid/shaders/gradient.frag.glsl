// Projection: subtract the pressure gradient from velocity, then enforce
// zero velocity inside solid cells. Pressure uses the same Neumann rule as
// the Jacobi pass at solid boundaries.
#include "./common.glsl"

varying vec2 vUv;

uniform sampler2D uPressure;
uniform sampler2D uVelocity;
uniform sampler2D uObstacles;
uniform vec2 uTexel;

void main() {
  float pC = texture2D(uPressure, vUv).x;
  vec2 xo = vec2(uTexel.x, 0.0);
  vec2 yo = vec2(0.0, uTexel.y);
  float pL = fluidSample(uObstacles, vUv - xo, uTexel).x > 0.5
    ? pC : fluidSample(uPressure, vUv - xo, uTexel).x;
  float pR = fluidSample(uObstacles, vUv + xo, uTexel).x > 0.5
    ? pC : fluidSample(uPressure, vUv + xo, uTexel).x;
  float pB = fluidSample(uObstacles, vUv - yo, uTexel).x > 0.5
    ? pC : fluidSample(uPressure, vUv - yo, uTexel).x;
  float pT = fluidSample(uObstacles, vUv + yo, uTexel).x > 0.5
    ? pC : fluidSample(uPressure, vUv + yo, uTexel).x;
  vec2 vel = texture2D(uVelocity, vUv).xy;
  vel -= 0.5 * vec2(pR - pL, pT - pB);
  float solid = texture2D(uObstacles, vUv).x;
  vel *= 1.0 - solid;
  gl_FragColor = vec4(vel, 0.0, 1.0);
}
