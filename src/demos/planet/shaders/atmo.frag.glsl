// Real-time single scattering through a spherical shell, ray-marched per
// fragment on the BACK faces of the atmosphere sphere (depthWrite off,
// additive, depth-tested against the terrain). View ray: VIEW_STEPS samples;
// each marches LIGHT_STEPS samples toward the sun for optical depth.
// Rayleigh and Mie get separate densities, phase functions and scale heights.
//
// Both marches use geometrically growing steps clustered at the ray's
// closest approach to the planet: the sunset band lives in the lowest
// ~25 km of the shell, and uniform steps (~110 km at the limb) average it
// away. Clustering resolves the red terminator without extra samples.
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uSunI;
uniform float uRp; // planet radius, km
uniform float uRa; // atmosphere outer radius, km (uRp + thickness)
uniform float uWorldScale; // km per world unit: uRa / 1.025
uniform vec3 uBetaR; // Rayleigh coefficients, km^-1
uniform float uBetaM; // Mie coefficient, km^-1
uniform float uMieG;

varying vec3 vWorldPos;

const float HR = 8.0; // Rayleigh scale height, km (8000 m)
const float HM = 1.2; // Mie scale height, km (1200 m)
const float GROW_V = 1.62; // view-step growth toward the closest approach
const float GROW_L = 1.8; // light-step growth

vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(-1.0);
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}

// (Rayleigh, Mie) optical depth from p to the shell edge along the sun ray,
// geometric steps clustered at the ray's own closest approach. vec2(1e9)
// signals planet shadow.
vec2 lightOpticalDepth(vec3 p) {
  vec2 tS = raySphere(p, uSunDir, uRp);
  if (tS.x > 0.0) return vec2(1e9);
  float t1 = raySphere(p, uSunDir, uRa).y;
  float tC = clamp(-dot(p, uSunDir), 0.0, t1);
  float odR = 0.0;
  float odM = 0.0;
  for (int seg = 0; seg < 2; seg++) {
    float t = seg == 0 ? 0.0 : tC;
    float len = seg == 0 ? tC : t1 - tC;
    if (len <= 0.0) continue;
    float dt = len * (GROW_L - 1.0) / (pow(GROW_L, float(LIGHT_STEPS / 2)) - 1.0);
    for (int j = 0; j < LIGHT_STEPS / 2; j++) {
      vec3 q = p + uSunDir * (t + dt * 0.5);
      t += dt;
      float h = max(length(q) - uRp, 0.0);
      odR += exp(-h / HR) * dt;
      odM += exp(-h / HM) * dt;
      dt *= GROW_L;
    }
  }
  return vec2(odR, odM);
}

void main() {
  vec3 ro = uCamPos * uWorldScale;
  vec3 rd = normalize(vWorldPos - uCamPos);

  vec2 tA = raySphere(ro, rd, uRa);
  if (tA.y <= 0.0) discard;
  float t0 = max(tA.x, 0.0);
  float t1 = tA.y;
  vec2 tP = raySphere(ro, rd, uRp);
  if (tP.x > 0.0) t1 = min(t1, tP.x); // the surface swallows the ray
  if (t1 <= t0) discard;

  float mu = dot(rd, uSunDir);
  float phR = 0.0597 * (1.0 + mu * mu); // 3/16pi * (1 + mu^2)
  float g2 = uMieG * uMieG;
  float phM = (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * uMieG * mu, 1.5));

  float tC = clamp(-dot(ro, rd), t0, t1);
  float odR = 0.0;
  float odM = 0.0;
  vec3 sum = vec3(0.0);

  // two geometric segments, [t0, tC] and [tC, t1], VIEW_STEPS/2 steps each
  for (int seg = 0; seg < 2; seg++) {
    float t = seg == 0 ? t0 : tC;
    float len = seg == 0 ? tC - t0 : t1 - tC;
    if (len <= 0.0) continue;
    float dt = len * (GROW_V - 1.0) / (pow(GROW_V, float(VIEW_STEPS / 2)) - 1.0);
    for (int i = 0; i < VIEW_STEPS / 2; i++) {
      vec3 p = ro + rd * (t + dt * 0.5);
      t += dt;
      float h = max(length(p) - uRp, 0.0);
      float dR = exp(-h / HR) * dt;
      float dM = exp(-h / HM) * dt;
      odR += dR;
      odM += dM;
      dt *= GROW_V;

      vec2 lod = lightOpticalDepth(p);
      if (lod.x > 1e8) continue; // in the planet's shadow
      vec3 tau = uBetaR * (odR + lod.x) + vec3(uBetaM) * (odM + lod.y);
      vec3 trans = exp(-tau);
      sum += trans * (uBetaR * (phR * dR) + vec3(uBetaM * phM * dM));
    }
  }

  gl_FragColor = vec4(sum * uSunI, 1.0);
}
