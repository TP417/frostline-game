// Rider visuals: three original chibi riders on a rounded board, plus blob shadow, snow
// spray and grind sparks. Driven from Player state each frame; no gameplay logic here.
//
// Hierarchy: root (board contact, yaw = travel) → tilt (slope pitch + carve roll)
//   → trick (spins/flips about rider centre) → body (y offset back to the board)
//   → board + figure. figure: squash/stretch + crouch; parts animate inside it.
// The rider stands sideways on the board (chest toward +x), shoulders opened toward the
// camera and head turned to look down the hill (-z), so the camera sees a readable
// three-quarter-back view: big round head, puffy jacket, scarf streaming behind.
import { PHYS } from './physics.js';
import { damp, mergeGeoms } from './util.js';

export const RIDERS = [
  { id: 'pip', name: 'Pip', cost: 0, blurb: 'Puffy jacket, giant goggles, zero fear.' },
  { id: 'bolt', name: 'Bolt', cost: 400, blurb: 'A pocket-sized hover-bot on a mag-board.' },
  { id: 'puff', name: 'Puff', cost: 700, blurb: 'A fluffball from the high ridges. Extremely round.' },
];

const STYLES = {
  pip: {
    board: '#35d0ff', boardStripe: '#ffd23f', boardGlow: '#7cf7ff',
    jacket: '#ff7b54', jacketDark: '#e45a3a', pants: '#2d3a66', boots: '#1d2440',
    helmet: '#f7f3ea', helmetStripe: '#ff7b54', lens: '#8a7bff', lensGlow: '#7cf7ff',
    skin: '#ffd9c2', cheek: '#ff9aa2', mitts: '#ffd23f', scarf: '#2fd6ff', scarf2: '#ffffff',
    bobble: '#ffd23f', pack: '#2d3a66',
  },
  bolt: {
    board: '#20263a', boardStripe: '#ff9f5a', boardGlow: '#ff9f5a',
    shell: '#ffb04a', shellDark: '#d8862a', trim: '#2b3350', screen: '#141a2e', eyes: '#7cf7ff',
    mitts: '#2b3350', scarf: '#ff3d7f', scarf2: '#ffd1e0', bobble: '#7cf7ff', jet: '#7cf7ff',
  },
  puff: {
    board: '#ff5aa5', boardStripe: '#ffffff', boardGlow: '#ff9ad0',
    fur: '#f1ecff', furShade: '#cfc6f2', horn: '#9b8cd6', eye: '#1b1630', shine: '#ffffff',
    cheek: '#ff9ad0', feet: '#b9aee6', scarf: '#ff6a3d', scarf2: '#ffd23f', mouth: '#5a3d6e',
  },
};

const M4 = () => new THREE.Matrix4();
const at = (x, y, z) => M4().makeTranslation(x, y, z);
const tr = (x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  M4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));

// One draw call per animated part: merge primitives with vertex colors.
const LAMBERT = () => new THREE.MeshLambertMaterial({ vertexColors: true });
const GLOW = () => new THREE.MeshBasicMaterial({ vertexColors: true });
function part(entries, glow = false) {
  return new THREE.Mesh(mergeGeoms(entries), glow ? GLOW() : LAMBERT());
}
const sph = (r, w = 12, h = 10) => new THREE.SphereGeometry(r, w, h);
const cap = (r, l, s = 8) => new THREE.CapsuleGeometry(r, l, 3, s);
const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
const cyl = (a, b, h, s = 10) => new THREE.CylinderGeometry(a, b, h, s);

export class Rider {
  constructor(scene, course, riderId = 'pip') {
    this.course = course;
    this.id = STYLES[riderId] ? riderId : 'pip';
    const S = STYLES[this.id];
    this.S = S;

    this.root = new THREE.Group();
    this.tilt = new THREE.Group();
    this.trick = new THREE.Group();
    this.trick.position.y = PHYS.riderHeight;
    this.body = new THREE.Group();
    this.body.position.y = -PHYS.riderHeight;
    this.root.add(this.tilt);
    this.tilt.add(this.trick);
    this.trick.add(this.body);

    this._buildBoard(S);
    this.figure = new THREE.Group(); // squash/stretch pivot at the feet
    this.body.add(this.figure);
    if (this.id === 'bolt') this._buildBolt(S);
    else if (this.id === 'puff') this._buildPuff(S);
    else this._buildPip(S);
    this._buildScarf(S);

    this._buildShadow();
    scene.add(this.root, this.shadow);
    this._buildSpray(scene);

    // animation state
    this.t = 0;
    this.sq = 1; // squash scale (y), springs back to 1
    this.sqV = 0;
    this.wasGrounded = true;
    this.antA = 0; // antenna wobble angle + velocity
    this.antV = 0;
    this.prevVs = 0;
    this.crashSpin = 0;
    this.slide = 0; // 0..1 boardslide pose while grinding
    this._v = new THREE.Vector3();
  }

