// Chain step 5: animated film grain, luminance-dependent (stronger in shadows).
#include <hash>
#include <constants>

varying vec2 vUv;

uniform sampler2D tSrc;
uniform float uTime;      // seconds
uniform float uIntensity; // ~0.03 default
uniform vec2 uResolution;

void main() {
  vec3 c = texture2D(tSrc, vUv).rgb;
  vec2 cell = vUv * uResolution +
              vec2(mod(uTime, 8.0) * 615.0, mod(uTime, 8.0) * 289.0);
  float g = hash12(cell) - 0.5;
  float shadow = 1.0 - clamp(dot(c, LUMA) * 1.6, 0.0, 1.0);
  c += g * uIntensity * shadow;
  gl_FragColor = vec4(c, 1.0);
}
