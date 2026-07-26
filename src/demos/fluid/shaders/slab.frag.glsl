// Liquid-metal shading for the slab: dye-tinted metal base, a slowly
// orbiting key light, hot Blinn-Phong specular, fresnel rim, and a cool
// fill from the opposite side. Lighting in world space.
#include "./common.glsl"

varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vWorldPos;
varying float vDens;

uniform sampler2D uDye;
uniform vec2 uTexelD;
uniform vec3 uLightDir; // direction TO the key light, updated per frame
uniform vec3 uAccent;
uniform float uTime;

void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uLightDir);
  vec3 dye = fluidSample(uDye, vUv, uTexelD).rgb;
  float d = clamp(vDens, 0.0, 1.0);

  vec3 base = mix(vec3(0.020, 0.023, 0.032), dye * 1.1 + uAccent * 0.10, clamp(d * 1.6, 0.0, 1.0));
  float diff = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), 80.0) * 1.8;
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  // cool fill opposite the key
  vec3 L2 = normalize(vec3(-L.x, 0.35, -L.z));
  float fill = max(dot(N, L2), 0.0) * 0.25;

  vec3 col = base * (0.22 + 0.85 * diff) + base * fill * uAccent;
  col += spec * vec3(1.0, 0.97, 0.9);
  col += fres * (uAccent * 0.45 + dye * 0.4);
  gl_FragColor = vec4(col, 1.0);
}
