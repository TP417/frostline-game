# FROSTLINE review: Safari/iOS, physics, perf, menus (Luna)

Line numbers refer to commit `daefc96` (the committed core). Sol's uncommitted work moves
code around, so each fix names the function too. Every **Evidence** line can be re-run:

| Test | Command | What it covers |
|---|---|---|
| Safari engine | `node build.mjs && node tests/webkit.mjs` | WebKitGTK 2.52 (WebKit + JavaScriptCore) under Xvfb: boot, autopilot runs, pixels, clicks, touch, leaks, context loss, iOS 15.0-15.3, no-WebGL |
| Physics/pacing | `node tests/physics.mjs` | headless in Node: ramp side entry, coin/obstacle placement, seeded bot run, medals, events per 10 s |
| Screenshots | `node tests/shoot.mjs --mountain powder [--landscape]` | Chromium iPhone 14 emulation, PNGs + draw calls, results-panel fit |

All three take `--root <checkout>` or `--src <dir>`, so a commit can be tested in a `git worktree`
while `src/` is mid-edit.

### Status by commit (re-tested)
| Item | `308c0bf` (riders + player) |
|---|---|
| C1 ramp side rocket launch | **Fixed.** Side-entry probe max vy < 20 m/s on all courses; bot max vy 8.8-15.4 m/s |
| M3 roller pops at boost speed | **Fixed.** Bot roller pops fell from 0.4-1.3 to 0-0.2 per 10 s |
| H4 restart leak | **Rider part fixed.** Geometries stay at 108 over 4 restarts. `World.dispose` still skips `InstancedMesh.dispose()`, whose instance buffers `renderer.info` does not count |
| H1, H2, H3, M1, M11 | Open (WebKit: legacy + nogl still warn; bot still takes gold everywhere) |
| WebKit smoke | 44 pass, 0 fail, 2 warn (H1, M11); tick 0.15-0.2 ms, render 22-30 ms per frame on software GL |

New, from the bot run on `308c0bf`: with roller pops gone, **jumps per 10 s fell to 0.3-0.9** (one
jump every 11-33 s) and the longest stretch with no jump, dodge, coin line or ring is 5.6-7.3 s. The
course needs more launch features to feel dynamic (see Visual review: pacing).

---

## Critical

### C1. Steering into the side of a ramp launches the rider about 500 m into the sky
`src/player.js:133-143` (grounded branch of `update`) with `src/course.js:186-193` (`rampHeightAt`
has a hard vertical edge at `|x - r.x| = w/2`).

Riding into a ramp from the side raises `heightAt` by up to `r.h` in one 1/120 s step, so
`vyFollow = (gy - y) / dt` reaches 200-350 m/s and gets stored in `this.vy`. On the next step the
surface is flat again, so `need` is hugely negative, `vy > vyFollow` is true, and `_takeoff(this.vy)`
fires with that speed.

**Evidence:** `tests/physics.mjs` side-entry probe, every mountain: max vy 190-353 m/s, 300-550 m
above the snow. In Sol's current working tree the **autopilot hits it in normal runs** (wider
slopes, more ramps): neon max vy 155 m/s, 1020 m altitude; powder 99 m/s, 570 m; aurora 97 m/s.
Real players will hit it constantly.

**Fix** (all three; (a) alone stops the rocket):
```js
// (a) player.js grounded branch: vertical speed must come from the slope, never from a step
const gvy = this._groundVy();                 // slope-implied vy at the new (s, x)
const vyFollow = (gy - this.y) / dt;
if (vyFollow > gvy + 6) {                      // stepped up onto a ramp side / ledge
  this.y = gy; this.vy = gvy;                  // climb it, don't bank the step as velocity
} else if ((vyFollow - this.vy) / dt < -g * PHYS.launchAccel && this.vy > vyFollow) {
  this._takeoff(Math.min(this.vy, 30));        // (c) safety cap on any launch
  this.y += this.vy * dt;
} else { this.vy = vyFollow; this.y = gy; }
```
(b) In `rampHeightAt`, taper the sides over about 1 m, `h *= smoothstep(r.w/2, r.w/2 - 1, |x - r.x|)`,
so the side is a slope rather than a wall. The visual ramp mesh must use the same profile.
Optionally treat a side hit above 0.8 m as a bump (`vx = 0`, push out).
`tests/physics.mjs` fails until max vy < 20 m/s.

