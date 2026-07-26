// Gaussian splat into a target field. The radius is aspect-corrected so the
// blob stays round on non-square canvases. Default mode adds uAmount (rgb)
// and uAmountW (alpha = temperature for the dye field). OBSTACLE_PAINT mode
// adds into the red channel, clamped to [0,1] (1 = solid cell).
varying vec2 vUv;

uniform sampler2D uTarget;
uniform vec2 uPoint;
uniform vec3 uAmount;
uniform float uAmountW;
uniform float uRadius;
uniform float uAspect;

void main() {
  vec4 base = texture2D(uTarget, vUv);
  vec2 p = vUv - uPoint;
  p.x *= uAspect;
  float g = exp(-dot(p, p) / (uRadius * uRadius));
#if OBSTACLE_PAINT
  gl_FragColor = vec4(clamp(base.x + uAmount.x * g, 0.0, 1.0), 0.0, 0.0, 1.0);
#else
  gl_FragColor = vec4(base.xyz + uAmount * g, base.w + uAmountW * g);
#endif
}
