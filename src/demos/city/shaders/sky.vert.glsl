// Night sky dome (BackSide, follows the camera). Gradient zenith->horizon,
// warm city glow toward the city center, hashed twinkling stars.
// Fog is NOT applied here: the dome IS the far background.

varying vec3 vWorldPos;

void main() {
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
