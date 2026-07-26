// Seeds the GPGPU state textures. Two instances via INIT_VEL:
//   0 position: xyz = target point + tiny jitter, w = life phase
//   1 velocity: xyz = small random vector,          w = particle seed in [0,1)
// All randomness is hashed from the texel index + uSeed — deterministic.
#include <hash>

uniform sampler2D uTarget;
uniform int uTexSize;
uniform uint uSeed;

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int idx = c.y * uTexSize + c.x;
  ivec3 i3 = ivec3(idx, 0, 0);
  float h0 = float(ihash3(i3, uSeed)) * (1.0 / 4294967296.0);
  float h1 = float(ihash3(i3 + ivec3(0, 977, 0), uSeed)) * (1.0 / 4294967296.0);
  float h2 = float(ihash3(i3 + ivec3(0, 0, 631), uSeed)) * (1.0 / 4294967296.0);
  float h3 = float(ihash3(i3 + ivec3(199, 0, 0), uSeed)) * (1.0 / 4294967296.0);

#if INIT_VEL
  vec3 v = (vec3(h0, h1, h2) - 0.5) * 0.3;
  gl_FragColor = vec4(v, h3); // seed lives in velocity.w
#else
  vec3 target = texelFetch(uTarget, c, 0).xyz;
  vec3 jitter = (vec3(h0, h1, h2) - 0.5) * 0.04;
  gl_FragColor = vec4(target + jitter, h3); // life phase in position.w
#endif
}
