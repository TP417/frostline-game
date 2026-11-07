// Course generation + spatial queries. See DESIGN.md "Course model".
import { PHYS } from './physics.js';
import { BIOMES, CLUSTERS, FOOTPRINT } from './biomes.js';
import { clamp, fbm2, makeNoise1D, makeRng, smoothArray, smoothstep } from './util.js';

export const DS = 2; // centerline sample spacing (m)
const BUCKET = 10; // feature bucket size (m)
export const START_LEN = 70;
export const FINISH_LEN = 170; // finish line sits FINISH_RUNOUT before the end
export const FINISH_RUNOUT = 90;
export const TUNNEL_H = 8.5; // tunnel roof height above the centerline floor

// Per-section shaping. width = channel *half* width (m, before widthScale), pitch is added to
// the mountain slope, bump scales rollers, wall blends open hills (0) -> canyon cliffs (1),
// ice = chance per 100 m of an ice patch.
export const SECTION_SPECS = {
  start: { width: 22, pitch: -0.06, bump: 0, wall: 0.05, ice: 0 },
  cruise: { width: 40, pitch: 0, bump: 0.9, wall: 0, ice: 0.55 },
  slalom: { width: 34, pitch: 0.02, bump: 0.4, wall: 0, ice: 0.35 },
  kickers: { width: 36, pitch: 0, bump: 0.15, wall: 0, ice: 0.12 },
  drop: { width: 27, pitch: 0.12, bump: 0.3, wall: 0.25, ice: 0.6 },
  canyon: { width: 10, pitch: 0.03, bump: 0.25, wall: 1, ice: 0.5 },
  city: { width: 30, pitch: -0.03, bump: 0, wall: 0, ice: 0.25 },
  tunnel: { width: 8.5, pitch: 0.04, bump: 0, wall: 1, ice: 0 },
  bigair: { width: 36, pitch: 0.03, bump: 0, wall: 0, ice: 0 },
  finish: { width: 34, pitch: -0.09, bump: 0, wall: 0, ice: 0 },
};
const NARROW = { canyon: 70, tunnel: 80 }; // narrow sections pre-narrow this far ahead (m)

export class Course {
  constructor(def) {
    this.def = def;
    this.rng = makeRng(def.seed);
    this.length = def.length;
    this.n = Math.ceil(def.length / DS) + 1;
    this.finishS = def.length - FINISH_RUNOUT;
    this.gravity = PHYS.G * (def.gravity ?? 1);
    this.hills = def.hills ?? 10;
    this.cliff = 24 * (def.wallScale ?? 1);
    this._tmp = { px: 0, py: 0, pz: 0, yaw: 0, pitch: 0, hw: 0, bump: 0, wall: 0, roof: 0 };
    this._buildSections();
    this._buildCenterline();
    this._buildNominalSpeed();
    this.ramps = [];
    this.rails = [];
    this.obstacles = [];
    this.coins = [];
    this.rings = [];
    this.ice = [];
    this.powerups = []; // { s, x, yOff, type: 'magnet'|'shield'|'double', taken }
    this.pads = []; // speed pads: { s, x, w, len }
    this.movers = []; // moving hazards: { s, x, r, h, kind, path: 'roll'|'slide', speed, range }
    this.props = []; // decorative, non-colliding: { kind, s, x, y?, scale, rot, ... }
    this.spans = []; // overhead structures crossing the course: { kind, s, ... }
    this.sky = []; // balloons / blimps / drones: { kind, s, x, h, phase }
    this._reserved = [];
    this._placeFeatures();
    this._bucketize();
    this._cleanCoins();
  }

  // Drop coins that would sit inside a ramp or under the rideable surface.
  _cleanCoins() {
    const keep = this.coins.filter((q) => {
      if (!q.air && this.rampHeightAt(q.s, q.x) > 0.3) return false;
      return this.terrainHeightAt(q.s, q.x) + q.yOff >= this.heightAt(q.s, q.x) + 0.35;
    });
    if (keep.length === this.coins.length) return;
    this.coins = keep;
    this.coinTotal = keep.length;
    this._bucketize();
  }

  // ---------- generation ----------
  _buildSections() {
    const def = this.def;
    const L = def.length;
    const layout = def.layout?.length ? def.layout : ['cruise'];
    const mid0 = START_LEN;
    const mid1 = L - FINISH_LEN;
    // Weighted lengths: some sections like to be longer.
    const w = { cruise: 1.1, slalom: 1, kickers: 1.15, drop: 0.8, canyon: 1, city: 1.25, tunnel: 0.7, bigair: 0.75 };
    const total = layout.reduce((a, t) => a + (w[t] ?? 1), 0);
    const secs = [{ type: 'start', s0: 0, s1: mid0 }];
    let s = mid0;
    for (const t of layout) {
      const len = ((w[t] ?? 1) / total) * (mid1 - mid0);
      secs.push({ type: t, s0: s, s1: s + len });
      s += len;
    }
    secs[secs.length - 1].s1 = mid1;
    secs.push({ type: 'finish', s0: mid1, s1: L });
    secs.forEach((sec, i) => (sec.index = i));
    this.sections = secs;
    // biome per section: special types force theirs, the rest cycle the mountain's list
    const list = def.biomes?.length ? def.biomes : ['forest'];
    let k = 0;
    for (const sec of secs) {
      if (sec.type === 'canyon' || sec.type === 'tunnel') sec.biome = sec.type;
      else if (sec.type === 'city') sec.biome = def.cityBiome ?? 'neon';
      else if (sec.type === 'start' || sec.type === 'finish') sec.biome = def.homeBiome ?? list[0];
      else sec.biome = list[k++ % list.length];
    }
  }

