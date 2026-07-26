// Shared vertex shader for the metaball mesh: world + view-space varyings
// for the four swappable materials.
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewNormal;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vViewNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
