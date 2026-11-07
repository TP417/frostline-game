// Scenery prop library. Every builder returns a Kit-baked geometry in a local frame: y up,
// origin on the ground at the footprint centre, front facing -Z (the course direction when
// rot = 0). Colours come from the mountain palette so each mountain keeps its look.
// Glow parts (windows, neon, bulbs) use the `glow` attribute of the shared prop material.
import { G, Kit, jitter } from './kit.js';
import { makeRng } from './util.js';

const col = (c) => (c instanceof THREE.Color ? c : new THREE.Color(c));
const mix = (a, b, t) => col(a).clone().lerp(col(b), t);
const PI = Math.PI;

// Props drawn as InstancedMesh per zone (numerous); everything else is merged per zone.
export const INSTANCED = new Set(['pine', 'pineTall', 'roundTree', 'cactus', 'boulder', 'crystal', 'deadTree', 'shrub', 'tree']);

// ---------- nature ----------
function pine(p, tall) {
  const k = new Kit();
  k.add(G.cyl(0.16, 0.24, 1.3, 5), p.wood ?? '#4a3528', { at: [0, 0.65, 0] });
  const tiers = tall
    ? [[1.35, 2.2, 1.7], [1.05, 1.9, 2.9], [0.75, 1.6, 4.0], [0.45, 1.3, 5.0]]
    : [[1.8, 2.3, 1.6], [1.38, 2.0, 2.75], [0.95, 1.7, 3.8]];
  tiers.forEach(([r, h, y], i) => {
    k.add(G.cone(r, h, 6), i % 2 ? p.tree : p.treeDark, { at: [0, y, 0], rot: [0, i * 0.5, 0] });
    k.add(G.cone(r * 0.6, h * 0.36, 6), p.snow, { at: [0, y + h * 0.33, 0], rot: [0, i * 0.5, 0] });
  });
  return k.geometry();
}

function roundTree(p, rng) {
  // broad flat-topped tree (savanna-ish), snow on top
  const k = new Kit();
  const trunk = p.wood ?? '#5a4030';
  k.add(G.cyl(0.18, 0.3, 2.6, 5), trunk, { at: [0, 1.3, 0] });
  k.add(G.cyl(0.08, 0.12, 1.6, 4), trunk, { at: [0.55, 2.6, 0], rot: [0, 0, -0.7] });
  k.add(G.cyl(0.08, 0.12, 1.5, 4), trunk, { at: [-0.5, 2.5, 0.1], rot: [0, 0, 0.75] });
  const canopy = jitter(G.ico(1, 1), rng, 0.12);
  k.add(canopy, p.tree, { at: [0, 3.35, 0], scale: [2.3, 0.75, 2.0] });
  k.add(jitter(G.ico(1, 0), rng, 0.08), p.snow, { at: [0, 3.75, 0], scale: [1.7, 0.32, 1.5] });
  return k.geometry();
}

function deadTree(p) {
  const k = new Kit();
  const w = mix(p.rock, '#000', 0.2);
  k.add(G.cyl(0.12, 0.26, 3.4, 5), w, { at: [0, 1.7, 0] });
  k.add(G.cyl(0.05, 0.1, 1.5, 4), w, { at: [0.45, 2.8, 0], rot: [0, 0, -0.8] });
  k.add(G.cyl(0.05, 0.1, 1.2, 4), w, { at: [-0.35, 2.3, 0.1], rot: [0.2, 0, 0.9] });
  return k.geometry();
}

function cactus(p) {
  const k = new Kit();
  const g = p.cactus ?? '#3f8a5a';
  k.add(G.caps(0.36, 2.6, 3, 7), g, { at: [0, 1.65, 0] });
  k.add(G.caps(0.22, 0.9, 3, 6), g, { at: [0.62, 1.7, 0], rot: [0, 0, 0] });
  k.add(G.cyl(0.2, 0.2, 0.5, 6), g, { at: [0.4, 1.3, 0], rot: [0, 0, PI / 2] });
  k.add(G.caps(0.2, 0.7, 3, 6), g, { at: [-0.58, 2.2, 0] });
  k.add(G.cyl(0.18, 0.18, 0.45, 6), g, { at: [-0.38, 1.9, 0], rot: [0, 0, PI / 2] });
  k.add(G.sph(0.37, 7, 4), p.snow, { at: [0, 3.05, 0], scale: [1, 0.45, 1] });
  return k.geometry();
}

