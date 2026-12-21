// Renders the promo: composites captured gameplay frames + overlays (compose.html) into
// $PROMO_OUT/comp/c0000.jpg…, then muxes them with the soundtrack into an MP4.
//
//   node promo/render.mjs                    → all frames + encode → $PROMO_OUT/frostline-promo.mp4
//   node promo/render.mjs --preview 0.6,10.2 → just those moments → $PROMO_OUT/preview/
//   node promo/render.mjs --encode-only      → re-mux existing frames with a fresh soundtrack
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.env.PROMO_OUT || path.join(here, 'out'));
const FRAMES = path.join(OUT, 'frames');
const TL = JSON.parse(fs.readFileSync(path.join(here, 'timeline.json'), 'utf8'));
const args = process.argv.slice(2);
const previewArg = args.includes('--preview') ? args[args.indexOf('--preview') + 1] : null;
const encodeOnly = args.includes('--encode-only');

const counts = {};
for (const s of TL.segments) {
  if (counts[s.clip]) continue;
  const dir = path.join(FRAMES, s.clip);
  if (!fs.existsSync(dir)) throw new Error(`missing clip ${s.clip}: run capture.mjs shots first`);
  counts[s.clip] = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).length;
}

const outDir = path.join(OUT, previewArg ? 'preview' : 'comp');
if (!encodeOnly) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('file://' + path.join(here, 'compose.html'));
  await page.evaluate(
    async ([tl, frames, counts]) => {
      window.TIMELINE = tl;
      window.FRAMES = 'file://' + frames;
      window.COUNTS = counts;
      const faces = ['italic 900 100px "Barlow Condensed"', 'italic 800 100px "Barlow Condensed"', '700 40px Barlow', '500 40px Barlow', '400 30px "Martian Mono"', '500 30px "Martian Mono"'];
      await Promise.all(faces.map((f) => document.fonts.load(f)));
    },
    [TL, FRAMES, counts]
  );

  const times = previewArg
    ? previewArg.split(',').map(Number)
    : Array.from({ length: Math.round(TL.duration * TL.fps) }, (_, i) => i / TL.fps);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const t0 = Date.now();
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    await page.evaluate((t) => window.renderAt(t), t);
    const name = previewArg ? `p-${t.toFixed(2)}.jpg` : `c${String(i).padStart(4, '0')}.jpg`;
    await page.screenshot({ path: path.join(outDir, name), type: 'jpeg', quality: 95 });
    if (!previewArg && i % 60 === 0) console.log(`frame ${i}/${times.length} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  await browser.close();
  if (errors.length) console.log('PAGE ERRORS', errors);
  if (previewArg) {
    console.log('previews in', outDir);
    process.exit(0);
  }
}

// ---- soundtrack + encode ----
const wav = path.join(OUT, 'music.wav');
execFileSync('python3', [path.join(here, 'music.py'), wav], { stdio: 'inherit' });
const mp4 = path.join(OUT, 'frostline-promo.mp4');
execFileSync(
  'ffmpeg',
  [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-framerate', String(TL.fps), '-i', path.join(outDir, 'c%04d.jpg'),
    '-i', wav,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k',
    '-af', 'loudnorm=I=-14:TP=-1.5:LRA=7',
    '-ar', '48000',
    '-movflags', '+faststart', '-shortest',
    mp4,
  ],
  { stdio: 'inherit' }
);
console.log('wrote', mp4);
