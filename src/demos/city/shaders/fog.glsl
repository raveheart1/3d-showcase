// Analytic exponential height fog (closed-form integral along the view ray)
// + two-tone night haze: warm city glow near the ground, cool haze aloft.
// Every city material shares these uniform ENTRY OBJECTS (same {value}
// reference spread into each ShaderMaterial), so one update hits all of them.
// Included relatively (#include "./fog.glsl") — the repo glsl plugin only
// resolves <...> includes from src/shaders/lib.

uniform vec3 uCamPos;
uniform vec3 uFogLow;
uniform vec3 uFogHigh;
uniform float uFogDensity;
uniform float uFogFalloff;

float fogAmount(vec3 worldPos) {
  vec3 rd = worldPos - uCamPos;
  float dist = length(rd);
  if (dist < 1e-3) return 0.0;
  rd /= dist;
  float b = uFogFalloff;
  float k = rd.y * b;
  // optical depth of exp(-density * exp(-b*y)) integrated along the ray
  float line = abs(k) > 1e-3 ? (1.0 - exp(-k * dist)) / k : dist;
  float od = uFogDensity * exp(-uCamPos.y * b) * line;
  return 1.0 - exp(-max(od, 0.0));
}

vec3 fogTint(vec3 worldPos) {
  vec3 rd = normalize(worldPos - uCamPos + vec3(0.0, 1e-4, 0.0));
  float up = clamp(rd.y * 2.4 + 0.3, 0.0, 1.0);
  return mix(uFogLow, uFogHigh, up);
}

vec3 applyFog(vec3 col, vec3 worldPos) {
  return mix(col, fogTint(worldPos), fogAmount(worldPos));
}
