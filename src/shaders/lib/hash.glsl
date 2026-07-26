// Integer avalanche hashing (murmur-style finalizer) + float conveniences.
// Deterministic; used for gradients, grain, jitter.

uint ihash3(ivec3 p, uint seed) {
  uint h = uint(p.x) * 0x27d4eb2du ^ uint(p.y) * 0x165667b1u ^ uint(p.z) * 0x1b873593u ^
           seed * 0x9e3779b1u;
  h ^= h >> 15u;
  h *= 0x85ebca6bu;
  h ^= h >> 13u;
  h *= 0xc2b2ae35u;
  h ^= h >> 16u;
  return h;
}

float hash11(float p) {
  uint h = ihash3(ivec3(floatBitsToInt(p), 0, 0), 0u);
  return float(h) * (1.0 / 4294967296.0);
}

float hash12(vec2 p) {
  uint h = ihash3(ivec3(floatBitsToInt(p.x), floatBitsToInt(p.y), 0), 0u);
  return float(h) * (1.0 / 4294967296.0);
}

float hash13(vec3 p) {
  uint h = ihash3(ivec3(floatBitsToInt(p.x), floatBitsToInt(p.y), floatBitsToInt(p.z)), 0u);
  return float(h) * (1.0 / 4294967296.0);
}
