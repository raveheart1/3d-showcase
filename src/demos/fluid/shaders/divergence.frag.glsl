// Divergence of the velocity field, central differences. Solid neighbour
// cells substitute the centre velocity (zero normal flow through the face).
#include "./common.glsl"

varying vec2 vUv;

uniform sampler2D uVelocity;
uniform sampler2D uObstacles;
uniform vec2 uTexel;

void main() {
  vec2 C = texture2D(uVelocity, vUv).xy;
  vec2 xo = vec2(uTexel.x, 0.0);
  vec2 yo = vec2(0.0, uTexel.y);
  vec2 vL = fluidSample(uObstacles, vUv - xo, uTexel).x > 0.5
    ? C : fluidSample(uVelocity, vUv - xo, uTexel).xy;
  vec2 vR = fluidSample(uObstacles, vUv + xo, uTexel).x > 0.5
    ? C : fluidSample(uVelocity, vUv + xo, uTexel).xy;
  vec2 vB = fluidSample(uObstacles, vUv - yo, uTexel).x > 0.5
    ? C : fluidSample(uVelocity, vUv - yo, uTexel).xy;
  vec2 vT = fluidSample(uObstacles, vUv + yo, uTexel).x > 0.5
    ? C : fluidSample(uVelocity, vUv + yo, uTexel).xy;
  float div = 0.5 * (vR.x - vL.x + vT.y - vB.y);
  gl_FragColor = vec4(div, 0.0, 0.0, 1.0);
}
