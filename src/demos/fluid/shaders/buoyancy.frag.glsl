// Buoyancy: dye density adds an upward force; when the temperature channel
// (dye alpha) is active it lifts too. uSigma / uBeta arrive pre-scaled to
// grid-cells/s^2 so the sliders are resolution-independent.
#include "./common.glsl"

varying vec2 vUv;

uniform sampler2D uVelocity;
uniform sampler2D uDye;
uniform vec2 uTexelV;
uniform vec2 uTexelD;
uniform float uDt;
uniform float uSigma; // lift per unit dye density
uniform float uBeta;  // lift per unit temperature

void main() {
  vec4 dye = fluidSample(uDye, vUv, uTexelD);
  float density = dot(dye.xyz, vec3(0.3333333));
  vec2 vel = texture2D(uVelocity, vUv).xy;
  vel.y += uDt * (uSigma * density + uBeta * dye.w);
  gl_FragColor = vec4(vel, 0.0, 1.0);
}
