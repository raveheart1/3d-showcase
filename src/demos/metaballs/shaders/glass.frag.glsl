// (c) refractive glass: the background (scene minus the blob) is rendered to
// uBackground each frame; we sample it offset by the view-space normal, with
// a per-channel scale for dispersion fringes, and blend a fresnel cubemap
// reflection on top.
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewNormal;

uniform sampler2D uBackground;
uniform samplerCube uEnv;
uniform vec2 uResolution;
uniform float uRefraction;
uniform float uDispersion;

void main() {
  vec3 n = normalize(vWorldNormal);
  vec3 vn = normalize(vViewNormal);
  vec3 v = normalize(cameraPosition - vWorldPos);

  vec2 uv = gl_FragCoord.xy / uResolution;
  vec2 off = vn.xy * uRefraction * 0.25;
  vec3 col;
  col.r = texture2D(uBackground, clamp(uv + off * (1.0 + uDispersion), 0.001, 0.999)).r;
  col.g = texture2D(uBackground, clamp(uv + off, 0.001, 0.999)).g;
  col.b = texture2D(uBackground, clamp(uv + off * (1.0 - uDispersion), 0.001, 0.999)).b;

  // slight absorption tint through the body
  col *= vec3(0.92, 0.99, 0.97);

  float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 4.0);
  vec3 refl = textureCube(uEnv, reflect(-v, n)).rgb;
  col = mix(col, refl, clamp(fres * 1.2, 0.0, 1.0) * 0.85);

  gl_FragColor = vec4(col, 1.0);
}