---

## High

### H1. iOS 15.0-15.3: `structuredClone` crashes boot (black screen)
`src/save.js:9,11,13`. `structuredClone` arrived in Safari 15.4, and esbuild's `safari15` target
only lowers syntax, not APIs. The `catch` also calls `structuredClone`, so the ReferenceError
escapes `loadSave()` and throws out of `new Game()`; nothing boots.

**Evidence:** `tests/webkit.mjs` legacy scenario: `ReferenceError: Can't find variable: structuredClone`,
blank page (`tests/out/webkit/wk-legacy-menu.png`).

**Fix:** `const fresh = () => JSON.parse(JSON.stringify(DEFAULT));` everywhere. While there,
validate the stored shape (see L9): `bank` a finite number, `unlocked` an array merged with
the defaults, `best` an object.

### H2. Landscape: results screen overflows; "Mountains" button unreachable
`src/style.css:146-151` (`.screen.dim`, `.panel`) and the `.results` layout. On a 390 px tall
landscape viewport the results panel spans y = 16 to 492. "Ride again"/"Next mountain" are cut in
half and "Mountains" is off-screen, so the only exit is Ride again.

**Evidence:** `node tests/shoot.mjs --landscape` gives `resultsPanel: {top:16, bottom:492, viewportH:390, fits:false}`.

**Fix:** `.screen.dim { overflow-y: auto; align-items: safe center; padding-top: max(16px, env(safe-area-inset-top)); padding-bottom: max(16px, env(safe-area-inset-bottom)); }`.
Add `@media (orientation: landscape) and (max-height: 500px)` with a compact results layout:
stats in 4 columns, medal 40 px beside the title, h2 1.6rem, `.medal-times` inline, buttons
in one row of three. The pause panel (3 x 50 px buttons + title) fits, but give it the same
overflow rule.

### H3. Medals are far too easy (gold on the first run, gold with no steering)
`src/course.js:135-143` (`_buildNominalSpeed`) and `:449-451` (`medalTimes`). The reference time
is a 1D centreline sim with no boost, no rings and an arbitrary `-0.35` m/s² drag. Real riders
boost up to 56 m/s (202 km/h) versus a nominal ~30 m/s.

**Evidence** (`tests/physics.mjs`, seeded bot): gold on all 6 mountains on the first try, beating
gold by 5 s (powder 66.1 vs 71.1) up to 52 s (lunar 129 vs 181.5). A rider who only holds boost
and never steers takes gold on neon (111.0 vs 116.4) and lunar (169.9 vs 181.5). A rider with
no input at all beats silver on neon (125.0) and lunar (192.5).

