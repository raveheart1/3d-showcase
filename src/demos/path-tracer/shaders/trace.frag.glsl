// Progressive path tracer — modified Cornell box in a single fragment pass.
//
// One invocation adds uSpp fresh samples per pixel and folds them into uPrev
// as a running mean in linear HDR (RGBA32F, NEAREST, texel-exact):
//   out = mix(prev, cur, uSpp / (uAccum + uSpp))
// The CPU side zeroes uAccum on every invalidating event (camera move, param
// edit, resize, quality change) — there is exactly one invalidate() path.
//
// RNG: PCG (RXS-M-XS integer hash) seeded from (pixelCoord, frameIndex *
// spp + sampleIndex). Every draw advances the state, so bounce index and
// sample dimension fold into the sequence. Explicitly NOT
// fract(sin(dot(uv, vec2(12.9898, 78.233))) * 43758.5453) — the rng debug
// toggle renders the raw stream and must look like band-free TV static.
//
// Transport: Lambertian (cosine-weighted hemisphere), GGX metal (VNDF
// importance sampling, Smith height-correlated masking-shadowing, Schlick
// Fresnel), smooth dielectric (exact unpolarized Fresnel reflect/refract
// choice, Beer–Lambert absorption through the medium). Next-event estimation
// at every diffuse/rough bounce, MIS-combined with BSDF sampling (power
// heuristic, beta = 2). BSDF rays that hit the light are weighted by the MIS
// factor; full emission only for camera rays and right after specular
// (glass) events. Russian roulette after bounce 4.

#include <constants>

varying vec2 vUv;

uniform sampler2D uPrev;
uniform int uAccum;   // samples already accumulated in uPrev
uniform int uSpp;     // samples to add this frame (1..SPP_CAP)
uniform int uSeed;    // extra decorrelator (the rng debug view animates it)
uniform int uDebugRng;

uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uAperture;  // thin-lens radius, world units
uniform float uFocusDist; // focus point distance along each view ray

uniform vec3 uLamPos;
uniform vec3 uLamColor;
uniform vec3 uMetPos;
uniform vec3 uMetColor;
uniform float uMetRough;
uniform vec3 uGlaPos;
uniform vec3 uGlaColor;
uniform float uGlaDensity;
uniform vec3 uBoxPos;
uniform float uBoxAngle; // radians about +Y
uniform vec3 uBoxColor;
uniform float uLightHalf;
uniform vec3 uLightEmit;

#ifndef MAX_BOUNCES
#define MAX_BOUNCES 8
#endif

const float LAM_R = 0.29;
const float MET_R = 0.26;
const float GLA_R = 0.29;
const float BOX_H = 0.26;
const float LIGHT_Y = 0.999;
const float GLASS_IOR = 1.5;
const float EPS = 1e-4;
const int SPP_CAP = 8;

const vec3 WALL_WHITE = vec3(0.725, 0.710, 0.680);
const vec3 WALL_RED = vec3(0.630, 0.065, 0.050);
const vec3 WALL_GREEN = vec3(0.140, 0.450, 0.091);

const int M_WHITE = 0;
const int M_RED = 1;
const int M_GREEN = 2;
const int M_LAMBERT = 3;
const int M_METAL = 4;
const int M_GLASS = 5;
const int M_BOX = 6;
const int M_LIGHT = 7;

/* ---------------------------------- rng ---------------------------------- */

