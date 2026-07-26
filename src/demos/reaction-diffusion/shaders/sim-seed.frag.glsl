// Seed / clear the Gray–Scott state texture.
//   uMode 0: clear (A = 1, B = 0 everywhere)
//   uMode 1: center dot of B
//   uMode 2: ring of B
//   uMode 3: random patches of B (thresholded simplex + sparse cell dots, uSeed)
//   uMode 4: straight copy of tState (grid re-allocation keeps the pattern)
varying vec2 vUv;

uniform sampler2D tState;
uniform float uMode;
uniform float uSeed;

#include <hash>
#include <noise>

void main() {
  if (uMode > 3.5) {
    gl_FragColor = vec4(texture2D(tState, vUv).rg, 0.0, 1.0);
    return;
  }

  float a = 1.0;
  float b = 0.0;

  if (uMode > 0.5 && uMode < 1.5) {
    float d = distance(vUv, vec2(0.5));
    b = (1.0 - smoothstep(0.018, 0.032, d)) * 0.55;
  } else if (uMode > 1.5 && uMode < 2.5) {
    float d = abs(distance(vUv, vec2(0.5)) - 0.22);
    b = (1.0 - smoothstep(0.008, 0.02, d)) * 0.55;
  } else if (uMode > 2.5) {
    uint seed = uint(uSeed);
    float n = snoise2(vUv * 9.0, seed) * 0.65 +
              snoise2(vUv * 21.0 + 13.7, seed + 7u) * 0.35;
    b = smoothstep(0.28, 0.5, n) * 0.5;
    vec2 grid = vUv * 40.0;
    vec2 cell = floor(grid);
    float h = hash12(cell + uSeed);
    float spot = step(0.982, h);
    float d = length(fract(grid) - 0.5);
    b = max(b, spot * (1.0 - smoothstep(0.12, 0.3, d)) * 0.55);
  }

  gl_FragColor = vec4(a, b, 0.0, 1.0);
}