function shrub(p, rng) {
  const k = new Kit();
  k.add(jitter(G.ico(0.8, 0), rng, 0.1), p.treeDark, { at: [0, 0.45, 0], scale: [1, 0.7, 1] });
  k.add(jitter(G.ico(0.55, 0), rng, 0.08), p.snow, { at: [0, 0.82, 0], scale: [1, 0.4, 1] });
  return k.geometry();
}

function boulder(p, rng) {
  const k = new Kit();
  k.add(jitter(G.dodec(1), rng, 0.18), p.rock, { at: [0, 0.2, 0], scale: [1, 0.72, 1] });
  k.add(jitter(G.ico(0.8, 0), rng, 0.1), p.snow, { at: [0.05, 0.78, 0], scale: [0.9, 0.28, 0.85] });
  return k.geometry();
}

function rockStack(p, rng) {
  // hoodoo: three wobbly drums, banded sandstone/rock, snow cap
  const k = new Kit();
  const a = col(p.mesa ?? p.rock);
  const b = col(p.mesa2 ?? p.rock);
  let y = 0;
  for (let i = 0; i < 3; i++) {
    const h = 2.8 - i * 0.5;
    const r = 1.7 - i * 0.35;
    k.add(jitter(G.cyl(r * 0.78, r, h, 7), rng, 0.12, true), i % 2 ? a : b, { at: [rng.range(-0.15, 0.15), y + h / 2, 0] });
    y += h;
  }
  k.add(jitter(G.cyl(1.05, 0.9, 0.5, 7), rng, 0.1, true), p.snow, { at: [0, y + 0.1, 0] });
  return k.geometry();
}

function crystal(p, rng) {
  const k = new Kit();
  const n = 4;
  for (let i = 0; i < n; i++) {
    const h = rng.range(1.6, 3.6) * (i === 0 ? 1.4 : 1);
    const a = (i / n) * PI * 2;
    const r = i === 0 ? 0 : 0.7;
    k.add(G.oct(0.5), i % 2 ? p.accent : p.accent2, {
      at: [Math.cos(a) * r, h * 0.45, Math.sin(a) * r],
      rot: [Math.sin(a) * 0.35 * (i ? 1 : 0), a, Math.cos(a) * 0.35 * (i ? 1 : 0)],
      scale: [0.75, h, 0.75],
      glow: 0.55,
    });
  }
  k.add(jitter(G.dodec(1), rng, 0.15), p.rock, { at: [0, 0, 0], scale: [1.3, 0.45, 1.3] });
  return k.geometry();
}

function vent(p, rng) {
  // volcanic vent: black rock cone with a glowing throat
  const k = new Kit();
  k.add(jitter(G.cyl(0.9, 2.6, 2.2, 8, 2), rng, 0.15, true), p.rock, { at: [0, 1.1, 0] });
  k.add(G.cyl(0.85, 0.6, 0.3, 8), p.accent, { at: [0, 2.12, 0], glow: 1 });
  k.add(G.torus(0.95, 0.12, 4, 10), p.accent2, { at: [0, 2.2, 0], rot: [PI / 2, 0, 0], glow: 0.8 });
  return k.geometry();
}

// ---------- structures ----------
// Triangular gable wall: base centre at `at`, apex up. alongX = wall lies in the YZ plane.
function gable(k, color, at, width, height, thick, alongX, glow = 0) {
  const tri = new THREE.CylinderGeometry(1, 1, 1, 3, 1);
  k.add(tri, color, {
    at: [at[0], at[1] + height / 3, at[2]],
    rot: [-PI / 2, alongX ? PI / 2 : 0, 0],
    order: 'YXZ',
    scale: [width / 1.732, thick, height / 1.5],
    glow,
  });
}
function windowRow(k, color, n, w, y, z, h = 0.9, glow = 0.9, xOff = 0) {
  for (let i = 0; i < n; i++) {
    const x = xOff - w / 2 + ((i + 0.5) / n) * w;
    k.add(G.box(0.8, h, 0.08), color, { at: [x, y, z], glow });
  }
}

