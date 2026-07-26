// Curl (vorticity) of the velocity field: w = dv/dx - du/dy, central
// differences in grid-cell units.
#include "./common.glsl"

varying vec2 vUv;

uniform sampler2D uVelocity;
uniform vec2 uTexel;

void main() {
  float L = fluidSample(uVelocity, vUv - vec2(uTexel.x, 0.0), uTexel).y;
  float R = fluidSample(uVelocity, vUv + vec2(uTexel.x, 0.0), uTexel).y;
  float T = fluidSample(uVelocity, vUv + vec2(0.0, uTexel.y), uTexel).x;
  float B = fluidSample(uVelocity, vUv - vec2(0.0, uTexel.y), uTexel).x;
  float vorticity = 0.5 * (R - L - T + B);
  gl_FragColor = vec4(vorticity, 0.0, 0.0, 1.0);
}
