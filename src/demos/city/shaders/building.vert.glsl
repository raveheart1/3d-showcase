// Instanced building boxes: per-instance translate+scale (no rotation), so
// the world normal is the box normal verbatim. UV conventions: walls carry
// 0..1 face UVs; uv.y = -1 flags roof faces; uv.y = -2 flags emissive accent
// trim (crown bands, parapet rims, spire tips).

attribute vec3 aDims; // world box scale (w, h, d)
attribute vec4 aWin; // (uvOffX, uvOffY, variant, emissive)
attribute vec3 aTint;
attribute vec3 aAccent;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec2 vUv;
varying vec3 vDims;
varying vec4 vWin;
varying vec3 vTint;
varying vec3 vAccent;

void main() {
  vUv = uv;
  vDims = aDims;
  vWin = aWin;
  vTint = aTint;
  vAccent = aAccent;
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normal;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
