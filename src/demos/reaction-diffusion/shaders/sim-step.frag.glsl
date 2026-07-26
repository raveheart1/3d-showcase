// Gray–Scott reaction–diffusion, one iteration per pass.
//   A' = A + (Da·lapA − A·B² + f·(1 − A))·dt
//   B' = B + (Db·lapB + A·B² − (k + f)·B)·dt
// with Da = 1.0, Db = 0.5, dt = 1.0. State lives in .r (A) and .g (B) of an
// RG16F ping-pong texture. Laplacian: 3x3 kernel, 0.05 corners / 0.20 edges /
// −1.0 center. The texture wraps (RepeatWrapping), so offsets wrap too.
varying vec2 vUv;

uniform sampler2D tState;
uniform vec2 uTexel;     // 1 / grid resolution
uniform float uFeed;     // f
uniform float uKill;     // k
uniform float uGradient; // 1: f and k vary spatially -> coexisting morphologies

void main() {
  vec2 c = texture2D(tState, vUv).rg;

  vec2 lap = -c;
  lap += 0.20 * texture2D(tState, vUv + vec2(uTexel.x, 0.0)).rg;
  lap += 0.20 * texture2D(tState, vUv - vec2(uTexel.x, 0.0)).rg;
  lap += 0.20 * texture2D(tState, vUv + vec2(0.0, uTexel.y)).rg;
  lap += 0.20 * texture2D(tState, vUv - vec2(0.0, uTexel.y)).rg;
  lap += 0.05 * texture2D(tState, vUv + uTexel).rg;
  lap += 0.05 * texture2D(tState, vUv + vec2(uTexel.x, -uTexel.y)).rg;
  lap += 0.05 * texture2D(tState, vUv + vec2(-uTexel.x, uTexel.y)).rg;
  lap += 0.05 * texture2D(tState, vUv - uTexel).rg;

  float f = uFeed;
  float k = uKill;
  if (uGradient > 0.5) {
    f *= mix(0.85, 1.15, vUv.x);
    k += (vUv.y - 0.5) * 0.008;
  }

  float a = c.r;
  float b = c.g;
  float reaction = a * b * b;
  a += lap.x - reaction + f * (1.0 - a); // Da = 1.0, dt = 1.0
  b += 0.5 * lap.y + reaction - (k + f) * b; // Db = 0.5

  gl_FragColor = vec4(clamp(a, 0.0, 1.0), clamp(b, 0.0, 1.0), 0.0, 1.0);
}
