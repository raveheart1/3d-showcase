uniform float uIntensity;

varying vec2 vUv;
varying float vFade;

void main() {
  float x = abs(vUv.x - 0.5) * 2.0;
  float core = 1.0 - x * x;
  float tip = smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.65, vUv.y);
  float a = core * tip * vFade * (0.05 + uIntensity * 0.14);
  // premultiplied-style additive: faint cool streaks
  gl_FragColor = vec4(vec3(0.5, 0.58, 0.72) * a, 1.0);
}
