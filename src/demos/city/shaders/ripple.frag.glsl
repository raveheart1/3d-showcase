uniform float uIntensity;

varying vec2 vUv;
varying float vPhase;
varying float vOn;

void main() {
  float r = length(vUv - 0.5) * 2.0;
  float ring = smoothstep(0.62, 0.9, r) * (1.0 - smoothstep(0.9, 1.0, r));
  float ring2 = smoothstep(0.2, 0.42, r) * (1.0 - smoothstep(0.42, 0.55, r)) * 0.5;
  float fade = pow(1.0 - vPhase, 1.7) * vOn;
  float a = (ring + ring2) * fade * (0.12 + uIntensity * 0.2);
  gl_FragColor = vec4(vec3(0.55, 0.65, 0.8) * a, 1.0);
}
