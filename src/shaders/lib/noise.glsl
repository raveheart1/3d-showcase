// Simplex noise 2D/3D from the mathematical description: skew input space to
// locate the simplex cell, sum quartic radial kernels * gradient dot products
// at the corners, normalize. GPU twin of src/shared/noise.ts.
// Requires: #include <hash>

const float S_F2 = 0.36602540378443865; // (sqrt(3)-1)/2
const float S_G2 = 0.21132486540518713; // (3-sqrt(3))/6

const vec2 S_GRAD2[8] = vec2[8](
  vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
  vec2(0.70710678, 0.70710678), vec2(-0.70710678, 0.70710678),
  vec2(0.70710678, -0.70710678), vec2(-0.70710678, -0.70710678)
);

// output ~[-1, 1]
float snoise2(vec2 v, uint seed) {
  float skew = (v.x + v.y) * S_F2;
  vec2 cell = floor(v + skew);
  ivec2 i = ivec2(cell);
  float unskew = (cell.x + cell.y) * S_G2;
  vec2 d0 = v - (cell - unskew);

  ivec2 o = d0.x > d0.y ? ivec2(1, 0) : ivec2(0, 1);
  vec2 d1 = d0 - vec2(o) + S_G2;
  vec2 d2 = d0 - 1.0 + 2.0 * S_G2;

  float n = 0.0;
  float t = 0.5 - dot(d0, d0);
  if (t > 0.0) {
    vec2 g = S_GRAD2[ihash3(ivec3(i, 0), seed) & 7u];
    t *= t;
    n += t * t * dot(g, d0);
  }
  t = 0.5 - dot(d1, d1);
  if (t > 0.0) {
    vec2 g = S_GRAD2[ihash3(ivec3(i + o, 0), seed) & 7u];
    t *= t;
    n += t * t * dot(g, d1);
  }
  t = 0.5 - dot(d2, d2);
  if (t > 0.0) {
    vec2 g = S_GRAD2[ihash3(ivec3(i + 1, 0), seed) & 7u];
    t *= t;
    n += t * t * dot(g, d2);
  }
  return 70.0 * n;
}

const vec3 S_GRAD3[12] = vec3[12](
  vec3(0.70710678, 0.70710678, 0.0), vec3(-0.70710678, 0.70710678, 0.0),
  vec3(0.70710678, -0.70710678, 0.0), vec3(-0.70710678, -0.70710678, 0.0),
  vec3(0.70710678, 0.0, 0.70710678), vec3(-0.70710678, 0.0, 0.70710678),
  vec3(0.70710678, 0.0, -0.70710678), vec3(-0.70710678, 0.0, -0.70710678),
  vec3(0.0, 0.70710678, 0.70710678), vec3(0.0, -0.70710678, 0.70710678),
  vec3(0.0, 0.70710678, -0.70710678), vec3(0.0, -0.70710678, -0.70710678)
);

// output ~[-1, 1]
float snoise3(vec3 v, uint seed) {
  float skew = (v.x + v.y + v.z) * (1.0 / 3.0);
  vec3 cell = floor(v + skew);
  ivec3 i = ivec3(cell);
  float unskew = (cell.x + cell.y + cell.z) * (1.0 / 6.0);
  vec3 d0 = v - (cell - unskew);

  ivec3 o1;
  ivec3 o2;
  if (d0.x >= d0.y) {
    if (d0.y >= d0.z)      { o1 = ivec3(1, 0, 0); o2 = ivec3(1, 1, 0); }
    else if (d0.x >= d0.z) { o1 = ivec3(1, 0, 0); o2 = ivec3(1, 0, 1); }
    else                   { o1 = ivec3(0, 0, 1); o2 = ivec3(1, 0, 1); }
  } else {
    if (d0.y < d0.z)       { o1 = ivec3(0, 0, 1); o2 = ivec3(0, 1, 1); }
    else if (d0.x < d0.z)  { o1 = ivec3(0, 1, 0); o2 = ivec3(0, 1, 1); }
    else                   { o1 = ivec3(0, 1, 0); o2 = ivec3(1, 1, 0); }
  }

  vec3 d1 = d0 - vec3(o1) + 1.0 / 6.0;
  vec3 d2 = d0 - vec3(o2) + 2.0 / 6.0;
  vec3 d3 = d0 - 1.0 + 3.0 / 6.0;

  float n = 0.0;
  float t = 0.6 - dot(d0, d0);
  if (t > 0.0) {
    vec3 g = S_GRAD3[ihash3(i, seed) % 12u];
    t *= t;
    n += t * t * dot(g, d0);
  }
  t = 0.6 - dot(d1, d1);
  if (t > 0.0) {
    vec3 g = S_GRAD3[ihash3(i + o1, seed) % 12u];
    t *= t;
    n += t * t * dot(g, d1);
  }
  t = 0.6 - dot(d2, d2);
  if (t > 0.0) {
    vec3 g = S_GRAD3[ihash3(i + o2, seed) % 12u];
    t *= t;
    n += t * t * dot(g, d2);
  }
  t = 0.6 - dot(d3, d3);
  if (t > 0.0) {
    vec3 g = S_GRAD3[ihash3(i + 1, seed) % 12u];
    t *= t;
    n += t * t * dot(g, d3);
  }
  return 32.0 * n;
}

float sfbm3(vec3 p, int octaves, float lacunarity, float gain, uint seed) {
  float amp = 1.0;
  float sum = 0.0;
  float norm = 0.0;
  for (int o = 0; o < 16; o++) {
    if (o >= octaves) break;
    sum += amp * snoise3(p + vec3(float(o) * 13.13, float(o) * -3.3, float(o) * 7.77), seed);
    norm += amp;
    amp *= gain;
    p *= lacunarity;
  }
  return norm > 0.0 ? sum / norm : 0.0;
}
