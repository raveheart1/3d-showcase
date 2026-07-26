uniform vec3 uSunDir;
uniform float uSunI;
uniform float uTiltSin;
uniform float uSeason;
uniform vec3 uIceColor;
uniform vec3 uBetaR;
uniform float uBetaM;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vColor;
varying vec3 vLocalDir;
varying vec3 vBiome;

#include "./common.glsl"

void main() {
  vec3 N = normalize(vNormal);
  float ndl = dot(N, uSunDir);
  float day = clamp(ndl, 0.0, 1.0);

  vec3 albedo = vColor;
  // dynamic polar caps over land; the ocean sphere ices itself over
  float ice = iceFactor(vLocalDir, vBiome.x, uTiltSin, uSeason);
  albedo = mix(albedo, uIceColor, ice * smoothstep(0.02, 0.12, vBiome.z + 0.04));

  // sunlight reddened by its airmass: white at noon, sunset red at the limb
  vec3 sunCol = sunTransmittance(ndl, uBetaR, uBetaM);
  vec3 col = albedo * (day * uSunI * 0.09 * sunCol + vec3(0.012, 0.014, 0.022));

  gl_FragColor = vec4(col, 1.0);
}
