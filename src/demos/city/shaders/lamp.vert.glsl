// Street lamp glows: one camera-facing billboard per lamp head. aLamp =
// (world xyz, brightness); aTint = per-lamp color (sodium warm, rare cool,
// rare dead). The fragment paints a hot core + soft halo — HDR-bright so
// bloom turns each into a sodium point source, and the emissive-mask pass
// picks them up as light-shaft sources.

attribute vec3 aPos;
attribute float aBright;
attribute vec3 aTint;

uniform vec3 uCamPos;

varying vec2 vUv;
varying float vBright;
varying vec3 vTint;

void main() {
  vUv = uv;
  vBright = aBright;
  vTint = aTint;
  vec3 toCam = uCamPos - aPos;
  float dist = length(toCam);
  vec3 fwd = toCam / max(dist, 1e-3);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd));
  vec3 up = cross(fwd, right);
  // wide halo quad; fade hard when close so it never whites out the frame
  float nearFade = smoothstep(3.0, 16.0, dist);
  vBright *= 0.15 + 0.85 * nearFade;
  // distance-compensated size: from afar the halo grows so street lamps
  // merge into continuous sodium strings (aerial readability)
  float sizeK = 1.0 + min(dist * 0.004, 2.2);
  vec3 wp = aPos + right * position.x * 3.2 * sizeK + up * position.y * 4.2 * sizeK;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
