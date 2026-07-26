// Chain step 4: vignette — smoothstep on radial distance.
// uOffset: normalized radius where darkening starts; uDarkness: 0..1 depth.
varying vec2 vUv;

uniform sampler2D tSrc;
uniform float uOffset;
uniform float uDarkness;

void main() {
  vec3 c = texture2D(tSrc, vUv).rgb;
  float d = distance(vUv, vec2(0.5)) * 1.41421356; // 0 center, 1 corner
  float v = 1.0 - smoothstep(uOffset, uOffset + 0.5, d) * uDarkness;
  gl_FragColor = vec4(c * v, 1.0);
}
