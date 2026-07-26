// DoF pass 1: half-res downsample of the scene + circle-of-confusion in
// alpha. CoC is signed (behind focus positive) and scaled into UV units by
// uMaxCoc. Depth comes from the scene RT's DepthTexture.

uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform float uFocus;
uniform float uMaxCoc;
uniform vec2 uNearFar;

varying vec2 vUv;

float viewDist(float z) {
  // three.js perspectiveDepthToViewZ
  return (uNearFar.x * uNearFar.y) / (uNearFar.y - z * (uNearFar.y - uNearFar.x));
}

void main() {
  vec3 c = texture2D(tScene, vUv).rgb;
  float z = texture2D(tDepth, vUv).x;
  float dist = viewDist(z);
  float coc = clamp((dist - uFocus) / max(uFocus, 1.0), -1.0, 1.0) * uMaxCoc;
  gl_FragColor = vec4(c, coc);
}
