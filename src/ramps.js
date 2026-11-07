// Kicker ramp meshes. The surface follows Course.rampProfile exactly (h*t^2 transition,
// rounded shoulders, cosine back mound), so what you see is what the physics rides.
// Look: a pale ramp-coloured concave face with lofted row banding (so the curve reads from
// behind), a raised chunky lip band with chevrons, darker rounded sides, a dark lip edge,
// and a white snow mound behind.
import { Course } from './course.js';
import { canvasTexture, clamp } from './util.js';

const RT = 20; // transition rows
const RB = 8; // back mound rows
const NS = 4; // shoulder columns per side
const NT = 6; // segments across the top
const LIP_T = 0.74; // where the chevron lip band starts (fraction of the transition)
const LIP_UP = 0.12; // lip band stands proud of the face (m)

let tex = null;
// Atlas: left half plain white (face/sides/back), right half white/dark chevrons (lip band).
function rampTexture() {
  if (tex) return tex;
  tex = canvasTexture(256, 128, (g, w, h) => {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h);
    const img = g.getImageData(0, 0, w, h);
    const d = img.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (x < 128) {
          const n = 246 + ((x * 7 + y * 13) % 9);
          d[i] = d[i + 1] = d[i + 2] = n;
          continue;
        }
        const fu = (((x - 128) / 32) % 1 + 1) % 1;
        const yy = (y / h) * 2.2 + Math.abs(fu - 0.5) * 1.6;
        const dark = Math.floor(yy * 2) % 2 === 0;
        const v = dark ? 46 : 250;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
    g.putImageData(img, 0, 0);
  });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  return tex;
}

export function rampMaterial() {
  return new THREE.MeshLambertMaterial({
    map: rampTexture(),
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
}

export function rampGeometry(course, ramps, pal) {
  if (!ramps.length) return null;
  const pos = [];
  const col = [];
  const uv = [];
  const idx = [];
  const rampC = new THREE.Color(pal.ramp ?? pal.accent);
  const darkC = new THREE.Color(pal.rampDark ?? '#222');
  const faceC = rampC.clone().lerp(pal.snow, 0.5);
  const sideC = rampC.clone().lerp(darkC, 0.22);
  const backC = pal.snow.clone().lerp(pal.shade, 0.12);
  const tmp = new THREE.Color();
  for (const r of ramps) {
    const half = r.w * 0.5;
    // columns: [dx, isShoulder, shoulderV (0 at top edge .. 1 at ground)]
    const cols = [];
    for (let k = NS; k >= 1; k--) cols.push([-(half + (r.sh * k) / NS), (k / NS)]);
    for (let k = 0; k <= NT; k++) cols.push([-half + (2 * half * k) / NT, 0]);
    for (let k = 1; k <= NS; k++) cols.push([half + (r.sh * k) / NS, (k / NS)]);
    const nc = cols.length;
    // rows: [s, band, yUp, t]
    const rows = [];
    const s0 = r.s - r.len;
    for (let i = 0; i <= RT; i++) {
      const t = i / RT;
      if (t > LIP_T && rows.length && rows[rows.length - 1][3] <= LIP_T) {
        const tl = LIP_T;
        rows.push([s0 + tl * r.len, 'face', 0, tl]);
        rows.push([s0 + tl * r.len, 'lip', LIP_UP, tl]);
      }
      rows.push([s0 + t * r.len, t > LIP_T ? 'lip' : 'face', t > LIP_T ? LIP_UP : 0, t]);
    }
    rows.push([r.s, 'edge', LIP_UP, 1]);
    rows.push([r.s + 0.1, 'edge', -0.06, 1]);
    rows.push([r.s + 0.1, 'back', -0.06, 1]);
    for (let j = 1; j <= RB; j++) rows.push([r.s + (j / RB) * r.back, 'back', 0, 1]);

    const base = pos.length / 3;
    rows.forEach(([s, band, yUp, t], ri) => {
      const f = course.sample(s);
      const cy = Math.cos(f.yaw);
      const sy = Math.sin(f.yaw);
      for (const [dx, sv] of cols) {
        const x = r.x + dx;
        const hp = Course.rampProfile(r, Math.min(s, r.s + r.back), x);
        const taper = sv > 0 ? 0.5 * (1 + Math.cos(Math.PI * sv)) : 1;
        const y = course.terrainHeightAt(s, x) + hp + yUp * taper + 0.02;
        pos.push(f.px + cy * x, y, f.pz + sy * x);
        let u = 0.2;
        let v = 0.5;
        if (band === 'face') {
          if (sv > 0) tmp.copy(sideC).lerp(pal.snow, sv * sv * 0.6);
          else {
            tmp.copy(faceC).lerp(pal.shade, 0.3 * (1 - t) * (1 - t));
            if (ri % 2) tmp.multiplyScalar(0.93);
          }
        } else if (band === 'lip') {
          if (sv > 0) tmp.copy(sideC).lerp(pal.snow, sv * sv * 0.5);
          else {
            tmp.copy(rampC);
            u = 0.5 + 0.5 * clamp((dx + half) / (2 * half), 0.01, 0.99);
            v = clamp((t - LIP_T) / (1 - LIP_T), 0.01, 0.99);
          }
        } else if (band === 'edge') tmp.copy(darkC).lerp(rampC, 0.25);
        else tmp.copy(backC).lerp(pal.shade, sv * 0.15);
        col.push(tmp.r, tmp.g, tmp.b);
        uv.push(u, v);
      }
    });
    for (let ri = 0; ri < rows.length - 1; ri++) {
      for (let j = 0; j < nc - 1; j++) {
        const a = base + ri * nc + j;
        const b = a + 1;
        const c2 = a + nc;
        const d = c2 + 1;
        idx.push(a, b, c2, b, d, c2);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}
