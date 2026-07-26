// Vorticity confinement: push velocity along the normalized gradient of
// |curl| crossed with curl, restoring the small swirls the grid dissolves.
// uEps is the exposed strength (curl parameter).
#include "./common.glsl"

varying vec2 vUv;

uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform vec2 uTexel;
uniform float uEps;
uniform float uDt;

void main() {
  float L = fluidSample(uCurl, vUv - vec2(uTexel.x, 0.0), uTexel).x;
  float R = fluidSample(uCurl, vUv + vec2(uTexel.x, 0.0), uTexel).x;
  float T = fluidSample(uCurl, vUv + vec2(0.0, uTexel.y), uTexel).x;
  float B = fluidSample(uCurl, vUv - vec2(0.0, uTexel.y), uTexel).x;
  float C = texture2D(uCurl, vUv).x;

  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= uEps * C;
  force.y *= -1.0;

  vec2 vel = texture2D(uVelocity, vUv).xy + force * uDt;
  gl_FragColor = vec4(vel, 0.0, 1.0);
}
