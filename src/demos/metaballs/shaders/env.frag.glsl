// Environment dome for the metaballs demo — a huge BackSide sphere shaded
// procedurally: indigo zenith → teal horizon → near-black ground, a warm sun
// disc + glow, two cool "softbox" blobs and a hash-based star sprinkle.
// Baked into the chrome cubemap at init and rendered into the glass
// background RT every frame.
#include <hash>

varying vec3 vWorldPos;

void main() {
  vec3 d = normalize(vWorldPos - cameraPosition);

  // sky / ground gradient
  vec3 zenith = vec3(0.035, 0.05, 0.14);
  vec3 horizon = vec3(0.10, 0.22, 0.30);
  vec3 ground = vec3(0.012, 0.014, 0.02);
  float skyMix = smoothstep(-0.06, 0.55, d.y);
  vec3 col = mix(horizon, zenith, skyMix);
  col = mix(ground, col, smoothstep(-0.25, 0.02, d.y));
  // thin bright seam right at the horizon — chrome picks this up nicely
  col += vec3(0.35, 0.55, 0.65) * (1.0 - smoothstep(0.0, 0.045, abs(d.y + 0.02)));

  // sun: tight disc + wide warm glow
  vec3 sunDir = normalize(vec3(0.55, 0.38, 0.62));
  float sd = max(dot(d, sunDir), 0.0);
  col += vec3(1.0, 0.75, 0.45) * (pow(sd, 900.0) * 6.0 + pow(sd, 24.0) * 0.28);

  // two cool softboxes opposite the sun (reflection interest on the dark side)
  float b1 = max(dot(d, normalize(vec3(-0.7, 0.5, -0.4))), 0.0);
  col += vec3(0.25, 0.45, 0.9) * pow(b1, 18.0) * 0.9;
  float b2 = max(dot(d, normalize(vec3(-0.15, -0.4, 0.85))), 0.0);
  col += vec3(0.9, 0.35, 0.55) * pow(b2, 30.0) * 0.5;

  // stars: deterministic hash sparkle, sky only
  vec3 cell = floor(d * 160.0);
  float star = step(0.9985, hash13(cell));
  col += vec3(0.9, 0.95, 1.0) * star * smoothstep(0.05, 0.3, d.y);

  gl_FragColor = vec4(col, 1.0);
}
