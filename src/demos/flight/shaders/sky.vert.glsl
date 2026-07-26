// Sky dome: gradient zenith -> horizon + sun disc and forward glow.
// The horizon band uses the EXACT scene fog color (shared Color instance as
// uniform), so terrain fog dissolves into the sky seamlessly.

varying vec3 vDir;

void main() {
  vDir = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
