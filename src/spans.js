// Structures that cross the course overhead (party-light strings, neon banner arches,
// gondola lines) and the start / finish gates. Static parts are baked in world space into
// the zone's prop batch; gondola cabins are animated by the world.
import { G, Kit } from './kit.js';
import { clamp, makeRng } from './util.js';

const PI = Math.PI;
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();

// Thin box from a to b (world space).
function beam(k, a, b, thick, color, glow = 0) {
  _dir.subVectors(b, a);
  const len = _dir.length();
  if (len < 1e-4) return;
  _q.setFromUnitVectors(UP, _dir.normalize());
  _m.compose(_s.addVectors(a, b).multiplyScalar(0.5), _q, new THREE.Vector3(thick, len, thick));
  k.add(G.box(1, 1, 1), color, { matrix: _m, glow });
}

// Matrix for a local-frame part placed at course coords, facing down the course.
function courseMatrix(course, s, x, y, rotY = 0, scale = 1) {
  const f = course.sample(s);
  course.worldAt(s, x, y, _a);
  _q.setFromAxisAngle(UP, -f.yaw + rotY);
  return _m.compose(_a, _q, typeof scale === 'number' ? _s.set(scale, scale, scale) : _s.set(...scale)).clone();
}

const BULB = ['#ff4d6d', '#ffcf3a', '#5cff9d', '#39c6ff', '#ff8a3d', '#d86bff'];

function lights(k, course, span, pal) {
  const s = span.s;
  const hw = course.sample(s).hw;
  const xe = hw + 2.5;
  const pole = new THREE.Color(pal.rock).lerp(new THREE.Color('#2a2f40'), 0.5);
  const tops = [];
  for (const side of [-1, 1]) {
    const x = side * xe;
    const gy = course.terrainHeightAt(s, x);
    k.add(G.cyl(0.14, 0.2, span.h, 6), pole, { matrix: courseMatrix(course, s, x, gy + span.h / 2) });
    k.add(G.sph(0.3, 6, 4), pole, { matrix: courseMatrix(course, s, x, gy + span.h) });
    tops.push(gy + span.h - 0.2);
  }
  const N = 26;
  let prev = null;
  const rng = makeRng(span.seed);
  const off = rng.int(0, 5);
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const x = -xe + 2 * xe * u;
    const y = tops[0] + (tops[1] - tops[0]) * u - span.sag * 4 * u * (1 - u);
    const p = course.worldAt(s, x, y, new THREE.Vector3());
    if (prev) beam(k, prev, p, 0.05, '#1c2030');
    prev = p;
  }
  const bulbs = Math.round((2 * xe) / 2.4);
  for (let i = 1; i < bulbs; i++) {
    const u = i / bulbs;
    const x = -xe + 2 * xe * u;
    const y = tops[0] + (tops[1] - tops[0]) * u - span.sag * 4 * u * (1 - u) - 0.35;
    k.add(G.ico(0.34, 0), BULB[(i + off) % BULB.length], { matrix: courseMatrix(course, s, x, y), glow: 1 });
  }
}

