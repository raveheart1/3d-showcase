// (a) thin-film iridescence: per-channel interference from view angle and
// film thickness over a dark base, plus a sun glint. The film term uses the
// standard 2·d·cosθ optical path against three RGB reference wavelengths.
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewNormal;

uniform vec3 uBase;
uniform float uThickness; // nm
uniform vec3 uSunDir;

void main() {
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(cameraPosition - vWorldPos);
  float cosT = clamp(dot(n, v), 0.0, 1.0);

  // interference: phase = 4π·d·cosT / λ for RGB reference wavelengths
  vec3 lambda = vec3(650.0, 540.0, 450.0);
  vec3 phase = (4.0 * 3.14159265 * uThickness * cosT) / lambda;
  vec3 film = 0.5 + 0.5 * cos(phase);

  float fres = pow(1.0 - cosT, 3.0);
  vec3 col = uBase * (0.2 + 0.8 * cosT) + film * (0.3 + 0.7 * fres);

  // sun glint
  vec3 h = normalize(v + uSunDir);
  col += vec3(1.0, 0.9, 0.75) * pow(max(dot(n, h), 0.0), 120.0) * 0.8;

  gl_FragColor = vec4(col, 1.0);
}
