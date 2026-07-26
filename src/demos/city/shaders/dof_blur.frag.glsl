// DoF pass 2: bokeh gather over the half-res CoC buffer (16-tap poisson).
// Taps only contribute where their own CoC reaches the pixel, which keeps
// sharp silhouettes from bleeding into the blur.

uniform sampler2D tCoc;

varying vec2 vUv;

const vec2 POISSON[16] = vec2[16](
  vec2(-0.9420, -0.3993), vec2(0.9455, -0.7689), vec2(-0.0941, -0.9293), vec2(0.3449, 0.2938),
  vec2(-0.9158, 0.4577), vec2(-0.8154, -0.8791), vec2(-0.3827, 0.2767), vec2(0.9748, 0.7564),
  vec2(0.4432, -0.9751), vec2(0.5374, -0.4737), vec2(-0.2649, 0.4185), vec2(0.7919, 0.1909),
  vec2(-0.2418, -0.0970), vec2(0.1909, 0.9659), vec2(-0.6199, -0.0143), vec2(0.0671, 0.6793)
);

void main() {
  vec4 center = texture2D(tCoc, vUv);
  float radius = abs(center.a);
  vec3 acc = center.rgb;
  float wsum = 1.0;
  for (int i = 0; i < 16; i++) {
    vec2 p = vUv + POISSON[i] * radius;
    vec4 s = texture2D(tCoc, p);
    float reach = clamp(abs(s.a) / max(radius, 1e-5), 0.0, 1.0);
    float w = mix(0.08, 1.0, reach);
    acc += s.rgb * w;
    wsum += w;
  }
  gl_FragColor = vec4(acc / wsum, center.a);
}
