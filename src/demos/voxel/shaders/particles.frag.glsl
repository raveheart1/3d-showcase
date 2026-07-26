// Block-break particle fragment shader — square voxel motes, no texture.

uniform float uSunI;
uniform vec3 uSunCol;
uniform vec3 uHemiSky;

varying vec3 vColor;
varying float vFade;

void main() {
  vec3 light = uSunCol * uSunI * 0.6 + uHemiSky * 0.9;
  gl_FragColor = vec4(vColor * light, vFade);
}
