// Sidewalk / block ground / park / base plane quads, merged into one mesh.
// Vertex color tints the pavement (sidewalk gray, park green, empty lot
// brown, out-of-town base near-black); aWet scales the same planar
// reflection the roads use, so sidewalks get a faint sheen too.

attribute vec3 aColor;
attribute float aWet;

uniform mat4 uReflMatrix;

varying vec3 vWorldPos;
varying vec3 vColor;
varying float vWet;
varying vec4 vReflPos;

void main() {
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vColor = aColor;
  vWet = aWet;
  vReflPos = uReflMatrix * vec4(vWorldPos, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
