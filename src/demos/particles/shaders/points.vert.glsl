// Points vertex shader: each vertex carries its texel coordinate (aRef) into
// the RGBA32F state textures and fetches position + velocity directly.
// gl_PointSize attenuates with view distance, varies per particle (seed),
// and is clamped to 64px.
uniform sampler2D uPositions;
uniform sampler2D uVelocities;
uniform float uSize; // world-space base size
uniform float uPixelScale; // drawingBufferHeight / (2 * tan(fov/2))
uniform float uSpeedNorm; // 1 / speed mapped to the ramp end

attribute vec2 aRef;

varying float vSpeed;
varying float vLife;
varying float vSeed;

void main() {
  ivec2 c = ivec2(aRef);
  vec4 P = texelFetch(uPositions, c, 0);
  vec4 V = texelFetch(uVelocities, c, 0);
  vec4 mv = modelViewMatrix * vec4(P.xyz, 1.0);
  gl_Position = projectionMatrix * mv;
  vSpeed = clamp(length(V.xyz) * uSpeedNorm, 0.0, 1.0);
  vLife = P.w;
  vSeed = V.w;
  float px = uSize * (0.45 + 1.1 * vSeed) * uPixelScale / max(0.1, -mv.z);
  gl_PointSize = clamp(px, 1.0, 64.0);
}
