// Small math + geometry helpers. THREE is a global (three.min.js r159).

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// Frame-rate independent exponential smoothing factor.
export const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeRng(seed) {
  const r = mulberry32(seed);
  return {
    next: r,
    range: (a, b) => a + (b - a) * r(),
    int: (a, b) => Math.floor(a + (b - a + 1) * r()),
    pick: (arr) => arr[Math.floor(r() * arr.length)],
    chance: (p) => r() < p,
    sign: () => (r() < 0.5 ? -1 : 1),
  };
}

// Smooth 1D value noise in [-1, 1].
export function makeNoise1D(rng, n = 512) {
  const v = new Float32Array(n);
  for (let i = 0; i < n; i++) v[i] = rng.next() * 2 - 1;
  return (x) => {
    const i = Math.floor(x);
    const f = x - i;
    const a = v[((i % n) + n) % n];
    const b = v[(((i + 1) % n) + n) % n];
    return a + (b - a) * f * f * (3 - 2 * f);
  };
}

// Three-pass box blur (≈ gaussian) of a Float32Array, radius in samples.
export function smoothArray(arr, radius) {
  const n = arr.length;
  const tmp = new Float32Array(n);
  for (let pass = 0; pass < 3; pass++) {
    let sum = 0;
    const r = radius;
    for (let i = -r; i <= r; i++) sum += arr[clamp(i, 0, n - 1)];
    for (let i = 0; i < n; i++) {
      tmp[i] = sum / (2 * r + 1);
      sum += arr[clamp(i + r + 1, 0, n - 1)] - arr[clamp(i - r, 0, n - 1)];
    }
    arr.set(tmp);
  }
  return arr;
}

// Merge several geometries into one non-indexed geometry. Each entry:
// { geo, color (hex or THREE.Color), matrix? (THREE.Matrix4) }. Writes a 'color' attribute.
export function mergeGeoms(entries) {
  const pos = [];
  const nor = [];
  const col = [];
  const c = new THREE.Color();
  for (const e of entries) {
    let g = e.geo.index ? e.geo.toNonIndexed() : e.geo.clone();
    if (e.matrix) g.applyMatrix4(e.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    c.set(e.color ?? 0xffffff);
    const p = g.attributes.position.array;
    const nn = g.attributes.normal.array;
    for (let i = 0; i < p.length; i += 3) {
      pos.push(p[i], p[i + 1], p[i + 2]);
      nor.push(nn[i], nn[i + 1], nn[i + 2]);
      col.push(c.r, c.g, c.b);
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

export function fmtTime(t) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
}

export function fmtInt(n) {
  return Math.round(n).toLocaleString('en-US');
}

// Integer hash -> [0, 1). Deterministic, seedable.
export function hash2(ix, iy, seed = 0) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// Smooth 2D value noise in [-1, 1].
export function noise2(x, y, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return (a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy) * 2 - 1;
}

// Fractal noise, roughly [-1, 1].
export function fbm2(x, y, seed = 0, oct = 3) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  for (let o = 0; o < oct; o++) {
    sum += noise2(x, y, seed + o * 17) * amp;
    norm += amp;
    amp *= 0.5;
    x *= 2.03;
    y *= 2.03;
  }
  return sum / norm;
}

// Canvas helper for procedural textures.
export function makeCanvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  return c;
}

export function canvasTexture(w, h, draw, opts = {}) {
  const t = new THREE.CanvasTexture(makeCanvas(w, h, draw));
  t.colorSpace = THREE.SRGBColorSpace;
  if (opts.repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = opts.anisotropy ?? 4;
  return t;
}
