# Frostline
Play the game here: https://tp417.github.io/frostline-game/

An original downhill snowboarding game for your phone. Carve, jump, trick and grind down
hand-built mountains, collect coins, beat medal times. No ads, no energy, no purchases.

## Play

Open the GitHub Pages link for this repo in Safari (iPhone) or any browser, then
**Share → Add to Home Screen** to play full screen like an app.

Controls: drag to carve · tap to jump · flick in the air for spins, flips and grabs · hold BOOST.

## Build

```bash
npm install
node build.mjs          # → dist/index.html and dist/dev.html
cp dist/dev.html docs/index.html   # update the GitHub Pages copy
```

Tests: `node tests/physics.mjs` (headless physics) and `node tests/shoot.mjs` (screenshots,
needs Playwright + Chromium).

Built with three.js (r159). All geometry, textures and sound are generated in code.

## License

[MIT](LICENSE): free to play, fork, remix and redistribute. The fonts in `promo/fonts/` are
under the SIL Open Font License (see the OFL files next to them).
