// Chain step 3: radial chromatic aberration, sub-pixel.
// uShift = texelSize / max|d*r2| so uStrength == 1 means a 1px split at the
// screen corners; the default 0.15 is deliberately subtle.
varying vec2 vUv;

uniform sampler2D tSrc;
uniform float uStrength;
uniform vec2 uShift;

void main() {
  vec2 d = vUv - 0.5;
  vec2 off = d * dot(d, d) * uShift * uStrength;
  float r = texture2D(tSrc, vUv + off).r;
  float g = texture2D(tSrc, vUv).g;
  float b = texture2D(tSrc, vUv - off).b;
  gl_FragColor = vec4(r, g, b, 1.0);
}