uint pcgNext(inout uint state) {
  state = state * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

float rnd(inout uint s) {
  return float(pcgNext(s)) * (1.0 / 4294967296.0);
}

vec2 rnd2(inout uint s) {
  return vec2(rnd(s), rnd(s));
}

uint seedRng(uvec2 pixel, int sampleIndex, int seedMix) {
  uint h = pixel.x * 0xA511E9B3u ^ pixel.y * 0x63D83595u ^
           uint(sampleIndex) * 0x9E3779B9u ^ uint(seedMix) * 0x85EBCA6Bu;
  // two warm-up rounds avalanche away any seed correlation
  pcgNext(h);
  pcgNext(h);
  return h;
}

/* ------------------------------ intersection ------------------------------ */

struct Hit {
  float t;
  vec3 n;
  int mat;
};

float iSphere(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float cc = dot(oc, oc) - r * r;
  float h = b * b - cc;
  if (h < 0.0) return -1.0;
  h = sqrt(h);
  float t = -b - h;
  if (t < EPS) t = -b + h; // inside: take the far root
  return t > EPS ? t : -1.0;
}

// slab test against the box rotated about +Y; world normal via out param
float iBox(vec3 ro, vec3 rd, out vec3 n) {
  float ca = cos(uBoxAngle);
  float sa = sin(uBoxAngle);
  vec3 rol = ro - uBoxPos;
  vec3 rdl = rd;
  rol.xz = mat2(ca, sa, -sa, ca) * rol.xz; // R(-angle): world -> local
  rdl.xz = mat2(ca, sa, -sa, ca) * rdl.xz;
  vec3 inv = 1.0 / rdl;
  vec3 t0 = (-vec3(BOX_H) - rol) * inv;
  vec3 t1 = (vec3(BOX_H) - rol) * inv;
  vec3 tmin = min(t0, t1);
  vec3 tmax = max(t0, t1);
  float tn = max(max(tmin.x, tmin.y), tmin.z);
  float tf = min(min(tmax.x, tmax.y), tmax.z);
  if (tn > tf || tf < EPS) return -1.0;
  float t = tn > EPS ? tn : tf;
  vec3 pl = rol + rdl * t;
  vec3 a = abs(pl) / BOX_H;
  vec3 nl;
  if (a.x > a.y && a.x > a.z) nl = vec3(sign(pl.x), 0.0, 0.0);
  else if (a.y > a.z) nl = vec3(0.0, sign(pl.y), 0.0);
  else nl = vec3(0.0, 0.0, sign(pl.z));
  n = nl;
  n.xz = mat2(ca, -sa, sa, ca) * n.xz; // R(+angle): local -> world
  return t;
}

// quad area light in the ceiling, emissive from below only
float iLight(vec3 ro, vec3 rd) {
  if (rd.y < EPS) return -1.0;
  float t = (LIGHT_Y - ro.y) / rd.y;
  if (t < EPS) return -1.0;
  vec2 p = ro.xz + rd.xz * t;
  if (abs(p.x) > uLightHalf || abs(p.y) > uLightHalf) return -1.0;
  return t;
}

// five box walls (front z = +1 is open); folds into the best-so-far hit
void iWalls(vec3 ro, vec3 rd, inout float best, inout int mat, inout vec3 n) {
  float t;
  vec2 p;
  t = (-1.0 - ro.x) / rd.x; // left, red
  if (t > EPS && t < best) {
    p = ro.yz + rd.yz * t;
    if (abs(p.x) < 1.0 && abs(p.y) < 1.0) { best = t; mat = M_RED; n = vec3(1.0, 0.0, 0.0); }
  }
  t = (1.0 - ro.x) / rd.x; // right, green
  if (t > EPS && t < best) {
    p = ro.yz + rd.yz * t;
    if (abs(p.x) < 1.0 && abs(p.y) < 1.0) { best = t; mat = M_GREEN; n = vec3(-1.0, 0.0, 0.0); }
  }
  t = (-1.0 - ro.y) / rd.y; // floor
  if (t > EPS && t < best) {
    p = ro.xz + rd.xz * t;
    if (abs(p.x) < 1.0 && abs(p.y) < 1.0) { best = t; mat = M_WHITE; n = vec3(0.0, 1.0, 0.0); }
  }
  t = (1.0 - ro.y) / rd.y; // ceiling
  if (t > EPS && t < best) {
    p = ro.xz + rd.xz * t;
    if (abs(p.x) < 1.0 && abs(p.y) < 1.0) { best = t; mat = M_WHITE; n = vec3(0.0, -1.0, 0.0); }
  }
  t = (-1.0 - ro.z) / rd.z; // back
  if (t > EPS && t < best) {
    p = ro.xy + rd.xy * t;
    if (abs(p.x) < 1.0 && abs(p.y) < 1.0) { best = t; mat = M_WHITE; n = vec3(0.0, 0.0, 1.0); }
  }
}

bool intersectScene(vec3 ro, vec3 rd, out Hit h) {
  h.t = 1e30;
  h.mat = -1;
  h.n = vec3(0.0, 1.0, 0.0);
  iWalls(ro, rd, h.t, h.mat, h.n);
  float t = iLight(ro, rd);
  if (t > 0.0 && t < h.t) { h.t = t; h.mat = M_LIGHT; h.n = vec3(0.0, -1.0, 0.0); }
  t = iSphere(ro, rd, uLamPos, LAM_R);
  if (t > 0.0 && t < h.t) { h.t = t; h.mat = M_LAMBERT; h.n = (ro + rd * t - uLamPos) / LAM_R; }
  t = iSphere(ro, rd, uMetPos, MET_R);
  if (t > 0.0 && t < h.t) { h.t = t; h.mat = M_METAL; h.n = (ro + rd * t - uMetPos) / MET_R; }
  t = iSphere(ro, rd, uGlaPos, GLA_R);
  if (t > 0.0 && t < h.t) { h.t = t; h.mat = M_GLASS; h.n = (ro + rd * t - uGlaPos) / GLA_R; }
  vec3 bn;
  t = iBox(ro, rd, bn);
  if (t > 0.0 && t < h.t) { h.t = t; h.mat = M_BOX; h.n = bn; }
  return h.mat >= 0;
}

// Shadow-ray transmittance: opaque blockers return black; the glass sphere
// attenuates by Beer–Lambert along the chord (a flat 0.92 folds the two
// Fresnel interfaces). Occluders behind the glass exit are not re-tested —
// a documented single-object approximation.
vec3 lightVisibility(vec3 ro, vec3 rd, float maxT) {
  Hit h;
  if (!intersectScene(ro, rd, h) || h.t > maxT) return vec3(1.0);
  if (h.mat == M_GLASS) {
    vec3 oc = ro - uGlaPos;
    float b = dot(oc, rd);
    float cc = dot(oc, oc) - GLA_R * GLA_R;
    float hh = sqrt(max(b * b - cc, 0.0));
    float chord = max(-b + hh - max(-b - hh, 0.0), 0.0);
    vec3 sigma = (vec3(1.0) - uGlaColor) * uGlaDensity;
    return exp(-sigma * chord) * 0.92;
  }
  return vec3(0.0);
}

/* --------------------------------- sampling ------------------------------- */

mat3 basisFrom(vec3 n) {
  vec3 t = normalize(cross(abs(n.y) < 0.999 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), n));
  return mat3(t, cross(n, t), n);
}

