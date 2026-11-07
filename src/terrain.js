// Terrain meshes: the rideable channel, the outer hills / canyon cliffs either side, and the
// far backdrop (peaks, mesas, rock stacks, skylines). All geometry is chunked along the course
// (CHUNK_ROWS rows of DS metres) so the world can hide chunks far behind / ahead of the rider.
import { Course, DS } from './course.js';
import { canvasTexture, clamp, fbm2, hash2, makeCanvas, makeRng, smoothstep } from './util.js';

export const CHUNK_ROWS = 100; // 200 m per chunk (= one world zone)
export const CHUNK_LEN = CHUNK_ROWS * DS;
// Outer terrain columns: metres past the channel edge. Dense near the edge, sparse far out.
const D_COLS = [0, 1.5, 4, 8, 14, 22, 33, 48, 68, 95, 130, 175, 230];
const BANK_COLS = 4; // columns inside each bank zone
const CORE_COLS = 14; // columns across the flat core

// ---------- textures + materials ----------
// Tileable value noise for canvas textures (period in cells).
function tileNoise(x, y, period, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const w = (i) => ((i % period) + period) % period;
  const a = hash2(w(ix), w(iy), seed);
  const b = hash2(w(ix + 1), w(iy), seed);
  const c = hash2(w(ix), w(iy + 1), seed);
  const d = hash2(w(ix + 1), w(iy + 1), seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export const SNOW_TILE = 6; // metres per snow texture repeat
const TAU = Math.PI * 2;

// Groomed snow: soft undulating light/shadow, corduroy ridges along the fall line, groomer
// seams, fine grain, blue-grey crystal speckle and a few bright glints. Tiles seamlessly.
let snowTex = null;
export function snowTexture() {
  if (snowTex) return snowTex;
  const N = 512;
  snowTex = canvasTexture(
    N,
    N,
    (g, w, h) => {
      const img = g.createImageData(w, h);
      const d = img.data;
      for (let y = 0; y < h; y++) {
        const wob = 3 * Math.sin((y / h) * TAU * 6);
        const seamOff = 7 * Math.sin((y / h) * TAU * 2);
        for (let x = 0; x < w; x++) {
          const und = tileNoise(x / 128, y / 128, 4, 11) * 0.6 + tileNoise(x / 51.2, y / 51.2, 10, 12) * 0.4;
          const cord = 0.5 + 0.5 * Math.sin(((x + wob) / 8) * TAU);
          const m = (((x + seamOff) % 256) + 256) % 256;
          const dd = Math.min(m, 256 - m);
          const seam = Math.exp(-(dd * dd) / 60);
          const grain = hash2(x, y, 9) - 0.5;
          const v = 246 + (und - 0.5) * 22 + cord * 7 - seam * 7 + grain * 14;
          const i = (y * w + x) * 4;
          d[i] = v - 6;
          d[i + 1] = v - 2;
          d[i + 2] = v + 4;
          d[i + 3] = 255;
        }
      }
      g.putImageData(img, 0, 0);
      for (let k = 0; k < 2800; k++) {
        const x = hash2(k, 1, 5) * w;
        const y = hash2(k, 2, 5) * h;
        const r = hash2(k, 3, 5);
        g.fillStyle = r < 0.7 ? `rgba(120,145,190,${0.16 + 0.22 * r})` : 'rgba(255,255,255,0.95)';
        g.fillRect(x, y, r < 0.25 ? 2 : 1, r < 0.12 ? 2 : 1);
      }
    },
    { repeat: true, anisotropy: 8 }
  );
  return snowTex;
}

// Ice: blue with long glossy streaks along the fall line.
let iceTex = null;
export function iceTexture() {
  if (iceTex) return iceTex;
  iceTex = canvasTexture(
    128,
    256,
    (g, w, h) => {
      const img = g.createImageData(w, h);
      const d = img.data;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const st = tileNoise(x / 5, y / 64, 4, 21) * 0.6 + tileNoise(x / 2.5, y / 32, 8, 22) * 0.4;
          const hi = Math.pow(tileNoise(x / 3, y / 128, 2, 23), 6) * 2.2;
          const t = clamp(st, 0, 1);
          const i = (y * w + x) * 4;
          d[i] = 70 + t * 70 + hi * 120;
          d[i + 1] = 135 + t * 60 + hi * 90;
          d[i + 2] = 205 + t * 40 + hi * 40;
          d[i + 3] = 255;
        }
      }
      g.putImageData(img, 0, 0);
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      for (let k = 0; k < 14; k++) {
        g.lineWidth = 0.6 + hash2(k, 4, 6) * 1.2;
        const x = hash2(k, 5, 6) * w;
        g.beginPath();
        g.moveTo(x, 0);
        g.bezierCurveTo(x + 8, h * 0.3, x - 8, h * 0.6, x + 2, h);
        g.stroke();
      }
    },
    { repeat: true, anisotropy: 8 }
  );
  return iceTex;
}

