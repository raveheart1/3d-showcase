// Merged road quads. aRoad = (dirX, dirZ, halfWidth, level): the normalized
// road direction, half width and hierarchy level, used for lane markings.
// aOrigin = one world point on the centerline (for along/across coords).
// vReflPos projects the fragment into the mirrored reflection camera.

attribute vec4 aRoad;
attribute vec2 aOrigin;

uniform mat4 uReflMatrix;

varying vec3 vWorldPos;
varying vec4 vRoad;
varying vec2 vOrigin;
varying vec4 vReflPos;

void main() {
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vRoad = aRoad;
  vOrigin = aOrigin;
  vReflPos = uReflMatrix * vec4(vWorldPos, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