  sectionAt(s) {
    const secs = this.sections;
    for (let i = 0; i < secs.length; i++) if (s < secs[i].s1) return secs[i];
    return secs[secs.length - 1];
  }

  _buildCenterline() {
    const { def, n, rng } = this;
    const pitch = new Float32Array(n);
    const hw = new Float32Array(n);
    const bump = new Float32Array(n);
    const wall = new Float32Array(n);
    const roof = new Uint8Array(n);
    const nP = makeNoise1D(rng);
    const nW = makeNoise1D(rng);
    const nY = makeNoise1D(rng);
    const ws = def.widthScale ?? 1;
    for (let i = 0; i < n; i++) {
      const s = i * DS;
      const type = this.sectionAt(s).type;
      const spec = SECTION_SPECS[type] ?? SECTION_SPECS.cruise;
      pitch[i] = def.slope + spec.pitch + nP(s / 110) * (def.slopeVar ?? 0.05);
      const narrow = NARROW[type] !== undefined;
      hw[i] = spec.width * (narrow ? 1 : ws) * (1 + (narrow ? 0.04 : 0.1) * nW(s / 70));
      bump[i] = spec.bump * (def.bumpScale ?? 1);
      wall[i] = spec.wall;
    }
    smoothArray(pitch, 14);
    smoothArray(hw, 14);
    smoothArray(bump, 10);
    smoothArray(wall, 12);
    // Narrow sections hold their width all the way through: blend toward the target width with
    // a ramp that completes before the section starts (so tunnels and canyons have clean mouths).
    for (const sec of this.sections) {
      const pad = NARROW[sec.type];
      if (pad === undefined) continue;
      const spec = SECTION_SPECS[sec.type];
      for (let i = 0; i < n; i++) {
        const s = i * DS;
        const wgt = s < sec.s0 ? smoothstep(sec.s0 - pad - 60, sec.s0 - 12, s) : s > sec.s1 ? 1 - smoothstep(sec.s1 + 10, sec.s1 + pad + 40, s) : 1;
        if (wgt <= 0) continue;
        hw[i] += (spec.width - hw[i]) * wgt;
        wall[i] += (1 - wall[i]) * wgt;
        if (sec.type === 'tunnel' && s >= sec.s0 && s <= sec.s1) roof[i] = 1;
      }
    }
    for (let i = 0; i < n; i++) pitch[i] = clamp(pitch[i], 0.03, 0.5);

    const yaw = new Float32Array(n);
    const ph1 = rng.range(0, 6.28);
    const ph2 = rng.range(0, 6.28);
    const f1 = rng.range(0.0035, 0.005);
    const f2 = rng.range(0.008, 0.012);
    const turn = def.turn ?? 0.6;
    for (let i = 0; i < n; i++) {
      const s = i * DS;
      const ease = smoothstep(0, 220, s); // straight-ish start
      yaw[i] = ease * turn * (0.55 * Math.sin(s * f1 + ph1) + 0.3 * Math.sin(s * f2 + ph2) + 0.25 * nY(s / 160));
    }
    smoothArray(yaw, 6);
    // curvature (rad/m), used to keep the outer terrain from folding on the inside of bends
    const curv = new Float32Array(n);
    for (let i = 0; i < n; i++) curv[i] = (yaw[Math.min(n - 1, i + 1)] - yaw[Math.max(0, i - 1)]) / (2 * DS);
    smoothArray(curv, 4);

    const px = new Float32Array(n);
    const py = new Float32Array(n);
    const pz = new Float32Array(n);
    py[0] = def.length * 0.3;
    for (let i = 1; i < n; i++) {
      const ym = (yaw[i - 1] + yaw[i]) * 0.5;
      const pm = (pitch[i - 1] + pitch[i]) * 0.5;
      const c = Math.cos(pm) * DS;
      px[i] = px[i - 1] + Math.sin(ym) * c;
      pz[i] = pz[i - 1] - Math.cos(ym) * c;
      py[i] = py[i - 1] - Math.sin(pm) * DS;
    }
    Object.assign(this, { px, py, pz, yaw, pitch, hw, bump, wall, roof, curv });
  }

