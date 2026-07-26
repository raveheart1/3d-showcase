// Building fragment: facade = near-black albedo + window atlas EMISSIVE.
// The wall cell coordinate (plus the per-instance offset) wraps into a 16x16
// variant table in the atlas, so neighboring towers never share a phase.
// A small fraction of windows flicker on a slow timer (hashed per cell).

#include <hash>
#include "./fog.glsl"

uniform sampler2D tAtlas;
uniform float uTime;
uniform float uWinIntensity;
uniform vec3 uSkyAmbient;
uniform vec3 uGlowColor;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec2 vUv;
varying vec3 vDims;
varying vec4 vWin;
varying vec3 vTint;
varying vec3 vAccent;

void main() {
  vec3 N = normalize(vNormal);
  vec3 base;
  vec3 emissive = vec3(0.0);

  if (vUv.y < -1.5) {
    // accent trim: crown bands / parapet rims / spire tips
    base = vec3(0.012, 0.012, 0.014);
    emissive = vAccent * vWin.w * 1.2;
  } else if (vUv.y < -0.5) {
    // roof
    base = vec3(0.02, 0.021, 0.025);
  } else {
    // wall: procedural window grid into the atlas
    vec2 faceSize = abs(N.x) > 0.5 ? vDims.zy : vDims.xy;
    vec2 grid = max(vec2(1.0), floor(faceSize / vec2(2.6, 2.2) + vec2(0.5)));
    vec2 cellCoord = vUv * grid;
    vec2 cell = floor(cellCoord);
    vec2 cellUv = fract(cellCoord);
    vec2 atlasCell = mod(cell + vWin.xy, 16.0);
    vec2 variantOrigin = vec2(mod(vWin.z, 2.0), floor(vWin.z / 2.0)) * 0.5;
    vec2 uv = variantOrigin + (atlasCell + cellUv) / 32.0;
    vec3 samp = texture2D(tAtlas, uv).rgb;
    base = vec3(0.03, 0.031, 0.037) * vTint;
    // ~2.5% of windows flicker state every couple of seconds
    float h = hash13(vec3(cell + vWin.xy * 16.0, vWin.z + 3.0));
    float flick = 1.0;
    if (h > 0.975) {
      float state = hash13(vec3(cell + vWin.xy, floor(uTime * 0.5) + vWin.z * 7.0));
      flick = step(0.42, state);
    }
    // distance impostor: far facades boost their window emission so the city
    // keeps glowing from aerial views (mip averages alone read too dark)
    float dist = distance(uCamPos, vWorldPos);
    float farBoost = 1.0 + smoothstep(120.0, 420.0, dist) * 2.5;
    emissive = samp * (vWin.w * uWinIntensity) * flick * farBoost;
  }

  // night ambient: cool sky from above, warm city glow bouncing up
  float up = N.y * 0.5 + 0.5;
  vec3 ambient = mix(uGlowColor, uSkyAmbient, up);
  vec3 col = base * ambient * 2.4 + emissive;
  col = applyFog(col, vWorldPos);
  gl_FragColor = vec4(col, 1.0);
}
