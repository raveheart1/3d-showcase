// Block-break particle vertex shader — physics-less: the whole trajectory is
// a closed-form function of particle age (origin + v*t + g*t²/2), so a burst
// is one Points draw with zero per-frame CPU work. One shared material for
// all bursts: uElapsed is global, aT0 is the burst's start time.

attribute vec3 aVel;
attribute vec3 aColor;
attribute float aT0;

uniform float uElapsed;
uniform float uLife;
uniform float uPixelScale;

varying vec3 vColor;
varying float vFade;

void main() {
  float age = max(0.0, uElapsed - aT0);
  vec3 pos = position + aVel * age + vec3(0.0, -14.0, 0.0) * (age * age * 0.5);
  vColor = aColor;
  vFade = clamp(1.0 - age / uLife, 0.0, 1.0);
  vec4 mv = viewMatrix * modelMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uPixelScale / max(0.5, -mv.z), 1.0, 24.0);
}
