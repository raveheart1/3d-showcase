// Shared helpers for the planet demo's surface shaders.
// Everything works in linear HDR space; the post stack tonemaps once.

// Dynamic polar caps. Local (planet-fixed) direction, normalized elevation,
// sin(axialTilt) and season (-1..1) in; coverage factor out. Caps grow with
// tilt and lean toward the winter pole with season. Smooth edges, no cutoffs.
float iceFactor(vec3 localDir, float elevNorm, float tiltSin, float season) {
  float effLat = abs(localDir.y - season * tiltSin * 0.42);
  float edge = 0.88 - tiltSin * 0.20; // cap edge sinks toward the equator with tilt
  return smoothstep(edge, edge + 0.07, effLat + max(elevNorm, 0.0) * 0.06);
}

// Direct-sun transmittance through the atmosphere for a surface point, as a
// function of sun zenith cosine: flat-atmosphere airmass through the Rayleigh
// and Mie scale heights. Paints the day side white at noon and deep red at
// the terminator — the dominant sunset cue from orbit.
vec3 sunTransmittance(float cosZenith, vec3 betaR, float betaM) {
  float cz = clamp(cosZenith, 0.02, 1.0);
  vec3 tau = betaR * (8.0 / cz) + vec3(betaM * (1.2 / cz));
  return exp(-tau);
}

// Cheap single-scatter sky approximation used for ocean reflections, tuned to
// match the ray-marched atmosphere shell (same Rayleigh/Mie phase shapes).
vec3 skyApprox(vec3 dir, vec3 sunDir, float sunI) {
  float mu = clamp(dot(dir, sunDir), -1.0, 1.0);
  float phR = 0.0597 * (1.0 + mu * mu);
  float g = 0.758;
  float g2 = g * g;
  float phM = (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
  float zen = clamp(dir.y, 0.0, 1.0);
  float horizon = pow(1.0 - zen, 2.5);
  vec3 betaTint = vec3(0.32, 0.56, 1.0); // relative Rayleigh tint
  vec3 col = betaTint * (0.06 + 0.5 * horizon) * (0.4 + 0.6 * phR);
  col += vec3(1.0, 0.72, 0.42) * phM * 0.055;
  return col * sunI * 0.05;
}
