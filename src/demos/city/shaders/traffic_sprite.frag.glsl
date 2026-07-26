varying vec2 vUv;
varying float vFace;

void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  float glow = exp(-r * r * 5.5) * (1.0 - smoothstep(0.7, 1.0, r));
  // twin beams: two slightly offset hotspots
  float beams = exp(-pow((abs(d.x) - 0.16) * 9.0, 2.0)) * exp(-d.y * d.y * 22.0);
  vec3 col = vec3(1.0, 0.9, 0.7) * (glow * 1.4 + beams * 2.2) * vFace;
  gl_FragColor = vec4(col, 1.0);
}
