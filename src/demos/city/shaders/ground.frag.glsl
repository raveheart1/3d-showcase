#include "./fog.glsl"

uniform sampler2D tReflect;
uniform sampler2D tPuddle;
uniform float uTime;
uniform float uWet;
uniform float uRain;
uniform float uReflStrength;
uniform vec3 uSkyAmbient;
uniform vec3 uGlowColor;

varying vec3 vWorldPos;
varying vec3 vColor;
varying float vWet;
varying vec4 vReflPos;

void main() {
  vec2 wxz = vWorldPos.xz;
  vec4 p1 = texture2D(tPuddle, wxz * 0.05 + vec2(uTime * 0.008, uTime * 0.013) * (0.5 + uRain));
  vec4 p2 = texture2D(tPuddle, wxz * 0.17 - vec2(uTime * 0.018, uTime * 0.009) * (0.5 + uRain));
  float mottle = p1.b * 0.5 + p2.b * 0.5;

  vec3 albedo = vColor * (0.65 + mottle * 0.7);
  vec3 col = albedo * (uSkyAmbient * 1.5 + uGlowColor * 0.9);

  // faint planar sheen on wet pavement (weaker + rougher than the roads)
  vec2 ruv = vReflPos.xy / max(vReflPos.w, 1e-4);
  ruv += ((p1.rg - 0.5) + (p2.rg - 0.5) * 0.6) * 0.06;
  ruv = clamp(ruv, vec2(0.001), vec2(0.999));
  vec3 refl = texture2D(tReflect, ruv).rgb;
  vec3 V = normalize(uCamPos - vWorldPos);
  float fres = pow(1.0 - max(V.y, 0.0), 5.0);
  col += refl * (uReflStrength * uWet * vWet * (0.05 + 0.5 * fres));
  col = applyFog(col, vWorldPos);
  gl_FragColor = vec4(col, 1.0);
}
