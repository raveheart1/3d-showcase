// (d) matcap: classic view-space-normal lookup into the procedurally painted
// matcap canvas (see environment.ts).
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewNormal;

uniform sampler2D uMatcap;

void main() {
  vec3 vn = normalize(vViewNormal);
  vec2 uv = vn.xy * 0.5 + 0.5;
  vec3 col = texture2D(uMatcap, uv).rgb;
  gl_FragColor = vec4(col, 1.0);
}