  // 1D speed simulation down the centerline. Used for medal times and air-coin arcs.
  _buildNominalSpeed() {
    const g = this.gravity;
    const v = new Float32Array(this.n);
    let sp = PHYS.startSpeed;
    let t = 0;
    for (let i = 0; i < this.n; i++) {
      const p = this.pitch[i];
      const a = g * Math.sin(p) - PHYS.mu * g * Math.cos(p) - PHYS.drag * sp * sp - 0.35;
      sp = Math.max(PHYS.minSpeed, Math.sqrt(Math.max(1, sp * sp + 2 * a * DS)));
      v[i] = sp;
      if (i * DS < this.finishS) t += DS / sp;
    }
    this.nominalSpeed = v;
    this.nominalTime = t;
  }

  // ---------- sampling ----------
  sample(s, out = this._tmp) {
    const f = clamp(s / DS, 0, this.n - 1.0001);
    const i = f | 0;
    const t = f - i;
    const j = i + 1;
    out.px = this.px[i] + (this.px[j] - this.px[i]) * t;
    out.py = this.py[i] + (this.py[j] - this.py[i]) * t;
    out.pz = this.pz[i] + (this.pz[j] - this.pz[i]) * t;
    out.yaw = this.yaw[i] + (this.yaw[j] - this.yaw[i]) * t;
    out.pitch = this.pitch[i] + (this.pitch[j] - this.pitch[i]) * t;
    out.hw = this.hw[i] + (this.hw[j] - this.hw[i]) * t;
    out.bump = this.bump[i] + (this.bump[j] - this.bump[i]) * t;
    out.wall = this.wall[i] + (this.wall[j] - this.wall[i]) * t;
    out.roof = this.roof[t < 0.5 ? i : j];
    return out;
  }

  // Bank width + height at the channel edge.
  static bankWidth(hw) {
    return clamp(hw * 0.26, 2.8, 9);
  }
  static bankTop(hw, wall) {
    return Course.bankWidth(hw) * (0.3 + 0.45 * wall);
  }

  // Channel cross-section height (gentle banks near the edges). Beyond the edge it continues
  // on the edge tangent; that part is only used for slope estimates.
  static bankHeight(x, hw, wall = 0) {
    const ax = Math.abs(x);
    const bw = Course.bankWidth(hw);
    const x0 = hw - bw;
    if (ax <= x0) return 0;
    const hb = Course.bankTop(hw, wall);
    if (ax <= hw) {
      const t = (ax - x0) / bw;
      return hb * t * t;
    }
    return hb + (2 * hb / bw) * (ax - hw);
  }

  static bumpHeight(s, x, amp) {
    if (amp <= 0) return 0;
    return amp * (0.6 * Math.sin(0.045 * s + 0.13 * x) + 0.4 * Math.sin(0.11 * s - 0.07 * x + 1.3));
  }

  // Terrain outside the rideable channel, relative to the centerline height. d = metres past
  // the edge. Open sections roll up into soft hills set well back; canyons rise as cliffs.
  outerHeight(s, d, side, f) {
    const hb = Course.bankTop(f.hw, f.wall);
    const k0 = (2 * hb) / Course.bankWidth(f.hw);
    const seed = this.def.seed + (side > 0 ? 101 : 0);
    let open = 0;
    let canyon = 0;
    if (f.wall < 0.999) {
      const n = fbm2(s / 95, d / 70 + side * 13.7, seed, 3);
      open = hb + k0 * 6 * (1 - Math.exp(-d / 6)) + 0.035 * d + this.hills * (0.45 + 0.6 * n) * smoothstep(26, 120, d);
    }
    if (f.wall > 0.001) {
      const n = fbm2(s / 22, d / 9 + side * 7.1, seed + 5, 3);
      canyon = hb + this.cliff * (1 - Math.exp(-d / 5)) + 0.45 * d + 5 * n * smoothstep(0.5, 6, d);
    }
    return open + (canyon - open) * f.wall;
  }

  // Max distance past the edge the outer terrain can reach on one side before it would fold
  // over itself on the inside of a bend.
  outerLimit(s, side) {
    const i = clamp(Math.round(s / DS), 0, this.n - 1);
    const k = this.curv[i] * side;
    if (k <= 1e-5) return 1e4;
    return Math.max(12, 0.7 / k - this.hw[i]);
  }

  // Height of the snow surface (no ramps). Absolute world Y.
  terrainHeightAt(s, x) {
    const f = this.sample(s);
    const ax = Math.abs(x);
    if (ax <= f.hw) return f.py + Course.bankHeight(x, f.hw, f.wall) + Course.bumpHeight(s, x, f.bump);
    const d = ax - f.hw;
    return f.py + this.outerHeight(s, d, x < 0 ? -1 : 1, f) + Course.bumpHeight(s, x, f.bump) * Math.max(0, 1 - d / 10);
  }

