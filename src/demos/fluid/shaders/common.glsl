// Shared sampling helpers for the fluid sim. Two compile-time switches,
// always defined as 0/1 by the material setup in sim.ts / index.ts:
//   MANUAL_BILERP — software bilinear fetch, used when RGBA16F linear
//     filtering is unavailable (textures are Nearest in that mode).
//   PERIODIC — toroidal domain; otherwise coordinates clamp to the
//     half-texel inset (free-slip walls live in boundary.frag.glsl).
// In the hardware path the texture's own wrap/filter state does the work.

vec2 fluidWrap(vec2 uv, vec2 texel) {
#if PERIODIC
  return fract(uv);
#else
  return clamp(uv, texel * 0.5, 1.0 - texel * 0.5);
#endif
}

vec4 fluidSample(sampler2D tex, vec2 uv, vec2 texel) {
#if MANUAL_BILERP
  vec2 st = uv / texel - 0.5;
  vec2 ip = floor(st);
  vec2 fp = st - ip;
  vec4 a = texture2D(tex, fluidWrap((ip + vec2(0.5, 0.5)) * texel, texel));
  vec4 b = texture2D(tex, fluidWrap((ip + vec2(1.5, 0.5)) * texel, texel));
  vec4 c = texture2D(tex, fluidWrap((ip + vec2(0.5, 1.5)) * texel, texel));
  vec4 d = texture2D(tex, fluidWrap((ip + vec2(1.5, 1.5)) * texel, texel));
  return mix(mix(a, b, fp.x), mix(c, d, fp.x), fp.y);
#else
  return texture2D(tex, uv);
#endif
}
