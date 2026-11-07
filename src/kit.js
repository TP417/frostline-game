// Geometry kit: bake primitive parts into one non-indexed BufferGeometry with position /
// normal / color / glow attributes, plus the shared materials that understand `glow`
// (glow 0 = lit normally, 1 = self-lit neon). One material + merged geometry = one draw call.

const _m = new THREE.Matrix4();
const _n = new THREE.Matrix3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class Kit {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.glow = [];
  }

  // o: { at:[x,y,z], rot:[x,y,z], scale:number|[x,y,z], glow, matrix, vcol:fn(x,y,z,color) }
  add(geo, color, o = {}) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (!g.attributes.normal) g.computeVertexNormals();
    if (o.matrix) _m.copy(o.matrix);
    else {
      const sc = o.scale ?? 1;
      _m.compose(
        _v.set(...(o.at ?? [0, 0, 0])),
        _q.setFromEuler(_e.set(...(o.rot ?? [0, 0, 0]), o.order ?? 'XYZ')),
        typeof sc === 'number' ? _s.set(sc, sc, sc) : _s.set(...sc)
      );
    }
    _n.getNormalMatrix(_m);
    const p = g.attributes.position;
    const nn = g.attributes.normal;
    const gc = g.attributes.color;
    _c.set(color ?? 0xffffff);
    const glow = o.glow ?? 0;
    const pv = new THREE.Vector3();
    const nv = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      pv.fromBufferAttribute(p, i).applyMatrix4(_m);
      nv.fromBufferAttribute(nn, i).applyMatrix3(_n).normalize();
      this.pos.push(pv.x, pv.y, pv.z);
      this.nor.push(nv.x, nv.y, nv.z);
      if (gc) this.col.push(gc.getX(i) * _c.r, gc.getY(i) * _c.g, gc.getZ(i) * _c.b);
      else if (o.vcol) {
        const cc = o.vcol(pv.x, pv.y, pv.z, _c.clone());
        this.col.push(cc.r, cc.g, cc.b);
      } else this.col.push(_c.r, _c.g, _c.b);
      this.glow.push(glow);
    }
    if (g !== geo) g.dispose();
    return this;
  }

  // Append another baked geometry (with color/glow) under a matrix.
  addBaked(geo, matrix) {
    return this.add(geo, 0xffffff, { matrix });
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('glow', new THREE.Float32BufferAttribute(this.glow, 1));
    g.computeBoundingSphere();
    return g;
  }
}

// Bakes many (geometry, matrix) pairs into typed arrays in one go (for per-zone merges).
// Every source geometry must be non-indexed with position/normal/color/glow.
export class Batch {
  constructor() {
    this.items = [];
    this.count = 0;
  }
  add(geo, matrix) {
    this.items.push([geo, matrix.clone()]);
    this.count += geo.attributes.position.count;
  }
  geometry() {
    if (!this.count) return null;
    const N = this.count;
    const pos = new Float32Array(N * 3);
    const nor = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const glow = new Float32Array(N);
    let o = 0;
    const e = new THREE.Matrix4();
    const nm = new THREE.Matrix3();
    for (const [g, m] of this.items) {
      e.copy(m);
      nm.getNormalMatrix(e);
      const p = g.attributes.position.array;
      const n = g.attributes.normal.array;
      const me = e.elements;
      const ne = nm.elements;
      const cnt = g.attributes.position.count;
      for (let i = 0; i < cnt; i++) {
        const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
        const k = (o + i) * 3;
        pos[k] = me[0] * x + me[4] * y + me[8] * z + me[12];
        pos[k + 1] = me[1] * x + me[5] * y + me[9] * z + me[13];
        pos[k + 2] = me[2] * x + me[6] * y + me[10] * z + me[14];
        const a = n[i * 3], b = n[i * 3 + 1], c = n[i * 3 + 2];
        let nx = ne[0] * a + ne[3] * b + ne[6] * c;
        let ny = ne[1] * a + ne[4] * b + ne[7] * c;
        let nz = ne[2] * a + ne[5] * b + ne[8] * c;
        const l = Math.hypot(nx, ny, nz) || 1;
        nor[k] = nx / l;
        nor[k + 1] = ny / l;
        nor[k + 2] = nz / l;
      }
      col.set(g.attributes.color.array, o * 3);
      glow.set(g.attributes.glow.array, o);
      o += cnt;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    out.setAttribute('glow', new THREE.BufferAttribute(glow, 1));
    out.computeBoundingSphere();
    return out;
  }
}

// Lambert material whose `glow` vertex attribute adds self-illumination.
export function glowMaterial(opts = {}) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, ...opts });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float glow;\nvarying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlow;')
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vGlow;\ndiffuseColor.rgb *= 1.0 - 0.85 * min(vGlow, 1.0);'
      );
  };
  m.customProgramCacheKey = () => 'glow' + (opts.flatShading ? 'F' : 'S');
  return m;
}

// Common primitive shorthands (unit-ish, centred).
export const G = {
  box: (w = 1, h = 1, d = 1) => new THREE.BoxGeometry(w, h, d),
  cyl: (rt = 0.5, rb = 0.5, h = 1, seg = 8) => new THREE.CylinderGeometry(rt, rb, h, seg),
  cone: (r = 0.5, h = 1, seg = 8) => new THREE.ConeGeometry(r, h, seg),
  sph: (r = 0.5, ws = 10, hs = 8) => new THREE.SphereGeometry(r, ws, hs),
  ico: (r = 0.5, d = 0) => new THREE.IcosahedronGeometry(r, d),
  dodec: (r = 0.5) => new THREE.DodecahedronGeometry(r, 0),
  oct: (r = 0.5) => new THREE.OctahedronGeometry(r, 0),
  torus: (r = 0.5, t = 0.1, rs = 6, ts = 12, arc = Math.PI * 2) => new THREE.TorusGeometry(r, t, rs, ts, arc),
  caps: (r = 0.3, l = 0.5, cs = 4, rs = 8) => new THREE.CapsuleGeometry(r, l, cs, rs),
};

// Jitter vertices (shared positions move together so faces stay closed).
export function jitter(geo, rng, amt, keepY = false) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pa = g.attributes.position;
  const seen = new Map();
  for (let i = 0; i < pa.count; i++) {
    const key = `${pa.getX(i).toFixed(3)},${pa.getY(i).toFixed(3)},${pa.getZ(i).toFixed(3)}`;
    let off = seen.get(key);
    if (!off) {
      off = [rng.range(-amt, amt), keepY ? 0 : rng.range(-amt, amt) * 0.6, rng.range(-amt, amt)];
      seen.set(key, off);
    }
    pa.setXYZ(i, pa.getX(i) + off[0], pa.getY(i) + off[1], pa.getZ(i) + off[2]);
  }
  g.computeVertexNormals();
  return g;
}