  // Kicker profile: h*t^2 transition up to the lip, rounded shoulders either side, and a
  // rounded snow mound sloping down behind the lip. Shared by physics and the ramp mesh.
  static rampProfile(r, s, x) {
    const s0 = r.s - r.len;
    if (s < s0 || s > r.s + r.back) return 0;
    const dx = Math.abs(x - r.x);
    const half = r.w * 0.5;
    if (dx > half + r.sh) return 0;
    let h;
    if (s <= r.s) {
      const t = (s - s0) / r.len;
      h = r.h * t * t;
    } else {
      const u = (s - r.s) / r.back;
      h = r.h * 0.5 * (1 + Math.cos(Math.PI * u));
    }
    if (dx > half) {
      const v = (dx - half) / r.sh;
      h *= 0.5 * (1 + Math.cos(Math.PI * v));
    }
    return h;
  }

  rampHeightAt(s, x) {
    const b = this.rampBuckets[clamp(Math.floor(s / BUCKET), 0, this.rampBuckets.length - 1)];
    let h = 0;
    for (let k = 0; k < b.length; k++) {
      const rh = Course.rampProfile(b[k], s, x);
      if (rh > h) h = rh;
    }
    return h;
  }

  // Rideable surface height including ramps.
  heightAt(s, x) {
    return this.terrainHeightAt(s, x) + this.rampHeightAt(s, x);
  }

  // 0..1: how icy the surface is here (ice patches are ellipses with soft streaky ends).
  iceAt(s, x) {
    const b = this.iceBuckets[clamp(Math.floor(s / BUCKET), 0, this.iceBuckets.length - 1)];
    for (let k = 0; k < b.length; k++) {
      const q = b[k];
      const u = (s - q.s) / (q.len * 0.5);
      const v = (x - q.x) / q.w;
      if (u * u + v * v < 1) return 1;
    }
    return 0;
  }

  // Position of a moving hazard at run time t (seconds).
  moverAt(m, t, out = { s: 0, x: 0 }) {
    if (m.path === 'roll') {
      out.s = m.s - t * m.speed;
      out.x = m.x;
    } else {
      out.s = m.s;
      out.x = m.x + Math.sin(t * m.speed) * m.range;
    }
    return out;
  }

  // Roof height above the centerline floor, or 0 outside tunnels.
  roofAt(s) {
    return this.sample(s).roof ? TUNNEL_H : 0;
  }

  // Course coords -> world position. y is absolute world height.
  worldAt(s, x, y, out = new THREE.Vector3()) {
    const f = this.sample(s);
    return out.set(f.px + Math.cos(f.yaw) * x, y, f.pz + Math.sin(f.yaw) * x);
  }

  forwardAt(s, out = new THREE.Vector3()) {
    const yaw = this.sample(s).yaw;
    return out.set(Math.sin(yaw), 0, -Math.cos(yaw));
  }

  // Features overlapping [s - pad, s + pad].
  bucketAt(buckets, s) {
    return buckets[clamp(Math.floor(s / BUCKET), 0, buckets.length - 1)];
  }

  // ---------- feature placement ----------
  _reserve(s, x, r) {
    this._reserved.push({ s, x, r });
  }
  _isFree(s, x, r) {
    for (const q of this._reserved) {
      const ds = q.s - s;
      if (ds > 40 || ds < -40) continue;
      const dx = q.x - x;
      const rr = q.r + r;
      if (ds * ds + dx * dx < rr * rr) return false;
    }
    return true;
  }

  addCoinLine(s0, count, spacing, xFn, yFn = () => 0.9) {
    for (let k = 0; k < count; k++) {
      const t = count > 1 ? k / (count - 1) : 0;
      const s = s0 + k * spacing;
      if (s > this.finishS - 10) break;
      const x = xFn(t, k);
      this.coins.push({ s, x, yOff: yFn(t, k), taken: false });
      this._reserve(s, x, 2.2);
    }
  }

  // Predicted flight over a ramp at nominal speed; coins along the arc.
  addAirArc(r, every = 0.22) {
    const g = this.gravity;
    const i = clamp(Math.round(r.s / DS), 0, this.n - 1);
    const v = this.nominalSpeed[i] * 0.97;
    const lipY = this.terrainHeightAt(r.s, r.x) + r.h;
    const pitch = this.pitch[i];
    const vy0 = v * ((2 * r.h) / r.len) - v * Math.sin(pitch);
    let apex = null;
    for (let t = every; t < 6; t += every) {
      const s = r.s + v * t;
      if (s > this.finishS - 10) break;
      const y = lipY + vy0 * t - 0.5 * g * t * t + PHYS.riderHeight;
      const ground = this.terrainHeightAt(s, r.x);
      const yOff = y - ground;
      if (yOff < 1.4) break;
      this.coins.push({ s, x: r.x, yOff, taken: false, air: true });
      this._reserve(s, r.x, 2.5);
      if (!apex || yOff > apex.yOff) apex = { s, yOff };
    }
    return apex;
  }

