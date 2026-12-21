// Frame-exact gameplay capture for the promo video.
//
// The game runs on a VIRTUAL clock: requestAnimationFrame, performance.now, Date.now,
// setTimeout and every CSS animation are driven by __cap.step(ms), so each video frame is
// exactly one game frame no matter how slowly software WebGL renders. Math.random is seeded,
// so a shot is reproducible.
//
// Usage:
//   node promo/capture.mjs scout <mountain>          → timeline of jumps/tricks/grinds per run second
//   node promo/capture.mjs shots [name,name…]        → renders shots from promo/shots.json
// Frames go to $PROMO_OUT (default promo/out)/frames/<shot>/f0000.jpg + meta.json.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const OUT = path.resolve(process.env.PROMO_OUT || path.join(here, 'out'));
const FPS = 30;
const FRAME_MS = 1000 / FPS;
// 405 × 720 CSS px at 8/3 → 1080 × 1920 (9:16), phone-like HUD proportions.
const VIEW = { width: 405, height: 720 };
const DPR = 8 / 3;

const ALL = ['powder', 'glacier', 'neon', 'aurora', 'ember', 'lunar'];

function saveState(rider = 'pip') {
  // A well-played save: everything unlocked, some medals, a BEST ghost to race.
  const ghost = (v) => Array.from({ length: 200 }, (_, i) => Math.round(i * v));
  return {
    bank: 2480,
    unlocked: ALL,
    best: {
      powder: { time: 64.8, score: 48210, coins: 186, medal: 'silver', splits: ghost(29.5) },
      glacier: { time: 70.94, score: 61980, coins: 203, medal: 'gold', splits: ghost(38) },
      neon: { time: 104.52, score: 70440, coins: 241, medal: 'silver', splits: ghost(29.8) },
      aurora: { time: 101.27, score: 66120, coins: 198, medal: 'bronze', splits: ghost(32.7) },
      ember: { time: 93.4, score: 72630, coins: 215, medal: 'silver', splits: ghost(37.6) },
      lunar: { time: 150.61, score: 88710, coins: 260, medal: 'gold', splits: ghost(26) },
    },
    settings: { sound: false },
    seenHelp: true,
    rider,
    ownedRiders: ['pip', 'bolt', 'puff'],
    lastMountain: 'powder',
  };
}

// Runs in the page before any game code.
function virtualClock({ seed, save }) {
  try {
    localStorage.setItem('frostline.save.v1', JSON.stringify(save));
  } catch {}
  let a = seed >>> 0;
  Math.random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let now = 1000;
  const epoch = 1766300000000;
  performance.now = () => now;
  Date.now = () => epoch + now;
  let raf = [];
  let rafId = 0;
  window.requestAnimationFrame = (cb) => (raf.push([++rafId, cb]), rafId);
  window.cancelAnimationFrame = (id) => (raf = raf.filter(([i]) => i !== id));
  let timers = [];
  let tid = 0;
  window.setTimeout = (cb, ms = 0, ...args) => (timers.push({ id: ++tid, at: now + Math.max(0, +ms || 0), cb, args }), tid);
  window.clearTimeout = (id) => (timers = timers.filter((t) => t.id !== id));
  const runTimers = () => {
    for (let guard = 0; guard < 100; guard++) {
      const due = timers.filter((t) => t.at <= now).sort((x, y) => x.at - y.at || x.id - y.id);
      if (!due.length) return;
      for (const t of due) {
        timers = timers.filter((x) => x !== t);
        typeof t.cb === 'function' && t.cb(...t.args);
      }
    }
  };
  const started = new WeakMap();
  const syncAnims = () => {
    for (const an of document.getAnimations()) {
      let st = started.get(an);
      if (st === undefined) {
        st = now;
        started.set(an, st);
        an.pause();
      }
      an.currentTime = now - st;
    }
  };
  window.__cap = {
    log: [],
    step(ms) {
      now += ms;
      runTimers();
      const q = raf;
      raf = [];
      for (const [, cb] of q) cb(now);
      runTimers();
      syncAnims();
    },
    // after a headless fast-forward: jump every running CSS animation to its end state
    settle() {
      for (const an of document.getAnimations()) {
        started.set(an, now - 1e7);
        an.pause();
        an.currentTime = 1e7;
      }
    },
    hookEvents() {
      const g = window.__frostline.game;
      if (g.__hooked) return;
      g.__hooked = true;
      const orig = g.handleEvents;
      g.handleEvents = function () {
        const p = this.player;
        for (const e of p.events) {
          const { coin, rail, ring, pad, ...rest } = e;
          window.__cap.log.push({ t: +p.time.toFixed(3), s: Math.round(p.s), ...rest });
        }
        return orig.call(this);
      };
    },
    get now() {
      return now;
    },
  };
}

