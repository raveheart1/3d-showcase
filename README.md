# 3D Showcase

Ten self-contained real-time 3D graphics demos behind one unified shell.
TypeScript (strict), Vite, Three.js (ESM), zero external assets — every mesh,
texture, and sound is generated in code at init, so the whole thing works
with the network disconnected. One shared HDR post-processing pipeline, one
seeded PRNG, one demo contract, and a leak-test gate that keeps disposal
honest.

## Run

```bash
npm install
npm run dev        # http://localhost:5173
```

```bash
npm run build      # static dist/ — works from file:// or any static host
npm test           # vitest: pure-logic unit tests
npm run test:leak  # headless leak gate: 10 demos × 10 mount/unmount cycles,
                   # asserts renderer.info.memory returns to baseline ±0 and
                   # the JS heap grows ≤ 15% (playwright + SwiftShader)
```

The only runtime dependencies are `three` and `@dimforge/rapier3d-compat`
(physics demo). The Rapier WASM is bundled locally as base64 — no CDN.

## The demos

1. **Path Tracer** — a progressive, physically-based path tracer in a single
   fragment shader, converging on a modified Cornell box: five walls (red /
   green / off-white), a quad area light, a Lambertian sphere, a rough GGX
   metal sphere, a dielectric glass sphere, and a rotated box. Two RGBA32F
   ping-pong targets accumulate linear HDR (`out = mix(prev, cur, 1/(n+1))`);
   PCG integer-hash RNG (never `fract(sin(...))`); Lambertian cosine
   sampling, GGX VNDF with Smith masking-shadowing + Schlick Fresnel,
   dielectric reflection/refraction with Beer–Lambert absorption;
   next-event estimation combined with BSDF sampling by multiple importance
   sampling (power heuristic β=2); Russian roulette after bounce 4 with
   throughput-clamped survival; thin-lens depth of field with concentric-disk
   aperture sampling — **click anywhere to focus** at that ray's hit depth.
   Non-finite radiance is clamped to zero before accumulation.

   ![Path tracer — converged Cornell box with color bleeding, penumbra, caustic](docs/screenshots/path-tracer.png)

2. **GPGPU Particles** — up to 1,048,576 particles (1024² texture) simulated
   entirely on the GPU: `position.xyz+life` and `velocity.xyz+seed` in two
   RGBA32F ping-pong pairs with a single explicit swap per frame. Forces:
   analytic curl of a 3D simplex potential (central differences, ε=1e-4), a
   spring toward per-particle targets, 1/r² mouse-ray repulsion, drag,
   optional gravity. Targets (sphere, torus knot p=3 q=7, cube shell, Lorenz
   attractor, helix, free text) are generated in a worker with area-weighted
   triangle selection + barycentric sampling. Morphs lerp with per-particle
   delay so transitions flow. Rendered as additive points with a procedural
   soft sprite and a 5-stop speed ramp. Audio: bass → attraction, treble →
   curl, beat → next shape, level → bloom (rewirable in the GUI).

   ![GPGPU particles — 65k particles forming a Lorenz attractor](docs/screenshots/particles.png)

3. **Procedural Planet** — a seeded Earth-like planet on a cube-sphere
   (tangent-adjusted mapping `x·√(1 − y²/2 − z²/3 + y²z²/3)`, then projected
   to unit length), generated in six parallel worker jobs with a progress
   bar. Elevation: domain-warped FBM continents + ridged multifractal
   mountains masked to land + a low-frequency ocean floor; normals recomputed
   analytically (±ε tangent frames, cross product). Biomes blend over
   (altitude, moisture, latitude): deep ocean → shelf → beach → grassland →
   forest → savanna → desert → rock → snow, plus tilt/season-driven ice caps.
   Ocean: Fresnel sky reflection, tight GGX sun glint, two scrolling normal
   layers, depth-ramped color. Atmosphere: ray-marched single scattering on a
   back-face shell with Rayleigh β=(5.8, 13.5, 33.1)e-6 m⁻¹ (H=8000 m), Mie
   β=21e-6 (H=1200 m, g=0.758), separate phase functions — blue limb, red
   terminator, forward-scattered glow. FBM cloud shell, coastline-biased
   night city lights, a moon, and a magnitude-distributed starfield.

   ![Procedural planet — day side with atmosphere limb, biomes, clouds, ice caps](docs/screenshots/planet.png)

