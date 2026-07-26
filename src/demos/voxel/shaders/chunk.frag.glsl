// Voxel chunk fragment shader — atlas sampling + baked AO + sun/hemisphere
// lighting + distance fog matched to the sky.
//
// Lighting model: directional sun (day/night driven from JS) plus a
// hemisphere ambient (sky/ground); the baked per-vertex AO does the heavy
// lifting in crevices. Ore faces add an emissive term that bloom picks up.
// Fog is a simple linear ramp to the sky horizon color.

uniform sampler2D uAtlas;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform float uSunI;
uniform vec3 uHemiSky;
uniform vec3 uHemiGround;
uniform vec3 uFogCol;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uCamPos;
uniform float uEmissiveI;
uniform float uAOEnabled;
uniform float uAlpha;

varying vec2 vUV;
varying float vTile;
varying float vAO;
varying float vEmissive;
varying vec3 vNormal;
varying vec3 vWorldPos;

void main() {
  // atlas: 128px, 4x4 tiles at 32px pitch (16px content + 8px border).
  // Derivatives of the CONTINUOUS block-unit UV pick the mip level, so merged
  // quads filter correctly and the fract() repeat never produces seam lines.
  vec2 cell = vec2(mod(vTile, 4.0), floor(vTile / 4.0));
  vec2 fuv = fract(vUV);
  vec2 uv = (cell * 32.0 + 8.0 + fuv * 16.0) / 128.0;
  vec2 duvdx = dFdx(vUV) * (16.0 / 128.0);
  vec2 duvdy = dFdy(vUV) * (16.0 / 128.0);
  vec4 tex = textureGrad(uAtlas, uv, duvdx, duvdy);

  vec3 N = normalize(vNormal);
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 hemi = mix(uHemiGround, uHemiSky, N.y * 0.5 + 0.5);
  // subtle per-axis shading so side faces read even under flat sun
  float axis = 1.0 - 0.12 * abs(N.x) - 0.06 * abs(N.z);
  float ao = mix(1.0, vAO, uAOEnabled);

  vec3 light = (uSunCol * (ndl * uSunI) + hemi) * axis * ao;
  vec3 col = tex.rgb * light + tex.rgb * vEmissive * uEmissiveI;

  float dist = length(vWorldPos - uCamPos);
  float fog = smoothstep(uFogNear, uFogFar, dist);
  col = mix(col, uFogCol, fog);

  gl_FragColor = vec4(col, tex.a * uAlpha);
}