// A showier bot than the game's own autopilot (which chases coins and skips most kickers):
// lines up the next ramp, then plans a trick it can land cleanly, from a ballistic preview of
// the jump. Style per shot through window.__stuntOpts = { style, boost }.
function installStunt() {
  const g = window.__frostline.game;
  const SPIN_T = 1 / 3.4; // s per 180 (PHYS.spinRate = 3.4π rad/s)
  const FLIP_T = 2 / 2.3; // s per flip (PHYS.flipRate = 2.3π rad/s)
  window.__stuntOpts = window.__stuntOpts || { style: 'max', boost: false };
  let planned = false;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const remainingAir = (p, c) => {
    let { s, x, y, vy, vs } = p;
    const G = c.gravity;
    for (let t = 0; t < 8; t += 0.01) {
      vy -= G * 0.01;
      y += vy * 0.01;
      s += vs * 0.01;
      if (y <= c.heightAt(s, x)) return t;
    }
    return 8;
  };
  g.autopilot = () => {
    const p = g.player;
    const c = g.course;
    const o = window.__stuntOpts;
    if (!p) return { steer: 0, boost: false, actions: [] };
    const actions = [];
    // --- where to go: the next ramp (biggest of a cluster), else the next coin
    let tx = null;
    let near = null;
    for (const r of c.ramps) {
      const d = r.s - p.s;
      if (d < 1 || d > 120) continue;
      if (!near || r.s < near.s - 12) near = r;
    }
    if (near) {
      let best = near;
      for (const r of c.ramps) if (Math.abs(r.s - near.s) < 12 && (r.h > best.h || (r.h === best.h && Math.abs(r.x - p.x) < Math.abs(best.x - p.x)))) best = r;
      if (o.smallRamps) for (const r of c.ramps) if (Math.abs(r.s - near.s) < 12 && r.h < best.h) best = r;
      tx = best.x;
    }
    if (tx === null) {
      let bestD = Infinity;
      for (let ds = 6; ds < 60 && bestD === Infinity; ds += 10) {
        for (const coin of c.bucketAt(c.coinBuckets, p.s + ds)) {
          if (coin.taken || coin.s < p.s + 3) continue;
          if (coin.s - p.s < bestD) {
            bestD = coin.s - p.s;
            tx = coin.x;
          }
        }
      }
      if (tx === null) tx = 0;
      for (let ds = 4; ds < 40; ds += 8) {
        for (const ob of c.bucketAt(c.obstacleBuckets, p.s + ds)) {
          if (ob.s < p.s) continue;
          if (Math.abs(ob.x - tx) < ob.r + 1.6) tx = ob.x + (tx >= ob.x ? 1 : -1) * (ob.r + 2.5);
        }
      }
    }
    const steer = clamp((tx - p.x) / 3, -1, 1);
    // --- tricks: once per airtime, planned to finish before touchdown
    if (p.grounded) planned = false;
    else if (!planned && p.airT > 0.05 && p.state === 'ride') {
      planned = true;
      const T = remainingAir(p, c) - 0.14;
      const style = o.style || 'max';
      if (T > 0.45 && style !== 'none') {
        let halves = Math.min(8, Math.floor(T / SPIN_T));
        let flips = Math.min(2, Math.floor(T / FLIP_T));
        const dir = o.dir || (Math.random() < 0.5 ? 'left' : 'right');
        if (style === 'spin') flips = 0;
        if (style === 'flip') halves = 0;
        if (style === 'grab') halves = flips = 0;
        if (style === 'max' && flips > 0) halves = Math.min(halves, 4);
        if (halves > 2 && halves % 2) halves -= 1; // prefer 360s/720s
        for (let i = 0; i < flips; i++) actions.push('down');
        for (let i = 0; i < halves; i++) actions.push(dir);
        if (T > 0.6) actions.push('up');
      }
    }
    const boost = !!o.boost && p.boost > 0.5;
    return { steer, boost, actions };
  };
  g.input.autopilot = g.state === 'menu' || g.forceAutopilot ? g.autopilot : g.input.autopilot;
}