// cosine-weighted hemisphere, z-up local frame
vec3 cosineSample(vec2 u) {
  float r = sqrt(u.x);
  float phi = TAU * u.y;
  return vec3(r * cos(phi), r * sin(phi), sqrt(max(0.0, 1.0 - u.x)));
}

// Shirley–Chiu concentric map: unit square -> unit disk, no rejection
vec2 concentricDisk(vec2 u) {
  vec2 o = u * 2.0 - 1.0;
  if (o == vec2(0.0)) return vec2(0.0);
  float r;
  float theta;
  if (abs(o.x) > abs(o.y)) {
    r = o.x;
    theta = (PI * 0.25) * (o.y / o.x);
  } else {
    r = o.y;
    theta = (PI * 0.5) - (PI * 0.25) * (o.x / o.y);
  }
  return r * vec2(cos(theta), sin(theta));
}

float ggxD(float nh, float a2) {
  float d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d);
}

float smithLambda(float nv, float a2) {
  float tan2 = (1.0 - nv * nv) / max(nv * nv, 1e-6);
  return 0.5 * (sqrt(1.0 + a2 * tan2) - 1.0);
}

vec3 schlick(float c, vec3 f0) {
  float m = clamp(1.0 - c, 0.0, 1.0);
  float m2 = m * m;
  return f0 + (vec3(1.0) - f0) * (m2 * m2 * m);
}

// Heitz, "Sampling the GGX Distribution of Visible Normals" (isotropic).
// ve = view direction in the local (normal = +z) frame.
vec3 sampleVndf(vec3 ve, float alpha, vec2 u) {
  vec3 vh = normalize(vec3(alpha * ve.x, alpha * ve.y, ve.z));
  float lensq = vh.x * vh.x + vh.y * vh.y;
  vec3 t1 = lensq > 1e-9 ? vec3(-vh.y, vh.x, 0.0) * inversesqrt(lensq) : vec3(1.0, 0.0, 0.0);
  vec3 t2 = cross(vh, t1);
  float r = sqrt(u.x);
  float phi = TAU * u.y;
  float a = r * cos(phi);
  float b = r * sin(phi);
  float s = 0.5 * (1.0 + vh.z);
  b = (1.0 - s) * sqrt(max(0.0, 1.0 - a * a)) + s * b;
  vec3 nh = a * t1 + b * t2 + sqrt(max(0.0, 1.0 - a * a - b * b)) * vh;
  return normalize(vec3(alpha * nh.x, alpha * nh.y, max(nh.z, 0.0)));
}

float pow2(float x) { return x * x; }
float lightArea() { return 4.0 * uLightHalf * uLightHalf; }

/* --------------------------------- transport ------------------------------ */

