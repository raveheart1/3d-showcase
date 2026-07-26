// (b) polished chrome: mirror reflection into the procedural cubemap baked
// at init, lifted by a fresnel rim so silhouettes read against the dark.
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewNormal;

uniform samplerCube uEnv;

void main() {
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(cameraPosition - vWorldPos);
  vec3 r = reflect(-v, n);
  vec3 env = textureCube(uEnv, r).rgb;
  float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 4.0);
  vec3 col = env * (0.85 + 0.55 * fres) + vec3(0.06, 0.08, 0.11) * fres;
  gl_FragColor = vec4(col, 1.0);
}
