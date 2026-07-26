// Velocity pass of the GPGPU particle sim. Reads position/velocity state and
// the two morph-target textures, integrates all forces, writes new velocity
// (xyz) + preserved seed (w). Forces:
//   curl noise      — analytic curl of a 3-component simplex potential,
//                     central differences with eps = 0.0001 (three noise
//                     evals per potential sample, six samples per particle)
//   shape attract   — spring to the morphed target, per-particle stiffness
//   mouse repulsion — closest point on the unprojected pointer ray, 1/r^2
//   drag + optional gentle gravity
// Morph: target = mix(A, B, ease(local)), where `local` is the global morph
// progress delayed per particle by its seed — transitions flow as a wave.
#include <hash>
#include <noise>

uniform sampler2D uPositions;
uniform sampler2D uVelocities;
uniform sampler2D uTargetA;
uniform sampler2D uTargetB;
uniform float uDt;
uniform float uMorph; // global progress 0..1
uniform int uEase; // 0 linear, 1 smooth, 2 cubic in-out, 3 overshoot
uniform float uStagger; // per-particle delay spread, 0..0.95
uniform float uAttract; // spring stiffness, /s^2
uniform float uCurlAmp;
uniform float uCurlScale;
uniform float uCurlTime; // elapsed * curl speed
uniform float uDrag; // 1/s
uniform float uGravity; // 0/1
uniform vec3 uMouseOrigin; // pointer ray, in shape-local space
uniform vec3 uMouseDir;
uniform float uMouseStrength;
uniform float uMouseRadius;
uniform float uMouseActive; // 0/1

const uint CURL_SEED = 747u;

// 3-component noise potential; decorrelated offsets per component
vec3 potential(vec3 p) {
  return vec3(
    snoise3(p, CURL_SEED),
    snoise3(p + vec3(123.4, -56.7, 89.1), CURL_SEED),
    snoise3(p + vec3(-45.6, 23.4, -67.8), CURL_SEED)
  );
}

// curl of the potential by central differences (eps = 0.0001)
vec3 curlNoise(vec3 p) {
  const float e = 0.0001;
  vec3 dx = vec3(e, 0.0, 0.0);
  vec3 dy = vec3(0.0, e, 0.0);
  vec3 dz = vec3(0.0, 0.0, e);
  vec3 px0 = potential(p - dx);
  vec3 px1 = potential(p + dx);
  vec3 py0 = potential(p - dy);
  vec3 py1 = potential(p + dy);
  vec3 pz0 = potential(p - dz);
  vec3 pz1 = potential(p + dz);
  float cx = ((py1.z - py0.z) - (pz1.y - pz0.y)) / (2.0 * e);
  float cy = ((pz1.x - pz0.x) - (px1.z - px0.z)) / (2.0 * e);
  float cz = ((px1.y - px0.y) - (py1.x - px0.x)) / (2.0 * e);
  // the lib's snoise3 scales output by 32x, so its derivative is ~32x O(1) —
  // divide that back out to keep the curl field O(1) and uCurlAmp meaningful
  return vec3(cx, cy, cz) * (1.0 / 32.0);
}

float easeT(float t, int mode) {
  if (mode == 1) return t * t * (3.0 - 2.0 * t); // smoothstep
  if (mode == 2) return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) * 0.5;
  if (mode == 3) {
    float u = t - 1.0; // back-out, slight overshoot
    return 1.0 + 2.70158 * u * u * u + 1.70158 * u * u;
  }
  return t;
}

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uPositions, c, 0);
  vec4 V = texelFetch(uVelocities, c, 0);
  vec3 pos = P.xyz;
  vec3 vel = V.xyz;
  float seed = V.w;

  // per-particle morph progress: delayed by seed, spread uStagger
  float local = clamp(uMorph * (1.0 + uStagger) - seed * uStagger, 0.0, 1.0);
  float m = easeT(local, uEase);
  vec3 target = mix(texelFetch(uTargetA, c, 0).xyz, texelFetch(uTargetB, c, 0).xyz, m);

  vec3 acc = vec3(0.0);

  // curl noise, slowly flowing through noise space
  if (uCurlAmp > 0.0) {
    vec3 q = pos * uCurlScale + vec3(0.31, 0.17, 0.23) * uCurlTime;
    acc += uCurlAmp * curlNoise(q);
  }

  // spring to the morphed target; stiffness varies per particle via seed
  float stiff = uAttract * (0.35 + 1.3 * seed);
  acc += stiff * (target - pos);

  // pointer repulsion: closest point on the ray, 1/r^2 within radius
  if (uMouseActive > 0.5) {
    float t = max(dot(pos - uMouseOrigin, uMouseDir), 0.0);
    vec3 d = pos - (uMouseOrigin + uMouseDir * t);
    float r2 = dot(d, d);
    float r = sqrt(r2);
    float mask = 1.0 - smoothstep(uMouseRadius * 0.2, uMouseRadius, r);
    acc += (d / max(r, 1e-3)) * (uMouseStrength * mask / (r2 + 0.02));
  }

  acc.y -= uGravity * 0.4;

  vel += acc * uDt;
  vel *= 1.0 / (1.0 + uDt * uDrag);

  // safety clamp: interactive extremes should fray, never explode
  float sp = length(vel);
  if (sp > 9.0) vel *= 9.0 / sp;

  gl_FragColor = vec4(vel, seed);
}
