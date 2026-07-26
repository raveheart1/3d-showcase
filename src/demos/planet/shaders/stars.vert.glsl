// Starfield: points on a far sphere, size by magnitude, slight twinkle.
attribute float aSize;
attribute float aPhase;
uniform float uPixelScale;
uniform float uTime;
varying vec3 vColor;
varying float vTwinkle;

void main() {
  vColor = color;
  vTwinkle = 0.82 + 0.18 * sin(uTime * 1.7 + aPhase);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uPixelScale / -mv.z, 1.0, 7.0);
  gl_Position = projectionMatrix * mv;
}
