// Headlight glow: one camera-facing billboard at each car's head position.
// Fades out when seen from behind (headlights face forward) via aDir.

attribute vec3 aHead;
attribute vec2 aDir;
attribute float aBright;

uniform vec3 uCamPos;

varying vec2 vUv;
varying float vFace;

void main() {
  vUv = uv;
  vec3 toCam = uCamPos - aHead;
  float dist = length(toCam);
  vec3 fwd = toCam / max(dist, 1e-3);
  vec3 travel = normalize(vec3(aDir.x, 0.0, aDir.y));
  vFace = clamp(dot(-fwd, travel) * 1.5 + 0.3, 0.0, 1.0) * aBright;
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd));
  vec3 up = cross(fwd, right);
  vec3 wp = aHead + right * position.x * 1.7 + up * position.y * 0.9;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
