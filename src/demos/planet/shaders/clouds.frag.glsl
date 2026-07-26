// Cloud shell at 1.008x. Alpha from 3-octave FBM with a coverage threshold;
// cheap self-shadowing from a second density sample offset toward the sun.
// The shell rotates slightly faster than the planet (mesh-side).
uniform float uCoverage;
uniform vec3 uSunLocal; // sun direction in cloud-shell local space
uniform vec3 uSunDir;
uniform float uSunI;
uniform vec3 uBetaR;
uniform float uBetaM;

varying vec3 vWorldPos;
varying vec3 vLocalDir;

#include <hash>
#include <noise>
#include "./common.glsl"

void main() {
  vec3 p = vLocalDir * 3.4;
  float density = sfbm3(p, 3, 2.15, 0.55, 5u) * 0.5 + 0.5;
  // shadow sample: denser toward the sun -> darker underside
  float toward = sfbm3(p + uSunLocal * 0.09, 3, 2.15, 0.55, 5u) * 0.5 + 0.5;

  float th = 1.0 - uCoverage * 0.85;
  float alpha = smoothstep(th, th + 0.28, density);
  if (alpha < 0.003) discard;

  float shade = clamp(1.0 - max(toward - density, 0.0) * 6.0, 0.35, 1.0);
  float ndl = dot(normalize(vWorldPos), uSunDir);
  float day = smoothstep(-0.3, 0.35, ndl);
  vec3 sunCol = sunTransmittance(ndl, uBetaR, uBetaM);
  vec3 col = vec3(1.0, 0.99, 0.97) * (0.015 + day * shade * uSunI * 0.085 * sunCol);

  gl_FragColor = vec4(col, alpha * (0.12 + 0.88 * day) * 0.9);
}
