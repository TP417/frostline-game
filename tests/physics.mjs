// Headless gameplay + physics test. Imports src/ modules straight into Node (THREE comes from
// node_modules as a global), so it runs in ~seconds with no browser.
//
// Usage: node tests/physics.mjs [--src src] [--mountains powder,glacier,...] [--random 2]
//        [--json tests/out/physics.json] [--quiet]
//
// Per mountain (plus --random N Random Peak seeds):
//   static   coins inside ramps / under the surface, coins blocked by obstacles, obstacles in
//            ramp landings, ramps overlapping each other.
//   side     steer into the side of every ramp: vertical speed must stay sane (no rocket launch).
//   aircrash fly into obstacles at half their height: the crash must not snap the rider down.
//   bot      a deterministic autopilot run (seeded Math.random, input polled at 60 Hz like the
//            game): finish time vs medal times, coins, crashes, max vy / height, and pacing:
//            events per 10 s (jumps by kind, near-miss dodges, coin lines met, pickups, tricks)
//            and the seconds between scenery changes (section type, biome/zone if the course
//            has them, and first sightings of landmark prop kinds).
// Exit code 1 if a hard check fails.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (k) => args.includes('--' + k);
const srcDir = path.resolve(opt('src', path.join(project, 'src')));
const quiet = flag('quiet');
const jsonOut = opt('json', path.join(project, 'tests/out/physics.json'));

globalThis.THREE = await import(pathToFileURL(path.join(project, 'node_modules/three/build/three.module.js')).href);
const imp = (f) => import(pathToFileURL(path.join(srcDir, f)).href);
const { Course } = await imp('course.js');
const { Player } = await imp('player.js');
const { PHYS } = await imp('physics.js');
const { makeAutopilot } = await imp('input.js');
const { MOUNTAINS, randomMountain } = await imp('mountains.js');

const STEP = 1 / 120;
const ids = opt('mountains', MOUNTAINS.map((m) => m.id).join(',')).split(',').filter(Boolean);
const nRandom = Number(opt('random', '2'));
const defs = ids.map((id) => MOUNTAINS.find((m) => m.id === id)).filter(Boolean);
for (let k = 0; k < nRandom; k++) defs.push(randomMountain(1000 + k * 7919));

const checks = [];
const check = (scope, name, ok, detail) => {
  checks.push({ scope, name, ok: !!ok, detail });
  if (!quiet || !ok) console.error(`${ok ? 'PASS' : 'FAIL'} [${scope}] ${name}${detail !== undefined ? ' - ' + JSON.stringify(detail) : ''}`);
};
const r1 = (v) => Math.round(v * 10) / 10;

function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- static course checks ----------
function staticChecks(c, tag) {
  const out = {};
  const ground = c.coins.filter((q) => !q.air);
  out.coinsInRamps = ground.filter((q) => c.rampHeightAt(q.s, q.x) > 0.4).map((q) => ({ s: r1(q.s), x: r1(q.x), rampH: r1(c.rampHeightAt(q.s, q.x)) }));
  out.coinsUnderSurface = c.coins
    .filter((q) => c.terrainHeightAt(q.s, q.x) + q.yOff < c.heightAt(q.s, q.x) + 0.25)
    .map((q) => ({ s: r1(q.s), x: r1(q.x), air: !!q.air }));
  out.coinsBlocked = [];
  for (const q of c.coins) {
    for (const o of c.bucketAt(c.obstacleBuckets, q.s)) {
      const d = Math.hypot(q.s - o.s, q.x - o.x);
      if (d < o.r + 0.8 && (q.yOff ?? 0.9) < o.h) out.coinsBlocked.push({ s: r1(q.s), x: r1(q.x), obstacle: o.kind });
    }
  }
  out.obstaclesInLandings = [];
  for (const r of c.ramps) {
    for (const o of c.obstacles) {
      if (o.s > r.s && o.s < r.s + 25 && Math.abs(o.x - r.x) < r.w / 2 + o.r + 1) out.obstaclesInLandings.push({ ramp: r1(r.s), obstacle: o.kind, ds: r1(o.s - r.s) });
    }
  }
  out.rampOverlaps = [];
  for (let i = 0; i < c.ramps.length; i++)
    for (let j = i + 1; j < c.ramps.length; j++) {
      const a = c.ramps[i];
      const b = c.ramps[j];
      if (a.s - a.len < b.s && b.s - b.len < a.s && Math.abs(a.x - b.x) < (a.w + b.w) / 2) out.rampOverlaps.push([r1(a.s), r1(b.s)]);
    }
  check(tag, 'no ground coins inside ramps', !out.coinsInRamps.length, out.coinsInRamps.slice(0, 4));
  check(tag, 'no coins under the rideable surface', !out.coinsUnderSurface.length, out.coinsUnderSurface.slice(0, 4));
  check(tag, 'no coins inside obstacles', !out.coinsBlocked.length, out.coinsBlocked.slice(0, 4));
  check(tag, 'no obstacles in ramp landings', !out.obstaclesInLandings.length, out.obstaclesInLandings.slice(0, 4));
  check(tag, 'ramps do not overlap', !out.rampOverlaps.length, out.rampOverlaps.slice(0, 4));
  return out;
}

