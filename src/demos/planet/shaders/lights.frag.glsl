varying vec3 vColor;
varying float vFade;

void main() {
  float d = length(gl_PointCoord - vec2(0.5));
  float a = smoothstep(0.5, 0.15, d);
  gl_FragColor = vec4(vColor * vFade * a, 1.0);
}
