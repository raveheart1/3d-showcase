# CUTS.md

Every simplification made against the original spec, and what it would take
to do it properly. Ordered by area. Nothing here is a stub or a TODO — each
item is a working feature with a documented approximation.

## Shell

- **Poster generation is skipped under `navigator.webdriver`.** Headless
  automation (the leak/e2e suites) needs deterministic runs; real browsers
  generate and cache posters in IndexedDB as specced. Proper: none — this is
  deliberate; the generator itself is the spec'd one.
- **The audio "panel" is not a separate widget.** Band→parameter mappings
  live as selects in the auto-generated control panel of each reactive demo,
  and mic/drop source controls live in the top bar. Proper: a dedicated
  collapsible panel with live band meters (the analyser already exposes all
  values; it's pure UI work).
- **MSAA (0/2/4/4 on the HDR scene target) instead of an FXAA pass.**
  Proper: write FXAA as a toggleable chain member; MSAA was chosen for
  quality per cost at each level.
- **CPU/GPU time split shows "gpu n/a" without
  `EXT_disjoint_timer_query_webgl2`** (spec allows "gracefully absent").
- **Perf table numbers are SwiftShader (software rendering).** The spec's
  "60 fps at medium on integrated graphics" could not be measured on this
  machine — no real GPU was available to the build environment. The
  published table is a conservative floor; the quality tables themselves
  follow the spec exactly, and adaptive fallback + hysteresis are
  implemented and covered by the e2e suites.

## Path tracer

- **Glass shadow rays use Beer–Lambert chord × 0.92** (Fresnel folded into
  a constant) instead of full multi-interface transmission; occluders past
  the glass exit aren't re-tested. Proper: continue the shadow ray through
  the dielectric interface chain with per-interface Fresnel weighting.
- **Click-to-focus distance is not written back to the URL** (the shell
  owns param writes; the focus slider still reflects/edits it). Proper:
  route it through the param system like any other edit.

## Particles

- **Text targets require OffscreenCanvas 2D in a worker** (all modern
  browsers); on failure the demo warns and falls back to sphere. Proper:
  none reasonable without shipping a font file (banned by the zero-asset
  rule).
- **Brightness is normalized by particle count**
  (`uBoost = brightness · (65536/count)^0.75`) so 65k and 1M read alike —
  an intentional deviation from raw additive stacking.

## Planet

- **The tangent-adjusted cube-sphere mapping is applied, then vertices are
  projected to exact unit length.** The raw warped mapping leaves face
  corners at r≈1.22 (visibly cubic silhouette); the warp is used for area
  uniformity, the projection for the exact sphere. The cube-sphere unit
  test asserts |v| = 1 within 1e-6 and area max/min < 2.0.
- **The progress bar is per-job (8 steps)**, not per-face-percent. Proper:
  progress callbacks inside each face job (chunked row loops).
- **Atmosphere sample counts are compile-time defines**, so a quality
  change rebuilds that one material (live uniforms carried over). Proper:
  dynamic uniform loop bounds (slower) or a defines-cache of materials.

## Metaballs

- **The glass material's background RT renders only while glass is
  active.** Proper: keep it live for all materials (costs a scene pass per
  frame).
- **At ultra (80³) a full repolygonize takes ~100–250 ms in the worker** —
  invisible to frame rate by design (double buffering), it only throttles
  mesh-update rate. Proper: incremental polygonization over dirty cells.

## Voxel

- **Water side faces drop their top edge 0.1** so the sea reads as a
  surface (standard trick); shorelines can show a 0.1 lip. Proper:
  per-vertex water level from neighbor columns.
- **Fog is a simple linear ramp to the horizon color**, not height-aware
  aerial perspective. Proper: height fog + sun-forward scattering in the
  chunk shader.

## Flight

- **No ground roll / landing**: the aircraft spawns in trimmed cruise;
  terrain contact is a crash + respawn. Proper: gear collision points +
  ground handling model.
- **The stall beeper needs a prior keydown** (browser autoplay policy);
  the visual STALL warning always works. Proper: none — platform rule.
- **The `c` key cycles the camera internally** and the panel's camera
  select doesn't reflect it (demo params are read-only to demos). Proper:
  shell support for demo→panel param write-back.

## Physics

- **Fracture shards use unique triangle-soup geometry**, not instancing —
  each Voronoi cell is unique, so instancing is impossible for the wall
  itself (all repeated bodies elsewhere are InstancedMesh per spec).
- **The loading-overlay e2e check uses a flag** because WASM init can beat
  the 40 ms DOM poll. Test-harness detail only.

## Fluid

- **The manual-bilinear fallback** (when half-float linear filtering is
  unavailable) is compile-guarded and could not be exercised on this
  machine — SwiftShader supports half-float linear, so the hardware path
  ran everywhere. Proper: force the define off in a test build and run the
  e2e against it.
- **Audio mapping additions** (emitter rate / beat burst) go slightly
  beyond the spec's interactive brief to satisfy "four demos react to
  audio".

## Reaction–Diffusion

- **The sphere's lat-long UV pinches at the poles** (inherent to that
  mapping); the default torus is genuinely seamless. Proper: a cube-mapped
  or icosahedral domain.

## City

- **Depth of field is quality-gated: off at low, on medium+** (the spec
  explicitly allowed this). The bokeh pass is original: HDR pre-pass →
  half-res CoC + 16-tap poisson gather → in-scene combine.
- **Lens droplets are additive rings/glints + mist**, not refraction (no
  distortion RT). Proper: a screen-copy pass with droplet normal offsets.
- **No car–car collision avoidance** — acceptable for the long-exposure
  light-trail look. Proper: graph-edge occupancy + following logic.

## Testing

- **The RNG chi-square uses df=99, p=0.001** over 10⁶ samples — a
  statistical test with a nonzero flake rate by construction (≈0.1%).
- **The heap-growth leg of the leak test reads `performance.memory`**,
  which only exists in Chromium; elsewhere the geometry/texture legs still
  enforce ±0.
- **DoF, gallery posters, and hover WebM are not covered by the automated
  gates** (posters are deliberately disabled under automation; DoF is
  medium+). They are covered by manual/e2e inspection where noted.

## Registry

- **The Phase 1 `cube` fixture is not registered** — the gallery is exactly
  the ten spec demos. Its source stays in `src/demos/cube/` as the
  contract reference example.
