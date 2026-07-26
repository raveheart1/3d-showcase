// Sky dome fragment shader — zenith/horizon gradient with a sun disc and a
// soft glow; the horizon band converges to the fog color so terrain melts
// into the sky exactly at render distance.

uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform float uSunI;

varying vec3 vDir;

void main() {
  vec3 dir = normalize(vDir);
  float t = pow(clamp(dir.y, 0.0, 1.0), 0.55);
  vec3 col = mix(uHorizon, uZenith, t);
  // below the horizon: darken toward the fog color's shadow
  col = mix(col, uHorizon * 0.55, clamp(-dir.y * 3.0, 0.0, 1.0));
  float d = max(dot(dir, uSunDir), 0.0);
  col += uSunCol * uSunI * (smoothstep(0.9992, 0.99975, d) * 3.0 + pow(d, 32.0) * 0.18);
  gl_FragColor = vec4(col, 1.0);
}
