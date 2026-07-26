// Free-slip walls: the outermost texel ring of the velocity field copies the
// adjacent interior value with its normal component negated. Corners take
// the diagonal interior texel with both components flipped. Skipped entirely
// in periodic mode (the pass is not run).
varying vec2 vUv;

uniform sampler2D uVelocity;
uniform vec2 uSize; // sim resolution as float

void main() {
  ivec2 ic = ivec2(gl_FragCoord.xy);
  ivec2 n = ivec2(uSize);
  vec2 v;
  if (ic.x == 0 && ic.y == 0) {
    v = -texelFetch(uVelocity, ivec2(1, 1), 0).xy;
  } else if (ic.x == n.x - 1 && ic.y == 0) {
    v = -texelFetch(uVelocity, ivec2(n.x - 2, 1), 0).xy;
  } else if (ic.x == 0 && ic.y == n.y - 1) {
    v = -texelFetch(uVelocity, ivec2(1, n.y - 2), 0).xy;
  } else if (ic.x == n.x - 1 && ic.y == n.y - 1) {
    v = -texelFetch(uVelocity, ivec2(n.x - 2, n.y - 2), 0).xy;
  } else if (ic.x == 0) {
    v = texelFetch(uVelocity, ivec2(1, ic.y), 0).xy;
    v.x = -v.x;
  } else if (ic.x == n.x - 1) {
    v = texelFetch(uVelocity, ivec2(n.x - 2, ic.y), 0).xy;
    v.x = -v.x;
  } else if (ic.y == 0) {
    v = texelFetch(uVelocity, ivec2(ic.x, 1), 0).xy;
    v.y = -v.y;
  } else if (ic.y == n.y - 1) {
    v = texelFetch(uVelocity, ivec2(ic.x, n.y - 2), 0).xy;
    v.y = -v.y;
  } else {
    v = texelFetch(uVelocity, ic, 0).xy;
  }
  gl_FragColor = vec4(v, 0.0, 1.0);
}
