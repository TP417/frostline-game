# FROSTLINE — design doc

Original downhill snowboarding game for phones (portrait-first, works landscape + desktop).
No ads, no energy, no grind. Pick a mountain, drop in, ride a hand-tuned 1–3 minute run to
the finish line, collect coins, land tricks, beat medal times.

## Pillars
1. **Flow** – speed, carving and big air feel good within 5 seconds. Never a fail state; a
   crash costs speed, not the run.
2. **Variety** – every mountain looks and rides differently (palette, sky, gravity, width,
   features). Natural slopes are punctuated by wacky sci-fi urban zones (neon rooftops, maglev
   rails, holo billboards, tube tunnels).
3. **Phone-native** – one thumb is enough: drag anywhere to steer, tap/swipe up to jump,
   flick in the air for tricks, boost button bottom-right.

## Tech
- three.js r159 global build (`THREE`), loaded from jsDelivr in the published page.
  Local tests intercept that URL and serve `node_modules/three/build/three.min.js`.
- Our code: ES modules in `src/`, bundled by esbuild (`node build.mjs`) into ONE inline
  script inside `dist/index.html` (artifact, no doctype – host adds the skeleton) and
  `dist/dev.html` (same page + doctype/viewport for local testing).
- Never import three; use the global `THREE`.
- No external assets. All geometry procedural, all audio WebAudio-synthesized.
- Persistence: `localStorage` key `frostline.save.v1`, every access in try/catch.
- Perf budget (iPhone 12-class): ≤150 draw calls, ≤250k tris on screen, pixelRatio ≤ 2,
  no shadow maps (blob shadow under rider), fog hides the far clip. InstancedMesh for
  repeated props (trees, coins, rocks, lights).

## Course model (src/course.js)
- A course is a centerline sampled every `DS = 2` m along arc length `s`:
  `px,py,pz,yaw,pitch,hw` (hw = half width of rideable channel).
- Forward = -Z when yaw = 0. Right vector `R = (cos yaw, 0, sin yaw)`.
- Surface height at (s, x): `heightAt(s,x) = py(s) + bank(x,hw) + bumps(s,x) + ramps(s,x)`.
  `terrainHeightAt` = same without ramps (ramps are separate meshes).
- `worldAt(s, x, yAbs)` maps course coords to a world Vector3.
- Sections (`start, cruise, slalom, kickers, drop, canyon, city, tunnel, bigair, finish`)
  drive width/pitch/bump targets (smoothed) and feature placement.
- Features live in sorted arrays with 10 m buckets for fast lookup:
  `ramps, rails, obstacles, coins, rings, props`.
- `nominalSpeed[i]` – 1D speed simulation used to place air-coin arcs that match real jumps.

## World + rendering (src/world.js and friends)
- **Zones**: the course is cut into 200 m zones (`CHUNK_ROWS` = 100 rows). Each zone is one
  Group: terrain mesh (channel + outer hills merged), glossy ice decals, a ramp mesh, ONE merged
  mesh of all structures/spans (prop material with a `glow` attribute) and one InstancedMesh per
  natural prop kind. Zones outside `[s-60, s+ahead]` are hidden → ~40–75 draw calls.
- **Triangle winding**: grids are built with rows along -Z (forward) and columns along +X, so
  faces are `(a, b, c2), (b, d, c2)`. (The original world used the opposite winding: the slope
  was back-face culled and the sky showed through, which is what read as a "mirror".)
- `terrain.js`: canvas snow texture (grain, corduroy, seams, speckle; world-space UVs, 6 m tile),
  snow shader = Lambert + second rotated sample (anti-tiling) + view-dependent sparkle. Outer
  terrain: a short bank shelf, a flat-ish apron, rolling hills from ~30 m out; canyons blend to
  cliffs. Far backdrop: instanced peaks / mesas / rock stacks / skylines 230–760 m out.
- `ramps.js`: kicker mesh follows `Course.rampProfile` exactly (h·t² face, rounded shoulders,
  raised chevron lip band, cosine snow mound behind the lip).
- `props.js` (builders) + `biomes.js` (prop sets, cluster templates, footprints): forest,
  village, desert, crystal, neon, volcanic, lunar, canyon, tunnel. Sections pick a biome; each
  mountain lists its biome cycle, vehicles, sky props and backdrop mix in `mountains.js`.
- `spans.js`: light strings, neon arches, gondola lines (cabins animated), start/finish gates,
  balloon / blimp / drone geometry. `fx.js`: board trail (ring buffer, fades over 90 m) and
  GPU snowfall / ash / dust that wraps around the camera.
- `kit.js`: `Kit` (bake primitives into one geometry), `Batch`, `glowMaterial`.

## Camera (main.js `updateCamera`)
Low chase cam: 2.2 m above the snow, 6 m back (6.4 landscape), smoothing in course coordinates
(s locked to the rider so distance never stretches with speed). Look point 30 m ahead; pitch is
solved so the rider sits at 56% (portrait) / 60% (landscape) of screen height. FOV 72° portrait /
54° landscape + speed and boost kick. In the air the height lags and rises. Clamped above the
snow (under the camera and halfway to the rider) and below tunnel roofs.

## HUD
Distance top-centre (time · score under it, reward popups like "Air time +N" below), coins +
power-up timers top-left, restart + pause top-right, vertical progress track on the right
(finish flag, milestone gems, BEST ghost marker from the best run's per-second splits, %),
speedometer arc around the boost button bottom-left. Rider picker in the menu
(`save.rider`, `save.ownedRiders`).

## Player model (src/player.js)
State in course coordinates: `s, x, y (absolute world height), vs, vx, vy, grounded`.
- Ground: accelerate by slope, drag, carve drag; lateral follows steer input; banks push
  back to center. Launch when ground falls away faster than gravity (convex lip).
- Air: gravity (mountain-scaled), weak air control, tricks (spin/flip/grab).
- Landing: unfinished rotation > 70° = sketchy (speed loss), > 140° = wipeout.
- Obstacles: circle test in (s,x) when below obstacle height → wipeout (1.2 s), then
  1.5 s ghost invulnerability.
- Boost: meter 0..100 from coins (+2), rings (+25), tricks (points/40). Hold to burn.

## Controls
- Touch: drag horizontally anywhere (relative to touch start) = steer.
  Tap or flick up = jump (ground) / grab (air). Flick left/right in air = spin,
  flick down in air = flip. Boost button bottom-right (hold).
- Keyboard: ←/→ A/D steer, Space/↑ jump, in air ←/→ spin, ↓ flip, ↑ grab, Shift boost.

## Mountains (src/mountains.js)
Each: id, name, tagline, seed, length (m), base slope, width, gravity, palette, sky style,
section pool. Planned set (1–3 min each):
1. Powder Bowl – sunny morning pines, easy, 2.0 km
2. Glacier Rift – blue ice canyon, crystal spires, narrow walls, 2.8 km
3. Neon Pass – night, mountain megacity, rails/rooftops/holo billboards, 3.2 km
4. Aurora Ridge – starfield + aurora, huge kickers, 3.4 km
5. Ember Crest – sunset volcano, black rock, glowing vents, 3.6 km
6. Lunar Drift – terraformed moon, low gravity, ringed planet in sky, 4.0 km
+ Random Peak – new seed every time (endless variety).

## Testing
`node tests/shoot.mjs` – headless Chromium, iPhone emulation, intercepts CDN, captures
console errors, takes screenshots at given sim times via `window.__frostline` hooks.
`window.__frostline`: `{ startRun(id), setAutopilot(bool), simulate(seconds), snapshot(), state }`.