async function openGame({ seed = 7, rider = 'pip' } = {}) {
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const ctx = await browser.newContext({
    viewport: VIEW,
    deviceScaleFactor: DPR,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.addInitScript(virtualClock, { seed, save: saveState(rider) });
  await page.route('https://cdn.jsdelivr.net/npm/three@0.159.0/build/three.min.js', (r) =>
    r.fulfill({ path: path.join(root, 'node_modules/three/build/three.min.js'), contentType: 'text/javascript' })
  );
  // Google Fonts → the same families from promo/fonts (the container has no route to Google).
  const face = (fam, file, weight, style = 'normal') =>
    `@font-face{font-family:'${fam}';font-style:${style};font-weight:${weight};font-display:block;src:url(https://fonts.gstatic.com/local/${file}) format('woff2');}`;
  const css = [
    face('Barlow', 'barlow-latin-400-normal.woff2', 400),
    face('Barlow', 'barlow-latin-500-normal.woff2', 500),
    face('Barlow', 'barlow-latin-700-normal.woff2', 700),
    face('Barlow Condensed', 'barlow-condensed-latin-700-italic.woff2', 700, 'italic'),
    face('Barlow Condensed', 'barlow-condensed-latin-800-italic.woff2', 800, 'italic'),
    face('Martian Mono', 'martian-mono-latin-400-normal.woff2', 400),
    face('Martian Mono', 'martian-mono-latin-500-normal.woff2', 500),
  ].join('\n');
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ body: css, contentType: 'text/css' }));
  await page.route('https://fonts.gstatic.com/local/*', (r) =>
    r.fulfill({ path: path.join(here, 'fonts', path.basename(new URL(r.request().url()).pathname)), contentType: 'font/woff2' })
  );
  await page.goto('file://' + path.join(root, 'dist/dev.html'));
  await page.waitForFunction(() => window.__cap && window.__frostline, null, { timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    const g = window.__frostline.game;
    g.renderer.setPixelRatio(window.devicePixelRatio); // full 1080×1920 instead of the 2× cap
    g.resize();
    window.__cap.hookEvents();
  });
  await page.evaluate(installStunt);
  return { browser, page, errors };
}

const step = (page, n = 1, ms = FRAME_MS) =>
  page.evaluate(
    ([n, ms]) => {
      for (let i = 0; i < n; i++) window.__cap.step(ms);
    },
    [n, ms]
  );

async function startRun(page, mountain) {
  await page.evaluate((m) => {
    window.__frostline.setAutopilot(true);
    window.__frostline.startRun(m);
  }, mountain);
  for (let i = 0; i < 20; i++) {
    await step(page);
    if (await page.evaluate(() => window.__frostline.game.state === 'countdown')) return;
  }
  throw new Error('run did not start');
}

// ---------- scout: where do the good bits happen? ----------
async function scout(mountain, style = 'max', boost = false) {
  const { browser, page, errors } = await openGame();
  await page.evaluate(([style, boost]) => Object.assign(window.__stuntOpts, { style, boost }), [style, boost]);
  await startRun(page, mountain);
  const res = await page.evaluate(() => {
    const f = window.__frostline;
    const g = f.game;
    const secs = g.course.sections.map((s) => ({ type: s.type, biome: s.biome, s0: Math.round(s.s0), s1: Math.round(s.s1) }));
    const rows = [];
    for (let i = 0; i < 2400 && g.state === 'run' || i === 0; i++) {
      f.simulate(0.25);
      const p = g.player;
      rows.push({ t: +p.time.toFixed(2), s: Math.round(p.s), y: +(p.y - g.course.heightAt(p.s, p.x)).toFixed(1), v: Math.round(p.vs * 3.6), g: p.grounded });
    }
    return { secs, rows, finish: g.course.finishS, nominal: g.course.nominalTime, medals: g.course.medalTimes() };
  });
  const log = await page.evaluate(() => window.__cap.log);
  await browser.close();
  const interesting = log.filter((e) => !['coin', 'ollie'].includes(e.type));
  const file = path.join(OUT, `scout-${mountain}.json`);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...res, events: interesting, errors }, null, 1));
  console.log(`sections:`, res.secs.map((s) => `${s.type}/${s.biome}@${s.s0}-${s.s1}`).join(' '));
  console.log(`finish ${res.finish}m nominal ${res.nominal?.toFixed?.(1)}s medals`, res.medals, 'run time', res.rows.at(-1).t);
  for (const e of interesting) {
    const extra = e.type === 'trick' ? `${e.name} ${e.points}` : e.type === 'land' ? `${e.quality} air ${e.air?.toFixed(2)}` : e.kind ?? e.reason ?? e.points ?? '';
    console.log(`${e.t.toFixed(2).padStart(7)}s ${String(e.s).padStart(5)}m ${e.type} ${extra}`);
  }
  if (errors.length) console.log('ERRORS', errors);
}