  // ---------- builders ----------
  _buildBoard(S) {
    // rounded deck: a flattened capsule lying along z, nose at -z
    const deck = cap(0.21, 1.12, 12);
    deck.rotateX(Math.PI / 2);
    deck.scale(1, 1, 1);
    const g = [
      { geo: deck, color: S.board, matrix: tr(0, 0.07, 0, 0, 0, 0, 1, 0.16, 1) },
      { geo: box(0.3, 0.02, 0.5), color: S.boardStripe, matrix: at(0, 0.11, 0) },
      { geo: box(0.36, 0.035, 0.12), color: '#1b2036', matrix: at(0, 0.115, -0.3) }, // bindings
      { geo: box(0.36, 0.035, 0.12), color: '#1b2036', matrix: at(0, 0.115, 0.3) },
    ];
    this.board = part(g);
    // sci-fi underglow strip
    const glow = box(0.26, 0.015, 1.25);
    this.boardGlow = part([{ geo: glow, color: S.boardGlow, matrix: at(0, 0.035, 0) }], true);
    this.boardGrp = new THREE.Group();
    this.boardGrp.add(this.board, this.boardGlow);
    this.body.add(this.boardGrp);
  }

  // Pip: chibi kid. Big helmet-head with wrap goggles, puffy coral jacket, mittens.
  _buildPip(S) {
    const f = this.figure;
    // legs + boots (static)
    this.legs = part([
      { geo: cap(0.1, 0.16), color: S.pants, matrix: tr(0, 0.27, -0.24, 0.35, 0, 0) },
      { geo: cap(0.1, 0.16), color: S.pants, matrix: tr(0, 0.27, 0.24, -0.35, 0, 0) },
      { geo: box(0.26, 0.14, 0.2), color: S.boots, matrix: at(0.02, 0.15, -0.28) },
      { geo: box(0.26, 0.14, 0.2), color: S.boots, matrix: at(0.02, 0.15, 0.28) },
      { geo: sph(0.21), color: S.pants, matrix: tr(0, 0.45, 0, 0, 0, 0, 1, 0.8, 1.15) },
    ]);
    f.add(this.legs);
    // upper body pivot (crouch + shoulder twist)
    this.upper = new THREE.Group();
    this.upper.position.y = 0.45;
    this.upper.rotation.y = 0.55;
    f.add(this.upper);
    this.torso = part([
      { geo: sph(0.3, 14, 12), color: S.jacket, matrix: tr(0, 0.26, 0, 0, 0, 0, 1, 1.02, 0.95) },
      { geo: new THREE.TorusGeometry(0.285, 0.065, 6, 18), color: S.jacketDark, matrix: tr(0, 0.12, 0, Math.PI / 2, 0, 0) },
      { geo: new THREE.TorusGeometry(0.22, 0.07, 6, 16), color: S.jacketDark, matrix: tr(0, 0.5, 0, Math.PI / 2, 0, 0) }, // collar
      { geo: box(0.04, 0.34, 0.06), color: S.helmetStripe, matrix: at(0.29, 0.25, 0) }, // zip
      { geo: box(0.16, 0.3, 0.32), color: S.pack, matrix: at(-0.3, 0.3, 0) }, // backpack
      { geo: box(0.05, 0.08, 0.2), color: S.mitts, matrix: at(-0.39, 0.34, 0) },
    ]);
    this.upper.add(this.torso);
    // arms: shoulder pivots so poses rotate the whole arm
    this.armF = this._arm(S.jacket, S.mitts, -1);
    this.armB = this._arm(S.jacket, S.mitts, 1);
    this.armF.position.set(0, 0.36, -0.27);
    this.armB.position.set(0, 0.36, 0.27);
    this.upper.add(this.armF, this.armB);
    // head: looks down the hill
    this.head = new THREE.Group();
    this.head.position.y = 0.86;
    this.head.rotation.y = 0.3; // with the shoulder twist: a readable 3/4 profile from the chase cam
    this.upper.add(this.head);
    this.head.add(
      part([
        { geo: sph(0.37, 16, 14), color: S.helmet, matrix: at(0, 0.02, 0) },
        { geo: new THREE.TorusGeometry(0.372, 0.035, 4, 24, Math.PI), color: S.helmetStripe, matrix: at(0, 0.02, 0) }, // front-to-back stripe hugging the shell
        { geo: sph(0.27, 14, 12), color: S.skin, matrix: tr(0.17, -0.12, 0, 0, 0, 0, 0.9, 0.85, 1.05) }, // face
        { geo: sph(0.06), color: S.cheek, matrix: tr(0.39, -0.17, -0.15, 0, 0, 0, 0.5, 0.7, 1) },
        { geo: sph(0.06), color: S.cheek, matrix: tr(0.39, -0.17, 0.15, 0, 0, 0, 0.5, 0.7, 1) },
        { geo: new THREE.TorusGeometry(0.37, 0.05, 6, 24), color: '#2b3350', matrix: tr(0, 0.04, 0, Math.PI / 2, 0, 0) }, // strap
        { geo: sph(0.05), color: '#2b3350', matrix: at(0, 0.04, 0.37) },
      ])
    );
    // goggles (glowing lens with two eye shines)
    this.head.add(
      part(
        [
          { geo: sph(0.2, 14, 10), color: S.lensGlow, matrix: tr(0.3, 0.05, 0, 0, 0, 0, 0.42, 0.62, 1.25) },
          { geo: sph(0.035), color: '#ffffff', matrix: at(0.39, 0.09, -0.1) },
          { geo: sph(0.035), color: '#ffffff', matrix: at(0.39, 0.09, 0.1) },
        ],
        true
      )
    );
    this.headTopY = 0.4;
    this._antenna(this.head, S.bobble, -0.05, this.headTopY, 0.05);
  }

