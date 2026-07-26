// Sky dome vertex shader — unit sphere scaled to the dome radius, centered
// on the camera by the mesh transform.

varying vec3 vDir;

void main() {
  vDir = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
