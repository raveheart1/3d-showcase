// 2D presentation: dye density through one of five palettes. The hue-cycle
// palette shows the dye's own hue (splat hues cycle over time) and rotates
// it slowly; the others remap density through fixed ramps.
#include "./common.glsl"

varying vec2 vUv;

uniform sampler2D uDye;
uniform vec2 uTexelD;
uniform float uTime;
uniform int uPalette;

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

// five-stop gradient, stops evenly spaced across t in [0,1]
vec3 pal5(float t, vec3 c0, vec3 c1, vec3 c2, vec3 c3, vec3 c4) {
  float x = clamp(t, 0.0, 1.0) * 4.0;
  vec3 col = mix(c0, c1, clamp(x, 0.0, 1.0));
  col = mix(col, c2, clamp(x - 1.0, 0.0, 1.0));
  col = mix(col, c3, clamp(x - 2.0, 0.0, 1.0));
  col = mix(col, c4, clamp(x - 3.0, 0.0, 1.0));
  return col;
}

void main() {
  vec3 dye = fluidSample(uDye, vUv, uTexelD).rgb;
  float dens = clamp(max(dye.r, max(dye.g, dye.b)), 0.0, 1.0);
  vec3 col;
  if (uPalette == 0) {
    // inferno
    col = pal5(pow(dens, 0.75),
      vec3(0.0, 0.0, 0.016), vec3(0.259, 0.039, 0.408), vec3(0.576, 0.149, 0.404),
      vec3(0.867, 0.318, 0.227), vec3(0.988, 1.0, 0.644));
  } else if (uPalette == 1) {
    // ice
    col = pal5(pow(dens, 0.8),
      vec3(0.008, 0.016, 0.06), vec3(0.03, 0.14, 0.34), vec3(0.10, 0.42, 0.70),
      vec3(0.45, 0.76, 0.92), vec3(0.94, 1.0, 1.0));
  } else if (uPalette == 2) {
    // spectral
    col = pal5(dens,
      vec3(0.05, 0.02, 0.14), vec3(0.13, 0.25, 0.75), vec3(0.08, 0.68, 0.62),
      vec3(0.87, 0.80, 0.20), vec3(1.0, 0.25, 0.38));
  } else if (uPalette == 3) {
    // monochrome
    col = vec3(dens) * vec3(0.93, 0.95, 1.0);
  } else {
    // hue cycle: the dye's own hue, rotated by time
    vec3 hsv = rgb2hsv(dye);
    hsv.x = fract(hsv.x + uTime * 0.06);
    hsv.y = max(hsv.y, 0.65);
    col = hsv2rgb(hsv);
  }
  // faint studio floor so an empty frame never reads as dead black
  col += vec3(0.010, 0.012, 0.018);
  gl_FragColor = vec4(col, 1.0);
}
