// Chain step 2: composite scene + bloom, exposure, tonemap to LDR linear.
// uMode: 0 = ACES filmic, 1 = Reinhard, 2 = none (linear passthrough).
#include <tonemap>

varying vec2 vUv;

uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform float uBloomIntensity;
uniform float uExposure;
uniform int uMode;

void main() {
  vec3 hdr = texture2D(tScene, vUv).rgb + texture2D(tBloom, vUv).rgb * uBloomIntensity;
  hdr *= uExposure;
  vec3 c = uMode == 0 ? acesFilmic(hdr) : (uMode == 1 ? reinhard(hdr) : hdr);
  gl_FragColor = vec4(c, 1.0);
}
