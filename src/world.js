// Builds and animates everything visible except the rider: sky, lights, terrain zones,
// scenery, ramps, coins, rings, overhead spans, sky props, trail and snowfall.
//
// The course is cut into zones of CHUNK_ROWS rows (200 m). Each zone is one Group holding
// its terrain mesh, ice decals, ramp mesh, one merged mesh of structures/spans and one
// InstancedMesh per natural prop kind. Zones outside [s - BEHIND, s + AHEAD] are hidden,
// which keeps draw calls and triangles bounded on long mountains.
import { DS } from './course.js';
import { Batch, Kit, glowMaterial } from './kit.js';
import { INSTANCED, PropLibrary } from './props.js';
import { rampGeometry, rampMaterial } from './ramps.js';
import { bakeSpan, balloonGeo, blimpGeo, cabinGeo, droneGeo } from './spans.js';
import { CHUNK_ROWS, TerrainBuilder, buildBackdrop } from './terrain.js';
import { Snowfall, Trail } from './fx.js';
import { clamp } from './util.js';

const BEHIND = 60;
const col = (v) => (Array.isArray(v) ? v : new THREE.Color(v));

export class World {
  constructor(course, scene, renderer) {
    this.course = course;
    this.scene = scene;
    this.renderer = renderer;
    this.pal = Object.fromEntries(Object.entries(course.def.palette).map(([k, v]) => [k, col(v)]));
    this.root = new THREE.Group();
    scene.add(this.root);
    this.time = 0;
    this._v = new THREE.Vector3();
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._sc = new THREE.Vector3();
    this.night = ['night', 'aurora', 'space'].includes(course.def.sky);
    this.ahead = this.night ? 640 : 820;

    this._buildAtmosphere();
    this._buildZones();
    for (const o of buildBackdrop(course, this.pal)) this.root.add(o);
    this._buildCoins();
    this._buildRings();
    this._buildSkyProps();
    this.trail = new Trail(this.root, this.pal.trail ?? this.pal.shade);
    this.snow = new Snowfall(this.root, course.def.snowfall ?? 'snow', this.pal.horizon);
  }