  _arm(sleeve, mitt, side) {
    const g = new THREE.Group();
    g.add(
      part([
        { geo: cap(0.085, 0.2), color: sleeve, matrix: at(0, -0.16, 0) },
        { geo: sph(0.11), color: mitt, matrix: tr(0, -0.34, 0, 0, 0, 0, 1, 0.9, 1) },
        { geo: sph(0.05), color: mitt, matrix: at(0.07, -0.3, side * 0.06) },
      ])
    );
    return g;
  }

  // Bolt: tiny hover-bot. Round orange shell, screen face with pixel eyes, stubby arms.
  _buildBolt(S) {
    const f = this.figure;
    this.legs = part([
      { geo: cyl(0.12, 0.2, 0.18, 12), color: S.trim, matrix: at(0, 0.24, 0) },
      { geo: cyl(0.06, 0.06, 0.12, 8), color: S.trim, matrix: at(0, 0.14, -0.22) },
      { geo: cyl(0.06, 0.06, 0.12, 8), color: S.trim, matrix: at(0, 0.14, 0.22) },
    ]);
    f.add(this.legs);
    this.jet = part([{ geo: new THREE.ConeGeometry(0.1, 0.22, 10), color: S.jet, matrix: tr(0, 0.12, 0, Math.PI, 0, 0) }], true);
    f.add(this.jet);
    this.upper = new THREE.Group();
    this.upper.position.y = 0.36;
    this.upper.rotation.y = 0.9;
    f.add(this.upper);
    this.torso = part([
      { geo: sph(0.42, 16, 14), color: S.shell, matrix: tr(0, 0.42, 0, 0, 0, 0, 1, 0.95, 1) },
      { geo: new THREE.TorusGeometry(0.41, 0.045, 6, 24), color: S.shellDark, matrix: tr(0, 0.36, 0, Math.PI / 2, 0, 0) },
      { geo: box(0.2, 0.42, 0.5), color: S.screen, matrix: tr(0.33, 0.48, 0, 0, 0, 0) }, // face screen
      { geo: box(0.08, 0.14, 0.46), color: S.trim, matrix: at(-0.38, 0.45, 0) },
    ]);
    this.upper.add(this.torso);
    this.eyes = part(
      [
        { geo: box(0.03, 0.13, 0.08), color: S.eyes, matrix: at(0.44, 0.52, -0.11) },
        { geo: box(0.03, 0.13, 0.08), color: S.eyes, matrix: at(0.44, 0.52, 0.11) },
        { geo: box(0.03, 0.03, 0.16), color: S.eyes, matrix: at(0.44, 0.38, 0) },
      ],
      true
    );
    this.upper.add(this.eyes);
    this.armF = this._arm(S.shellDark, S.mitts, -1);
    this.armB = this._arm(S.shellDark, S.mitts, 1);
    this.armF.position.set(0, 0.48, -0.4);
    this.armB.position.set(0, 0.48, 0.4);
    this.upper.add(this.armF, this.armB);
    this.head = this.upper;
    this.headTopY = 0.84;
    this._antenna(this.upper, S.bobble, 0, this.headTopY, 0);
  }

