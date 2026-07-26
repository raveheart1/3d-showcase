// Voxel chunk vertex shader — chunk-local block-unit positions; the mesh
// transform carries the chunk offset. UVs arrive in block units and are
// wrapped into the atlas tile in the fragment stage (merged quads repeat
// their tile instead of stretching).

attribute vec2 aUV;
attribute float aTile;
attribute float aAO;
attribute float aEmissive;

varying vec2 vUV;
varying float vTile;
varying float vAO;
varying float vEmissive;
varying vec3 vNormal;
varying vec3 vWorldPos;

void main() {
  vUV = aUV;
  vTile = aTile;
  vAO = aAO;
  vEmissive = aEmissive;
  vNormal = normal;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
