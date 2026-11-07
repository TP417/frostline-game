// Screenshot + smoke harness. Headless Chromium with iPhone emulation.
// Usage: node tests/shoot.mjs [--mountain powder] [--times 3,15,40] [--landscape] [--out tests/out] [--device "iPhone 14"]
//        [--root <checkout with dist/dev.html>]   (default: this project; e.g. a git worktree of a commit)
// Intercepts the jsDelivr three.js URL with the local copy (CDN is blocked in this container).
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (k) => args.includes('--' + k);
const mountain = opt('mountain', 'powder');
const times = opt('times', '3,15,35').split(',').map(Number);
const out = path.resolve(root, opt('out', 'tests/out'));
const deviceName = opt('device', 'iPhone 14');
const landscape = flag('landscape');
const gameRoot = path.resolve(opt('root', root));
fs.mkdirSync(out, { recursive: true });

const dev = { ...devices[deviceName] };
if (landscape) dev.viewport = { width: dev.viewport.height, height: dev.viewport.width };
const scale = Number(opt('scale', '1'));
if (scale) dev.deviceScaleFactor = scale;

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext(dev);
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.route('https://cdn.jsdelivr.net/npm/three@0.159.0/build/three.min.js', (r) =>
  r.fulfill({ path: path.join(root, 'node_modules/three/build/three.min.js'), contentType: 'text/javascript' })
);
await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ body: '', contentType: 'text/css' }));
await page.route('https://fonts.gstatic.com/**', (r) => r.abort());

await page.goto('file://' + path.join(gameRoot, 'dist/dev.html'));
await page.waitForFunction(() => window.__frostline, null, { timeout: 15000 });
await page.waitForTimeout(1500);
const tag = `${mountain}${landscape ? '-land' : ''}`;
await page.screenshot({ path: path.join(out, `${tag}-menu.png`) });

await page.evaluate((m) => {
  window.__frostline.setAutopilot(true);
  window.__frostline.startRun(m);
}, mountain);
await page.waitForFunction(() => window.__frostline.game.state === 'countdown', null, { timeout: 20000 });
const report = { mountain, device: deviceName, landscape, shots: [] };
let t = 0;
for (const target of times) {
  const step = target - t;
  if (step > 0) await page.evaluate((s) => window.__frostline.simulate(s), step);
  t = target;
  await page.waitForTimeout(250); // let a couple of real frames render (spray, coins)
  const snap = await page.evaluate(() => window.__frostline.snapshot());
  const file = `${tag}-t${target}.png`;
  await page.screenshot({ path: path.join(out, file) });
  report.shots.push({ file, ...snap });
  if (snap.state !== 'run') break;
}
// run to finish
const end = await page.evaluate(async () => {
  const f = window.__frostline;
  for (let i = 0; i < 600 && f.game.state === 'run'; i++) f.simulate(1);
  return f.snapshot();
});
// results appear after a 1.6 s real-time finish animation; slow software GL can stretch that
await page.waitForFunction(() => window.__frostline.game.state === 'results', null, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(out, `${tag}-end.png`) });
// does the results panel fit the viewport? (landscape phones are only ~390 px tall)
report.resultsPanel = await page.evaluate(() => {
  const el = document.querySelector('#results .panel');
  if (!el || document.getElementById('results').hidden) return null;
  const r = el.getBoundingClientRect();
  return { top: Math.round(r.top), bottom: Math.round(r.bottom), viewportH: innerHeight, fits: r.top >= 0 && r.bottom <= innerHeight };
});
report.end = await page.evaluate(() => window.__frostline.snapshot());
report.endSim = end;
// rough real-time fps (swiftshader; not representative of a phone GPU)
report.fps = await page.evaluate(
  () =>
    new Promise((res) => {
      let n = 0;
      const t0 = performance.now();
      const f = () => (++n < 60 ? requestAnimationFrame(f) : res(Math.round((60 * 1000) / (performance.now() - t0))));
      requestAnimationFrame(f);
    })
);
report.errors = errors.filter((e) => !e.includes('build/three.min.js') && !e.includes('fonts.gstatic'));
fs.writeFileSync(path.join(out, `${tag}-report.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
