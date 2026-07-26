// One Jacobi relaxation step for the pressure Poisson equation
// (lap p = div v). Solid neighbours use the centre pressure (pure Neumann,
// dp/dn = 0); solid cells themselves keep zero pressure.
#include "./common.glsl"

varying vec2 vUv;

uniform sampler2D uPressure;
uniform sampler2D uDivergence;
uniform sampler2D uObstacles;
uniform vec2 uTexel;

void main() {
  float C = texture2D(uPressure, vUv).x;
  vec2 xo = vec2(uTexel.x, 0.0);
  vec2 yo = vec2(0.0, uTexel.y);
  float pL = fluidSample(uObstacles, vUv - xo, uTexel).x > 0.5
    ? C : fluidSample(uPressure, vUv - xo, uTexel).x;
  float pR = fluidSample(uObstacles, vUv + xo, uTexel).x > 0.5
    ? C : fluidSample(uPressure, vUv + xo, uTexel).x;
  float pB = fluidSample(uObstacles, vUv - yo, uTexel).x > 0.5
    ? C : fluidSample(uPressure, vUv - yo, uTexel).x;
  float pT = fluidSample(uObstacles, vUv + yo, uTexel).x > 0.5
    ? C : fluidSample(uPressure, vUv + yo, uTexel).x;
  float div = texture2D(uDivergence, vUv).x;
  float p = (pL + pR + pB + pT - div) * 0.25;
  float solid = texture2D(uObstacles, vUv).x;
  gl_FragColor = vec4(solid > 0.5 ? 0.0 : p, 0.0, 0.0, 1.0);
}