function cabin(p) {
  const k = new Kit();
  const wood = col(p.wood ?? '#7a4e33');
  const dark = mix(wood, '#000', 0.35);
  const W = 5.5;
  const D = 4.5;
  k.add(G.box(W + 0.6, 1.2, D + 0.6), mix(p.rock, p.snow, 0.3), { at: [0, -0.3, 0] });
  // log walls: alternating stripes
  for (let i = 0; i < 6; i++) k.add(G.box(W, 0.45, D), i % 2 ? wood : dark, { at: [0, 0.22 + i * 0.45, 0] });
  // gable roof with snow
  const roofY = 2.85;
  for (const s of [-1, 1]) {
    k.add(G.box(W + 0.9, 0.22, 3.0), p.roof ?? '#a8432f', { at: [0, roofY + 0.85, s * 1.15], rot: [s * 0.62, 0, 0] });
    k.add(G.box(W + 1.0, 0.22, 2.9), p.snow, { at: [0, roofY + 1.0, s * 1.22], rot: [s * 0.62, 0, 0] });
  }
  for (const s of [-1, 1]) gable(k, wood, [s * (W / 2 - 0.05), 2.7, 0], 4.5, 1.8, 0.14, true);
  k.add(G.box(0.7, 2.2, 0.7), mix(p.rock, '#000', 0.1), { at: [1.4, roofY + 1.6, 0.6] });
  k.add(G.box(0.85, 0.2, 0.85), p.snow, { at: [1.4, roofY + 2.75, 0.6] });
  // door + warm windows on the front (-Z)
  k.add(G.box(1.0, 1.9, 0.1), dark, { at: [-1.2, 0.95, -D / 2 - 0.03] });
  windowRow(k, '#ffcf7a', 2, 2.6, 1.55, -D / 2 - 0.04, 0.9, 0.95, 1.1);
  windowRow(k, '#ffcf7a', 2, 2.4, 1.55, D / 2 + 0.04, 0.9, 0.95);
  return k.geometry();
}

function lodge(p) {
  // big A-frame lodge with a glass front and a deck
  const k = new Kit();
  const wood = col(p.wood ?? '#7a4e33');
  const W = 11;
  const D = 9;
  k.add(G.box(W + 3, 1.6, D + 4), mix(p.rock, p.snow, 0.25), { at: [0, -0.5, 0.5] });
  k.add(G.box(W, 2.6, D), mix(wood, '#000', 0.15), { at: [0, 1.3, 0] });
  for (const s of [-1, 1]) {
    k.add(G.box(0.4, 9.2, D + 1), p.roof ?? '#a8432f', { at: [s * 2.95, 5.4, 0], rot: [0, 0, s * 0.62] });
    k.add(G.box(0.3, 9.4, D + 1.2), p.snow, { at: [s * 3.15, 5.55, 0], rot: [0, 0, s * 0.62] });
  }
  // glass gable (front)
  gable(k, '#ffd58a', [0, 2.6, -D / 2 + 0.3], 9.8, 6.4, 0.15, false, 0.85);
  gable(k, wood, [0, 2.6, D / 2 - 0.3], 9.8, 6.4, 0.15, false);
  for (let i = 0; i < 3; i++) k.add(G.box(0.18, 6.2 - i * 1.6, 0.1), wood, { at: [-2.4 + i * 2.4, 2.6 + (6.2 - i * 1.6) / 2 - (i === 1 ? 0 : 1.0), -D / 2 + 0.18] });
  windowRow(k, '#ffd58a', 4, 8, 1.4, -D / 2 - 0.05, 1.3, 0.9);
  // deck + rails
  k.add(G.box(W + 2, 0.25, 2.6), wood, { at: [0, 0.2, -D / 2 - 1.3] });
  k.add(G.box(W + 2, 0.12, 0.12), wood, { at: [0, 1.15, -D / 2 - 2.55] });
  for (let i = 0; i < 7; i++) k.add(G.box(0.12, 1.0, 0.12), wood, { at: [-W / 2 - 1 + (i / 6) * (W + 2), 0.7, -D / 2 - 2.55] });
  // sign board with our own icon (snowflake-ish star)
  k.add(G.box(4.2, 1.0, 0.2), p.accent, { at: [0, 3.2, -D / 2 - 0.3], glow: 0.35 });
  for (let i = 0; i < 3; i++) k.add(G.box(0.7, 0.1, 0.05), '#ffffff', { at: [0, 3.2, -D / 2 - 0.42], rot: [0, 0, (i * PI) / 3], glow: 0.6 });
  return k.geometry();
}

