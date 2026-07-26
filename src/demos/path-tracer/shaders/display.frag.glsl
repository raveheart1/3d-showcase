// Display pass: the accumulated linear HDR radiance passes through untouched.
// The shell's post stack owns every display transform (bloom -> ACES tonemap
// -> a single sRGB output), so there is deliberately no tonemapping here.
varying vec2 vUv;

uniform sampler2D uAccum;

void main() {
  vec3 c = texture2D(uAccum, vUv).rgb;
  gl_FragColor = vec4(max(c, vec3(0.0)), 1.0);
}
