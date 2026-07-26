#include "./fog.glsl"

varying vec2 vUv;
varying float vBright;
varying vec3 vWorldPos;

void main() {
  float across = 1.0 - abs(vUv.y - 0.5) * 2.0;
  across *= across;
  float t = vUv.x; // 0 tail -> 1 head

  vec3 headCol = vec3(1.0, 0.88, 0.62) * 3.4;
  vec3 tailCol = vec3(1.0, 0.08, 0.035) * 2.6;
  float headZone = smoothstep(0.52, 0.97, t);
  float tailZone = smoothstep(0.5, 0.04, t);
  vec3 col = headCol * headZone + tailCol * tailZone;
  float a = across * max(headZone, tailZone * 0.9);
  a *= smoothstep(0.0, 0.02, t) * smoothstep(1.0, 0.99, t);
  col *= vBright * a;
  col *= 1.0 - fogAmount(vWorldPos) * 0.75;
  gl_FragColor = vec4(col, 1.0);
}