  addRamp(s, x, opts = {}) {
    const h = opts.h ?? 2.2;
    const r = { s, x, w: opts.w ?? 8, len: opts.len ?? 11, h, kind: opts.kind ?? 'kicker', back: Math.max(3, h * 2.4), sh: clamp(h * 0.45, 0.7, 1.6) };
    // keep it on the rideable channel and clear of other ramps (incl. shoulders + back mound)
    const hw = this._hwAt(s);
    if (Math.abs(x) + r.w / 2 + r.sh > hw - 1) return null;
    for (const o of this.ramps) {
      if (s - r.len - 4 < o.s + o.back && o.s - o.len - 4 < s + r.back && Math.abs(o.x - x) < (o.w + r.w) / 2 + o.sh + r.sh + 1) return null;
    }
    this.ramps.push(r);
    this._reserve(s - r.len * 0.5, x, Math.max(r.len * 0.6, r.w * 0.6) + 2);
    this._reserve(s + 8, x, 7);
    return r;
  }

  // Kicker + its coin run-in + air coins (+ optional ring at the apex).
  _kicker(s, x, size, rng, ringChance = 0.4) {
    const presets = {
      small: { h: 1.8, len: 10, w: 7 },
      medium: { h: 2.5, len: 12, w: 8.5 },
      big: { h: 3.2, len: 14, w: 10 },
      mega: { h: 4.4, len: 19, w: 13, kind: 'mega' },
    };
    const r = this.addRamp(s, x, presets[size]);
    if (!r) return null;
    this.addCoinLine(s - r.len - 28, 4, 6, () => x);
    const apex = this.addAirArc(r, size === 'mega' ? 0.2 : 0.22);
    if (apex && rng.chance(ringChance)) this.rings.push({ s: apex.s, x, yOff: apex.yOff + 1.2 });
    return r;
  }

  addObstacle(s, x, kind = 'tree', r = 0.9, h = 6) {
    if (!this._isFree(s, x, r + 1.2)) return false;
    this.obstacles.push({ s, x, r, h, kind });
    this._reserve(s, x, r + 0.8);
    return true;
  }

  _placeFeatures() {
    const rng = this.rng;
    for (const sec of this.sections) {
      const fn = this['_sec_' + sec.type] ?? this._sec_cruise;
      fn.call(this, sec, rng);
    }
    this._placeIce(rng);
    this._placeScenery();
    this.coins.sort((a, b) => a.s - b.s);
    this.coinTotal = this.coins.length;
  }

  _hwAt(s) {
    return this.sample(s).hw;
  }

  // A rideable lateral position: |x| <= hw - margin.
  _lane(s, rng, margin = 7, frac = 1) {
    const lim = Math.max(1, (this._hwAt(s) - margin) * frac);
    return rng.range(-lim, lim);
  }

  _sec_start() {
    this.spans.push({ kind: 'startGate', s: 18 });
  }

  _sec_finish(sec) {
    this.spans.push({ kind: 'finishGate', s: this.finishS });
    this.addCoinLine(sec.s0 + 10, 8, 7, (t) => Math.sin(t * Math.PI * 2) * 5);
  }

  // Coin patterns in absolute metres so they stay readable on wide slopes.
  _coinPattern(s0, rng, hw) {
    const kind = rng.int(0, 4);
    const lim = Math.max(2, hw - 7);
    const xc = rng.range(-0.6, 0.6) * lim;
    const count = rng.int(7, 11);
    const sp = 6;
    if (kind === 0) this.addCoinLine(s0, count, sp, () => xc);
    else if (kind === 1) {
      const a = rng.range(3.5, 8);
      const ph = rng.range(0, 6.28);
      this.addCoinLine(s0, count + 4, sp, (t) => clamp(xc + Math.sin(ph + t * Math.PI * 2) * a, -lim, lim));
    } else if (kind === 2) {
      const x1 = clamp(xc + rng.sign() * rng.range(12, 22), -lim, lim);
      this.addCoinLine(s0, count + 2, sp, (t) => xc + (x1 - xc) * smoothstep(0, 1, t));
    } else if (kind === 3) {
      // up-bank line: rewards riding the banks
      const side = rng.sign();
      this.addCoinLine(s0, count, sp, (t) => side * (hw - 2.2 - 3.5 * (1 - Math.sin(t * Math.PI))));
    } else {
      // double rail of coins: pick a side
      const gap = rng.range(5, 8);
      this.addCoinLine(s0, count, sp, () => clamp(xc - gap, -lim, lim));
      this.addCoinLine(s0 + 3, count, sp, () => clamp(xc + gap, -lim, lim));
    }
    return s0 + count * sp;
  }

  // Scattered trees / rocks / tree islands across a wide section, off the coin lines.
  _scatter(s0, s1, rng, density = 1, kinds = ['tree', 'tree', 'rock']) {
    const len = s1 - s0;
    const count = Math.round((len / 100) * 5 * density);
    for (let k = 0; k < count; k++) {
      const s = rng.range(s0, s1);
      const x = this._lane(s, rng, 4);
      const kind = rng.pick(kinds);
      if (kind === 'tree' && rng.chance(0.3)) {
        // a little island of trees: forces a line choice
        for (let j = 0; j < 4; j++) this.addObstacle(s + rng.range(-5, 5), x + rng.range(-4.5, 4.5), 'tree', 0.9, 6);
      } else if (kind === 'tree') this.addObstacle(s, x, 'tree', 0.9, 6);
      else this.addObstacle(s, x, 'rock', rng.range(0.9, 1.4), 2.6);
    }
  }

