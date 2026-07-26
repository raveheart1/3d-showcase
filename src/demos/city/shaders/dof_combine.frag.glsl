// DoF combine: drawn as an opaque fullscreen quad INSIDE the scene (the
// shell renders the scene afterwards; this quad covers it with the
// pre-pass result). Sharp scene mixed with the bokeh buffer by CoC.

uniform sampler2D tScene;
uniform sampler2D tBlur;
uniform sampler2D tDepth;
uniform float uFocus;
uniform vec2 uNearFar;

varying vec2 vUv;

float viewDist(float z) {
  return (uNearFar.x * uNearFar.y) / (uNearFar.y - z * (uNearFar.y - uNearFar.x));
}

void main() {
  vec3 sharp = texture2D(tScene, vUv).rgb;
  vec3 blur = texture2D(tBlur, vUv).rgb;
  float z = texture2D(tDepth, vUv).x;
  float dist = viewDist(z);
  float coc = abs(clamp((dist - uFocus) / max(uFocus, 1.0), -1.0, 1.0));
  float k = smoothstep(0.12, 0.8, coc);
  gl_FragColor = vec4(mix(sharp, blur, k), 1.0);
}