function arch(k, course, span, pal) {
  const s = span.s;
  const hw = course.sample(s).hw;
  const xe = hw + 2;
  const frame = new THREE.Color(pal.rock).lerp(new THREE.Color('#10131f'), 0.6);
  const tops = [];
  for (const side of [-1, 1]) {
    const x = side * xe;
    const gy = course.terrainHeightAt(s, x);
    k.add(G.box(1.4, span.h + 2, 1.4), frame, { matrix: courseMatrix(course, s, x, gy + span.h / 2 - 1) });
    k.add(G.box(0.18, span.h, 0.18), side > 0 ? pal.accent : pal.accent2, { matrix: courseMatrix(course, s, x - side * 0.72, gy + span.h / 2 - 0.5), glow: 1 });
    tops.push(gy + span.h);
  }
  const ty = Math.max(tops[0], tops[1]);
  const W = 2 * xe + 1.4;
  k.add(G.box(W, 1.2, 1.0), frame, { matrix: courseMatrix(course, s, 0, ty) });
  k.add(G.box(W, 0.16, 0.16), pal.accent, { matrix: courseMatrix(course, s, 0, ty - 0.66, 0, 1).multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.52)), glow: 1 });
  k.add(G.box(W, 0.16, 0.16), pal.accent2, { matrix: courseMatrix(course, s, 0, ty + 0.66, 0, 1).multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.52)), glow: 1 });
  // banner: invented glyph panel (ring + chevrons), lit
  const bw = Math.min(16, W * 0.45);
  k.add(G.box(bw, 3.2, 0.3), frame, { matrix: courseMatrix(course, s, 0, ty - 2.2) });
  const z = 0.2;
  const P = (x, y, rot = 0) => courseMatrix(course, s, x, ty - 2.2 + y, 0).multiply(new THREE.Matrix4().makeTranslation(0, 0, z)).multiply(new THREE.Matrix4().makeRotationZ(rot));
  k.add(G.torus(0.9, 0.16, 4, 16), pal.accent2, { matrix: P(-bw * 0.3, 0), glow: 1 });
  for (let i = 0; i < 3; i++) {
    k.add(G.box(1.1, 0.22, 0.1), pal.accent, { matrix: P(-bw * 0.05 + i * 1.5, 0.35, -0.6), glow: 1 });
    k.add(G.box(1.1, 0.22, 0.1), pal.accent, { matrix: P(-bw * 0.05 + i * 1.5, -0.35, 0.6), glow: 1 });
  }
  k.add(G.box(bw * 0.18, 0.22, 0.1), '#ffffff', { matrix: P(bw * 0.33, 0.6), glow: 1 });
  k.add(G.box(bw * 0.12, 0.22, 0.1), '#ffffff', { matrix: P(bw * 0.3, 0), glow: 0.8 });
  k.add(G.box(bw * 0.18, 0.22, 0.1), '#ffffff', { matrix: P(bw * 0.33, -0.6), glow: 1 });
}

// Gondola line crossing the course: 4 towers, two cables. Returns the cable polylines (world
// points) so the world can move cabins along them.
function gondola(k, course, span, pal) {
  const s = span.s;
  const hw = course.sample(s).hw;
  const steel = new THREE.Color(pal.rock).lerp(new THREE.Color('#c0c8d0'), 0.45);
  const along = Math.sin(span.skew);
  const across = Math.cos(span.skew);
  const pt = (u, y, out = new THREE.Vector3()) => course.worldAt(clamp(s + u * along, 0, course.length), u * across, y, out);
  const ground = (u) => course.terrainHeightAt(clamp(s + u * along, 0, course.length), u * across);
  const towerU = [-(hw + 95), -(hw + 18), hw + 18, hw + 95];
  const cableY = (u) => {
    // tower tops at least span.h above the channel, following the hills outside
    const g = Math.max(ground(u), course.sample(s).py);
    return g + span.h;
  };
  const tops = towerU.map((u) => cableY(u));
  for (let i = 0; i < 4; i++) {
    const u = towerU[i];
    const gy = ground(u);
    const top = tops[i];
    const base = pt(u, gy - 1);
    const head = pt(u, top + 1.2);
    beam(k, base, head, 0.9, steel);
    beam(k, pt(u - 0.9, gy - 1), pt(u, top - 4), 0.35, steel);
    beam(k, pt(u + 0.9, gy - 1), pt(u, top - 4), 0.35, steel);
    const f = course.sample(clamp(s + u * along, 0, course.length));
    const cm = new THREE.Matrix4().compose(head, _q.setFromAxisAngle(UP, -f.yaw - span.skew), _s.set(1, 1, 1));
    k.add(G.box(1.0, 0.5, 5.2), steel, { matrix: cm });
    k.add(G.sph(0.25, 6, 4), '#ff3344', { matrix: cm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.5, 0)), glow: 1 });
  }
  const lines = [];
  for (const off of [-2.3, 2.3]) {
    const pts = [];
    for (let i = 0; i < 3; i++) {
      const u0 = towerU[i];
      const u1 = towerU[i + 1];
      const y0 = tops[i] + 1.2;
      const y1 = tops[i + 1] + 1.2;
      const n = 10;
      for (let j = i === 0 ? 0 : 1; j <= n; j++) {
        const t = j / n;
        const u = u0 + (u1 - u0) * t;
        const sag = (u1 - u0) * 0.035 * 4 * t * (1 - t);
        const p = pt(u, y0 + (y1 - y0) * t - sag);
        // cable offset along the course (the two directions)
        const f = course.sample(clamp(s + u * along, 0, course.length));
        p.x += Math.sin(f.yaw + span.skew) * off;
        p.z -= Math.cos(f.yaw + span.skew) * off;
        pts.push(p);
      }
    }
    for (let i = 1; i < pts.length; i++) beam(k, pts[i - 1], pts[i], 0.07, '#1c2030');
    lines.push(pts);
  }
  return lines;
}

