uniform vec3 uZenith;
uniform vec3 uHorizon; // == scene fog color, shared instance
uniform vec3 uSunDir;
uniform vec3 uSunColor;

varying vec3 vDir;

void main() {
  vec3 dir = normalize(vDir);
  float t = pow(clamp(dir.y, 0.0, 1.0), 0.55);
  vec3 col = mix(uHorizon, uZenith, t);
  // below the horizon: hold the fog color (terrain/water cover this anyway)
  col = mix(col, uHorizon * 0.96, clamp(-dir.y * 12.0, 0.0, 1.0));
  float d = max(dot(dir, uSunDir), 0.0);
  // warm haze around the sun, tighter glow, hard disc
  col += uSunColor * 0.16 * pow(d, 6.0);
  col += uSunColor * 0.55 * pow(d, 220.0);
  col += uSunColor * 4.0 * smoothstep(0.99965, 0.99985, d);
  gl_FragColor = vec4(col, 1.0);
}
