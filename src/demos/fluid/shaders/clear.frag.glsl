// Multiply a field by a constant — with uValue = 0 this is a field clear
// (pressure cold start, fluid reset, obstacle clear). The source texture is
// always a different target than the destination (same-target sampling is
// undefined), and with uValue = 0 the sample is irrelevant anyway.
varying vec2 vUv;

uniform sampler2D uTex;
uniform float uValue;

void main() {
  gl_FragColor = texture2D(uTex, vUv) * uValue;
}
