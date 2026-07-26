// Instanced scatter fragment: facet normal from derivatives (flat shading),
// hemisphere ambient + directional sun, per-instance alpha fade, linear fog.

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform vec3 fogColor;
uniform float fogNear;
uniform float fogFar;

varying vec3 vTint;
varying float vFade;
varying vec3 vViewPos;
varying vec3 vColor;
varying float vFogDepth;

void main() {
  vec3 fdx = dFdx(vViewPos);
  vec3 fdy = dFdy(vViewPos);
  vec3 n = normalize(cross(fdx, fdy));
  // face the normal toward the camera for consistent lighting
  vec3 viewDir = normalize(vViewPos);
  if (dot(n, viewDir) < 0.0) n = -n;
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 hemi = mix(uGroundColor, uSkyColor, n.y * 0.5 + 0.5);
  // the tint recolors foliage/rock bodies (baked white) but leaves dark
  // trunks alone — gate on the baked green channel
  float tk = smoothstep(0.5, 0.95, vColor.g);
  vec3 base = vColor * mix(vec3(1.0), vTint, tk);
  vec3 col = base * (hemi + uSunColor * ndl);
  gl_FragColor = vec4(col, vFade);
  float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
}
