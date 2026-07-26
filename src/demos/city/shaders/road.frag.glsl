// Wet asphalt: planar reflection sampled projectively, distorted by two
// scrolling samples of the seeded puddle map; puddles (mask in alpha) are
// calmer and sharper; Fresnel + wetness scale the mix. Lane markings are
// procedural (center dashes + arterial edge lines) and faintly emissive.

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
varying vec4 vRoad;
varying vec2 vOrigin;
varying vec4 vReflPos;

void main() {
  vec2 wxz = vWorldPos.xz;

  float scroll = 0.5 + uRain * 0.9;
  vec4 p1 = texture2D(tPuddle, wxz * 0.045 + vec2(uTime * 0.010, uTime * 0.016) * scroll);
  vec4 p2 = texture2D(tPuddle, wxz * 0.13 - vec2(uTime * 0.021, uTime * 0.012) * scroll);
  float puddle = smoothstep(0.38, 0.85, p1.a * 0.72 + p2.a * 0.42) * uWet;
  vec2 perturb = (p1.rg - 0.5) + (p2.rg - 0.5) * 0.6;

  float mottle = p1.b * 0.5 + p2.b * 0.5;
  vec3 asphalt = vec3(0.011, 0.012, 0.015) * (0.7 + mottle * 0.6);

  // lane markings in road-local coordinates
  vec2 dir = vRoad.xy;
  vec2 nrm = vec2(-dir.y, dir.x);
  float along = dot(wxz - vOrigin, dir);
  float across = abs(dot(wxz - vOrigin, nrm));
  float half_w = vRoad.z;
  float dash = step(fract(along / 7.0), 0.45) * (1.0 - smoothstep(0.09, 0.16, across));
  float edge = (1.0 - smoothstep(0.08, 0.15, abs(across - (half_w - 0.5)))) * step(vRoad.w, 1.5);
  float wear = 0.35 + mottle * 0.65;
  vec3 markings = vec3(0.55, 0.5, 0.38) * (dash * 0.6 + edge * 0.35) * wear;

  // planar reflection, distorted; puddles are calmer (tighter distortion)
  vec2 ruv = vReflPos.xy / max(vReflPos.w, 1e-4);
  float rough = mix(0.045, 0.010, puddle);
  ruv += perturb * rough * (0.55 + uRain * 0.8);
  ruv = clamp(ruv, vec2(0.001), vec2(0.999));
  vec3 refl = texture2D(tReflect, ruv).rgb;

  vec3 V = normalize(uCamPos - vWorldPos);
  float fres = pow(1.0 - max(V.y, 0.0), 5.0);
  float wetAmt = uWet * (0.3 + 0.7 * puddle);
  float reflK = uReflStrength * wetAmt * (0.1 + 0.9 * fres);

  vec3 col = asphalt * (uSkyAmbient * 1.5 + uGlowColor * 0.9) + markings * (0.35 + uGlowColor * 0.4);
  col += refl * reflK * 2.0;
  // rain speckle on the surface: tiny sparkling jitter when it pours
  col += vec3(0.4, 0.5, 0.65) * p2.g * p2.g * uRain * 0.05;
  col = applyFog(col, vWorldPos);
  gl_FragColor = vec4(col, 1.0);
}