  _sec_cruise(sec, rng) {
    let s = sec.s0 + 15;
    while (s < sec.s1 - 40) {
      const hw = this._hwAt(s);
      s = this._coinPattern(s, rng, hw) + rng.range(14, 28);
    }
    // a small kicker or two mid-section
    if (sec.s1 - sec.s0 > 200) {
      const sm = (sec.s0 + sec.s1) / 2;
      this._kicker(sm, this._lane(sm, rng, 10, 0.6), 'small', rng, 0.2);
    }
    this._scatter(sec.s0 + 30, sec.s1 - 10, rng, 1);
  }

  _sec_slalom(sec, rng) {
    let s = sec.s0 + 25;
    let side = rng.sign();
    while (s < sec.s1 - 25) {
      const hw = this._hwAt(s);
      // gate: two glowing poles with coins through the middle
      const gx = side * rng.range(0.2, 0.45) * (hw - 6);
      this.addCoinLine(s - 4, 3, 4, () => gx);
      this.addObstacle(s, gx - 3.6, 'pole', 0.35, 3.2);
      this.addObstacle(s, gx + 3.6, 'pole', 0.35, 3.2);
      // and a tree cluster blocking the far side
      const tx = -side * rng.range(0.3, 0.6) * (hw - 6);
      for (let k = 0; k < 3; k++) this.addObstacle(s + rng.range(-3, 3), tx + rng.range(-5, 5), 'tree', 0.9, 6);
      s += rng.range(30, 40);
      side = -side;
    }
    this._scatter(sec.s0 + 20, sec.s1 - 10, rng, 0.4);
  }

  _sec_kickers(sec, rng) {
    let s = sec.s0 + 45;
    while (s < sec.s1 - 35) {
      const hw = this._hwAt(s);
      // a kicker line: two or three jumps across the slope, pick your size
      const n = hw > 30 ? rng.int(2, 3) : 2;
      const lim = hw - 10;
      const sizes = ['small', 'medium', 'big'];
      for (let k = 0; k < n; k++) {
        const x = -lim + ((k + 0.5) / n) * 2 * lim + rng.range(-3, 3);
        const size = n === 2 ? sizes[k + rng.int(0, 1)] : sizes[k];
        this._kicker(s + rng.range(-6, 6), x, size, rng, size === 'big' ? 0.6 : 0.15);
      }
      s += rng.range(85, 115);
    }
    this._scatter(sec.s0 + 20, sec.s1 - 10, rng, 0.35, ['rock']);
  }

  _sec_drop(sec, rng) {
    let s = sec.s0 + 20;
    while (s < sec.s1 - 30) {
      const hw = this._hwAt(s);
      s = this._coinPattern(s, rng, hw) + rng.range(10, 20);
    }
    this._scatter(sec.s0 + 15, sec.s1 - 10, rng, 1.1, ['rock', 'rock', 'tree']);
  }

  _sec_canyon(sec, rng) {
    let s = sec.s0 + 20;
    while (s < sec.s1 - 30) {
      const hw = this._hwAt(s);
      const side = rng.sign();
      this.addCoinLine(s, 10, 5.5, (t) => side * (hw - 2) * (0.15 + 0.65 * Math.sin(t * Math.PI)));
      s += 75;
      if (rng.chance(0.6)) this.addObstacle(s - 15, rng.range(-0.4, 0.4) * hw, 'spire', 1.1, 7);
    }
  }

  // City sections get their dressing from the environment module; gameplay is cruise-like.
  _sec_city(sec, rng) {
    let s = sec.s0 + 20;
    while (s < sec.s1 - 40) {
      const hw = this._hwAt(s);
      s = this._coinPattern(s, rng, hw) + rng.range(20, 34);
    }
    const sm = sec.s0 + (sec.s1 - sec.s0) * 0.55;
    this._kicker(sm, this._lane(sm, rng, 10, 0.5), 'medium', rng, 0.5);
  }

  _sec_tunnel(sec) {
    this.addCoinLine(sec.s0 + 10, Math.floor((sec.s1 - sec.s0 - 20) / 7), 7, (t) => Math.sin(t * 9) * 3);
  }

  _sec_bigair(sec, rng) {
    const s = sec.s0 + (sec.s1 - sec.s0) * 0.45;
    this._kicker(s, 0, 'mega', rng, 1);
    // side hits for anyone who skips the big one
    const hw = this._hwAt(s);
    if (hw > 24) {
      this._kicker(s - 4, -(hw - 11), 'small', rng, 0);
      this._kicker(s - 4, hw - 11, 'small', rng, 0);
    }
  }

