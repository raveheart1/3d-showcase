// Additive composite of the light-shafts RT into the main scene:
// fullscreen triangle (clip-space direct), depth always passes.

uniform sampler2D tShafts;
uniform float uIntensity;

varying vec2 vUv;

void main() {
  vec3 s = texture2D(tShafts, vUv).rgb;
  gl_FragColor = vec4(s * uIntensity, 1.0);
}
