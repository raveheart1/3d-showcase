uniform sampler2D uElevMap; // equirect elevation field (R16F)
uniform vec3 uSunDir;
uniform float uSunI;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uTiltSin;
uniform float uSeason;
uniform vec3 uShallow;
uniform vec3 uDeep;
uniform vec3 uIceColor;
uniform vec3 uBetaR;
uniform float uBetaM;

varying vec3 vWorldPos;
varying vec3 vNormal;

#include <hash>
#include <noise>
#include "./common.glsl"

void main() {
  vec3 N0 = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorldPos);

  // animated normal detail: two scrolling noise layers at different scales
  float w1 = sfbm3(N0 * 9.0 + vec3(uTime * 0.030, 0.0, uTime * 0.017), 3, 2.0, 0.5, 11u);
  float w2 = sfbm3(N0 * 24.0 - vec3(uTime * 0.021, uTime * 0.013, 0.0), 3, 2.0, 0.5, 23u);
  vec3 perturb = vec3(w1, w2, (w1 - w2) * 0.6) * 0.16;
  perturb -= N0 * dot(N0, perturb); // project onto the tangent plane
  vec3 N = normalize(N0 + perturb);

  // terrain depth below this fragment, from the worker-baked elevation map
  float lat = asin(clamp(N0.y, -1.0, 1.0));
  float lon = atan(N0.z, N0.x);
  vec2 uv = vec2((lon + 3.14159265) / 6.2831853, (lat + 1.5707963) / 3.14159265);
  float h = texture2D(uElevMap, uv).r;
  float depth01 = clamp(-h / 0.55, 0.0, 1.0);
  vec3 water = mix(uShallow, uDeep, smoothstep(0.0, 1.0, depth01));

  // fresnel-weighted sky reflection
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float F = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 sky = skyApprox(reflect(-V, N), uSunDir, uSunI);
  float dayF = smoothstep(-0.12, 0.18, dot(N0, uSunDir));

  // tight GGX sun glint
  vec3 H = normalize(V + uSunDir);
  float ndh = clamp(dot(N, H), 0.0, 1.0);
  float ndl = clamp(dot(N0, uSunDir), 0.0, 1.0);
  float a = 0.07 * 0.07;
  float dd = ndh * ndh * (a - 1.0) + 1.0;
  float D = a / (3.14159265 * dd * dd);
  vec3 sunCol = sunTransmittance(dot(N0, uSunDir), uBetaR, uBetaM);
  vec3 spec = sunCol * (D * F * ndl * uSunI * 0.09);

  vec3 col = mix(water, sky, F) * (dayF * uSunI * 0.09 * sunCol + 0.012) + spec * dayF;

  // sea ice inside the same dynamic caps as the terrain
  float ice = iceFactor(N0, 0.0, uTiltSin, uSeason);
  vec3 iceCol = uIceColor * (dayF * uSunI * 0.085 * sunCol + vec3(0.012, 0.014, 0.022));
  col = mix(col, iceCol, ice);

  gl_FragColor = vec4(col, 1.0);
}
