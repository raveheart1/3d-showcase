// Bloom upsample: 9-tap 3x3 tent filter over the smaller mip, additively
// accumulated into the current mip scaled by uRadius.
varying vec2 vUv;

uniform sampler2D tHigh; // current mip (same resolution as output)
uniform sampler2D tLow;  // smaller mip being upsampled
uniform vec2 uTexelLow;  // 1 / tLow resolution
uniform float uRadius;   // contribution of the upsampled level

void main() {
  vec3 up = vec3(0.0);
  up += texture2D(tLow, vUv + uTexelLow * vec2(-1.0, -1.0)).rgb * 0.0625;
  up += texture2D(tLow, vUv + uTexelLow * vec2(0.0, -1.0)).rgb * 0.125;
  up += texture2D(tLow, vUv + uTexelLow * vec2(1.0, -1.0)).rgb * 0.0625;
  up += texture2D(tLow, vUv + uTexelLow * vec2(-1.0, 0.0)).rgb * 0.125;
  up += texture2D(tLow, vUv).rgb * 0.25;
  up += texture2D(tLow, vUv + uTexelLow * vec2(1.0, 0.0)).rgb * 0.125;
  up += texture2D(tLow, vUv + uTexelLow * vec2(-1.0, 1.0)).rgb * 0.0625;
  up += texture2D(tLow, vUv + uTexelLow * vec2(0.0, 1.0)).rgb * 0.125;
  up += texture2D(tLow, vUv + uTexelLow * vec2(1.0, 1.0)).rgb * 0.0625;

  vec3 base = texture2D(tHigh, vUv).rgb;
  gl_FragColor = vec4(base + up * uRadius, 1.0);
}
