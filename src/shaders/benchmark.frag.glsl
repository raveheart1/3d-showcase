// Deliberately heavy fragment shader for the first-load quality benchmark:
// 10 octaves of domain-warped 3D simplex noise at a fixed 320x180.
#include <hash>
#include <noise>

varying vec2 vUv;

void main() {
  vec2 p = vUv * 8.0;
  float v = 0.0;
  float amp = 1.0;
  float freq = 1.0;
  for (int i = 0; i < 10; i++) {
    v += amp * snoise3(vec3(p * freq, float(i) * 0.7), 0u);
    amp *= 0.55;
    freq *= 2.13;
    p = p * 1.31 + v * 0.11;
  }
  gl_FragColor = vec4(vec3(v * 0.5 + 0.5), 1.0);
}
