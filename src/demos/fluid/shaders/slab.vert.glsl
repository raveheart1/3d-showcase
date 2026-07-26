// Heightfield slab: dye density displaces the surface along local +Z (world
// +Y after the mesh's -90° X rotation), normals derived from the density
// gradient. Local plane spans PLANE x PLANE with uv over [0,1].
#include "./common.glsl"

varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vWorldPos;
varying float vDens;

uniform sampler2D uDye;
uniform vec2 uTexelD;
uniform float uHeight;

const float PLANE = 2.0;

float densAt(vec2 uv) {
  vec3 d = fluidSample(uDye, uv, uTexelD).rgb;
  return max(d.r, max(d.g, d.b));
}

// smooth saturating response: rounded liquid peaks instead of clipped spikes
float heightAt(vec2 uv) {
  return (1.0 - exp(-densAt(uv) * 1.4)) * uHeight;
}

void main() {
  vUv = uv;
  vec2 e = uTexelD * 2.0;
  float h = heightAt(uv);
  float hdx = heightAt(uv + vec2(e.x, 0.0)) - heightAt(uv - vec2(e.x, 0.0));
  float hdy = heightAt(uv + vec2(0.0, e.y)) - heightAt(uv - vec2(0.0, e.y));
  vDens = densAt(uv);

  vec3 pos = position;
  pos.z += h;

  // surface p(u,v) = (PLANE*u, PLANE*v, h(u,v)): normal from the partials
  vec3 n = normalize(vec3(
    -(hdx / (2.0 * e.x)) * PLANE,
    -(hdy / (2.0 * e.y)) * PLANE,
    PLANE * PLANE));

  vNormal = normalize(mat3(modelMatrix) * n);
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