**Fix:** derive medals from a reference run of the real `Player` with the seeded autopilot,
computed in `Game.load` (Course can't import Player: circular import). It costs a few ms per
course, since `tests/physics.mjs` simulates 8 full runs in 0.4 s. For example
`gold = bot * 1.02, silver = bot * 1.12, bronze = bot * 1.3`, rounded to 0.5 s and cached by
`def.id`. Keep the bot's `Math.random` seeded so times stay stable.

### H4. GPU memory leaks on every restart
`src/rider.js:114-116`: `Rider.dispose` only removes nodes, so geometries, materials and the
shadow `CanvasTexture` are never disposed. `src/world.js:40-46`: `World.dispose` never calls
`InstancedMesh.dispose()` (three r159 only frees `instanceMatrix` buffers on that event) and
never disposes `material.map`.

**Evidence:** `tests/webkit.mjs` leak scenario, 4 restarts of powder: geometries 108, 118, 128, 138;
textures 2, 3, 4, 5. iOS Safari reloads a tab that crosses its memory limit ("A problem
repeatedly occurred").

**Fix:** in `Rider.dispose`, traverse `root`, `shadow` and `spray`, disposing `geometry`, `material`
and `material.map`. In `World.dispose`, add `if (o.isInstancedMesh) o.dispose();` and dispose
`material.map` except module-cached textures (e.g. WIP `snowGrainTexture()`: keep it cached, or
stop caching it and dispose it). Then the leak check in `tests/webkit.mjs` passes.

---

## Medium

### M1. Coins buried in ramps, obstacles in landings, overlapping kickers
`src/course.js:235-242` (`addCoinLine` ignores ramps) and `:338`, `:363`, `:404`: ramps are placed
after the coin patterns, and `addRamp` never calls `_isFree`. No landing zone is reserved
before obstacles are scattered.

**Evidence** (`tests/physics.mjs`):
- Ground coins inside ramps: neon s=237, ember s=257 and s=1685. In the WIP, neon s=621 sits 0.7 m below the ramp surface: invisible and uncollectable.
- Obstacles in landings: powder rock 7 m after the s=222 kicker, aurora tree 2.8 m after s=2776, Random Peak tree 15 m after s=630.
- WIP only, overlapping kickers: glacier s=832/834, ember s=2815/2822, lunar s=2274/2275.

**Fix:** place ramps first (or make `addRamp` check `_isFree` and nudge x or s). In `addCoinLine`,
skip coins where `rampHeightAt(s, x) > 0`, or set `yOff` relative to `heightAt`. Reserve
`[r.s, r.s + 25] x (w/2 + 2)` as each ramp's landing. In `_sec_kickers`, enforce lateral gaps
`>= (w1 + w2)/2 + 3`.

### M2. Hitting an obstacle in the air teleports the rider to the ground
`src/player.js:268-279` (`crash()` sets `grounded = true`) and `:71-87` (crash branch sets `y = heightAt`).
Clipping a tree top while airborne snaps the rider down several metres in one frame.

**Fix:** in the crash branch, if `y > gy + 0.05`, keep falling (`vy -= g*dt; y = max(gy, y + vy*dt)`)
and only glue to the ground once landed.

### M3. Roller pops at boost speed: 2-3.6 s of unplanned air, scored as Big/Huge Air
The launch test (`src/player.js:137`) uses a fixed 1.15 g. At 45+ m/s every roller crest
(`bumpHeight`, `src/course.js`) needs more than that, so the rider launches. Air over 1.4 s scores
"Big Air" (`player.js:252-254`), which refills boost, so the loop sustains itself.

**Evidence:** the bot timelines are full of `roller` jumps: neon 3.6 s of air at t=28.8, glacier
1.7 s inside the canyon. WIP tunnels get a roof (`TUNNEL_H = 8.5`); a 3 s pop rises ~11 m, so the
roof clamp in the new `player.js` must hold. `tests/physics.mjs` will catch any `maxHeight` jump.

**Fix:** raise the threshold with speed (`launchAccel * (1 + max(0, vs - 35) / 25)`) or damp bump
amplitude where nominal speed is high. Award "Big Air" only for ramp or ollie takeoffs.

### M4. Audio stays silent after an interruption (call, Siri, app switch)
`src/audio.js:181-184`. `unlock()` resumes only when `state === 'suspended'`. iOS uses the
WebKit-only `'interrupted'` state, and `resume()` (`src/main.js:135`) never calls `unlock()`, so
the rest of the run is silent.

**Fix:** `if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {})`. Call
`this.audio.unlock()` in `resume()`, on `visibilitychange` back to visible, and on the first
`pointerdown` of a run. (WebKitGTK reports `running` after a real card tap: the gesture path works.)

### M5. Screen wake lock is lost after an app switch and never re-acquired
`src/main.js:124`. iOS releases the lock when the page hides. The game only requests one at
countdown, never releases it on pause/results/menu, and requests a new sentinel every countdown.

**Fix:** add `acquireWake()`/`releaseWake()`. Acquire on countdown and resume; release on pause,
results and menu. On `visibilitychange` to visible with state run, countdown or paused, re-acquire.

### M6. `pointercancel` counted as a tap or flick
`src/input.js:58-59`. iOS fires `pointercancel` for edge system gestures (home indicator, Control
Centre, Notification Centre). `end()` then reads it as a tap (jump) or flick (trick).

**Fix:** use a separate `pointercancel` handler that deletes the pointer and zeroes `touchSteer`
without queuing actions.

### M7. Camera far plane 2400 m with fog ending at 620-820 m wastes draw calls
`src/main.js:28` and `src/world.js:54`. Chunks, peaks and props between fog-far and 2400 m are
drawn fully fogged. Draw calls (`tests/webkit.mjs`) are powder 82-101, neon 92-117, lunar 123-127,
already near the 150 budget before Sol's added props.

**Fix:** `camera.far = fogFar + 80`. Draw the sky dome with `depthTest: false` and a radius below
`far`, or scale it. Toggle terrain chunk `.visible` to `[s - 60, s + fogFar]` per frame (cheap: about 40 chunks).

### M8. `backdrop-filter` over the live WebGL canvas
`src/style.css:51-52, 61, 117` (HUD pause, coins, boost) plus `150, 182, 194` (panels, bank,
every menu card). On iOS each blurred element re-blurs the canvas region beneath it every
frame, an extra GPU pass per element at 60 Hz, which costs battery and heat.

**Fix:** drop the blur on HUD elements (use solid `rgba(10,15,30,.72)`). Keep it only on static screens.

### M9. All coins drawn every frame
`src/world.js:397-405`: one InstancedMesh with `frustumCulled = false` and `count = all coins`,
taken coins included (scale 0). WIP courses have 311-899 coins x 56 tris, up to ~50k tris per
frame (20% of the 250k budget) and a full `instanceMatrix` upload each frame.

**Fix:** coins are sorted by `s`. Each frame, write only the coins in `[s - 30, s + 320]` into the
first N slots, set `coinMesh.count = N`, and call `instanceMatrix.clearUpdateRanges(); instanceMatrix.addUpdateRange(0, N * 16)`
(r159 API; `updateRange` is deprecated and logs a warning).

### M10. Unlocking spends coins on a single tap
`src/main.js:210-219`. Tapping an affordable locked card buys it at once, and a tap while
flicking the horizontal card rack counts. Tapping an unaffordable card gives no feedback.

**Fix:** use a two-step confirm: the first tap shows "Tap again to unlock - 150" for 3 s, and an
unaffordable tap shakes the card or flashes the shortfall.

### M11. No message when WebGL is unavailable
`src/main.js:23` and `:496-501`. If `WebGLRenderer` throws (GPU process killed repeatedly, too
many live contexts, WebGL disabled by device policy), the page stays a blank navy screen.

**Evidence:** `tests/webkit.mjs` nogl scenario gives an uncaught `Error creating WebGL context`
with an empty page. Context **loss and restore** mid-run is fine: three.js recovers and the
`ctxloss` scenario renders again.

**Fix:** wrap `new Game()` in `try/catch` and show the existing fallback paragraph, worded for
graphics ("Frostline needs WebGL. Try closing other tabs or restarting Safari.").

---

## Low

- **L1. Per-frame allocations.**
  - `main.js:299` allocates `{ ...inp, actions: [] }` per extra substep; reuse a frozen `NO_INPUT_ACTIONS` object.
  - `main.js:330` `p.events.splice(0)` and `input.js:119` `queue.splice(0)` allocate every frame; iterate, then set `length = 0`.
  - `util.js:99` `fmtInt` calls `toLocaleString('en-US')` every frame for the score, and JSC builds a NumberFormat each call; cache `new Intl.NumberFormat('en-US')` and compare the raw number before formatting.
  - `audio.js:231-233` schedules 3 `setTargetAtTime` events per frame; skip when the value changed by less than 2%.
- **L2. Frame-rate-dependent timers.** `main.js:368` (`coinStreakT -= 1/60`) and `input.js:164`
  (`trickCd -= 1/60`) halve on 120 Hz ProMotion iPhones (and in `simulate()`). Pass `dt`.
- **L3. Snow spray draws hard white squares.** `rider.js:95` uses `PointsMaterial` without a map. One
  shows as a white square near the camera in `tests/out/webkit/wk-neon-t10.png`. Use a 32 px radial
  canvas sprite with `alphaTest: 0.4`.
- **L4. Shared scratch object in `Course.sample()`.** `course.js:178` (`out = this._tmp`):
  `rider.js:120` holds `f` across `heightAt` calls (`:127`), so the shadow yaw uses `sample(s-1)`.
  Pass explicit `out` objects in callers that keep `f`.
- **L5. Taps during the countdown fire at GO.** `main.js:268-290` skips `input.poll()`, so queued taps
  jump on the first run frame. Call `this.input.clear()` at `main.js:282`.
- **L6. Backgrounding during the countdown doesn't pause.** `main.js:43` checks only `'run'`, though
  `pause()` handles countdown. Include `'countdown'`.
- **L7. Attract mode rebuilds the whole World every loop.** `main.js:305-312` does this behind the menu,
  causing a hitch and GC. Add `World.reset()` (ring scale/opacity, `coinPop`).
- **L8. Countdown hide timer leaks into the next run.** `main.js:283`: on a restart within 600 ms the
  timer hides the new countdown. Keep the handle and clear it in `beginCountdown`.
- **L9. Save merge.** `save.js:11` replaces `unlocked` wholesale (future default unlocks never reach
  old saves) and trusts types. Union with the defaults and validate.
- **L10. Double-tap zoom on menus.** Add `touch-action: manipulation` to `button, .screen` (`style.css`).
  iOS ignores `user-scalable=no`, and `dist/index.html` gets its viewport from the host.
- **L11. Card semantics.** `main.js:194-196`: `<button role="listitem">` drops the button role for
  VoiceOver and nests block content. Put `role="listitem"` on a wrapper.
- **L12. Space key.** `input.js:76` calls `preventDefault` on Space globally, which blocks activating
  a focused menu button on desktop. Skip it when `e.target` is a button.
- **L13. Air-coin arcs assume nominal speed.** `course.js:addAirArc` uses `nominalSpeed * 0.97`, but
  boosted riders hit kickers at up to 2x and overshoot. The bot collects 38-60% of coins (WIP 16-41%).
  Spread arc coins for a speed band or ease boost on kicker run-ins.

## Checked and fine
- `#stage` has `touch-action: none`, plus a non-passive `touchmove` `preventDefault` and `gesturestart` block.
- Pointer capture: drag-steer and tap-jump work with real touch pointers in WebKit (`input` scenario).
- AudioContext is created inside the card tap gesture (`ui` scenario: `running`).
- Safe-area insets in HUD padding; pixel ratio capped at 2.
- No physics tunnelling: at 56 m/s the 1/120 s step is 0.47 m, below the smallest obstacle
  contact diameter (1.6 m), and the coin s-window spans `[prevS - 1.5, s + 1.5]`.
- WebGL context loss and restore recovers.
- No JS errors on powder/neon/lunar in WebKit.

## Early warnings on Sol's uncommitted tree (`tests/physics.mjs` on the working copy)
- C1 now happens in normal bot runs (see C1).
- Overlapping kickers (M1).
- Pacing went *down*: jumps per 10 s fell from 1.2-1.7 (daefc96) to 0.2-0.9, and ramp jumps from
  0.3-0.8 to 0.1-0.3, because the slopes are 2x wider and the bot chases coin lines. Re-check once
  the new features (pads, rails, movers, power-ups) are placed.

## Visual review
_Pending Sol's first milestone commit (camera, snow, ramps, rider)._
