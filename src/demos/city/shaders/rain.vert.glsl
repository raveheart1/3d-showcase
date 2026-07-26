// GPU rain: 20k instanced velocity-aligned streaks, fully stateless in the
// vertex shader — drops live in a box that wraps around the camera
// (world-locked via mod), so there is no per-frame CPU work and no popping
// when the camera moves. uCount hides a fraction for the intensity slider.

attribute vec4 aDrop; // base xyz + fall speed
attribute vec3 aRand; // (hash, length, wobble)

uniform vec3 uCamPos;
uniform vec3 uBox;
uniform vec2 uWind;
uniform float uTime;
uniform float uCount;

varying vec2 vUv;
varying float vFade;

void main() {
  vUv = uv;
  float h = aRand.x;
  if (h > uCount) {
    gl_Position = vec4(3.0, 3.0, 3.0, 1.0);
    vFade = 0.0;
    return;
  }
  vec3 vel = vec3(uWind.x, -aDrop.w, uWind.y);
  vec3 p = aDrop.xyz + vel * uTime;
  p = uCamPos + mod(p - uCamPos, uBox) - uBox * 0.5;

  vec3 toCam = uCamPos - p;
  float dist = length(toCam);
  vec3 vdir = normalize(vel);
  vec3 right = normalize(cross(vdir, toCam / max(dist, 1e-3)));
  float len = aRand.y;
  float wdt = 0.016 + aRand.z * 0.02;
  vec3 wp = p + right * (position.x * wdt) + vdir * (position.y * len);

  float radial = distance(p.xz, uCamPos.xz);
  vFade = (1.0 - smoothstep(uBox.x * 0.32, uBox.x * 0.5, radial)) * smoothstep(0.4, 3.0, dist);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
