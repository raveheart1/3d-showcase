// B concentration -> albedo ramp, emissive ramp, roughness, and a bump normal
// rebuilt from the B gradient (screen-space derivative tangents, so no tangent
// attribute is needed). Lighting: one warm key + one cool rim over a small
// ambient floor. Output is linear HDR; the shared post stack tonemaps.
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vB;

uniform sampler2D tState;
uniform vec2 uTexel;
uniform vec3 uColorBase;
uniform vec3 uColorMid;
uniform vec3 uColorHot;
uniform vec3 uKeyDir;   // direction TO the key light
uniform vec3 uKeyColor;
uniform vec3 uRimDir;   // direction TO the rim light
uniform vec3 uRimColor;
uniform vec3 uAmbient;
uniform float uEmissive;
uniform float uRough;
uniform float uBump;

// master 0..1 response curve for the B concentration
float ramp(float b) {
  return smoothstep(0.03, 0.42, b);
}

void main() {
  float b = ramp(vB);

  // central differences of the ramped field (texture wraps at the border)
  float gx = ramp(texture2D(tState, vUv + vec2(uTexel.x, 0.0)).g) -
             ramp(texture2D(tState, vUv - vec2(uTexel.x, 0.0)).g);
  float gy = ramp(texture2D(tState, vUv + vec2(0.0, uTexel.y)).g) -
             ramp(texture2D(tState, vUv - vec2(0.0, uTexel.y)).g);

  // perturb the geometric normal with the field gradient
  vec3 n = normalize(vNormalW);
  vec3 sigmaX = dFdx(vWorldPos);
  vec3 sigmaY = dFdy(vWorldPos);
  vec3 r1 = cross(sigmaY, n);
  vec3 r2 = cross(n, sigmaX);
  float det = dot(sigmaX, r1);
  vec2 dH = vec2(gx, gy) * uBump;
  vec3 grad = sign(det) * (dH.x * r1 + dH.y * r2);
  n = normalize(abs(det) * n - grad);

  vec3 v = normalize(cameraPosition - vWorldPos);
  vec3 l = normalize(uKeyDir);
  float ndl = max(dot(n, l), 0.0);

  // B drives roughness: developed regions turn glossy
  float rough = clamp(mix(uRough, 0.12, b), 0.05, 1.0);
  float shininess = mix(320.0, 14.0, rough);
  vec3 h = normalize(l + v);
  // gentle Blinn-Phong: energy stays bounded, no normalization spike
  float spec = pow(max(dot(n, h), 0.0), shininess);

  float ndv = max(dot(n, v), 0.0);
  float rim = pow(1.0 - ndv, 3.0) * (0.2 + 0.8 * max(dot(n, normalize(uRimDir)), 0.0));

  vec3 albedo = mix(uColorBase, uColorMid, smoothstep(0.04, 0.55, b));
  albedo = mix(albedo, uColorHot * 0.3, smoothstep(0.6, 1.0, b));

  // only the hottest cores glow; the rest of the pattern stays albedo-driven
  vec3 emissive = uColorHot * (smoothstep(0.62, 0.97, b) * uEmissive);

  vec3 color = albedo * (uAmbient + uKeyColor * ndl);
  color += uKeyColor * spec * mix(0.06, 0.5, b);
  color += uRimColor * rim;
  color += emissive;

  gl_FragColor = vec4(color, 1.0);
}