// Small sky cube used as an env map so ice reflects the sky (the only glossy surface).
export function skyCube(pal) {
  const S = 32;
  const face = (fn) =>
    makeCanvas(S, S, (g) => {
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
          g.fillStyle = '#' + fn(x / (S - 1), y / (S - 1)).getHexString();
          g.fillRect(x, y, 1, 1);
        }
      }
    });
  const c = new THREE.Color();
  const side = (u, v) => (v < 0.5 ? c.copy(pal.skyTop).lerp(pal.horizon, Math.pow(v * 2, 1.5)) : c.copy(pal.horizon).lerp(pal.snow, (v - 0.5) * 2));
  const top = () => c.copy(pal.skyTop);
  const bot = () => c.copy(pal.snow).lerp(pal.shade, 0.3);
  const tex = new THREE.CubeTexture([face(side), face(side), face(top), face(bot), face(side), face(side)]);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Lambert snow with a second, rotated texture sample (hides tiling) and view-dependent
// sparkle that twinkles as the camera moves. Smooth shading: never faceted.
export function snowMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, map: snowTexture() });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vWPos;\nfloat snowHash(vec2 p){ p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }'
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        { vec2 r = mat2(0.8, -0.6, 0.6, 0.8) * vMapUv * 0.31 + vec2(0.31, 0.17);
          vec4 t2 = texture2D(map, r); diffuseColor.rgb *= mix(1.0, t2.g * 1.03, 0.35); }`
      )
      .replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
        { vec3 sp = vWPos * 5.0; vec2 cell = floor(sp.xz); float h = snowHash(cell);
          vec3 V = normalize(cameraPosition - vWPos);
          float tw = fract(h * 91.7 + dot(V, vec3(23.1, 9.3, 17.9)));
          vec2 f = fract(sp.xz) - 0.5;
          float s = step(0.95, h) * smoothstep(0.8, 1.0, tw) * smoothstep(0.32, 0.0, length(f));
          s *= smoothstep(38.0, 4.0, length(cameraPosition - vWPos));
          gl_FragColor.rgb += vec3(s * 0.8); }`
      );
  };
  m.customProgramCacheKey = () => 'snow';
  return m;
}

