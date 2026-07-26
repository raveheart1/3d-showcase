// Emissive city lights: additive points, faded in as the surface turns away
// from the sun (smoothstep(0.1, -0.1, dot(N, sunDir))). Bloom does the rest.
uniform vec3 uSunDir;
uniform float uPixelScale;
uniform float uSize;
uniform float uIntensity;
varying vec3 vColor;
varying float vFade;

void main() {
  vec3 worldN = normalize(mat3(modelMatrix) * normalize(position));
  vFade = smoothstep(0.10, -0.10, dot(worldN, uSunDir));
  vColor = color * uIntensity;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(uSize * uPixelScale / -mv.z, 1.0, 5.0);
  gl_Position = projectionMatrix * mv;
}
