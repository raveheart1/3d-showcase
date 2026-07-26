// Tonemapping + the single sRGB output transform.
// acesFilmic: rational fit to the ACES RRT/ODT reference curve
// (fit coefficients a..e as published by S. Hill / K. Narkowicz).

vec3 acesFilmic(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 reinhard(vec3 x) {
  return x / (vec3(1.0) + x);
}

// linear [0,1] -> sRGB [0,1], exact piecewise definition
vec3 linearToSrgb(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
