// Touch + mouse + keyboard. Produces { steer, boost, actions[] } each frame.
// Touch: drag anywhere = floating steering stick; tap / flick = actions; boost button = hold.
import { clamp } from './util.js';

export class Input {
  constructor(el, boostBtn) {
    this.el = el;
    this.steer = 0;
    this.keySteer = 0;
    this.touchSteer = 0;
    this.boostTouch = false;
    this.boostKey = false;
    this.queue = [];
    this.pointers = new Map();
    this.enabled = true;
    this.autopilot = null; // function(): {steer, boost, actions} or null
    this._bindPointer();
    this._bindKeys();
    this._bindBoost(boostBtn);
  }

  _bindPointer() {
    const el = this.el;
    const W = () => Math.max(320, window.innerWidth);
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      el.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { x0: e.clientX, y0: e.clientY, ax: e.clientX, x: e.clientX, y: e.clientY, t0: performance.now(), moved: 0 });
    });
    el.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      p.moved = Math.max(p.moved, Math.hypot(e.clientX - p.x0, e.clientY - p.y0));
      p.x = e.clientX;
      p.y = e.clientY;
      // floating anchor: never more than `range` away, so reversing is instant
      const range = W() * 0.17;
      if (p.x - p.ax > range) p.ax = p.x - range;
      if (p.ax - p.x > range) p.ax = p.x + range;
      this.touchSteer = clamp((p.x - p.ax) / range, -1, 1);
    });
    const end = (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      this.pointers.delete(e.pointerId);
      const dt = performance.now() - p.t0;
      const dx = e.clientX - p.x0;
      const dy = e.clientY - p.y0;
      const dist = Math.hypot(dx, dy);
      if (dt < 260 && dist > 30) {
        if (Math.abs(dy) > Math.abs(dx)) this.queue.push(dy < 0 ? 'up' : 'down');
        else this.queue.push(dx < 0 ? 'left' : 'right');
      } else if (dt < 300 && p.moved < 14) {
        this.queue.push('jump');
      }
      if (this.pointers.size === 0) this.touchSteer = 0;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    // iOS: stop page scroll / zoom gestures on the play surface
    el.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    el.addEventListener('gesturestart', (e) => e.preventDefault());
  }

  _bindKeys() {
    const down = new Set();
    const upd = () => {
      this.keySteer = (down.has('right') ? 1 : 0) - (down.has('left') ? 1 : 0);
      this.boostKey = down.has('boost');
    };
    const map = (k) =>
      ({ ArrowLeft: 'left', a: 'left', A: 'left', ArrowRight: 'right', d: 'right', D: 'right', ArrowUp: 'up', w: 'up', W: 'up', ArrowDown: 'down', s: 'down', S: 'down', ' ': 'jump', Shift: 'boost', b: 'boost', B: 'boost' })[k];
    window.addEventListener('keydown', (e) => {
      const m = map(e.key);
      if (!m) return;
      e.preventDefault();
      if (!down.has(m) && m !== 'boost') this.queue.push(m);
      down.add(m);
      upd();
    });
    window.addEventListener('keyup', (e) => {
      const m = map(e.key);
      if (!m) return;
      down.delete(m);
      upd();
    });
    window.addEventListener('blur', () => {
      down.clear();
      upd();
    });
  }

  _bindBoost(btn) {
    if (!btn) return;
    const on = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.boostTouch = true;
      btn.classList.add('on');
    };
    const off = (e) => {
      e.preventDefault?.();
      this.boostTouch = false;
      btn.classList.remove('on');
    };
    btn.addEventListener('pointerdown', on);
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointercancel', off);
    btn.addEventListener('pointerleave', off);
  }

  // Called once per rendered frame.
  poll() {
    if (this.autopilot) {
      const a = this.autopilot();
      this.queue.length = 0;
      return a;
    }
    const actions = this.enabled ? this.queue.splice(0) : (this.queue.length = 0, []);
    // keyboard steer is ramped so it feels analog
    const target = this.keySteer !== 0 ? this.keySteer : this.touchSteer;
    this.steer += (target - this.steer) * (this.keySteer !== 0 ? 0.25 : 0.6);
    return { steer: this.enabled ? this.steer : 0, boost: this.enabled && (this.boostTouch || this.boostKey), actions };
  }

  clear() {
    this.queue.length = 0;
    this.touchSteer = 0;
    this.steer = 0;
    this.pointers.clear();
  }
}

// Simple bot: steers toward upcoming coins, dodges obstacles, does tricks in big air.
export function makeAutopilot(game) {
  let trickCd = 0;
  return () => {
    const p = game.player;
    const c = game.course;
    if (!p) return { steer: 0, boost: false, actions: [] };
    let targetX = 0;
    let best = Infinity;
    for (let ds = 6; ds < 60; ds += 10) {
      const b = c.bucketAt(c.coinBuckets, p.s + ds);
      for (const coin of b) {
        if (coin.taken || coin.s < p.s + 3) continue;
        const d = coin.s - p.s;
        if (d < best) {
          best = d;
          targetX = coin.x;
        }
      }
      if (best < Infinity) break;
    }
    // dodge obstacles straight ahead
    for (let ds = 4; ds < 40; ds += 8) {
      for (const o of c.bucketAt(c.obstacleBuckets, p.s + ds)) {
        if (o.s < p.s) continue;
        if (Math.abs(o.x - targetX) < o.r + 1.6) targetX = o.x + (targetX >= o.x ? 1 : -1) * (o.r + 2.5);
      }
    }
    const steer = clamp((targetX - p.x) / 4, -1, 1);
    const actions = [];
    trickCd -= 1 / 60;
    if (!p.grounded && p.airT > 0.15 && trickCd <= 0 && p.vy > -2) {
      actions.push(['left', 'right', 'up', 'down'][Math.floor(Math.random() * 4)]);
      trickCd = 0.9;
    }
    return { steer, boost: p.boost > 60, actions };
  };
}