vec3 tracePath(vec3 ro, vec3 rd, inout uint rng) {
  vec3 L = vec3(0.0);
  vec3 throughput = vec3(1.0);
  bool specular = true; // the camera ray counts as specular
  bool insideGlass = false;
  float bsdfPdf = 0.0; // pdf of the BSDF sample that produced rd

  for (int b = 0; b < MAX_BOUNCES; b++) {
    Hit hit;
    if (!intersectScene(ro, rd, hit)) break; // open front: no environment

    if (insideGlass) {
      vec3 sigma = (vec3(1.0) - uGlaColor) * uGlaDensity;
      throughput *= exp(-sigma * hit.t); // Beer–Lambert through the medium
    }

    vec3 p = ro + rd * hit.t;
    vec3 ng = hit.n;

    if (hit.mat == M_LIGHT) {
      float cosL = max(rd.y, 0.0); // dot(-rd, lightNormal)
      if (specular) {
        L += throughput * uLightEmit;
      } else if (cosL > 0.0) {
        float lightPdf = (hit.t * hit.t) / (cosL * lightArea());
        float w = pow2(bsdfPdf) / (pow2(bsdfPdf) + pow2(lightPdf));
        L += throughput * uLightEmit * w;
      }
      break;
    }

    // shading normal faces the incoming ray
    vec3 n = dot(ng, rd) < 0.0 ? ng : -ng;

    if (hit.mat == M_GLASS) {
      // smooth dielectric: exact unpolarized Fresnel picks reflect/refract
      float eta = insideGlass ? GLASS_IOR : 1.0 / GLASS_IOR; // ni / nt
      float cosI = clamp(dot(-rd, n), 0.0, 1.0);
      float k = 1.0 - eta * eta * (1.0 - cosI * cosI);
      float fres = 1.0; // total internal reflection
      vec3 refr = vec3(0.0);
      if (k > 0.0) {
        refr = refract(rd, n, eta);
        float cosT = sqrt(k);
        float rs = (eta * cosI - cosT) / (eta * cosI + cosT);
        float rp = (cosI - eta * cosT) / (cosI + eta * cosT);
        fres = 0.5 * (rs * rs + rp * rp);
      }
      if (rnd(rng) < fres) {
        rd = reflect(rd, n);
      } else {
        rd = refr;
        insideGlass = !insideGlass;
      }
      ro = p + ng * (dot(rd, ng) > 0.0 ? EPS : -EPS);
      specular = true;
    } else {
      vec3 alb;
      if (hit.mat == M_RED) alb = WALL_RED;
      else if (hit.mat == M_GREEN) alb = WALL_GREEN;
      else if (hit.mat == M_LAMBERT) alb = uLamColor;
      else if (hit.mat == M_METAL) alb = uMetColor;
      else if (hit.mat == M_BOX) alb = uBoxColor;
      else alb = WALL_WHITE;

      bool metal = hit.mat == M_METAL;
      vec3 wi = -rd;
      float nv = clamp(dot(n, wi), 1e-6, 1.0);
      float alpha = max(uMetRough, 0.02);
      alpha *= alpha;
      float a2 = alpha * alpha;
      vec3 x = p + ng * (dot(ng, wi) > 0.0 ? EPS : -EPS);

      // ---- next-event estimation: one light sample, MIS (power, beta=2)
      {
        vec2 lu = rnd2(rng);
        vec3 lp = vec3((lu.x * 2.0 - 1.0) * uLightHalf, LIGHT_Y, (lu.y * 2.0 - 1.0) * uLightHalf);
        vec3 toL = lp - x;
        float dist2 = dot(toL, toL);
        float dist = sqrt(dist2);
        vec3 wl = toL / dist;
        float cosS = dot(n, wl);
        float cosL = wl.y; // dot(-wl, lightNormal)
        if (cosS > 0.0 && cosL > 0.0) {
          float lightPdf = dist2 / (cosL * lightArea()); // solid-angle measure
          vec3 vis = lightVisibility(x, wl, dist - 2.0 * EPS);
          if (vis.r + vis.g + vis.b > 0.0) {
            vec3 fcos; // bsdf * |n.wl|
            float bsdf; // bsdf pdf in solid-angle measure
            if (!metal) {
              fcos = alb * (cosS * INV_PI);
              bsdf = cosS * INV_PI;
            } else {
              vec3 h = normalize(wi + wl);
              float nh = clamp(dot(n, h), 0.0, 1.0);
              float ih = dot(wi, h);
              float D = ggxD(nh, a2);
              float lI = smithLambda(nv, a2);
              float lO = smithLambda(cosS, a2);
              float G1 = 1.0 / (1.0 + lI);
              float G2 = 1.0 / (1.0 + lI + lO);
              vec3 F = schlick(ih, alb);
              fcos = F * (D * G2 / (4.0 * nv));
              bsdf = ih > 0.0 ? G1 * D / (4.0 * nv) : 0.0;
            }
            float w = pow2(lightPdf) / (pow2(lightPdf) + pow2(bsdf));
            L += throughput * fcos * vis * uLightEmit * (w / lightPdf);
          }
        }
      }

      // ---- BSDF sampling (the direction that continues the path)
      if (!metal) {
        mat3 B = basisFrom(n);
        rd = B * cosineSample(rnd2(rng));
        throughput *= alb; // bsdf*cos/pdf cancels to albedo
        bsdfPdf = clamp(dot(n, rd), 0.0, 1.0) * INV_PI;
      } else {
        mat3 B = basisFrom(n);
        vec3 wiL = vec3(dot(B[0], wi), dot(B[1], wi), dot(B[2], wi));
        vec3 h = B * sampleVndf(wiL, alpha, rnd2(rng));
        float ih = clamp(dot(wi, h), 0.0, 1.0);
        vec3 wo = reflect(rd, h);
        float cosO = dot(n, wo);
        if (cosO <= 0.0 || ih <= 0.0) break; // sampled below the hemisphere
        float nh = clamp(dot(n, h), 0.0, 1.0);
        float D = ggxD(nh, a2);
        float lI = smithLambda(nv, a2);
        float lO = smithLambda(cosO, a2);
        float G1 = 1.0 / (1.0 + lI);
        float G2 = 1.0 / (1.0 + lI + lO);
        vec3 F = schlick(ih, alb);
        throughput *= F * (G2 / G1); // VNDF estimator weight
        bsdfPdf = G1 * D / (4.0 * nv);
        rd = wo;
      }
      ro = x;
      specular = false;
    }

    // russian roulette after bounce 4
    if (b >= 4) {
      float ps = clamp(max(throughput.r, max(throughput.g, throughput.b)), 0.05, 0.95);
      if (rnd(rng) > ps) break;
      throughput /= ps;
    }
  }
  return L;
}

