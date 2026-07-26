// Wingtip contrail ribbon: camera-facing strip rebuilt each frame on the
// CPU; per-vertex alpha carries the age fade. Manual linear fog.

attribute float aAlpha;
varying float vAlpha;
varying float vFogDepth;

void main() {
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  vFogDepth = -mvPosition.z;
}
