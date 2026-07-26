// Displaces vertices along their normal by the B concentration (state .g).
// The state texture wraps, so uv seams (torus/plane/sphere) displace
// consistently on both sides of the duplicated seam vertices.
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vB;

uniform sampler2D tState;
uniform float uDisplace;

void main() {
  vUv = uv;
  float b = texture2D(tState, uv).g;
  vB = b;
  vec3 displaced = position + normal * (b * uDisplace);
  vec4 world = modelMatrix * vec4(displaced, 1.0);
  vWorldPos = world.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
