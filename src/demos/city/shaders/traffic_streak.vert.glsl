// Traffic streaks: one horizontal quad per car, stretched along its lane
// direction (instance matrix carries pos+yaw+scale). UV.x runs tail->head;
// the fragment shader paints the long-exposure red-tail / white-head trail.

attribute float aBright;

varying vec2 vUv;
varying float vBright;
varying vec3 vWorldPos;

void main() {
  vUv = uv;
  vBright = aBright;
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
