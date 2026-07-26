// Expanding ring ripples on wet surfaces: instanced flat quads at hashed
// road positions; the ring radius/fade are a function of time only.

attribute vec4 aRip; // (x, y, z, phase offset)
attribute vec2 aRip2; // (max radius, rate)

uniform float uTime;
uniform float uRipCount;

varying vec2 vUv;
varying float vPhase;
varying float vOn;

void main() {
  vUv = uv;
  float h = fract(aRip.w * 7.31);
  vOn = step(h, uRipCount);
  float ph = fract(uTime * aRip2.y + aRip.w);
  vPhase = ph;
  float scale = mix(0.1, aRip2.x, ph) * vOn;
  vec3 wp = aRip.xyz + vec3(position.x * scale, 0.0, position.z * scale);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