  // Puff: round fluffball with nubby horns, big eyes and a stubby scarf.
  _buildPuff(S) {
    const f = this.figure;
    this.legs = part([
      { geo: sph(0.13), color: S.feet, matrix: tr(0.03, 0.15, -0.25, 0, 0, 0, 1.3, 0.7, 1) },
      { geo: sph(0.13), color: S.feet, matrix: tr(0.03, 0.15, 0.25, 0, 0, 0, 1.3, 0.7, 1) },
    ]);
    f.add(this.legs);
    this.upper = new THREE.Group();
    this.upper.position.y = 0.2;
    this.upper.rotation.y = 0.8;
    f.add(this.upper);
    // fluffy body: jittered icosphere for tufty silhouette
    const fluff = new THREE.IcosahedronGeometry(0.55, 2);
    const p = fluff.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const v = new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i));
      const n = 1 + 0.07 * Math.sin(v.x * 23 + v.y * 17) * Math.cos(v.z * 19 - v.y * 11);
      v.multiplyScalar(n);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    const cols = [];
    const c1 = new THREE.Color(S.fur);
    const c2 = new THREE.Color(S.furShade);
    for (let i = 0; i < p.count; i++) {
      const t = (p.getY(i) + 0.55) / 1.1;
      const c = c2.clone().lerp(c1, Math.min(1, t * 1.4));
      cols.push(c.r, c.g, c.b);
    }
    this.torso = part([
      { geo: fluff, color: '#ffffff', matrix: at(0, 0.5, 0) },
      { geo: new THREE.ConeGeometry(0.09, 0.22, 8), color: S.horn, matrix: tr(0.05, 1.03, -0.22, -0.35, 0, 0) },
      { geo: new THREE.ConeGeometry(0.09, 0.22, 8), color: S.horn, matrix: tr(0.05, 1.03, 0.22, 0.35, 0, 0) },
      { geo: sph(0.11), color: S.eye, matrix: tr(0.47, 0.6, -0.16, 0, 0, 0, 0.6, 1.1, 0.9) },
      { geo: sph(0.11), color: S.eye, matrix: tr(0.47, 0.6, 0.16, 0, 0, 0, 0.6, 1.1, 0.9) },
      { geo: sph(0.035), color: S.shine, matrix: at(0.53, 0.66, -0.13) },
      { geo: sph(0.035), color: S.shine, matrix: at(0.53, 0.66, 0.19) },
      { geo: sph(0.06), color: S.cheek, matrix: tr(0.5, 0.44, -0.27, 0, 0, 0, 0.5, 0.6, 1) },
      { geo: sph(0.06), color: S.cheek, matrix: tr(0.5, 0.44, 0.27, 0, 0, 0, 0.5, 0.6, 1) },
      { geo: new THREE.TorusGeometry(0.05, 0.015, 4, 10, Math.PI), color: S.mouth, matrix: tr(0.54, 0.45, 0, 0, Math.PI / 2, Math.PI) },
    ]);
    // tint the fluff with its vertical gradient (mergeGeoms wrote flat white for it)
    const ca = this.torso.geometry.attributes.color;
    for (let i = 0; i < cols.length / 3; i++) ca.setXYZ(i, cols[i * 3], cols[i * 3 + 1], cols[i * 3 + 2]);
    this.upper.add(this.torso);
    this.armF = this._arm(S.fur, S.furShade, -1);
    this.armB = this._arm(S.fur, S.furShade, 1);
    this.armF.scale.setScalar(0.8);
    this.armB.scale.setScalar(0.8);
    this.armF.position.set(0, 0.62, -0.5);
    this.armB.position.set(0, 0.62, 0.5);
    this.upper.add(this.armF, this.armB);
    this.head = this.upper;
    this.headTopY = 1.05;
  }

  // Springy antenna with a glowing bobble.
  _antenna(parent, color, x, y, z) {
    this.antenna = new THREE.Group();
    this.antenna.position.set(x, y, z);
    this.antenna.add(part([{ geo: cyl(0.015, 0.02, 0.3, 6), color: '#2b3350', matrix: at(0, 0.15, 0) }]));
    this.antenna.add(part([{ geo: sph(0.065), color, matrix: at(0, 0.32, 0) }], true));
    parent.add(this.antenna);
  }

  // Scarf: a chain of segments streaming behind (+z local = uphill), fluttering with speed.
  _buildScarf(S) {
    this.scarf = [];
    const anchor = new THREE.Group();
    const neckY = this.id === 'puff' ? 0.34 : this.id === 'bolt' ? 0.16 : 0.68;
    const neckR = this.id === 'puff' ? 0.5 : this.id === 'bolt' ? 0.38 : 0.2;
    anchor.position.set(-0.05, neckY, 0);
    anchor.rotation.y = -this.upper.rotation.y; // stream straight back, not with the shoulders
    this.upper.add(anchor);
    // wrap ring
    anchor.add(part([{ geo: new THREE.TorusGeometry(neckR, 0.07, 6, 18), color: S.scarf, matrix: tr(0, 0, 0, Math.PI / 2, 0, 0) }]));
    // tail hangs from the back of the neck
    let parent = new THREE.Group();
    parent.position.set(-neckR * 0.7, 0, neckR * 0.5);
    anchor.add(parent);
    const n = 6;
    for (let i = 0; i < n; i++) {
      const seg = new THREE.Group();
      const len = 0.14;
      seg.add(part([{ geo: box(0.05, 0.12, len), color: i % 2 ? S.scarf2 : S.scarf, matrix: at(0, 0, len / 2) }]));
      if (i > 0) seg.position.z = len;
      parent.add(seg);
      this.scarf.push(seg);
      parent = seg;
    }
    this.scarfAnchor = anchor;
  }

  _buildShadow() {
    const sc = document.createElement('canvas');
    sc.width = sc.height = 64;
    const g = sc.getContext('2d');
    const grd = g.createRadialGradient(32, 32, 2, 32, 32, 30);
    grd.addColorStop(0, 'rgba(10,20,40,0.5)');
    grd.addColorStop(1, 'rgba(10,20,40,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 64, 64);
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.7, 2.4),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false })
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.renderOrder = 2;
  }

  _buildSpray(scene) {
    const mk = (N, color, size) => {
      const pos = new Float32Array(N * 3).fill(-1e5);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const pts = new THREE.Points(g, new THREE.PointsMaterial({ color, size, map: Rider.dotTexture(), transparent: true, opacity: 0.9, alphaTest: 0.05, depthWrite: false }));
      pts.frustumCulled = false;
      scene.add(pts);
      return { N, pos, vel: new Float32Array(N * 3), life: new Float32Array(N), head: 0, pts, grav: 9 };
    };
    this.sprayP = mk(240, '#ffffff', 0.28);
    this.sparkP = mk(90, '#ffb347', 0.18);
    this.sparkP.grav = 14;
    this.spray = this.sprayP.pts; // back-compat for callers that touch rider.spray
  }

  // Shared soft round sprite for spray + sparks (one tiny canvas for every rider).
  static dotTexture() {
    if (Rider._dot) return Rider._dot;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const g = cv.getContext('2d');
    const grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.55, 'rgba(255,255,255,0.8)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 32, 32);
    Rider._dot = new THREE.CanvasTexture(cv);
    return Rider._dot;
  }

  _emitInto(P, pos, count, spread, up, life = 0.6) {
    for (let k = 0; k < count; k++) {
      const i = P.head;
      P.head = (P.head + 1) % P.N;
      P.pos[i * 3] = pos.x + (Math.random() - 0.5) * 0.5;
      P.pos[i * 3 + 1] = pos.y + 0.1;
      P.pos[i * 3 + 2] = pos.z + (Math.random() - 0.5) * 0.5;
      P.vel[i * 3] = (Math.random() - 0.5) * spread;
      P.vel[i * 3 + 1] = Math.random() * up;
      P.vel[i * 3 + 2] = (Math.random() - 0.5) * spread;
      P.life[i] = life + Math.random() * 0.4;
    }
  }

  emit(pos, count, spread = 2, up = 2.5) {
    this._emitInto(this.sprayP, pos, count, spread, up);
  }

  dispose(scene) {
    scene.remove(this.root, this.shadow, this.sprayP.pts, this.sparkP.pts);
    const kill = (o) => {
      o.traverse?.((m) => {
        m.geometry?.dispose?.();
        if (m.material?.map && m.material.map !== Rider._dot) m.material.map.dispose();
        m.material?.dispose?.();
      });
    };
    kill(this.root);
    kill(this.shadow);
    kill(this.sprayP.pts);
    kill(this.sparkP.pts);
  }

  // ---------- per-frame ----------
  update(dt, p) {
    const c = this.course;
    this.t += dt;
    const yaw = c.sample(p.s).yaw; // copy now: sample() returns a shared scratch object
    c.worldAt(p.s, p.x, p.y, this.root.position);
    const drift = Math.atan2(p.vx, Math.max(4, p.vs));
    this.root.rotation.set(0, -yaw - drift, 0);

    // slope pitch + carve roll
    const k = damp(10, dt);
    const slope = p.grounded ? (c.heightAt(p.s + 1, p.x) - c.heightAt(p.s - 1, p.x)) / 2 : 0;
    this.tilt.rotation.x += (Math.atan(slope) - this.tilt.rotation.x) * k;
    this.tilt.rotation.z += (-p.lean * 0.42 - this.tilt.rotation.z) * k;

    // takeoff / landing → squash & stretch impulses
    if (this.wasGrounded && !p.grounded) this.sqV += 2.2;
    if (!this.wasGrounded && p.grounded) this.sqV -= 2.5 + Math.min(4, p.airT * 1.6);
    this.wasGrounded = p.grounded;
    this.sqV += (1 - this.sq) * 180 * dt;
    this.sqV *= Math.exp(-11 * dt);
    this.sq += this.sqV * dt;
    const sq = Math.max(0.7, Math.min(1.25, this.sq));
    this.figure.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));

    // tricks / crash
    const t = p.trick;
    if (p.state === 'crash') {
      this.crashSpin += dt * 9;
      this.trick.rotation.set(this.crashSpin, this.crashSpin * 0.6, 0);
    } else {
      this.crashSpin = 0;
      if (p.grounded) {
        const rest = Math.round(this.trick.rotation.y / Math.PI) * Math.PI;
        this.trick.rotation.y += (rest - this.trick.rotation.y) * damp(14, dt);
        this.trick.rotation.x += (0 - this.trick.rotation.x) * damp(14, dt);
        this.trick.rotation.z = 0;
      } else {
        this.trick.rotation.y = -t.spin;
        this.trick.rotation.x = -t.flip;
      }
    }

    // boardslide pose while grinding (board + rider turn 90° across the rail)
    const grinding = !!p.grind;
    this.slide += ((grinding ? 1 : 0) - this.slide) * damp(12, dt);
    this.body.rotation.y = this.slide * Math.PI * 0.5;

    // pose
    const grab = !p.grounded && t.grabT > 0;
    const speedK = Math.min(1, p.vs / 40);
    const crouch = p.grounded ? 0.05 + Math.abs(p.lean) * 0.07 + speedK * 0.03 : grab ? 0.16 : 0.08;
    const bob = p.grounded && p.state === 'ride' ? Math.sin(this.t * (4 + speedK * 6)) * 0.012 * (1.2 - speedK) : 0;
    this.upper.position.y += (this._upperBase() - crouch + bob - this.upper.position.y) * damp(12, dt);

    // arms: balance when carving, wide when grinding, reach for the board on grabs
    const lean = p.lean;
    let fx = 0.35 + lean * 0.5, fz = -0.9 - Math.max(0, -lean) * 0.4;
    let bx = -0.35 + lean * 0.5, bz = 0.9 + Math.max(0, lean) * 0.4;
    if (grinding) {
      fz = -1.5;
      bz = 1.5;
      fx = 0.1;
      bx = -0.1;
    }
    if (grab) {
      fx = 0.75; // reach down to the toe edge
      fz = 0;
    }
    if (p.state === 'crash') {
      fx = Math.sin(this.t * 20) * 1.5;
      bx = Math.cos(this.t * 18) * 1.5;
      fz = -2;
      bz = 2;
    }
    if (!p.grounded && !grab && p.state !== 'crash') {
      fz -= 0.5;
      bz += 0.5; // arms up in the air
    }
    const ka = damp(10, dt);
    this.armF.rotation.x += (-fz * 0.9 - this.armF.rotation.x) * ka;
    this.armF.rotation.z += (fx - this.armF.rotation.z) * ka;
    this.armB.rotation.x += (-bz * 0.9 - this.armB.rotation.x) * ka;
    this.armB.rotation.z += (bx - this.armB.rotation.z) * ka;

    // head nods slightly into turns
    if (this.head !== this.upper) this.head.rotation.z += (lean * 0.12 - this.head.rotation.z) * k;

    // antenna spring: kicked by speed changes and landings
    if (this.antenna) {
      const acc = (p.vs - this.prevVs) / Math.max(dt, 1e-3);
      this.antV += (-this.antA * 120 - this.antV * 6 + acc * 0.02 + (this.sqV < -1 ? 3 : 0)) * dt;
      this.antA += this.antV * dt;
      this.antenna.rotation.z = Math.max(-0.8, Math.min(0.8, this.antA - lean * 0.2));
      this.antenna.rotation.x = Math.sin(this.t * 7) * 0.05 * speedK;
    }
    this.prevVs = p.vs;

    // scarf: trails uphill, flutters harder with speed
    const flutter = 0.15 + speedK * 0.5;
    const lift = 0.2 + speedK * 1.15 + (p.grounded ? 0 : 0.3);
    for (let i = 0; i < this.scarf.length; i++) {
      const seg = this.scarf[i];
      seg.rotation.x = (i === 0 ? Math.PI / 2 - lift : 0) + Math.sin(this.t * (9 + speedK * 8) - i * 0.9) * flutter * 0.45;
      seg.rotation.y = Math.sin(this.t * 6.3 - i * 1.1) * flutter * 0.25;
    }

    if (this.jet) this.jet.scale.y = 0.8 + Math.random() * 0.5 + (p.boosting ? 0.8 : 0);
    this.boardGlow.material.color.setScalar(p.boosting ? 1.8 : 1); // vertex colors carry the hue

    this.figure.visible = !(p.ghostT > 0 && Math.floor(p.ghostT * 12) % 2 === 0);

    // shadow on the surface below
    const gy = c.heightAt(p.s, p.x);
    c.worldAt(p.s, p.x, gy + 0.06, this.shadow.position);
    this.shadow.rotation.z = -yaw - drift;
    const hgt = Math.max(0, p.y - gy);
    const ss = Math.max(0.3, 1 - hgt * 0.06);
    this.shadow.scale.set(ss, ss, ss);
    this.shadow.material.opacity = ss;

    // particles
    if (p.grounded && p.state === 'ride' && !grinding) {
      const carve = Math.abs(p.vx) / (PHYS.latBase + PHYS.latPerSpeed * p.vs);
      const n = Math.floor(carve * 4 + (p.boosting ? 2 : 0) + Math.random());
      if (n > 0) this.emit(this.root.position, n, 2.5, 2 + carve * 2);
    }
    if (grinding) this._emitInto(this.sparkP, this.root.position, 3, 4, 3, 0.25);
    this._stepParticles(this.sprayP, dt);
    this._stepParticles(this.sparkP, dt);
  }

  _upperBase() {
    return this.id === 'puff' ? 0.2 : this.id === 'bolt' ? 0.36 : 0.45;
  }

  _stepParticles(P, dt) {
    for (let i = 0; i < P.N; i++) {
      if (P.life[i] <= 0) {
        P.pos[i * 3 + 1] = -1e5;
        continue;
      }
      P.life[i] -= dt;
      P.vel[i * 3 + 1] -= P.grav * dt;
      P.pos[i * 3] += P.vel[i * 3] * dt;
      P.pos[i * 3 + 1] += P.vel[i * 3 + 1] * dt;
      P.pos[i * 3 + 2] += P.vel[i * 3 + 2] * dt;
    }
    P.pts.geometry.attributes.position.needsUpdate = true;
  }
}