  _placeIce(rng) {
    for (const sec of this.sections) {
      const spec = SECTION_SPECS[sec.type];
      if (!spec?.ice) continue;
      for (let s = sec.s0 + 30; s < sec.s1 - 40; s += 100) {
        if (!rng.chance(spec.ice)) continue;
        const sc = s + rng.range(0, 50);
        const len = rng.range(22, 55);
        const hw = this._hwAt(sc);
        const w = Math.min(rng.range(3.5, 8), hw * 0.45);
        const x = this._lane(sc, rng, w + 2, 0.8);
        // keep ramps and their run-outs dry
        const blocked = this.ramps.some((r) => r.s > sc - len * 0.5 - 30 && r.s - r.len < sc + len * 0.5 + 25);
        if (blocked || sc + len * 0.5 > this.finishS - 30) continue;
        this.ice.push({ s: sc, x, len, w, seed: rng.int(0, 1e6) });
      }
    }
  }

  // ---------- scenery (non-colliding, off the line) ----------
  _occFree(s, x, r) {
    const k0 = Math.floor(s / 20);
    for (let k = k0 - 1; k <= k0 + 1; k++) {
      const b = this._occ.get(k);
      if (!b) continue;
      for (const q of b) {
        const ds = q.s - s;
        const dx = q.x - x;
        const rr = q.r + r;
        if (ds * ds + dx * dx < rr * rr) return false;
      }
    }
    return true;
  }
  _occAdd(s, x, r) {
    const k = Math.floor(s / 20);
    if (!this._occ.has(k)) this._occ.set(k, []);
    this._occ.get(k).push({ s, x, r });
  }

  // Place a prop at d metres past the channel edge on `side`. Returns false if it doesn't fit.
  _placeOut(kind, s, side, d, rot, scale = 1) {
    if (s < -60 || s > this.length + 80) return false;
    const sc = clamp(s, 0, this.length);
    const r = (FOOTPRINT[kind] ?? 2) * scale;
    if (d < r * 0.6 + 0.8 || d + r > this.outerLimit(sc, side) - 3) return false;
    const x = side * (this.sample(sc).hw + d);
    if (!this._occFree(s, x, r)) return false;
    this._occAdd(s, x, r);
    this.props.push({ kind, s, x, rot, scale });
    return true;
  }

