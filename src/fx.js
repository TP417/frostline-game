// Visual effects that follow the rider / camera: the board's rut trail and falling
// snow / ash / dust. Both are single draw calls.
import { clamp } from './util.js';

// Soft-edged ribbon left behind the board, fading over FADE metres. Ring buffer of
// segments; each segment owns its 6 vertices (left / centre / right, previous + current),
// so air gaps and the ring wrap never connect.
const SEG = 0.5;
const N = 200;
const FADE = 90;
const HALF = 0.34;

export class Trail {
  constructor(scene, color) {
    this.scene = scene;
    const pos = new Float32Array(N * 6 * 3);
    const col = new Float32Array(N * 6 * 4);
    const idx = [];
    for (let i = 0; i < N; i++) {
      const b = i * 6;
      // prev L,C,R = b, b+1, b+2 ; cur L,C,R = b+3, b+4, b+5
      idx.push(b, b + 1, b + 3, b + 1, b + 4, b + 3, b + 1, b + 2, b + 4, b + 2, b + 5, b + 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(idx);
    this.geo = g;
    this.pos = pos;
    this.col = col;
    this.born = new Float32Array(N).fill(-1e9);
    this.color = new THREE.Color(color);
    this.mesh = new THREE.Mesh(
      g,
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 })
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    scene.add(this.mesh);
    this.reset();
  }

  reset() {
    this.head = 0;
    this.travel = 0;
    this.lastS = null;
    this.prev = null;
    this.born.fill(-1e9);
    this.col.fill(0);
    this.geo.attributes.color.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mesh.material.dispose();
  }

  _point(course, s, x, yaw) {
    const y = course.heightAt(s, x) + 0.035;
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const p = course.worldAt(s, x, y, new THREE.Vector3());
    return [p.x - c * HALF, course.heightAt(s, x - HALF) + 0.035, p.z - sn * HALF, p.x, y, p.z, p.x + c * HALF, course.heightAt(s, x + HALF) + 0.035, p.z + sn * HALF];
  }

  update(p, course) {
    const onSnow = p.grounded && (p.state === 'ride' || p.state === 'finished') && !p.grind;
    // a jump in position (restart, headless simulate) must not draw a long streak
    if (this.lastS !== null && Math.abs(p.s - this.lastS) > 4) {
      this.prev = null;
      this.lastS = p.s;
    }
    if (!onSnow) {
      this.prev = null;
    } else if (this.lastS === null || p.s - this.lastS >= SEG || !this.prev) {
      const yaw = course.sample(p.s).yaw + Math.atan2(p.vx, Math.max(4, p.vs));
      const pt = this._point(course, p.s, p.x, yaw);
      if (this.prev) {
        const i = this.head;
        this.head = (this.head + 1) % N;
        this.pos.set(this.prev, i * 18);
        this.pos.set(pt, i * 18 + 9);
        this.born[i] = this.travel;
      }
      this.prev = pt;
      this.travel += this.lastS === null ? 0 : Math.max(0, p.s - this.lastS);
      this.lastS = p.s;
    }
    if (!onSnow) this.lastS = p.s;
    // fade by distance travelled since each segment was laid
    const c = this.color;
    for (let i = 0; i < N; i++) {
      const age = this.travel - this.born[i];
      const a = age > FADE ? 0 : 0.78 * (1 - age / FADE) * clamp(age * 2 + 0.3, 0, 1);
      const o = i * 24;
      for (let v = 0; v < 6; v++) {
        const centre = v === 1 || v === 4;
        this.col[o + v * 4] = c.r;
        this.col[o + v * 4 + 1] = c.g;
        this.col[o + v * 4 + 2] = c.b;
        this.col[o + v * 4 + 3] = centre ? a : a * 0.22;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }
}

// GPU-animated particles in a box that wraps around the camera (they stay put in the world,
// so riding through them reads as speed).
const FALL = {
  snow: { n: 900, color: '#ffffff', size: 0.16, fall: [0.6, -2.2, 0.3], swirl: 0.9, opacity: 0.9, add: false },
  ash: { n: 650, color: '#ffab5e', size: 0.14, fall: [0.4, -0.7, 0.2], swirl: 1.6, opacity: 0.95, add: true },
  dust: { n: 240, color: '#c9d2e4', size: 0.09, fall: [0.2, -0.25, 0.1], swirl: 0.4, opacity: 0.6, add: false },
};

export class Snowfall {
  constructor(scene, type = 'snow', tint) {
    const cfg = FALL[type] ?? FALL.snow;
    this.scene = scene;
    const n = cfg.n;
    const base = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      base[i * 3] = Math.random();
      base[i * 3 + 1] = Math.random();
      base[i * 3 + 2] = Math.random();
      seed[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(base, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    const color = new THREE.Color(cfg.color);
    if (tint) color.lerp(new THREE.Color(tint), 0.15);
    this.uniforms = {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uBox: { value: new THREE.Vector3(60, 34, 60) },
      uFall: { value: new THREE.Vector3(...cfg.fall) },
      uSwirl: { value: cfg.swirl },
      uSize: { value: cfg.size },
      uScale: { value: 400 },
      uColor: { value: color },
      uOpacity: { value: cfg.opacity },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: cfg.add ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: `
        attribute float aSeed;
        uniform float uTime, uSwirl, uSize, uScale;
        uniform vec3 uCam, uBox, uFall;
        varying float vA;
        void main() {
          vec3 p = position * uBox + uFall * uTime * (0.7 + 0.6 * aSeed);
          p.x += sin(uTime * 0.9 + aSeed * 40.0) * uSwirl;
          p.z += cos(uTime * 0.7 + aSeed * 23.0) * uSwirl;
          p = mod(p - uCam + uBox * 0.5, uBox) - uBox * 0.5 + uCam;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(uSize * (0.6 + aSeed * 0.9) * uScale / -mv.z, 1.0, 40.0);
          gl_Position = projectionMatrix * mv;
          float d = length(p - uCam);
          vA = smoothstep(uBox.x * 0.5, uBox.x * 0.25, d) * smoothstep(0.8, 3.0, -mv.z);
        }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uOpacity;
        varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.12, d) * vA * uOpacity;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor, a);
        }`,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);
  }

  update(dt, camera, renderer) {
    this.uniforms.uTime.value += dt;
    this.uniforms.uCam.value.copy(camera.position);
    this.uniforms.uScale.value = renderer.domElement.height * 0.5;
  }

  dispose() {
    this.scene.remove(this.points);
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