// ---------- steer into the side of every ramp ----------
function sideEntry(c, tag) {
  let worst = { vy: 0 };
  for (const r of c.ramps) {
    for (const side of [-1, 1]) {
      for (const along of [0.35, 0.7]) {
        const p = new Player(c);
        p.s = r.s - r.len * along - 5;
        p.x = r.x + side * (r.w / 2 + 2.5);
        p.y = c.heightAt(p.s, p.x);
        p.vs = 22;
        p.vy = p._groundVy();
        let maxVy = 0;
        let maxAlt = 0;
        for (let i = 0; i < 240 && p.state !== 'finished'; i++) {
          p.update(STEP, { steer: -side, boost: false, actions: [] });
          p.events.length = 0;
          maxVy = Math.max(maxVy, p.vy);
          maxAlt = Math.max(maxAlt, p.y - c.terrainHeightAt(p.s, p.x));
        }
        if (maxVy > worst.vy) worst = { vy: r1(maxVy), heightAboveSnow: r1(maxAlt), ramp: { s: r1(r.s), x: r1(r.x), w: r.w, h: r.h } };
      }
    }
  }
  check(tag, 'steering into a ramp side does not launch (max vy < 20 m/s)', worst.vy < 20, worst);
  return worst;
}

// ---------- hitting an obstacle in the air must not teleport the rider to the snow ----------
function airCrash(c, tag) {
  let worst = { jump: 0 };
  let crashes = 0;
  for (const o of c.obstacles.filter((q) => q.h > 2.5).slice(0, 12)) {
    const p = new Player(c);
    p.s = o.s - 4;
    p.x = o.x;
    p.vs = 20;
    p.grounded = false;
    p.y = c.terrainHeightAt(o.s, o.x) + o.h * 0.5;
    p.vy = 0;
    let prevY = p.y;
    let maxJump = 0;
    let crashed = false;
    for (let i = 0; i < 120 && p.state !== 'finished'; i++) {
      p.update(STEP, { steer: 0, boost: false, actions: [] });
      if (p.events.some((e) => e.type === 'crash')) crashed = true;
      p.events.length = 0;
      maxJump = Math.max(maxJump, Math.abs(p.y - prevY));
      prevY = p.y;
    }
    if (crashed) crashes++;
    if (maxJump > worst.jump) worst = { jump: r1(maxJump), obstacle: o.kind, s: r1(o.s), h: o.h };
  }
  check(tag, 'airborne crash keeps height continuous (max |dy| per step < 0.6 m)', worst.jump < 0.6, { ...worst, crashes });
  return worst;
}

