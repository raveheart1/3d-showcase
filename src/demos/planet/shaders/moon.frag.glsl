// Moon: lambert-lit regolith with FBM albedo variation and dark maria.
// Phase falls out of the geometry relative to the sun — no special casing.
uniform vec3 uSunDir;
uniform float uSunI;
uniform float uSeed;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vLocal;

#include <hash>
#include <noise>

void main() {
  vec3 N = normalize(vNormal);
  float base = sfbm3(vLocal * 3.1 + vec3(uSeed), 3, 2.1, 0.55, 29u) * 0.5 + 0.5;
  float maria = sfbm3(vLocal * 1.7 - vec3(uSeed * 0.5), 3, 2.0, 0.5, 31u) * 0.5 + 0.5;
  vec3 albedo = mix(vec3(0.30), vec3(0.58), base);
  albedo *= 1.0 - 0.5 * smoothstep(0.56, 0.75, maria);

  float ndl = dot(N, uSunDir);
  float lit = clamp((ndl + 0.08) / 1.08, 0.0, 1.0); // slight wrap, soft terminator
  vec3 col = albedo * (lit * uSunI * 0.09 + vec3(0.004, 0.005, 0.008));
  gl_FragColor = vec4(col, 1.0);
}
