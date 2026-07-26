// Bloom downsample: 13-tap filter (4 inner diagonal samples weight 1/8 each,
// 4 axial + 4 corner samples at 2 texels weight 1/16 each — sums to 1).
// First pass also applies the threshold + soft-knee prefilter (PREFILTER).
varying vec2 vUv;

uniform sampler2D tSrc;
uniform vec2 uTexel; // 1 / source resolution

#ifdef PREFILTER
uniform float uThreshold;
uniform float uKnee;
#endif

void main() {
  vec3 c = vec3(0.0);

  // inner ring: half-texel diagonals
  c += texture2D(tSrc, vUv + uTexel * vec2(-0.5, -0.5)).rgb * 0.125;
  c += texture2D(tSrc, vUv + uTexel * vec2(0.5, -0.5)).rgb * 0.125;
  c += texture2D(tSrc, vUv + uTexel * vec2(-0.5, 0.5)).rgb * 0.125;
  c += texture2D(tSrc, vUv + uTexel * vec2(0.5, 0.5)).rgb * 0.125;

  // axial ring at 2 texels
  c += texture2D(tSrc, vUv + uTexel * vec2(-2.0, 0.0)).rgb * 0.0625;
  c += texture2D(tSrc, vUv + uTexel * vec2(2.0, 0.0)).rgb * 0.0625;
  c += texture2D(tSrc, vUv + uTexel * vec2(0.0, -2.0)).rgb * 0.0625;
  c += texture2D(tSrc, vUv + uTexel * vec2(0.0, 2.0)).rgb * 0.0625;

  // corner ring at 2 texels
  c += texture2D(tSrc, vUv + uTexel * vec2(-2.0, -2.0)).rgb * 0.0625;
  c += texture2D(tSrc, vUv + uTexel * vec2(2.0, -2.0)).rgb * 0.0625;
  c += texture2D(tSrc, vUv + uTexel * vec2(-2.0, 2.0)).rgb * 0.0625;
  c += texture2D(tSrc, vUv + uTexel * vec2(2.0, 2.0)).rgb * 0.0625;

#ifdef PREFILTER
  // soft knee: quadratic bridge around the threshold
  float brightness = max(c.r, max(c.g, c.b));
  float soft = clamp(brightness - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = (soft * soft) / (4.0 * uKnee + 1e-5);
  float contribution = max(soft, brightness - uThreshold) / max(brightness, 1e-5);
  c *= max(contribution, 0.0);
#endif

  gl_FragColor = vec4(c, 1.0);
}
