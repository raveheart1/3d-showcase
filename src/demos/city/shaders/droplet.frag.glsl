// Lens droplets: procedural droplet rings + glints that slowly creep down
// the screen, plus a faint mist veil. Shown only when the camera is low
// (uAmount fades with altitude) — a cheap lens effect, not a refraction.

#include <hash>

uniform float uTime;
uniform float uAmount;
uniform float uAspect;

varying vec2 vUv;

void main() {
  vec2 uv = vUv;
  uv.x *= uAspect;
  vec3 col = vec3(0.0);
  float alpha = 0.0;

  for (int layer = 0; layer < 2; layer++) {
    float fl = float(layer);
    float scale = 8.0 + fl * 9.0;
    vec2 p = uv * scale;
    p.y -= uTime * (0.015 + fl * 0.03); // slow downward creep
    vec2 cell = floor(p);
    vec2 f = fract(p);
    float h = hash12(cell + fl * 31.7);
    if (h > 0.7) {
      vec2 center = vec2(hash12(cell + 1.7), hash12(cell + 9.1)) * 0.55 + 0.225;
      float r = length(f - center);
      float rad = 0.1 + hash12(cell + 4.3) * 0.13;
      float ring = smoothstep(rad, rad * 0.6, r) * smoothstep(rad * 0.2, rad * 0.55, r);
      float glint = smoothstep(rad * 0.45, 0.0, length(f - center - vec2(rad * 0.3, rad * 0.25)));
      col += vec3(0.42, 0.5, 0.65) * ring * 0.35 + vec3(0.7, 0.78, 0.9) * glint * 0.5;
      alpha += ring * 0.28 + glint * 0.22;
    }
  }

  // fine mist grain
  float mist = hash12(floor(uv * 230.0) + floor(uTime * 2.0) * 0.13) * 0.018;
  col += vec3(0.5, 0.58, 0.7) * mist;
  alpha += mist * 2.0;

  gl_FragColor = vec4(col * uAmount, clamp(alpha * uAmount, 0.0, 1.0));
}
