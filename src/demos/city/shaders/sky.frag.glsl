#include <hash>

uniform vec3 uCamPos;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGlowColor;
uniform float uTime;

varying vec3 vWorldPos;

void main() {
  vec3 dir = normalize(vWorldPos - uCamPos);
  float t = pow(clamp(dir.y, 0.0, 1.0), 0.5);
  vec3 col = mix(uHorizon, uZenith, t);

  // city glow: brightest low over the horizon, toward the city center
  float horiz = exp(-max(dir.y, 0.0) * 8.0);
  vec2 toCenter = normalize(-uCamPos.xz + vec2(1e-4));
  vec2 flatDir = normalize(dir.xz + vec2(1e-4));
  float toward = dot(flatDir, toCenter) * 0.5 + 0.5;
  col += uGlowColor * horiz * (0.3 + 0.7 * toward) * 1.6;

  // stars: hashed cells on the direction sphere, gentle twinkle
  vec3 cell = floor(dir * 620.0);
  float h = hash13(cell);
  float star = step(0.9986, h) * smoothstep(0.03, 0.25, dir.y);
  float tw = 0.55 + 0.45 * sin(uTime * (0.6 + h * 2.4) + h * 41.0);
  col += vec3(0.72, 0.8, 0.95) * star * tw * 0.5;

  // below the horizon: hold a dark haze (city/ground covers it)
  col = mix(col, uHorizon * 0.7, clamp(-dir.y * 8.0, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
}