// ---------- shots ----------
async function shoot(shot) {
  const dir = path.join(OUT, 'frames', shot.name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const { browser, page, errors } = await openGame({ seed: shot.seed ?? 7, rider: shot.rider ?? 'pip' });
  await page.evaluate((o) => Object.assign(window.__stuntOpts, o), { style: shot.style ?? 'max', boost: !!shot.holdBoost, smallRamps: !!shot.smallRamps, dir: shot.dir });
  const t0 = Date.now();
  if (shot.menu) {
    // attract mode behind the menu; let it settle, then scroll the mountain rack
    await page.evaluate(() => window.__frostline.game.showMenu());
    await step(page, Math.round((shot.warm ?? 1) * FPS));
  } else {
    await startRun(page, shot.mountain);
    if (shot.ff) {
      await page.evaluate((ff) => window.__frostline.simulate(ff), shot.ff);
      await page.evaluate(() => window.__cap.settle());
    }
    if (shot.hud === false) await page.evaluate(() => (document.getElementById('hud').style.visibility = 'hidden'));
    await step(page, Math.round((shot.warm ?? 1.2) * FPS));
  }
  const frames = Math.round(shot.dur * FPS);
  const meta = [];
  for (let i = 0; i < frames; i++) {
    if (i > 0) {
      await page.evaluate(
        ([shot, i, fps]) => {
          const g = window.__frostline.game;
          const boosting = !!(shot.boost && i / fps >= shot.boost[0] && i / fps < shot.boost[1]);
          window.__stuntOpts.boost = boosting || !!shot.holdBoost;
          if (boosting) g.player.boost = Math.max(g.player.boost, 80);
          if (shot.menu && shot.scroll) {
            const list = document.getElementById('mountain-list');
            const [a, b, x0, x1] = shot.scroll;
            const t = Math.min(1, Math.max(0, (i / fps - a) / (b - a)));
            const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
            list.scrollLeft = x0 + (x1 - x0) * e;
          }
          window.__cap.step(1000 / fps);
        },
        [shot, i, FPS]
      );
    }
    const snap = await page.evaluate(() => {
      const g = window.__frostline.game;
      const p = g.player;
      return { st: g.state, t: +p.time.toFixed(3), s: +p.s.toFixed(1), v: Math.round(p.vs * 3.6), air: !p.grounded, grind: !!p.rail };
    });
    meta.push(snap);
    await page.screenshot({ path: path.join(dir, `f${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 92 });
  }
  const log = await page.evaluate(() => window.__cap.log);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ shot, meta, log, errors }, null, 1));
  await browser.close();
  console.log(`${shot.name}: ${frames} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s${errors.length ? ' ERRORS ' + errors.join(' | ') : ''}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'scout') {
  const [, , style = 'max', boost] = process.argv.slice(2);
  for (const m of (arg || ALL.join(',')).split(',')) await scout(m, style, boost === 'boost');
} else if (cmd === 'shots') {
  const shots = JSON.parse(fs.readFileSync(path.join(here, 'shots.json'), 'utf8'));
  const only = arg ? arg.split(',') : null;
  for (const s of shots) if (!only || only.includes(s.name)) await shoot(s);
} else {
  console.log('usage: node promo/capture.mjs scout [mountain,…] | shots [name,…]');
}
