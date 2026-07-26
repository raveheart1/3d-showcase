// Position pass: semi-implicit Euler integration. Reads the OLD position and
// the velocity written by this frame's velocity pass, writes the new position
// (xyz) + advanced life phase (w, wraps at 1 — drives sprite twinkle).
uniform sampler2D uPositions;
uniform sampler2D uVelocities;
uniform float uDt;

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uPositions, c, 0);
  vec4 V = texelFetch(uVelocities, c, 0);
  vec3 pos = P.xyz + V.xyz * uDt;
  float life = fract(P.w + uDt * (0.06 + 0.3 * V.w));
  gl_FragColor = vec4(pos, life);
}