function waterTower(p) {
  const k = new Kit();
  const leg = mix(p.rock, '#6a5040', 0.4);
  for (const [x, z] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) {
    k.add(G.box(0.3, 7.5, 0.3), leg, { at: [x * 0.85, 3.75, z * 0.85], rot: [z * 0.04, 0, -x * 0.04] });
  }
  k.add(G.box(3.4, 0.2, 0.2), leg, { at: [0, 3.2, -1.36] });
  k.add(G.box(3.4, 0.2, 0.2), leg, { at: [0, 3.2, 1.36] });
  k.add(G.box(0.2, 0.2, 3.4), leg, { at: [-1.36, 3.2, 0] });
  k.add(G.box(0.2, 0.2, 3.4), leg, { at: [1.36, 3.2, 0] });
  k.add(G.cyl(2.3, 2.3, 3.4, 12), p.tank ?? '#c9d3dd', { at: [0, 9.2, 0] });
  k.add(G.cyl(2.35, 2.35, 0.35, 12), p.accent, { at: [0, 9.6, 0] });
  k.add(G.cone(2.6, 1.5, 12), p.snow, { at: [0, 11.65, 0] });
  k.add(G.box(0.2, 3.4, 0.2), leg, { at: [2.2, 5.8, 0] });
  return k.geometry();
}

function mast(p) {
  // lattice antenna mast with a blinking-red tip (the tip glows)
  const k = new Kit();
  const steel = mix(p.rock, '#c0c8d0', 0.55);
  const H = 22;
  const segs = 6;
  for (let i = 0; i < segs; i++) {
    const y0 = (i / segs) * H;
    const h = H / segs;
    const w = 1.6 - (i / segs) * 1.1;
    for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) k.add(G.box(0.12, h, 0.12), steel, { at: [x * w * 0.5, y0 + h / 2, z * w * 0.5] });
    k.add(G.box(w * 1.3, 0.1, 0.1), steel, { at: [0, y0 + h / 2, -w / 2], rot: [0, 0, 0.7] });
    k.add(G.box(0.1, 0.1, w * 1.3), steel, { at: [w / 2, y0 + h / 2, 0], rot: [0.7, 0, 0] });
  }
  k.add(G.cyl(0.05, 0.05, 4, 4), steel, { at: [0, H + 2, 0] });
  k.add(G.sph(0.32, 6, 4), '#ff3344', { at: [0, H + 4.1, 0], glow: 1 });
  k.add(G.sph(0.26, 6, 4), '#ff3344', { at: [0, H * 0.55, 0.5], glow: 1 });
  k.add(G.box(1.2, 1.6, 0.25), mix(steel, '#fff', 0.3), { at: [0.6, H * 0.75, 0] });
  return k.geometry();
}

function lampPost(p) {
  const k = new Kit();
  const steel = mix(p.rock, '#20263a', 0.4);
  k.add(G.cyl(0.08, 0.12, 5.2, 5), steel, { at: [0, 2.6, 0] });
  k.add(G.box(1.2, 0.12, 0.12), steel, { at: [0.5, 5.15, 0] });
  k.add(G.box(0.55, 0.22, 0.4), p.lamp ?? '#fff1c4', { at: [1.0, 5.0, 0], glow: 1 });
  return k.geometry();
}

