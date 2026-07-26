// Final chain step: the single sRGB output transform + 8x8 Bayer ordered
// dithering (kills gradient banding; ±half an 8-bit LSB).
#include <tonemap>
#include <bayer>

varying vec2 vUv;

uniform sampler2D tSrc;
uniform int uDither; // 1 on, 0 off

void main() {
  vec3 c = clamp(texture2D(tSrc, vUv).rgb, 0.0, 1.0);
  c = linearToSrgb(c);
  if (uDither == 1) {
    c += (bayer8(gl_FragCoord.xy) - 0.5) * (1.0 / 255.0);
  }
  gl_FragColor = vec4(c, 1.0);
}