function gate(k, course, g, pal) {
  const s = g.s;
  const f = course.sample(s);
  const xe = f.hw * 0.8;
  const post = new THREE.Color('#20263a');
  const glow = g.kind === 'finishGate' ? pal.accent : pal.accent2;
  const tops = [];
  for (const side of [-1, 1]) {
    const x = side * xe;
    const gy = course.terrainHeightAt(s, x);
    k.add(G.box(0.9, 10, 0.9), post, { matrix: courseMatrix(course, s, x, gy + 4.5) });
    k.add(G.box(0.2, 8.5, 0.2), glow, { matrix: courseMatrix(course, s, x - side * 0.5, gy + 4.5), glow: 1 });
    tops.push(gy + 9.5);
  }
  const ty = Math.max(...tops);
  k.add(G.box(xe * 2 + 0.9, 1.6, 0.7), post, { matrix: courseMatrix(course, s, 0, ty) });
  k.add(G.box(xe * 2 + 0.9, 0.3, 0.75), glow, { matrix: courseMatrix(course, s, 0, ty - 0.55), glow: 1 });
  // checker band on the top bar + checker line on the snow
  const n = Math.round(xe * 1.6);
  for (let i = 0; i < n; i++) {
    const x = -xe + ((i + 0.5) / n) * 2 * xe;
    k.add(G.box((2 * xe) / n, 0.5, 0.05), i % 2 ? '#ffffff' : '#11131c', { matrix: courseMatrix(course, s, x, ty + 0.3).multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.38)), glow: 0.3 });
  }
  if (g.kind === 'finishGate') {
    const m = Math.round(xe * 1.2);
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < m; i++) {
        const x = -xe + ((i + 0.5) / m) * 2 * xe;
        const ss = s + (row - 0.5) * ((2 * xe) / m);
        k.add(G.box((2 * xe) / m, 0.04, (2 * xe) / m), (i + row) % 2 ? '#ffffff' : '#11131c', { matrix: courseMatrix(course, ss, x, course.terrainHeightAt(ss, x) + 0.03), glow: 0.2 });
      }
    }
  }
}

// Bake one span or gate into kit `k`. Returns extra data for animated parts.
export function bakeSpan(k, course, span, pal) {
  if (span.kind === 'lights') return lights(k, course, span, pal);
  if (span.kind === 'arch') return arch(k, course, span, pal);
  if (span.kind === 'gondola') return gondola(k, course, span, pal);
  if (span.kind === 'startGate' || span.kind === 'finishGate') return gate(k, course, span, pal);
  return null;
}