function sign(p, rng, icon = 0) {
  // roadside sign: post + rounded panel + simple invented icon
  const k = new Kit();
  const post = mix(p.rock, '#2a2f40', 0.5);
  k.add(G.box(0.18, 2.6, 0.18), post, { at: [-0.9, 1.3, 0] });
  k.add(G.box(0.18, 2.6, 0.18), post, { at: [0.9, 1.3, 0] });
  const panel = icon % 2 ? p.accent : p.accent2;
  k.add(G.box(2.6, 1.6, 0.14), panel, { at: [0, 2.7, 0], glow: 0.25 });
  k.add(G.box(2.75, 1.75, 0.08), '#ffffff', { at: [0, 2.7, 0.06] });
  const ic = '#ffffff';
  const z = -0.09;
  if (icon === 0) {
    // arrow
    k.add(G.box(1.1, 0.24, 0.04), ic, { at: [-0.15, 2.7, z], glow: 0.6 });
    k.add(new THREE.CylinderGeometry(0, 0.42, 0.5, 3), ic, { at: [0.6, 2.7, z], rot: [0, 0, -PI / 2], scale: [1, 1, 0.1], glow: 0.6 });
  } else if (icon === 1) {
    // coin
    k.add(G.cyl(0.5, 0.5, 0.05, 12), '#ffcf3a', { at: [0, 2.7, z], rot: [PI / 2, 0, 0], glow: 0.6 });
    k.add(G.box(0.12, 0.5, 0.04), '#c47a00', { at: [0, 2.7, z - 0.03] });
  } else if (icon === 2) {
    // snowflake star
    for (let i = 0; i < 3; i++) k.add(G.box(1.0, 0.13, 0.04), ic, { at: [0, 2.7, z], rot: [0, 0, (i * PI) / 3], glow: 0.6 });
  } else {
    // mountain glyph
    k.add(new THREE.CylinderGeometry(0, 0.7, 0.9, 3), ic, { at: [-0.2, 2.6, z], scale: [1, 1, 0.08], glow: 0.6 });
    k.add(new THREE.CylinderGeometry(0, 0.5, 0.65, 3), ic, { at: [0.45, 2.48, z], scale: [1, 1, 0.08], glow: 0.6 });
  }
  return k.geometry();
}

function wheel(k, x, y, z, r = 0.45, w = 0.32) {
  k.add(G.cyl(r, r, w, 10), '#1c1f28', { at: [x, y, z], rot: [0, 0, PI / 2] });
  k.add(G.cyl(r * 0.5, r * 0.5, w + 0.02, 8), '#9aa3b2', { at: [x, y, z], rot: [0, 0, PI / 2] });
}

function truck(p, rng) {
  // pickup truck, nose facing -Z
  const k = new Kit();
  const paint = col(rng.pick(p.vehicles ?? ['#d8452f', '#2f6fd0', '#f2b134', '#3b9c6a']));
  k.add(G.box(2.0, 0.75, 5.0), paint, { at: [0, 0.85, 0] });
  k.add(G.box(1.9, 0.8, 2.0), paint, { at: [0, 1.6, -0.3] });
  k.add(G.box(1.8, 0.5, 1.9), '#2a3448', { at: [0, 1.7, -0.3], scale: [1.02, 1, 1.02] });
  k.add(G.box(1.95, 0.12, 2.05), p.snow, { at: [0, 2.06, -0.3] });
  k.add(G.box(2.0, 0.5, 0.12), paint, { at: [0, 1.4, 2.45] });
  k.add(G.box(1.75, 0.3, 1.9), p.snow, { at: [0, 1.32, 1.4] });
  for (const x of [-0.75, 0.75]) k.add(G.box(0.4, 0.22, 0.08), '#fff4d0', { at: [x, 1.0, -2.53], glow: 1 });
  for (const x of [-0.8, 0.8]) k.add(G.box(0.3, 0.2, 0.08), '#ff2a2a', { at: [x, 1.0, 2.53], glow: 0.8 });
  for (const z of [-1.6, 1.6]) for (const x of [-1.0, 1.0]) wheel(k, x, 0.45, z);
  return k.geometry();
}

