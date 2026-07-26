// Brush splat: add B in a small gaussian around uBrush. Distances are
// wrap-aware so strokes crossing the texture seam stay continuous.
varying vec2 vUv;

uniform sampler2D tState;
uniform vec2 uBrush;   // uv center of the splat
uniform float uRadius; // gaussian sigma, uv units
uniform float uAmount; // B added at the center

void main() {
  vec2 c = texture2D(tState, vUv).rg;
  vec2 d = abs(vUv - uBrush);
  d = min(d, 1.0 - d); // wrap across the seam
  float g = exp(-dot(d, d) / (uRadius * uRadius));
  float b = clamp(c.g + uAmount * g, 0.0, 1.0);
  gl_FragColor = vec4(c.r, b, 0.0, 1.0);
}