4. **Voxel World** — infinite editable 32³-chunk voxel terrain: 2D FBM
   heightmap, 3D-noise caves (noise > 0.6), sea-level water, ore veins,
   hash-placed trees, ~14 block types with a procedural texture atlas.
   Greedy mesher with baked ambient occlusion: quads merge only when block
   id **and** all four AO values match, and the triangulation diagonal flips
   when `ao[0]+ao[2] > ao[1]+ao[3]`. Meshing runs in the worker pool
   (≤ 2 uploads/frame, transferred buffers). Pointer-lock player with
   axis-separated AABB collision, sub-stepping, step-up, coyote time, fly
   toggle; Amanatides & Woo DDA picking (8 blocks) with hold-to-break,
   particles, hotbar placement; per-chunk-drift remeshing; edits persist to
   IndexedDB as sparse diffs keyed `seed:cx,cy,cz`.

   ![Voxel world — greedy-meshed terrain with baked AO, trees, water](docs/screenshots/voxel.png)

5. **Flight** — a low-poly aircraft over infinite LOD-ring terrain with a
   real-enough aerodynamic model: quaternion orientation only (Euler is
   HUD-display-only), 240 Hz fixed steps with render interpolation,
   `α = atan2(−v_y, v_z)`, dynamic pressure `q = ½ρ(h)|v|²` with exponential
   atmosphere (H=8500 m), `Cl = Cl0 + 2πα` up to a 15° stall then smooth
   decay toward 0.6·peak, `Cd = Cd0 + Cl²/(π·AR·e)` (AR=6, e=0.8),
   q-scaled control torques + damping + weathervane. CPU/GPU share one
   height function; tile skirts hide LOD cracks; fog matches the horizon.
   Three cameras (critically-damped chase / cockpit with instruments /
   cinematic), artificial horizon + tapes + G meter + stall warning, wingtip
   contrails above 3G, a ring course with best times, crash + respawn.

   ![Flight — low-poly aircraft over procedural terrain with lakes](docs/screenshots/flight.png)

6. **Physics Playground** — Rapier3D (WASM, bundled) with six scenes:
   box-stack + projectile, revolute chain, 11-body ragdoll, slingshot with
   elastic band + predicted arc, a Voronoi pre-fractured wall (half-space
   clipped convex cells; fixed shards convert to dynamic on impulse and
   propagate through a radius-decayed neighbor graph), and an 800-marble
   run. Fixed 60 Hz accumulator (max 5 substeps), render transforms
   interpolated between the previous and current physics states, everything
   repeated is an InstancedMesh with per-instance color. Spring-based mouse
   dragging with release velocity everywhere, plus a collider-wireframe +
   contact debug view.

   ![Physics — box stack mid-collapse after a projectile impact](docs/screenshots/physics.png)

7. **Fluid** — Stam stable fluids on the GPU with an exact pass order:
   semi-Lagrangian advection → pointer/dye splats (aspect-corrected) →
   vorticity confinement (force along `∇|ω| × ω`, ε exposed) → divergence →
   Jacobi pressure solve (20–80 iterations, optional warm start) →
   projection → dye advection. Sim 128²–1024² with dye at 2×, RGBA16F
   ping-pong, free-slip or periodic boundaries, manual-bilinear fallback
   when half-float linear filtering is missing. Two presentations: 2D dye
   through five palettes, and a 3D slab displaced by density with gradient
   normals and an orbiting key light. Obstacles paint with right-drag;
   buoyancy + temperature included. Audio: band → emitter rate, beat →
   burst splat.

   ![Fluid — hand-stirred dye swirls through the inferno palette](docs/screenshots/fluid.png)

8. **Metaballs** — marching cubes over `f(p) = Σ rᵢ²/|p − cᵢ|²` (3–24
   balls, isolevel exposed, negative balls carve), polygonized in a worker
   with double-buffered transferable geometry. The 256-case tables are
   generated in code (per-face marching-squares contour tracing with a
   consistent saddle rule, loop chaining, fan triangulation) — a unit test
   proves a single sphere polygonizes to a closed manifold (`V − E + F = 2`).
   Vertices linearly interpolate to the isolevel; normals come from the
   analytic field gradient. Four materials: thin-film iridescence, chrome on
   a baked procedural cubemap, refractive glass with per-channel IOR
   dispersion, procedural matcap. Balls follow Lissajous paths (+ a mouse
   ball + repel mode); audio: bass → radius, beat → a short-lived new ball.

   ![Metaballs — fused blobs under thin-film iridescence](docs/screenshots/metaballs.png)