function snowcat(p) {
  const k = new Kit();
  const paint = col(p.snowcat ?? '#e4572e');
  k.add(G.box(2.6, 1.0, 5.2), paint, { at: [0, 1.25, 0] });
  k.add(G.box(2.3, 1.3, 2.0), paint, { at: [0, 2.35, -0.6] });
  k.add(G.box(2.2, 0.8, 1.9), '#2a3448', { at: [0, 2.45, -0.6], scale: [1.07, 1, 1.07] });
  k.add(G.box(1.6, 0.2, 0.3), '#ffb020', { at: [0, 3.1, -0.6], glow: 1 });
  for (const x of [-1.45, 1.45]) {
    k.add(G.box(0.8, 0.95, 5.6), '#262a33', { at: [x, 0.5, 0] });
    k.add(G.box(0.82, 0.12, 5.62), '#4a505e', { at: [x, 0.98, 0] });
  }
  k.add(G.box(3.8, 1.1, 0.25), mix(paint, '#fff', 0.15), { at: [0, 0.7, -3.25], rot: [0.35, 0, 0] });
  k.add(G.box(2.4, 0.4, 1.3), '#5a6070', { at: [0, 0.45, 3.2] });
  for (const x of [-0.8, 0.8]) k.add(G.box(0.35, 0.25, 0.08), '#fff4d0', { at: [x, 1.55, -2.65], glow: 1 });
  return k.geometry();
}

function hoverTruck(p) {
  // sci-fi hauler: floats ~1 m up on glowing pads
  const k = new Kit();
  const paint = col(p.hover ?? '#d8e0f0');
  k.add(G.box(2.4, 1.2, 6.2), paint, { at: [0, 1.9, 0.2] });
  k.add(G.box(2.2, 1.0, 2.0), mix(paint, '#000', 0.15), { at: [0, 2.8, -2.0], rot: [-0.25, 0, 0] });
  k.add(G.box(2.1, 0.55, 1.6), '#1a2133', { at: [0, 2.95, -2.15], rot: [-0.25, 0, 0], scale: [1.06, 1, 1] });
  k.add(G.box(2.45, 0.18, 6.3), p.accent2, { at: [0, 1.32, 0.2], glow: 1 });
  for (const z of [-2.0, 2.2]) for (const x of [-0.9, 0.9]) {
    k.add(G.cyl(0.55, 0.7, 0.3, 10), '#3a4054', { at: [x, 1.1, z] });
    k.add(G.cyl(0.5, 0.5, 0.05, 10), p.accent2, { at: [x, 0.93, z], glow: 1 });
  }
  k.add(G.box(0.5, 0.7, 0.1), p.accent, { at: [1.05, 2.0, 2.4], rot: [0, PI / 2, 0], glow: 0.9 });
  k.add(G.box(2.0, 0.15, 0.1), '#fff4d0', { at: [0, 2.2, -3.0], glow: 1 });
  return k.geometry();
}

function dome(p) {
  const k = new Kit();
  k.add(new THREE.SphereGeometry(5, 14, 6, 0, PI * 2, 0, PI / 2), mix(p.snow, p.shade, 0.15), { at: [0, -0.2, 0] });
  k.add(G.torus(5.02, 0.18, 4, 24), p.accent, { at: [0, 0.6, 0], rot: [PI / 2, 0, 0], glow: 1 });
  k.add(G.torus(3.6, 0.12, 4, 20), p.accent2, { at: [0, 3.4, 0], rot: [PI / 2, 0, 0], glow: 0.8 });
  k.add(G.box(1.8, 2.4, 2.4), mix(p.snow, p.shade, 0.3), { at: [0, 1.0, -4.6] });
  k.add(G.box(1.2, 1.8, 0.1), p.accent2, { at: [0, 1.0, -5.82], glow: 0.9 });
  for (let i = 0; i < 5; i++) {
    const a = 0.6 + i * 0.5;
    k.add(G.box(0.9, 0.5, 0.1), '#ffe2a8', { at: [Math.cos(a) * 4.3, 2.2, -Math.sin(a) * 4.3], rot: [0, a - PI / 2, 0], glow: 0.9 });
  }
  return k.geometry();
}

