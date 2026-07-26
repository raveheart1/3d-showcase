// Screen-space light shafts: radial gather toward the projected brightest
// tower top (uAnchor), sampling the emissive-mask RT. Only HDR-bright
// texels contribute (threshold inside the loop), so dark building bodies
// occlude the bleed — the mask pass IS the occlusion pass.

uniform sampler2D tMask;
uniform vec2 uAnchor;
uniform float uStrength;
uniform int uTaps;

varying vec2 vUv;

void main() {
  vec2 toAnchor = uAnchor - vUv;
  float dist = length(toAnchor);
  vec2 stepV = toAnchor / float(uTaps);
  vec2 p = vUv;
  float w = 1.0;
  float wsum = 0.0;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 40; i++) {
    if (i >= uTaps) break;
    vec3 s = texture2D(tMask, p).rgb;
    s = max(s - vec3(0.85), vec3(0.0)); // keep only bright emitters
    acc += s * w;
    wsum += w;
    w *= 0.94;
    p += stepV;
  }
  acc /= max(wsum, 1e-4);
  float fall = exp(-dist * 2.4);
  // fade shafts very close to the anchor (avoid a hot disc)
  fall *= smoothstep(0.0, 0.05, dist);
  gl_FragColor = vec4(acc * (fall * uStrength), 1.0);
}
