varying vec3 vColor;
varying float vTwinkle;

void main() {
  float d = length(gl_PointCoord - vec2(0.5));
  float a = smoothstep(0.5, 0.08, d);
  gl_FragColor = vec4(vColor * vTwinkle * a, 1.0);
}