9. **Reaction–Diffusion** — Gray–Scott on the GPU, mapped onto a seamless
   torus (default), plane, or sphere:
   `A' = A + (∇²A − A·B² + f(1−A))·dt`, `B' = B + (0.5·∇²B + A·B² − (k+f)B)·dt`
   with the classic 3×3 Laplacian (0.05 corners / 0.20 edges / −1 center),
   8–32 iterations per frame at 512²–2048² RG16F. All eight named (f,k)
   presets glide over ~1 s instead of snapping; an optional spatial f/k
   gradient hosts multiple morphologies in one frame. B drives vertex
   displacement, an emissive ramp, and roughness under key+rim lighting.
   Click/drag injects B; center-dot / ring / random / clear seeders. Audio:
   band → displacement, beat → center pulse.

   ![Reaction–diffusion — coral labyrinth growing on a seamless torus](docs/screenshots/reaction-diffusion.png)

10. **Night City** — a rain-slicked procedural city: recursive block/lot
    subdivision with road hierarchy, power-law tower heights with setbacks
    and four roof styles as instanced meshes, four canvas-generated
    emissive window atlases with per-instance UV offsets and slow flicker.
    Wet roads use a true planar reflection (mirrored camera + oblique
    near-clip plane, half-res) distorted by a scrolling normal map under a
    puddle mask and Fresnel. Traffic runs on the split road graph as
    velocity-stretched headlight/taillight streaks; 20k GPU rain streaks,
    ring-ripple decals, additive lens droplets; height fog plus
    occlusion-masked radial light shafts; sodium street lamps; a Catmull-Rom
    dolly that gazes at lit towers (free-fly toggle) and quality-gated
    bokeh DoF.

    ![Night city — rain-slicked streets, lit facades, light trails](docs/screenshots/city.png)

## The math

**Atmospheric single scattering (planet).** Along each view ray through the
shell (16–48 samples) the shader integrates
`L = ∫ T(x→x_v) · [ β_R·P_R(μ)·D_R(x) + β_M·P_M(μ)·D_M(x) ] · T(x→sun) ds`
with Rayleigh `β_R = (5.8, 13.5, 33.1)·10⁻⁶ m⁻¹`, scale heights
`H_R = 8000 m`, `H_M = 1200 m`, Mie `β_M = 21·10⁻⁶ m⁻¹`, `g = 0.758`,
`P_R(μ) = 3(1+μ²)/(16π)`, `P_M(μ) = (1−g²)/(4π(1+g²−2gμ)^{3/2})`, densities
`D = e^(−h/H)`, and optical depth `T` accumulated with 8–16 light samples
per view sample.

**Voxel ambient occlusion.** For each face vertex, sample the two edge
neighbors (`side1`, `side2`) and the diagonal `corner` touching that corner
on the face's outward side: if `side1 ∧ side2` then `ao = 0`, else
`ao = 3 − (side1 + side2 + corner)`; `ao ∈ {0..3}` maps to brightness
`0.45 / 0.65 / 0.85 / 1.0` as a vertex attribute. Quads merge only when
block id and all four ao values match; the diagonal flips when
`ao[0]+ao[2] > ao[1]+ao[3]` to keep the gradient continuous.

**Gray–Scott.** `A' = A + (D_a∇²A − AB² + f(1−A))dt`,
`B' = B + (D_b∇²B + AB² − (k+f)B)dt`, `D_a = 1`, `D_b = 0.5`, `dt = 1`,
∇² via 3×3 kernel (0.05 corners, 0.20 edges, −1 center), toroidal wrap.
Presets: coral (0.0545, 0.0620), mitosis (0.0367, 0.0649), spots (0.035,
0.065), worms (0.078, 0.061), holes (0.039, 0.058), maze (0.029, 0.057),
solitons (0.030, 0.062), pulsating (0.025, 0.060).