// ---------- animated sky + gondola cabin geometry ----------
export function cabinGeo(pal) {
  const k = new Kit();
  const c = new THREE.Color(pal.accent);
  k.add(G.cyl(0.05, 0.05, 2.2, 4), '#1c2030', { at: [0, -1.1, 0] });
  k.add(G.box(0.6, 0.25, 0.6), '#1c2030', { at: [0, -0.05, 0] });
  k.add(G.box(2.0, 1.9, 2.2), c, { at: [0, -3.2, 0] });
  k.add(G.box(2.06, 0.8, 1.8), '#bfe6ff', { at: [0, -2.9, 0], glow: 0.35 });
  k.add(G.box(1.7, 0.8, 2.26), '#bfe6ff', { at: [0, -2.9, 0], glow: 0.35 });
  k.add(G.box(2.1, 0.2, 2.3), '#ffffff', { at: [0, -2.2, 0] });
  return k.geometry();
}

export function balloonGeo(pal, variant) {
  const sets = [
    ['#ff5a4f', '#ffd23f'],
    ['#2fb3ff', '#ffffff'],
    ['#7d5cff', '#5cffb0'],
    ['#ff8a3d', '#2f6fd0'],
  ];
  const [a, b] = sets[variant % sets.length];
  const k = new Kit();
  const env = new THREE.SphereGeometry(4, 12, 10);
  // stripes by longitude, narrower toward the bottom
  const ca = new THREE.Color(a);
  const cb = new THREE.Color(b);
  k.add(env, a, {
    scale: [1, 1.15, 1],
    at: [0, 9, 0],
    vcol: (x, y, z, c) => {
      const ang = Math.atan2(z, x);
      return Math.floor(((ang + PI) / (2 * PI)) * 12) % 2 ? c.copy(ca) : c.copy(cb);
    },
  });
  k.add(G.cone(2.2, 3.2, 12), a, { at: [0, 4.4, 0], rot: [PI, 0, 0] });
  k.add(G.box(1.3, 1.0, 1.3), '#7a4e33', { at: [0, 2.2, 0] });
  k.add(G.sph(0.4, 6, 4), '#ffb030', { at: [0, 3.2, 0], glow: 0.8 });
  for (const [x, z] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) k.add(G.cyl(0.03, 0.03, 1.6, 3), '#3a2a20', { at: [x, 3.3, z] });
  return k.geometry();
}

export function blimpGeo(pal) {
  const k = new Kit();
  k.add(G.sph(1, 16, 10), '#e8edf5', { scale: [5, 5, 16] });
  k.add(G.cyl(5.06, 5.06, 3.2, 16), pal.accent, { rot: [PI / 2, 0, 0], at: [0, 0, -2], glow: 0.7 });
  k.add(G.box(2.4, 1.6, 5), '#2a3040', { at: [0, -5.2, -1] });
  k.add(G.box(2.45, 0.5, 4.6), '#ffe2a8', { at: [0, -5.0, -1], glow: 0.7 });
  for (const [r, sx, sy] of [[0, 0, 1], [PI / 2, 1, 0], [PI, 0, -1], [-PI / 2, -1, 0]]) k.add(G.box(0.3, 4, 4), pal.accent2, { at: [sx * 3.5, sy * 3.5, 13], rot: [0, 0, r] });
  return k.geometry();
}

export function droneGeo(pal) {
  const k = new Kit();
  k.add(G.box(1.0, 0.35, 1.0), '#2a3040', {});
  k.add(G.sph(0.32, 8, 6), pal.accent2, { at: [0, -0.22, 0], glow: 1 });
  for (const [x, z] of [[-0.8, -0.8], [0.8, -0.8], [-0.8, 0.8], [0.8, 0.8]]) {
    k.add(G.box(0.9, 0.08, 0.12), '#2a3040', { at: [x * 0.55, 0.05, z * 0.55], rot: [0, Math.atan2(z, x), 0] });
    k.add(G.cyl(0.42, 0.42, 0.04, 10), pal.accent, { at: [x, 0.2, z], glow: 0.5 });
  }
  return k.geometry();
}
