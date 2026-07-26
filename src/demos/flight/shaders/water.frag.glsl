// Water: fresnel blend from deep color to the fog/horizon color, two layers
// of scrolling simplex normals (faded out with distance so far water stays
// glass-smooth — no speckle), tight sun glint. Fog-matched at distance.

#include <hash>
#include <noise>

uniform vec3 uDeep;
uniform vec3 uSky;      // horizon/fog color (shared instance)
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uCamPos;
uniform float uTime;
uniform vec3 fogColor;
uniform float fogNear;
uniform float fogFar;

varying vec3 vWorldPos;
varying float vFogDepth;

vec3 waterNormal(vec2 p, float t, float detail) {
  // two scrolling noise layers, finite-differenced
  vec2 p1 = p / 160.0 + vec2(t * 0.021, t * 0.013);
  vec2 p2 = p / 41.0 + vec2(-t * 0.033, t * 0.017);
  float e = 0.08;
  float h  = snoise2(p1, 7u) * 0.7 + snoise2(p2, 13u) * 0.3;
  float hx = snoise2(p1 + vec2(e, 0.0), 7u) * 0.7 + snoise2(p2 + vec2(e, 0.0), 13u) * 0.3;
  float hz = snoise2(p1 + vec2(0.0, e), 7u) * 0.7 + snoise2(p2 + vec2(0.0, e), 13u) * 0.3;
  vec3 n = normalize(vec3(-(hx - h) / e * 0.1, 1.0, -(hz - h) / e * 0.1));
  // flatten ripples with distance (detail = 1 near, 0 far)
  return normalize(mix(vec3(0.0, 1.0, 0.0), n, detail));
}

void main() {
  vec3 toCam = uCamPos - vWorldPos;
  float dist = length(toCam);
  vec3 viewDir = toCam / dist;
  float detail = 1.0 - smoothstep(150.0, 1800.0, dist);
  vec3 n = waterNormal(vWorldPos.xz, uTime, detail);
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(viewDir, n), 0.0), 5.0);
  vec3 col = mix(uDeep, uSky, clamp(fres * 1.15, 0.0, 1.0));
  // sun glint
  vec3 hv = normalize(viewDir + uSunDir);
  float spec = pow(max(dot(n, hv), 0.0), 340.0);
  col += uSunColor * spec * 1.6 * (0.35 + 0.65 * fres);
  gl_FragColor = vec4(col, 1.0);
  float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
}
