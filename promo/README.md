# Frostline promo video

`frostline-promo.mp4`: 20 s, 1080×1920 (9:16), 30 fps, H.264 + AAC, −14 LUFS. Made for
Shorts / Reels / TikTok and for sharing from a phone.

Everything in it comes from this repo: the gameplay is the real game recorded frame by frame,
the titles are HTML, and the music is synthesized in code (`music.py`, original, no samples).

## Re-render

```bash
npm install && node build.mjs                      # game → dist/dev.html
node promo/capture.mjs shots                      # gameplay clips → promo/out/frames (≈15 min)
node promo/render.mjs                             # titles + music + encode → promo/out/frostline-promo.mp4
```

Needs Playwright + Chromium, ffmpeg and Python 3 with numpy. Set `PROMO_OUT` to write
somewhere other than `promo/out/`.

- `capture.mjs`: runs the game on a virtual clock (one game frame per video frame, seeded
  randomness) with a stunt bot that lines up kickers and plans tricks it can land cleanly.
  `node promo/capture.mjs scout <mountain>` prints a timeline of jumps and tricks for picking
  shots.
- `shots.json`: which mountain, rider, start time and length each clip uses.
- `timeline.json`: the edit (which clip plays when) and the hit times. Both `compose.html`
  (the picture) and `music.py` (the sound) read it, so changing a cut keeps them in sync.
- `render.mjs --preview 0.5,10.2`: renders single moments to check the layout quickly.
  `render.mjs --encode-only` remixes the soundtrack without re-rendering frames.
- `fonts/`: the game's own typefaces (Barlow, Barlow Condensed, Martian Mono; SIL OFL).