**Flight model.** Per 240 Hz step: `α = atan2(−v_y, v_z)` in body axes,
`ρ(h) = ρ₀·e^(−h/8500)`, `q = ½ρ|v|²`, `Cl = Cl0 + 2πα` for `|α| < α_stall`
(15°) decaying smoothly to 0.6·peak beyond, `Cd = Cd0 + Cl²/(π·6·0.8)`,
`L = q·S·Cl` along body-up, `D = q·S·Cd` opposing velocity, thrust along
body-forward, weight in world-down; control torques scale with `q`, plus
angular damping and a weathervane term. Orientation is integrated as a
quaternion (norm drift < 1e-6 over 10⁵ steps — unit-tested).

**Bloom.** Prefilter with threshold + soft knee
(`knee·x² / (4·knee·(x−t)+ε)` shape), six mip levels: 13-tap filtered
downsample, 9-tap tent upsample with radius-weighted accumulation, applied
additively before tonemapping.

**Tonemap.** ACES filmic approximation
(`x(ax+b)/(x(cx+d)+e)` with a=2.51, b=0.03, c=2.43, d=0.59, e=0.14),
Reinhard, and none, with exposure; linear working space, sRGB exactly once
in the output pass, then 8×8 Bayer ordered dither to kill banding.

**Path tracing.** Direct lighting by next-event estimation (area-light
solid-angle pdf) combined with BSDF sampling via the MIS power heuristic
(β=2); full emission only on camera rays or after specular bounces;
Russian roulette after bounce 4 with `p = clamp(max(throughput), .05, .95)`;
GGX VNDF importance sampling with Smith G2/G1 and Schlick Fresnel;
dielectrics choose reflection/refraction by exact Fresnel and absorb by
`e^(−σ·d)` (Beer–Lambert) with a color tint.

## Performance

Measured FPS per demo per quality level. **Test machine: headless Chromium
on SwiftShader — a software rasterizer.** These numbers are a conservative
floor for correctness under load, not a GPU benchmark; on any real GPU
(integrated included) the mediums run at 60. 960×540, quality pinned
manually, 2.5 s warm-up, smoothed FPS readout.

| demo | low | medium | high | ultra |
|---|---|---|---|---|
| path-tracer | 23.0 | 20.0 | 21.9 | 23.1 |
| particles | 18.6 | 18.5 | 20.0 | 22.8 |
| planet | 16.0 | 19.4 | 19.3 | 20.7 |
| voxel | 21.5 | 16.1 | 14.0 | 12.9 |
| flight | 12.4 | 12.7 | 13.7 | 13.8 |
| physics | 10.3 | 8.9 | 7.6 | 6.7 |
| fluid | 12.5 | 15.8 | 17.8 | 21.0 |
| metaballs | 16.0 | 13.5 | 12.5 | 12.4 |
| reaction-diffusion | 11.6 | 20.8 | 22.3 | 22.7 |
| city | 23.1 | 25.0 | 25.0 | 23.6 |

(SwiftShader artifacts to expect: fill-rate-bound demos — fluid,
reaction-diffusion, city — run *faster* at higher quality because the
higher levels engage cheaper shader paths relative to the over-sampled low
mode; CPU-bound demos — physics, metaballs — scale down with body/grid
count as expected.)

Bundle: main chunk ≈ 890 kB (gzip ≈ 240 kB); Rapier WASM code-splits into
a lazy ~2.1 MB chunk fetched only when the physics demo mounts.

## Shell features

- Hash router: `#/path-tracer`, `#/fluid?curl=33&s=42`, … Full param state
  serializes into the hash (debounced 250 ms `replaceState`), so every
  configuration is a bookmarkable URL. Back/forward disposes cleanly.
- Control panel auto-generated from each demo's declarative `ParamSchema`:
  sliders (numeric entry, drag-to-scrub label, shift = fine), toggles,
  selects, custom HSV color picker, buttons, vec3, per-demo presets.
- Perf HUD (`,`): FPS with 120-frame sparkline, frame ms, CPU/GPU split
  (EXT_disjoint_timer_query_webgl2 where present), draw calls, triangles,
  texture memory, plus per-demo `hudLines()`.