// ---------- autopilot run with pacing metrics ----------
function landmarkKind(k) {
  return !/^(tree|boulder|rock|startGate|finishGate)$/.test(k);
}
function botRun(c, tag, seed = 1) {
  const realRandom = Math.random;
  Math.random = seededRandom(seed);
  try {
    const p = new Player(c);
    const game = { player: p, course: c };
    const pilot = makeAutopilot(game);
    // coin lines: consecutive coins (sorted by s) within 9 m along and 7 m across
    const lines = [];
    for (const q of [...c.coins].sort((a, b) => a.s - b.s)) {
      const L = lines.find((l) => q.s - l.lastS < 9 && Math.abs(q.x - l.lastX) < 7);
      if (L) {
        L.lastS = q.s;
        L.lastX = q.x;
        L.coins.push(q);
      } else lines.push({ s: q.s, lastS: q.s, lastX: q.x, coins: [q] });
    }
    const zones = c.zones || c.biomes || null;
    const zoneAt = (s) => {
      if (!zones) return null;
      const z = zones.find((q) => s >= (q.s0 ?? q.start) && s < (q.s1 ?? q.end));
      return z ? z.type ?? z.kind ?? z.id ?? z.name : null;
    };
    const props = (c.props || []).filter((q) => landmarkKind(q.kind)).concat((c.spans || []).map((q) => ({ ...q, x: 0 })));
    const seenKinds = new Set();
    const ev = [];
    const at = (type, extra = {}) => ev.push({ t: r1(p.time), s: Math.round(p.s), type, ...extra });
    let prevSec = c.sectionAt(p.s).type;
    let prevZone = zoneAt(p.s);
    at('section', { to: prevSec });
    if (prevZone) at('zone', { to: prevZone });
    let takeoff = null;
    let maxVy = 0;
    let maxAlt = 0;
    let maxVs = 0;
    let inp = { steer: 0, boost: false, actions: [] };
    const NONE = [];
    let frame = 0;
    let steps = 0;
    while (p.state !== 'finished' && steps < 120 * 600) {
      if (steps % 2 === 0) inp = pilot(); // 60 Hz input like the real game loop
      const prevS = p.s;
      const wasGrounded = p.grounded;
      p.update(STEP, steps % 2 === 0 ? inp : { ...inp, actions: NONE });
      steps++;
      frame++;
      for (const e of p.events.splice(0)) {
        if (e.type === 'takeoff') takeoff = { t: p.time, s: p.s, x: p.x };
        else if (e.type === 'ollie') takeoff && (takeoff.ollie = true);
        else if (e.type === 'land') {
          const air = e.air;
          if (air > 0.35 && takeoff) {
            const ramp = c.ramps.find((r) => takeoff.s >= r.s - 1 && takeoff.s <= r.s + 4 && Math.abs(takeoff.x - r.x) <= r.w / 2 + 0.5);
            at('jump', { kind: ramp ? 'ramp' : takeoff.ollie ? 'ollie' : 'roller', air: r1(air), quality: e.quality });
          }
          takeoff = null;
        } else if (e.type === 'coin') at('coin');
        else if (e.type === 'trick') at('trick', { name: e.name, points: e.points });
        else if (e.type === 'crash') at('crash', { reason: e.reason });
        else if (e.type === 'ring') at('ring');
      }
      void wasGrounded;
      // near-miss dodges: obstacles passed this step within 3.5 m without crashing
      for (const o of c.bucketAt(c.obstacleBuckets, p.s)) {
        if (o.s > prevS && o.s <= p.s && p.state === 'ride' && Math.abs(p.x - o.x) < o.r + 3.5) at('dodge', { kind: o.kind });
      }
      for (const l of lines) if (l.s > prevS && l.s <= p.s) at('coinline', { n: l.coins.length });
      for (const q of props) {
        if (q.s > prevS && q.s <= p.s && !seenKinds.has(q.kind)) {
          seenKinds.add(q.kind);
          at('newprop', { kind: q.kind });
        }
      }
      const sec = c.sectionAt(p.s).type;
      if (sec !== prevSec) at('section', { to: (prevSec = sec) });
      const z = zoneAt(p.s);
      if (z !== prevZone) at('zone', { to: (prevZone = z) });
      maxVy = Math.max(maxVy, p.vy);
      maxVs = Math.max(maxVs, p.vs);
      if (!p.grounded) maxAlt = Math.max(maxAlt, p.y - c.terrainHeightAt(p.s, p.x));
    }
    void frame;
    const T = p.time;
    const count = (pred) => ev.filter(pred).length;
    const per10 = (n) => r1((n * 10) / T);
    const jumps = ev.filter((e) => e.type === 'jump');
    const gaps = (type) => {
      const ts = ev.filter((e) => e.type === type).map((e) => e.t);
      ts.push(r1(T));
      const g = ts.slice(1).map((t, i) => r1(t - ts[i]));
      return { count: ts.length - 1, meanGap: g.length ? r1(g.reduce((a, b) => a + b, 0) / g.length) : null, maxGap: g.length ? Math.max(...g) : null, gaps: g };
    };
    // "something new to look at": a section/zone change or a first-seen landmark kind
    const sceneryTimes = [...new Set(ev.filter((e) => e.type === 'section' || e.type === 'zone' || e.type === 'newprop').map((e) => e.t))].sort((a, b) => a - b);
    const sceneryGaps = sceneryTimes.slice(1).map((t, i) => r1(t - sceneryTimes[i]));
    sceneryGaps.push(r1(T - sceneryTimes[sceneryTimes.length - 1]));
    const medals = c.medalTimes();
    const res = {
      finished: p.state === 'finished',
      time: r1(T),
      medals: { gold: r1(medals.gold), silver: r1(medals.silver), bronze: r1(medals.bronze) },
      medal: T <= medals.gold ? 'gold' : T <= medals.silver ? 'silver' : T <= medals.bronze ? 'bronze' : 'none',
      coins: `${p.coins}/${c.coinTotal}`,
      crashes: count((e) => e.type === 'crash'),
      maxVy: r1(maxVy),
      maxHeight: r1(maxAlt),
      maxKmh: Math.round(maxVs * 3.6),
      per10s: {
        jumps: per10(jumps.length),
        rampJumps: per10(jumps.filter((e) => e.kind === 'ramp').length),
        rollerPops: per10(jumps.filter((e) => e.kind === 'roller').length),
        dodges: per10(count((e) => e.type === 'dodge')),
        coinLines: per10(count((e) => e.type === 'coinline')),
        pickups: per10(count((e) => e.type === 'coin')),
        tricks: per10(count((e) => e.type === 'trick')),
        crashes: per10(count((e) => e.type === 'crash')),
      },
      longestQuietGap: (() => {
        // longest stretch with no jump, dodge, coin line, ring or crash
        const ts = ev.filter((e) => /jump|dodge|coinline|ring|crash/.test(e.type)).map((e) => e.t);
        ts.unshift(0);
        ts.push(T);
        let best = 0;
        let atT = 0;
        for (let i = 1; i < ts.length; i++)
          if (ts[i] - ts[i - 1] > best) {
            best = ts[i] - ts[i - 1];
            atT = ts[i - 1];
          }
        return { seconds: r1(best), from: r1(atT) };
      })(),
      scenery: {
        sectionChanges: gaps('section'),
        zoneChanges: zones ? gaps('zone') : 'course has no zones/biomes',
        landmarkKinds: [...seenKinds],
        changeTimes: sceneryTimes,
        meanGap: r1(sceneryGaps.reduce((a, b) => a + b, 0) / sceneryGaps.length),
        maxGap: Math.max(...sceneryGaps),
      },
      timeline: ev.filter((e) => e.type !== 'coin'),
    };
    check(tag, 'autopilot reaches the finish', res.finished, res.time);
    check(tag, 'no rocket launches in the bot run (max vy < 25 m/s)', res.maxVy < 25, res.maxVy);
    check(tag, 'autopilot collects coins', p.coins > 0, res.coins);
    return res;
  } finally {
    Math.random = realRandom;
  }
}

