// Instanced scatter (trees/rocks): per-instance transform via instanceMatrix,
// per-instance fade (aFade) and tint (aTint). Flat-shaded look comes from
// computing the facet normal with screen-space derivatives in the fragment
// stage, so the base geometry stays small.
// Fog is written out by hand (same math as three's linear-fog chunk) — the
// repo glsl plugin only resolves includes from src/shaders/lib.

attribute float aFade;
attribute vec3 aTint;

varying vec3 vTint;
varying float vFade;
varying vec3 vViewPos;
varying vec3 vColor;
varying float vFogDepth;

void main() {
  vColor = color;
  vTint = aTint;
  vFade = aFade;
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vec4 mvPosition = viewMatrix * wp;
  vViewPos = -mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
  vFogDepth = -mvPosition.z;
}
