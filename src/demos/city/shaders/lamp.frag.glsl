// Lamp glow: hot core + exponential halo, additive. vUv is the quad UV.

varying vec2 vUv;
varying float vBright;
varying vec3 vTint;

void main() {
  vec2 d = vUv - 0.5;
  d.y *= 0.75; // slightly wider than tall
  float r = length(d) * 2.0;
  float core = exp(-r * r * 48.0) * 3.2;
  float halo = exp(-r * r * 5.0) * (1.0 - smoothstep(0.75, 1.0, r)) * 0.85;
  vec3 col = vTint * (core + halo) * vBright;
  gl_FragColor = vec4(col, 1.0);
}