  dispose() {
    this.scene.remove(this.root);
    const mats = new Set();
    this.root.traverse((o) => {
      o.geometry?.dispose?.();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m));
    });
    for (const m of mats) {
      m.envMap?.dispose?.();
      m.dispose();
    }
    this.lib.dispose();
    this.scene.fog = null;
  }

  // ---------- atmosphere ----------
  _buildAtmosphere() {
    const p = this.pal;
    const sky = this.course.def.sky;
    const night = this.night;
    this.scene.fog = new THREE.Fog(p.fog, night ? 90 : 150, night ? 640 : 840);
    this.renderer.setClearColor(p.fog);

    // sky light is the horizon colour pulled toward white so snow stays snow-coloured
    const hemi = new THREE.HemisphereLight(p.horizon.clone().lerp(new THREE.Color('#ffffff'), night ? 0.25 : 0.4), p.ground, night ? 1.6 : 2.1);
    const sun = new THREE.DirectionalLight(p.sun, night ? 1.2 : 2.9);
    sun.position.set(-0.6, 1, 0.35).normalize();
    this.root.add(hemi, sun);
    this.sunDir = sun.position.clone();

    const skyGeo = new THREE.SphereGeometry(1500, 32, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: p.skyTop },
        horizon: { value: p.horizon },
        sunCol: { value: p.sun },
        sunDir: { value: this.sunDir },
        time: { value: 0 },
        aurora: { value: sky === 'aurora' ? 1 : 0 },
        stars: { value: night ? 1 : 0 },
        planet: { value: sky === 'space' ? 1 : 0 },
        accent: { value: p.accent },
        accent2: { value: p.accent2 },
      },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 top, horizon, sunCol, sunDir, accent, accent2; uniform float time, aurora, stars, planet;
        varying vec3 vDir;
        float hash(vec3 p){ p = fract(p*0.3183099+.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
        void main(){
          vec3 d = normalize(vDir);
          float h = clamp(d.y, -1.0, 1.0);
          vec3 c = mix(horizon, top, pow(smoothstep(-0.02, 0.6, h), 0.7));
          float sd = max(dot(d, normalize(sunDir)), 0.0);
          c += sunCol * (pow(sd, 600.0) * 2.0 + pow(sd, 12.0) * 0.25);
          if (stars > 0.5) {
            vec3 q = floor(d * 380.0);
            float s = step(0.9975, hash(q)) * smoothstep(0.02, 0.25, h);
            c += vec3(s) * (0.6 + 0.4 * sin(time * 2.0 + hash(q + 3.0) * 30.0));
          }
          if (aurora > 0.5) {
            float band = sin(d.x * 6.0 + time * 0.25) * 0.08 + 0.38;
            float a = smoothstep(0.12, 0.0, abs(h - band)) * (0.55 + 0.45 * sin(d.x * 23.0 + time * 0.8 + d.z * 9.0));
            c += mix(accent, accent2, smoothstep(0.3, 0.5, h)) * a * 0.8;
          }
          if (planet > 0.5) {
            vec3 pc = normalize(vec3(0.45, 0.32, -0.83));
            float pd = acos(clamp(dot(d, pc), -1.0, 1.0));
            float body = smoothstep(0.205, 0.2, pd);
            float lit = clamp(dot(normalize(d - pc * 0.9), normalize(vec3(-0.6, 0.4, 0.3))) * 0.5 + 0.55, 0.0, 1.0);
            vec3 pcol = mix(vec3(0.85, 0.55, 0.35), vec3(0.95, 0.8, 0.6), 0.5 + 0.5 * sin(d.y * 60.0));
            c = mix(c, pcol * lit, body);
            float ring = abs(dot(normalize(cross(pc, vec3(0.2, 1.0, 0.1))), d - pc));
            float ringMask = smoothstep(0.012, 0.0, ring) * smoothstep(0.24, 0.26, pd) * smoothstep(0.42, 0.38, pd);
            c += vec3(0.8, 0.7, 0.55) * ringMask * 0.7 * (1.0 - body);
          }
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(skyGeo, skyMat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.root.add(this.sky);
  }

  // ---------- zones ----------
  _buildZones() {
    const c = this.course;
    const pal = this.pal;
    const tb = new TerrainBuilder(c, pal);
    this.lib = new PropLibrary(pal, c.def.seed);
    this.propMat = glowMaterial({ flatShading: true });
    this.rampMat = rampMaterial();
    const zl = CHUNK_ROWS * DS;
    const nz = Math.ceil((c.n - 1) / CHUNK_ROWS);
    this.zones = [];
    for (let z = 0; z < nz; z++) {
      const r0 = z * CHUNK_ROWS;
      const r1 = Math.min(c.n - 1, r0 + CHUNK_ROWS);
      const group = new THREE.Group();
      this.root.add(group);
      this.zones.push({ s0: r0 * DS, s1: r1 * DS, r0, r1, group, inst: new Map(), batch: new Kit(), ramps: [], ice: [] });
    }
    const zoneOf = (s) => this.zones[clamp(Math.floor(s / zl), 0, nz - 1)];

    // scenery props + in-channel obstacles
    const place = (kind, s, x, rot, scale, sink = 0.15) => {
      const zn = zoneOf(s);
      const sc = clamp(s, 0, c.length);
      const f = c.sample(sc);
      const r = (this.lib.get(kind).boundingSphere?.radius ?? 2) * 0.45 * scale;
      // sit on the lowest nearby ground so nothing floats on slopes
      let gy = c.terrainHeightAt(sc, x);
      if (!INSTANCED.has(kind) && r > 1.5) {
        for (const [ds, dx] of [[r, 0], [-r, 0], [0, r], [0, -r]]) gy = Math.min(gy, c.terrainHeightAt(clamp(sc + ds, 0, c.length), x + dx));
      }
      const pos = c.worldAt(sc, x, gy - sink * scale, new THREE.Vector3());
      const m = new THREE.Matrix4().compose(pos, this._q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -f.yaw + rot), this._sc.set(scale, scale, scale));
      if (INSTANCED.has(kind)) {
        if (!zn.inst.has(kind)) zn.inst.set(kind, []);
        zn.inst.get(kind).push(m);
      } else zn.batch.addBaked(this.lib.get(kind), m);
    };
    for (const q of c.props) place(q.kind, q.s, q.x, q.rot ?? 0, q.scale ?? 1);
    for (const o of c.obstacles) {
      if (o.kind === 'tree') place('pine', o.s, o.x, o.s, 1.2, 0.1);
      else if (o.kind === 'rock') place('boulder', o.s, o.x, o.s, o.r * 1.05, 0.1);
      else if (o.kind === 'pole') place('gatePole', o.s, o.x, 0, 1, 0);
      else if (o.kind === 'spire') place('spire', o.s, o.x, o.s, 1, 0);
    }
    // overhead spans + gates
    this.gondolas = [];
    for (const sp of c.spans) {
      const zn = zoneOf(sp.s);
      const lines = bakeSpan(zn.batch, c, sp, pal);
      if (sp.kind === 'gondola' && lines) this.gondolas.push({ zone: zn, lines, speed: 2.2, phase: sp.s });
    }
    for (const r of c.ramps) zoneOf(r.s).ramps.push(r);
    for (const q of c.ice) zoneOf(q.s).ice.push(q);

    for (const zn of this.zones) {
      zn.group.add(tb.chunkMesh(zn.r0, zn.r1));
      const ice = tb.iceMesh(zn.ice);
      if (ice) zn.group.add(ice);
      const rg = rampGeometry(c, zn.ramps, pal);
      if (rg) zn.group.add(new THREE.Mesh(rg, this.rampMat));
      if (zn.batch.pos.length) zn.group.add(new THREE.Mesh(zn.batch.geometry(), this.propMat));
      for (const [kind, list] of zn.inst) {
        const im = new THREE.InstancedMesh(this.lib.get(kind), this.propMat, list.length);
        list.forEach((m, i) => im.setMatrixAt(i, m));
        im.computeBoundingSphere();
        zn.group.add(im);
      }
      zn.batch = null;
    }
  }

  // ---------- coins ----------
  _buildCoins() {
    const c = this.course;
    const geo = new THREE.CylinderGeometry(0.55, 0.55, 0.13, 12);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.MeshLambertMaterial({ color: '#ffcf3a', emissive: '#d88a00', emissiveIntensity: 0.6 });
    this.coinMesh = new THREE.InstancedMesh(geo, mat, Math.max(1, c.coins.length));
    this.coinMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.coinPos = c.coins.map((q) => c.worldAt(q.s, q.x, c.terrainHeightAt(q.s, q.x) + q.yOff));
    this.coinPop = new Float32Array(c.coins.length);
    this.coinMesh.count = 0;
    this.coinMesh.frustumCulled = false;
    this.root.add(this.coinMesh);
    this.coinLo = 0;
  }

  _buildRings() {
    const c = this.course;
    this.ringMeshes = [];
    const geo = new THREE.TorusGeometry(2.6, 0.22, 8, 28);
    for (const r of c.rings) {
      const mat = new THREE.MeshBasicMaterial({ color: this.pal.accent2, transparent: true, opacity: 0.9 });
      const m = new THREE.Mesh(geo, mat);
      m.position.copy(c.worldAt(r.s, r.x, c.terrainHeightAt(r.s, r.x) + r.yOff));
      m.rotation.y = -c.sample(r.s).yaw;
      m.userData.ring = r;
      this.root.add(m);
      this.ringMeshes.push(m);
    }
  }

  // ---------- animated sky props + gondola cabins ----------
  _buildSkyProps() {
    const c = this.course;
    const pal = this.pal;
    this.skyGroups = [];
    const by = {};
    for (const q of c.sky) (by[q.kind] ??= []).push(q);
    const mk = (geo, list, fn) => {
      const im = new THREE.InstancedMesh(geo, this.propMat, list.length);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      this.root.add(im);
      this.skyGroups.push({ im, list, fn });
    };
    if (by.balloon) {
      for (let v = 0; v < 2; v++) {
        const list = by.balloon.filter((q) => q.v % 2 === v);
        if (list.length) mk(balloonGeo(pal, v + (c.def.seed % 3)), list, 'balloon');
      }
    }
    if (by.blimp) mk(blimpGeo(pal), by.blimp, 'blimp');
    if (by.drone) mk(droneGeo(pal), by.drone, 'drone');
    for (const q of c.sky) {
      const f = c.sample(q.s);
      q.base = c.worldAt(q.s, q.x, f.py + q.h, new THREE.Vector3());
      q.yaw = f.yaw;
    }
    // gondola cabins: one InstancedMesh for all lines, slots filled per frame
    const cab = cabinGeo(pal);
    let n = 0;
    for (const g of this.gondolas) {
      g.cabins = 5;
      n += g.cabins * 2;
    }
    this.cabinMesh = new THREE.InstancedMesh(cab, this.propMat, Math.max(1, n));
    this.cabinMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.cabinMesh.frustumCulled = false;
    this.cabinMesh.count = 0;
    this.root.add(this.cabinMesh);
    for (const g of this.gondolas) {
      g.len = g.lines.map((pts) => {
        let L = 0;
        const acc = [0];
        for (let i = 1; i < pts.length; i++) acc.push((L += pts[i].distanceTo(pts[i - 1])));
        return acc;
      });
    }
  }

  _alongLine(pts, acc, d, out) {
    const L = acc[acc.length - 1];
    d = ((d % L) + L) % L;
    let i = 1;
    while (i < acc.length - 1 && acc[i] < d) i++;
    const t = (d - acc[i - 1]) / Math.max(1e-6, acc[i] - acc[i - 1]);
    return out.lerpVectors(pts[i - 1], pts[i], t);
  }

  // ---------- per-frame ----------
  update(dt, player, camera) {
    this.time += dt;
    const t = this.time;
    this.sky.position.copy(camera.position);
    this.sky.material.uniforms.time.value = t;
    const c = this.course;
    const ps = player.s;

    for (const zn of this.zones) zn.group.visible = zn.s1 > ps - BEHIND && zn.s0 < ps + this.ahead;

    // coins in a moving window; sorted by s so the window is contiguous
    const coins = c.coins;
    const s0 = ps - 3;
    const s1 = ps + Math.min(this.ahead, 420);
    while (this.coinLo > 0 && coins[this.coinLo - 1].s >= s0) this.coinLo--;
    while (this.coinLo < coins.length && coins[this.coinLo].s < s0) this.coinLo++;
    let n = 0;
    const rot = t * 3;
    for (let i = this.coinLo; i < coins.length && coins[i].s <= s1; i++) {
      const q = coins[i];
      const pp = this.coinPos[i];
      let scale = 1;
      let lift = Math.sin(t * 3 + q.s) * 0.12;
      if (q.taken) {
        this.coinPop[i] += dt;
        const k = this.coinPop[i];
        if (k > 0.3) continue;
        scale = Math.max(0, 1 - k * 4);
        lift += k * 6;
      }
      this._q.setFromEuler(this._e.set(0, rot + q.s * 0.1, 0));
      this._m.compose(this._v.set(pp.x, pp.y + lift, pp.z), this._q, this._sc.set(scale, scale, scale));
      this.coinMesh.setMatrixAt(n++, this._m);
    }
    this.coinMesh.count = n;
    this.coinMesh.instanceMatrix.needsUpdate = true;

    for (const m of this.ringMeshes) {
      const r = m.userData.ring;
      m.visible = r.s > ps - 30 && r.s < ps + this.ahead;
      if (!m.visible) continue;
      if (r.taken) {
        m.scale.multiplyScalar(1 + dt * 3);
        m.material.opacity = Math.max(0, m.material.opacity - dt * 2);
      } else m.rotation.z += dt * 1.5;
    }

    // sky props drift and bob (cheap: a few dozen matrices)
    for (const g of this.skyGroups) {
      g.list.forEach((q, i) => {
        let x = q.base.x;
        let y = q.base.y;
        let z = q.base.z;
        let yaw = -q.yaw;
        if (g.fn === 'balloon') {
          y += Math.sin(t * 0.3 + q.phase) * 2.5;
          x += Math.sin(t * 0.05 + q.phase) * 10;
          yaw += t * 0.05 + q.phase;
        } else if (g.fn === 'blimp') {
          const d = ((t * 4 + q.phase * 60) % 600) - 300;
          z += Math.cos(q.yaw) * d;
          x -= Math.sin(q.yaw) * d;
          yaw = -q.yaw + Math.PI;
        } else {
          y += Math.sin(t * 2.1 + q.phase) * 0.6;
          x += Math.sin(t * 0.6 + q.phase) * 4;
          z += Math.cos(t * 0.5 + q.phase * 2) * 4;
          yaw += t * 0.4;
        }
        this._q.setFromEuler(this._e.set(0, yaw, g.fn === 'drone' ? Math.sin(t * 1.3 + q.phase) * 0.15 : 0));
        this._m.compose(this._v.set(x, y, z), this._q, this._sc.set(1, 1, 1));
        g.im.setMatrixAt(i, this._m);
      });
      g.im.instanceMatrix.needsUpdate = true;
    }
    let k = 0;
    for (const g of this.gondolas) {
      if (!g.zone.group.visible) continue;
      g.lines.forEach((pts, li) => {
        const acc = g.len[li];
        const L = acc[acc.length - 1];
        const dir = li ? 1 : -1;
        for (let j = 0; j < g.cabins; j++) {
          const d = dir * t * g.speed + (j / g.cabins) * L + g.phase;
          this._alongLine(pts, acc, d, this._v);
          this._m.makeRotationY(Math.atan2(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].z - pts[0].z));
          this._m.setPosition(this._v.x, this._v.y + Math.sin(t * 1.5 + j) * 0.05, this._v.z);
          this.cabinMesh.setMatrixAt(k++, this._m);
        }
      });
    }
    this.cabinMesh.count = k;
    this.cabinMesh.instanceMatrix.needsUpdate = true;

    this.trail.update(player, c);
    this.snow.update(dt, camera, this.renderer);
  }
}