void cameraRay(uvec2 pix, inout uint rng, out vec3 ro, out vec3 rd) {
  vec2 jitter = rnd2(rng) - 0.5;
  vec2 res = vec2(textureSize(uPrev, 0));
  vec2 ndc = ((vec2(pix) + 0.5 + jitter) / res) * 2.0 - 1.0;
  rd = normalize(uCamFwd + uTanHalfFov * (ndc.x * uAspect * uCamRight + ndc.y * uCamUp));
  ro = uCamPos;
  if (uAperture > 0.0) {
    // thin lens: jitter the origin over a concentric-mapped aperture disk
    vec2 disk = concentricDisk(rnd2(rng)) * uAperture;
    vec3 focus = ro + rd * uFocusDist;
    ro += uCamRight * disk.x + uCamUp * disk.y;
    rd = normalize(focus - ro);
  }
}

/* ---------------------------------- main ---------------------------------- */

void main() {
  uvec2 pix = uvec2(gl_FragCoord.xy);

  if (uDebugRng == 1) {
    // raw RNG stream, no accumulation — must be band-free TV static
    uint drng = seedRng(pix, uSeed, 0x5bd1e995);
    gl_FragColor = vec4(rnd(drng), rnd(drng), rnd(drng), 1.0);
    return;
  }

  vec3 acc = vec3(0.0);
  for (int s = 0; s < SPP_CAP; s++) {
    if (s >= uSpp) break;
    uint rng = seedRng(pix, uAccum + s, 0);
    vec3 ro;
    vec3 rd;
    cameraRay(pix, rng, ro, rd);
    vec3 L = tracePath(ro, rd, rng);
    // one NaN permanently poisons a running mean — clamp non-finite to zero
    if (any(isnan(L)) || any(isinf(L))) L = vec3(0.0);
    // firefly clamp, kept well above the light emission
    float lumClamp = max(48.0, 2.0 * max(uLightEmit.r, max(uLightEmit.g, uLightEmit.b)));
    L = clamp(L, vec3(0.0), vec3(lumClamp));
    acc += L;
  }
  vec3 cur = acc / float(uSpp);
  vec3 prev = texelFetch(uPrev, ivec2(pix), 0).rgb;
  float w = float(uSpp) / float(uAccum + uSpp);
  gl_FragColor = vec4(mix(prev, cur, w), 1.0);
}
