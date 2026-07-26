// Water plane: world-space position passed down for procedural wave normals.
// Manual linear fog (see scatter.vert for why no three chunks are included).

varying vec3 vWorldPos;
varying float vFogDepth;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  vFogDepth = -mvPosition.z;
}