  _placeScenery() {
    const def = this.def;
    const rng = makeRng(def.seed * 3 + 11);
    const dens = def.treeDensity ?? 1;
    const vehicles = def.vehicles ?? ['truck', 'snowcat'];
    this._occ = new Map();
    for (const o of this.obstacles) this._occAdd(o.s, o.x, o.r + 1);
    const pickW = (list) => {
      let tot = 0;
      for (const [, w] of list) tot += w;
      let r = rng.next() * tot;
      for (const [k, w] of list) if ((r -= w) <= 0) return k;
      return list[0][0];
    };
    const face = (side) => side * Math.PI * 0.5; // front toward the course

    // 1. spans crossing the course (light strings, neon arches, gondola lines)
    let lastSpan = -1e9;
    for (const sec of this.sections) {
      const bio = BIOMES[sec.biome] ?? BIOMES.forest;
      for (let s = sec.s0 + 20; s < sec.s1 - 20; s += 50) {
        if (s - lastSpan < 70 || s < 60 || s > this.finishS - 40) continue;
        const near = this.ramps.some((r) => s > r.s - r.len - 10 && s < r.s + 70);
        if (near || this.roofAt(s)) continue;
        for (const [kind, ch] of Object.entries(bio.spans)) {
          if (!rng.chance(ch * 0.5 * (def.spanScale ?? 1))) continue;
          const span = { kind, s };
          if (kind === 'lights') Object.assign(span, { h: rng.range(8.5, 11), sag: rng.range(1.6, 2.8), seed: rng.int(0, 999) });
          if (kind === 'gondola') Object.assign(span, { h: rng.range(19, 25), skew: rng.range(-0.25, 0.25), seed: rng.int(0, 999) });
          if (kind === 'arch') Object.assign(span, { h: rng.range(9, 11), seed: rng.int(0, 999) });
          this.spans.push(span);
          const hw = this._hwAt(s);
          for (const side of [-1, 1]) this._occAdd(s, side * (hw + 3), kind === 'gondola' ? 5 : 2.5);
          if (kind === 'gondola') for (const side of [-1, 1]) this._occAdd(s, side * (hw + 18), 5);
          lastSpan = s;
          break;
        }
      }
    }

    // 2. lived-in clusters (cabins + parked trucks, lodges, towers, bases...)
    for (const sec of this.sections) {
      const bio = BIOMES[sec.biome] ?? BIOMES.forest;
      if (!bio.clusters.length) continue;
      let s = sec.s0 + rng.range(8, bio.every[0] * 0.5);
      while (s < sec.s1 - 8) {
        const side = rng.sign();
        const tpl = CLUSTERS[rng.pick(bio.clusters)];
        const d0 = rng.range(6, 15);
        const sc = clamp(s, 0, this.length);
        if (this.sample(sc).wall < 0.3 && !this.roofAt(sc)) {
          for (const [k, ds, dd, rot] of tpl) {
            const kind = k === 'VEH' ? rng.pick(vehicles) : k;
            const r = rot === 'park' ? (rng.chance(0.5) ? 0 : Math.PI) + rng.range(-0.25, 0.25) : face(side) + rot + rng.range(-0.12, 0.12);
            this._placeOut(kind, s + ds, side, d0 + dd, r);
          }
        }
        s += rng.range(bio.every[0], bio.every[1]);
      }
      // edge dressing: lamp posts in pairs, signs now and then
      if (bio.edge.includes('lampPost')) {
        for (let s2 = sec.s0 + 12; s2 < sec.s1 - 5; s2 += 34) for (const side of [-1, 1]) this._placeOut('lampPost', s2, side, 2.2, side > 0 ? Math.PI : 0);
      }
      if (bio.edge.includes('sign')) {
        for (let s2 = sec.s0 + rng.range(20, 60); s2 < sec.s1 - 10; s2 += rng.range(90, 150)) {
          const side = rng.sign();
          this._placeOut('sign' + rng.int(0, 3), s2, side, rng.range(2.5, 5), Math.PI - side * 0.35);
        }
      }
    }

    // 3. natural fill: forest patches / cacti / crystals, thinning with distance
    for (let s = 2; s < this.length; s += 4) {
      const sc = clamp(s, 0, this.length);
      const bio = BIOMES[this.sectionAt(sc).biome] ?? BIOMES.forest;
      if (!bio.fill.length) continue;
      const f = this.sample(sc);
      for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          const d = 1.5 + Math.pow(rng.next(), 1.6) * 140;
          const patch = 0.5 + 0.5 * fbm2(s / 60, d / 40 + side * 5, def.seed + 33, 2);
          const p = 0.6 * dens * bio.density * smoothstep(0.25, 0.75, patch) * (1 - d / 170) * (1 - f.wall * 0.8);
          if (!rng.chance(p)) continue;
          const kind = pickW(bio.fill);
          this._placeOut(kind, s + rng.range(-2, 2), side, d, rng.range(0, 6.28), rng.range(0.8, 1.5));
        }
      }
    }

    // 4. sky: balloons, blimps, drones
    const sky = def.skyProps ?? {};
    for (const [kind, n] of Object.entries(sky)) {
      for (let i = 0; i < n; i++) {
        const s = ((i + rng.range(0.1, 0.9)) / n) * this.length;
        const side = rng.sign();
        const far = kind === 'blimp' ? rng.range(140, 260) : kind === 'drone' ? rng.range(8, 30) : rng.range(45, 190);
        const h = kind === 'blimp' ? rng.range(70, 110) : kind === 'drone' ? rng.range(9, 18) : rng.range(28, 80);
        this.sky.push({ kind, s, x: side * (this._hwAt(s) + far), h, phase: rng.range(0, 6.28), v: rng.int(0, 3) });
      }
    }
    this._occ = null;
  }

  _bucketize() {
    const nb = Math.ceil(this.length / BUCKET) + 1;
    const mk = () => Array.from({ length: nb }, () => []);
    const put = (b, item, a, z) => {
      for (let k = Math.max(0, Math.floor(a / BUCKET)); k <= Math.min(nb - 1, Math.floor(z / BUCKET)); k++) b[k].push(item);
    };
    this.rampBuckets = mk();
    for (const r of this.ramps) put(this.rampBuckets, r, r.s - r.len, r.s + r.back);
    this.obstacleBuckets = mk();
    for (const o of this.obstacles) put(this.obstacleBuckets, o, o.s - o.r - 1, o.s + o.r + 1);
    this.coinBuckets = mk();
    for (const c of this.coins) put(this.coinBuckets, c, c.s - 2, c.s + 2);
    this.ringBuckets = mk();
    for (const r of this.rings) put(this.ringBuckets, r, r.s - 3, r.s + 3);
    this.railBuckets = mk();
    for (const r of this.rails) put(this.railBuckets, r, r.s0, r.s1);
    this.iceBuckets = mk();
    for (const q of this.ice) put(this.iceBuckets, q, q.s - q.len * 0.5, q.s + q.len * 0.5);
    this.powerupBuckets = mk();
    for (const q of this.powerups) put(this.powerupBuckets, q, q.s - 2, q.s + 2);
    this.padBuckets = mk();
    for (const q of this.pads) put(this.padBuckets, q, q.s - q.len * 0.5, q.s + q.len * 0.5);
  }

  // Medal thresholds (seconds) derived from the nominal run.
  medalTimes() {
    const t = this.nominalTime;
    return { gold: t * 0.86, silver: t * 0.95, bronze: t * 1.08 };
  }
}