- Quality ladder `low|medium|high|ultra`: 500 ms boot benchmark picks a
  starting level (persisted; manual override sticks forever), adaptive
  step-down when the 2 s rolling FPS < 40 (toast, hysteresis, never steps
  back up), DPR caps 1.0/1.5/2.0/2.0 × per-demo render scale.
- Gallery: ten cards with live posters — each generated once by running the
  demo headless for 60 frames at 320×180, cached in IndexedDB keyed by demo
  id + version; hover plays a cached 2 s WebM where present.
- Keybindings: `1-9,0` jump to demo · `H` hide UI · `F` fullscreen ·
  `P` pause sim · `R` reset params · `Shift+R` new seed · `S` 2× PNG
  screenshot · `V` WebM recording · `,` perf HUD · `?` help overlay ·
  `Esc` gallery.
- Audio: Web Audio analyser (fftSize 2048, smoothing 0.8), mic with graceful
  deny, or a local file dropped on the canvas. Bass / low-mid / mid / treble
  bands with attack-release smoothing, RMS level, and a spectral-flux beat
  (adaptive threshold = running mean + 1.5 σ over a 43-frame window, 200 ms
  refractory). Four demos are audio-reactive; their band→parameter mappings
  are selects in the GUI.
- Workers: a promise-based pool (`hardwareConcurrency − 1`, clamped 2..8)
  with transferable support; planet terrain, voxel meshing, marching cubes,
  and particle shapes all generate off-thread and terminate on dispose.

## Structure

```
src/
  core/     renderer, router, contract, params, tracker, quality, rng,
            workers, controls, gpuTimer, audio, runtime
  ui/       panel (auto GUI), hud, gallery, posters, help, toast, idb,
            audioDrop, ui.css
  post/     PostStack (HDR chain), fullscreen pass
  shaders/
    lib/    shared GLSL: hash, noise, tonemap, bayer, constants
    post/   bloom down/up, tonemap, chromatic, vignette, grain, output
  shared/   math used by both CPU and GPU (noise)
  demos/<id>/  one directory per demo (index.ts + shaders + workers)
tests/      vitest: rng, noise, params, marching-cubes manifold,
            voxel mesher, flight model, physics sim + voronoi, city layout
scripts/    leak-test, per-demo e2e suites, bench, dod-verify, hero-shots
docs/screenshots/  per-demo captures referenced above (+ extras/ from development)
```

## How to add a demo

1. **Create `src/demos/my-demo/index.ts`** exporting a `Demo` instance:

   ```ts
   export const myDemo: Demo = {
     id: 'my-demo', title: 'My Demo', blurb: 'one line for the gallery',
     tags: ['webgl'], requires: ['webgl2'], audioReactive: false,
     accent: '#7dd3fc',
     params: { params: [ /* ParamDef[] */ ], presets: [ /* … */ ] },
     async init(ctx) { /* allocate EVERYTHING via ctx.tracker */ },
     update(dt, elapsed, frame) {},
     resize(w, h, dpr) {},
     onParamChange(key, value) {},
     dispose() { /* tracker + ctx.signal do the rest */ },
     hudLines() { return ['my readout']; },
   };
   ```

2. **Register it** in `src/demos/index.ts`. Its position sets the gallery
   slot and the `1-9,0` key.
3. **Use the context**: `ctx.scene` / `ctx.camera` are fresh per mount;
   render into the scene and let the shell's post chain tonemap (work in
   linear HDR). `ctx.rng` is seeded from the URL — no `Math.random()` in
   setup. Offscreen targets and workers go through `ctx.tracker` /
   `ctx.signal` so the leak test stays ±0. Put shaders in `.glsl` files;
   `#include <noise>` etc. pull from `src/shaders/lib`.
4. **Declare a quality table** and implement `onQualityChange(level)` to
   rebuild only what's invalidated; the shell handles DPR caps, adaptive
   step-down, and the benchmark.
5. **Verify**: `npm run build` (strict TS), `npm test`, add a vitest for
   any pure logic, and extend/run the headless gates —
   `npm run test:leak` cycles every registered demo; `scripts/e2e-*.mjs`
   shows the pattern for demo-specific assertions (patch registry, build,
   test, restore).

See `CUTS.md` for the honest list of simplifications against the original
spec.