// ---------- run ----------
const report = { src: srcDir, phys: PHYS, mountains: [] };
for (const def of defs) {
  const tag = def.id === 'random' ? `random:${def.seed}` : def.id;
  const t0 = Date.now();
  let c;
  try {
    c = new Course(def);
  } catch (e) {
    check(tag, 'course builds', false, String(e.stack || e).slice(0, 300));
    continue;
  }
  const entry = {
    id: tag,
    length: def.length,
    sections: c.sections.map((s) => `${s.type}@${Math.round(s.s0)}`),
    counts: { ramps: c.ramps.length, coins: c.coinTotal, rings: c.rings.length, obstacles: c.obstacles.length, props: c.props.length, spans: c.spans?.length ?? 0 },
    propKinds: Object.fromEntries(Object.entries((c.props || []).reduce((a, q) => ((a[q.kind] = (a[q.kind] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1])),
  };
  entry.static = staticChecks(c, tag);
  entry.sideEntry = sideEntry(c, tag);
  entry.airCrash = airCrash(c, tag);
  entry.bot = botRun(c, tag, 7);
  entry.ms = Date.now() - t0;
  report.mountains.push(entry);
  if (!quiet) {
    const b = entry.bot;
    console.error(
      `  ${tag}: ${b.time}s (${b.medal}; gold ${b.medals.gold} bronze ${b.medals.bronze}) coins ${b.coins} crashes ${b.crashes} maxVy ${b.maxVy} maxH ${b.maxHeight}m ${b.maxKmh}km/h | per10s ${JSON.stringify(b.per10s)} | scenery mean ${b.scenery.meanGap}s max ${b.scenery.maxGap}s | quiet ${b.longestQuietGap.seconds}s`
    );
  }
}
const failed = checks.filter((q) => !q.ok);
report.checks = checks;
report.summary = { passed: checks.length - failed.length, failed: failed.length };
fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.summary));
process.exit(failed.length ? 1 : 0);