function dish(p) {
  const k = new Kit();
  const steel = mix(p.snow, p.rock, 0.35);
  k.add(G.cyl(0.35, 0.6, 4, 6), steel, { at: [0, 2, 0] });
  k.add(G.box(1.2, 0.8, 1.2), steel, { at: [0, 4.2, 0] });
  const d = new THREE.SphereGeometry(3, 14, 5, 0, PI * 2, 0, PI / 3.2);
  k.add(d, mix(p.snow, p.shade, 0.1), { at: [0, 7.5, -0.6], rot: [-PI * 0.62, 0, 0] });
  k.add(G.cyl(0.06, 0.06, 2.6, 4), steel, { at: [0, 6.0, -1.9], rot: [-0.95, 0, 0] });
  k.add(G.sph(0.25, 6, 4), p.accent, { at: [0, 5.2, -3.0], glow: 1 });
  return k.geometry();
}

function gatePole(p) {
  // slalom pole: striped, glowing cap
  const k = new Kit();
  for (let i = 0; i < 5; i++) k.add(G.cyl(0.11, 0.11, 0.6, 6), i % 2 ? '#ffffff' : p.accent, { at: [0, 0.3 + i * 0.6, 0], glow: i % 2 ? 0 : 0.3 });
  k.add(G.sph(0.2, 8, 6), p.accent2, { at: [0, 3.15, 0], glow: 1 });
  k.add(G.box(0.9, 0.5, 0.04), p.accent, { at: [0.5, 2.6, 0], glow: 0.4 });
  return k.geometry();
}

function spire(p, rng) {
  const k = new Kit();
  k.add(G.oct(1), p.accent, { at: [0, 3.2, 0], scale: [1.2, 4.2, 1.2], glow: 0.45 });
  k.add(G.oct(1), p.accent2, { at: [0.9, 1.6, 0.4], scale: [0.6, 2.2, 0.6], rot: [0.3, 0, -0.3], glow: 0.45 });
  k.add(jitter(G.dodec(1), rng, 0.15), p.rock, { scale: [1.6, 0.5, 1.6] });
  return k.geometry();
}

const BUILDERS = {
  gatePole,
  spire,
  pine: (p) => pine(p, false),
  pineTall: (p) => pine(p, true),
  tree: (p) => pine(p, false),
  roundTree,
  deadTree,
  cactus,
  shrub,
  boulder,
  rockStack,
  crystal,
  vent,
  cabin,
  lodge,
  waterTower,
  mast,
  lampPost,
  sign0: (p, r) => sign(p, r, 0),
  sign1: (p, r) => sign(p, r, 1),
  sign2: (p, r) => sign(p, r, 2),
  sign3: (p, r) => sign(p, r, 3),
  truck,
  truck2: truck,
  snowcat,
  hoverTruck,
  dome,
  dish,
};

// Per-world cache of baked prop geometry (palette-dependent).
export class PropLibrary {
  constructor(pal, seed) {
    this.pal = pal;
    this.seed = seed;
    this.cache = new Map();
  }
  get(kind) {
    let g = this.cache.get(kind);
    if (!g) {
      const b = BUILDERS[kind];
      if (!b) throw new Error('unknown prop ' + kind);
      g = b(this.pal, makeRng(this.seed + kind.length * 131 + kind.charCodeAt(0)));
      this.cache.set(kind, g);
    }
    return g;
  }
  dispose() {
    for (const g of this.cache.values()) g.dispose();
    this.cache.clear();
  }
}
