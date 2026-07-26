attribute vec3 biome; // (elevNorm, moisture, landMask) from the worker

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vColor;
varying vec3 vLocalDir;
varying vec3 vBiome;

void main() {
  vColor = color;
  vBiome = biome;
  vLocalDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