export function iceMaterial(pal) {
  return new THREE.MeshPhongMaterial({
    map: iceTexture(),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    shininess: 140,
    specular: 0xffffff,
    envMap: skyCube(pal),
    combine: THREE.MixOperation,
    reflectivity: 0.42,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
}

// Columns across the channel (x in metres) for a row with half width hw.
function channelCols(hw) {
  const bw = Course.bankWidth(hw);
  const core = hw - bw;
  const xs = [];
  for (let k = BANK_COLS; k >= 1; k--) xs.push(-(core + (bw * k) / BANK_COLS));
  for (let k = 0; k <= CORE_COLS; k++) xs.push(-core + (2 * core * k) / CORE_COLS);
  for (let k = 1; k <= BANK_COLS; k++) xs.push(core + (bw * k) / BANK_COLS);
  return xs;
}
const CH_COLS = BANK_COLS * 2 + CORE_COLS + 1;

function gridIndex(nr, nc, flip) {
  const idx = [];
  for (let r = 0; r < nr - 1; r++) {
    for (let j = 0; j < nc - 1; j++) {
      const a = r * nc + j;
      const b = a + 1;
      const c2 = a + nc;
      const d = c2 + 1;
      // rows advance along -Z (forward), columns along +X (right): a,b,c2 faces up
      if (!flip) idx.push(a, b, c2, b, d, c2);
      else idx.push(a, c2, b, b, c2, d);
    }
  }
  return idx;
}

export class TerrainBuilder {
  constructor(course, pal) {
    this.course = course;
    this.pal = pal;
    this.snowMat = snowMaterial();
    this.iceMat = iceMaterial(pal);
  }

  // One mesh per chunk: the rideable channel plus the outer hills / cliffs on both sides.
  chunkMesh(r0, r1) {
    const c = this.course;
    const p = this.pal;
    const nr = r1 - r0 + 1;
    const nOut = D_COLS.length;
    const nCh = nr * CH_COLS;
    const total = nCh + nr * nOut * 2;
    const pos = new Float32Array(total * 3);
    const uv = new Float32Array(total * 2);
    const meta = new Float32Array(total * 2); // [kind/dist, shade]
    const idx = [];
    const seed = c.def.seed;
    let vi = 0;
    const put = (s, x, y, f, a, b) => {
      pos[vi * 3] = f.px + Math.cos(f.yaw) * x;
      pos[vi * 3 + 1] = y;
      pos[vi * 3 + 2] = f.pz + Math.sin(f.yaw) * x;
      uv[vi * 2] = x / SNOW_TILE;
      uv[vi * 2 + 1] = s / SNOW_TILE;
      meta[vi * 2] = a;
      meta[vi * 2 + 1] = b;
      vi++;
    };
    // channel
    for (let r = r0; r <= r1; r++) {
      const s = r * DS;
      const f = c.sample(s);
      const xs = channelCols(f.hw);
      const bw = Course.bankWidth(f.hw);
      for (let j = 0; j < CH_COLS; j++) {
        const x = xs[j];
        const bump = Course.bumpHeight(s, x, f.bump);
        const y = f.py + Course.bankHeight(x, f.hw, f.wall) + bump;
        const bank = smoothstep(f.hw - bw * 1.1, f.hw, Math.abs(x));
        const n = fbm2(s / 38, x / 26, seed + 7, 2);
        const trough = f.bump > 0 ? clamp(-bump / (f.bump + 0.01), 0, 1) : 0;
        put(s, x, y, f, -1, 0.015 + 0.3 * bank * bank + 0.08 * (0.5 + 0.5 * n) + 0.1 * trough);
      }
    }
    for (const i of gridIndex(nr, CH_COLS, false)) idx.push(i);
    // outer terrain, both sides
    for (const side of [-1, 1]) {
      const base = vi;
      for (let r = r0; r <= r1; r++) {
        const s = r * DS;
        const f = c.sample(s);
        const lim = c.outerLimit(s, side);
        const squash = Math.min(1, lim / D_COLS[nOut - 1]);
        for (let j = 0; j < nOut; j++) {
          const d = D_COLS[j] * squash;
          const x = side * (f.hw + d);
          const y = f.py + c.outerHeight(s, d, side, f) + Course.bumpHeight(s, x, f.bump) * Math.max(0, 1 - d / 10);
          put(s, x, y, f, d, f.wall);
        }
      }
      for (const i of gridIndex(nr, nOut, side < 0)) idx.push(base + i);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    // colours: white snow, blue-grey in creases/banks; outer = snow on gentle ground, rock on
    // steep faces, a touch of haze with distance
    const nrm = g.attributes.normal.array;
    const cols = new Float32Array(total * 3);
    const tmp = new THREE.Color();
    const rock = p.rock;
    for (let i = 0; i < total; i++) {
      const a = meta[i * 2];
      const b = meta[i * 2 + 1];
      if (a < 0) tmp.copy(p.snow).lerp(p.shade, b);
      else {
        const ny = nrm[i * 3 + 1];
        const n = hash2(i, r0, 3) - 0.5;
        const snowy = smoothstep(0.52, 0.8, ny + n * 0.08);
        tmp.copy(rock).lerp(p.shade, 0.2 + n * 0.2);
        tmp.lerp(p.snow, 0.0).lerp(p.snow.clone().lerp(p.shade, 0.12 + 0.18 * (1 - ny) + 0.12 * b), snowy);
        tmp.lerp(p.shade, 0.1 * smoothstep(30, 220, a));
      }
      cols[i * 3] = tmp.r;
      cols[i * 3 + 1] = tmp.g;
      cols[i * 3 + 2] = tmp.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.computeBoundingSphere();
    return new THREE.Mesh(g, this.snowMat);
  }

  // Glossy ice patches (ellipses in course coords with streaky, soft ends).
  iceMesh(patches) {
    if (!patches.length) return null;
    const c = this.course;
    const pos = [];
    const col = [];
    const uv = [];
    const idx = [];
    const C = 8;
    for (const q of patches) {
      const R = Math.max(8, Math.round(q.len / 2.5));
      const base = pos.length / 3;
      for (let i = 0; i <= R; i++) {
        const u = -1 + (2 * i) / R;
        const s = q.s + u * q.len * 0.5;
        const half = Math.sqrt(Math.max(0, 1 - u * u));
        const f = c.sample(s);
        for (let j = 0; j <= C; j++) {
          const v = -1 + (2 * j) / C;
          const x = q.x + v * q.w * half * (1 + 0.12 * Math.sin(s * 0.3 + j + q.seed));
          const y = c.terrainHeightAt(s, x) + 0.04;
          pos.push(f.px + Math.cos(f.yaw) * x, y, f.pz + Math.sin(f.yaw) * x);
          const edge = Math.max(Math.abs(v), Math.abs(u) * 0.9);
          const a = clamp((1 - edge) * 3.2, 0, 1) * (0.78 + 0.22 * Math.sin(j * 1.7 + q.seed));
          col.push(1, 1, 1, a);
          uv.push(x / 3, s / 9);
        }
      }
      for (let i = 0; i < R; i++) {
        for (let j = 0; j < C; j++) {
          const a = base + i * (C + 1) + j;
          const b = a + 1;
          const c2 = a + C + 1;
          const d = c2 + 1;
          idx.push(a, b, c2, b, d, c2);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, this.iceMat);
    m.renderOrder = 1;
    return m;
  }
}

// ---------- far backdrop ----------
function jitterGeo(geo, rng, amt, keepY = false) {
  const pa = geo.attributes.position;
  const seen = new Map();
  for (let i = 0; i < pa.count; i++) {
    const key = `${pa.getX(i).toFixed(3)},${pa.getY(i).toFixed(3)},${pa.getZ(i).toFixed(3)}`;
    let off = seen.get(key);
    if (!off) {
      off = [rng.range(-amt, amt), keepY ? 0 : rng.range(-amt, amt) * 0.5, rng.range(-amt, amt)];
      seen.set(key, off);
    }
    pa.setXYZ(i, pa.getX(i) + off[0], pa.getY(i) + off[1], pa.getZ(i) + off[2]);
  }
  return geo;
}

function colorByHeight(geo, fn) {
  const pa = geo.attributes.position;
  const cols = new Float32Array(pa.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pa.count; i++) {
    fn(pa.getY(i), c, i);
    cols[i * 3] = c.r;
    cols[i * 3 + 1] = c.g;
    cols[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return geo;
}

// Unit-ish geometries (height 1, radius ~1) for each backdrop kind.
function backdropGeo(kind, pal, rng) {
  if (kind === 'peak') {
    const g = jitterGeo(new THREE.ConeGeometry(1, 1, 8, 4).toNonIndexed(), rng, 0.09);
    return colorByHeight(g, (y, c) => {
      const t = y + 0.5;
      c.copy(pal.rock).lerp(pal.shade, 0.35);
      if (t > 0.5 + 0.05 * Math.sin(y * 40)) c.copy(pal.snow).lerp(pal.shade, 0.12);
    });
  }
  if (kind === 'mesa') {
    const g = jitterGeo(new THREE.CylinderGeometry(0.82, 1, 1, 9, 4).toNonIndexed(), rng, 0.08, true);
    const a = pal.mesa ?? '#d9a273';
    const b = pal.mesa2 ?? '#b9744f';
    const ca = new THREE.Color(a);
    const cb = new THREE.Color(b);
    return colorByHeight(g, (y, c) => {
      const band = Math.floor((y + 0.5) * 7);
      c.copy(band % 2 ? ca : cb);
      if (y > 0.49) c.copy(pal.snow).lerp(ca, 0.25);
    });
  }
  if (kind === 'stack') {
    // hoodoo: three stacked tapered drums
    const parts = [];
    let y = 0;
    for (let k = 0; k < 3; k++) {
      const h = 0.36 - k * 0.04;
      const r0 = 0.5 - k * 0.1;
      const cyl = new THREE.CylinderGeometry(r0 * 0.8, r0, h, 7, 1).toNonIndexed();
      cyl.translate(0, y + h / 2 - 0.5, 0);
      parts.push(cyl);
      y += h;
    }
    const g = mergeRaw(parts);
    jitterGeo(g, rng, 0.04, true);
    const a = new THREE.Color(pal.mesa ?? pal.rock);
    const b = new THREE.Color(pal.mesa2 ?? pal.rock);
    return colorByHeight(g, (yy, c) => c.copy(Math.floor((yy + 0.5) * 9) % 2 ? a : b));
  }
  if (kind === 'skyline') {
    const g = new THREE.BoxGeometry(1, 1, 1, 1, 6, 1).toNonIndexed();
    const a = new THREE.Color(pal.rock).lerp(new THREE.Color('#000'), 0.2);
    const glow = new THREE.Color(pal.accent2);
    return colorByHeight(g, (y, c, i) => {
      c.copy(a);
      if (y > 0.45) c.copy(glow);
      else if (hash2(i, 7, 1) > 0.8) c.lerp(new THREE.Color(pal.accent), 0.45);
    });
  }
  return new THREE.BoxGeometry(1, 1, 1);
}

function mergeRaw(geos) {
  let n = 0;
  for (const g of geos) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3);
  let o = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, o);
    o += g.attributes.position.array.length;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return out;
}

// Backdrop placements far from the line. Returns an array of THREE objects.
export function buildBackdrop(course, pal) {
  const def = course.def;
  const rng = makeRng(def.seed + 99);
  const mix = def.backdrop ?? { peak: 1 };
  const kinds = Object.keys(mix);
  const total = kinds.reduce((a, k) => a + mix[k], 0);
  const pick = () => {
    let r = rng.next() * total;
    for (const k of kinds) if ((r -= mix[k]) <= 0) return k;
    return kinds[0];
  };
  // coarse centerline for clearance checks
  const pts = [];
  for (let s = 0; s <= course.length; s += 25) {
    const f = course.sample(s);
    pts.push([f.px, f.pz]);
  }
  const clear = (x, z, r) => {
    for (const [px, pz] of pts) if ((px - x) ** 2 + (pz - z) ** 2 < r * r) return false;
    return true;
  };
  const lists = Object.fromEntries(kinds.map((k) => [k, []]));
  for (let s = -300; s < course.length + 700; s += 70) {
    for (const side of [-1, 1]) {
      if (rng.chance(0.25)) continue;
      const kind = pick();
      const sc = clamp(s, 0, course.length);
      const f = course.sample(sc);
      const fwdOff = s - sc;
      const lat = side * rng.range(kind === 'peak' ? 380 : 230, kind === 'peak' ? 760 : 520);
      const x = f.px + Math.cos(f.yaw) * lat + Math.sin(f.yaw) * fwdOff;
      const z = f.pz + Math.sin(f.yaw) * lat - Math.cos(f.yaw) * fwdOff;
      let h;
      let r;
      if (kind === 'peak') {
        h = rng.range(170, 420);
        r = h * rng.range(0.75, 1.15);
      } else if (kind === 'mesa') {
        h = rng.range(45, 120);
        r = h * rng.range(0.9, 1.8);
      } else if (kind === 'stack') {
        h = rng.range(40, 95);
        r = h * rng.range(0.22, 0.35);
      } else {
        h = rng.range(70, 220);
        r = rng.range(18, 40);
      }
      if (!clear(x, z, r + 150)) continue;
      const baseY = f.py - (kind === 'peak' ? 120 : 30);
      lists[kind].push({ x, y: baseY + h * 0.5, z, r, h, rot: rng.range(0, 6.28) });
    }
  }
  const out = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  for (const kind of kinds) {
    const list = lists[kind];
    if (!list.length) continue;
    const geo = backdropGeo(kind, pal, rng);
    geo.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((o, i) => {
      m.compose(v.set(o.x, o.y, o.z), q.setFromEuler(e.set(0, o.rot, 0)), sc.set(o.r, o.h, kind === 'skyline' ? o.r * 0.8 : o.r));
      inst.setMatrixAt(i, m);
    });
    inst.computeBoundingSphere();
    out.push(inst);
  }
  return out;
}
