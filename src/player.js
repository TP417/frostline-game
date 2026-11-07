// Rider simulation in course coordinates. Pure logic (no THREE objects) so it can be
// stepped headless by tests. Emits events through `this.events` (array, drained by game).
//
// Mechanics: carving + banks, slope gravity, launches off convex lips, ollies, air tricks
// (spin/flip/grab) with landing checks, crashes + ghost recovery, boost, ice (less grip,
// more glide), speed pads, power-ups (magnet / shield / double coins), rail grinding,
// moving hazards, near-miss bonuses, airtime coins and tunnel ceilings.
//
// Course data read here (all optional, guarded): rails/railBuckets, powerups/powerupBuckets,
// pads/padBuckets, movers + moverAt(m,t), iceAt(s,x), roofAt(s).
import { PHYS } from './physics.js';
import { Course } from './course.js';
import { clamp } from './util.js';

const GRABS = ['Method', 'Indy', 'Mute', 'Stalefish', 'Tail Grab', 'Nose Grab', 'Melon', 'Japan'];
const SPIN_NAMES = { 180: '180', 360: '360', 540: '540', 720: '720', 900: '900', 1080: '1080', 1260: '1260', 1440: '1440' };
const POWER_TIME = 8;
const MAGNET_R = 7;
const NEAR_MISS = 2.1; // metres of clearance beyond contact that still counts as a near miss
const EMPTY = [];
const STEP_UP = 0.3; // a single-step rise bigger than this is climbing a face, not a lip
const LAUNCH_MAX = 24; // m/s cap on lip launches (keeps mega-kickers big but sane)

export class Player {
  constructor(course) {
    this.course = course;
    this.events = [];
    this.reset();
  }

  reset() {
    const c = this.course;
    this.s = 6;
    this.x = 0;
    this.y = c.heightAt(this.s, 0);
    this.vs = PHYS.startSpeed;
    this.vx = 0;
    this.grounded = true;
    this.vy = this._groundVy();
    this.state = 'ride'; // ride | crash | finished
    this.crashT = 0;
    this.ghostT = 0;
    this.airT = 0;
    this.boost = 30;
    this.boosting = false;
    this.coins = 0;
    this.airCoins = 0;
    this.score = 0;
    this.combo = 1;
    this.comboT = 0;
    this.bestTrick = null;
    this.time = 0;
    this.finished = false;
    this.lean = 0;
    this.distance = 0;
    this.grind = null;
    this.launchKind = 'terrain';
    this.grindT = 0;
    this.grindPts = 0;
    this.grindCd = 0;
    this.onIce = 0;
    this.onPad = false;
    this._lastPad = null;
    this.power = { magnet: 0, double: 0, shield: false };
    this.nearMisses = 0;
    this.course.movers?.forEach((m) => (m._missed = false));
    this._resetTrick();
  }

  _resetTrick() {
    this.trick = { spin: 0, spinTarget: 0, flip: 0, flipTarget: 0, grabT: 0, grabTotal: 0, grabName: null, any: false };
  }

  // input: { steer [-1..1], boost bool, actions: ['jump'|'left'|'right'|'down'|'up'] }
  update(dt, input) {
    const c = this.course;
    const g = c.gravity;
    if (this.state === 'finished') {
      // coast + brake after the line
      this.grind = null;
      this.vs = Math.max(0, this.vs - 14 * dt);
      this.s = Math.min(c.length - 2, this.s + this.vs * dt);
      this.x += (0 - this.x) * Math.min(1, dt * 1.5);
      this.y = c.heightAt(this.s, this.x);
      this.vy = this._groundVy();
      this.grounded = true;
      return;
    }
    this.time += dt;
    if (this.ghostT > 0) this.ghostT -= dt;
    if (this.grindCd > 0) this.grindCd -= dt;
    if (this.comboT > 0) {
      this.comboT -= dt;
      if (this.comboT <= 0) this.combo = 1;
    }
    if (this.power.magnet > 0) this.power.magnet = Math.max(0, this.power.magnet - dt);
    if (this.power.double > 0) this.power.double = Math.max(0, this.power.double - dt);

    if (this.state === 'crash') {
      this.crashT -= dt;
      this.vs = Math.max(4, this.vs - 18 * dt);
      this.s += this.vs * dt;
      this.x = clamp(this.x + this.vx * dt, -this._hw() * 0.8, this._hw() * 0.8);
      this.vx *= 1 - Math.min(1, dt * 3);
      const gyc = c.heightAt(this.s, this.x);
      if (this.y > gyc + 0.05) {
        // hit something in the air: tumble down instead of snapping to the snow
        this.vy -= g * dt;
        this.y = Math.max(gyc, this.y + this.vy * dt);
        this.grounded = false;
      } else {
        this.y = gyc;
        this.vy = this._groundVy();
        this.grounded = true;
      }
      if (this.crashT <= 0 && this.grounded) {
        this.state = 'ride';
        this.ghostT = PHYS.ghostTime;
        this.vs = Math.max(this.vs, PHYS.minSpeed + 2);
      }
      this._checkFinish();
      return;
    }

    const steer = clamp(input.steer, -1, 1);
    this.boosting = !!input.boost && this.boost > 0.5;
    if (this.boosting) this.boost = Math.max(0, this.boost - 24 * dt);

    if (this.grind) {
      this._updateGrind(dt, input, steer);
      this._collect(this.s - this.vs * dt);
      this._checkFinish();
      return;
    }

    for (const a of input.actions) this._action(a, steer);

    const hw = this._hw();
    const latMax = PHYS.latBase + PHYS.latPerSpeed * this.vs;
    this.onIce = c.iceAt ? c.iceAt(this.s, this.x) : 0;
    const ice = this.grounded ? this.onIce : 0;

    if (this.grounded) {
      // slope along s from the actual surface (ramps + bumps included)
      const h1 = c.heightAt(this.s + 0.8, this.x);
      const h0 = c.heightAt(this.s - 0.8, this.x);
      const slope = (h1 - h0) / 1.6;
      const sinA = -slope / Math.sqrt(1 + slope * slope);
      let a = g * sinA - PHYS.mu * g * (1 - 0.8 * ice) - PHYS.drag * this.vs * this.vs * (1 - 0.25 * ice);
      a -= PHYS.carveDrag * (1 - 0.6 * ice) * Math.abs(this.vx) / latMax;
      a += ice * 1.2; // glide
      if (this.boosting && this.vs < PHYS.boostMaxSpeed) a += PHYS.boostAccel;
      this.vs = Math.max(PHYS.minSpeed, this.vs + a * dt);

      // lateral: steer toward target (sluggish on ice), banks push back toward center
      const dhdx = (Course.bankHeight(this.x + 0.4, hw, 1) - Course.bankHeight(this.x - 0.4, hw, 1)) / 0.8;
      this.vx += (steer * latMax - this.vx) * Math.min(1, PHYS.latResp * (1 - 0.65 * ice) * dt);
      this.vx -= g * dhdx * PHYS.bankPush * dt;
      this._checkPads();
    } else {
      this.vs = Math.max(PHYS.minSpeed * 0.8, this.vs - PHYS.drag * this.vs * this.vs * 0.6 * dt);
      if (this.boosting && this.vs < PHYS.boostMaxSpeed) this.vs += PHYS.boostAccel * 0.4 * dt;
      this.vx += (steer * latMax * 0.7 - this.vx) * Math.min(1, PHYS.airLatResp * dt);
    }

    // integrate horizontal
    const prevS = this.s;
    this.s += this.vs * dt;
    this.distance += this.vs * dt;
    this.x += this.vx * dt;
    const lim = hw;
    if (this.x > lim) {
      this.x = lim;
      if (this.vx > 0) this.vx = -this.vx * 0.2;
    } else if (this.x < -lim) {
      this.x = -lim;
      if (this.vx < 0) this.vx = -this.vx * 0.2;
    }

    // vertical
    const gy = c.heightAt(this.s, this.x);
    if (this.grounded) {
      // Launch test from the ALONG-TRACK profile only: the vertical acceleration needed to
      // stay glued is v²·Δslope/Δs. Carving sideways over shoulders, banks or a ramp's side
      // keeps you glued (no lateral rocket launches), and stepping up a vertical face just
      // puts you on top of it.
      const slBack = (c.heightAt(prevS, this.x) - c.heightAt(prevS - 0.6, this.x)) / 0.6;
      const slAhead = (c.heightAt(this.s + 0.6, this.x) - gy) / 0.6;
      const need = (this.vs * this.vs * (slAhead - slBack)) / (this.s - prevS + 0.6);
      const launchG = PHYS.launchAccel * (1 + Math.max(0, this.vs - 35) / 25); // rollers don't pop at boost speed
      if (need < -g * launchG && gy - this.y < STEP_UP) {
        const kind = c.rampHeightAt(prevS, this.x) > 0.05 ? 'ramp' : 'terrain';
        this._takeoff(Math.min(LAUNCH_MAX, this.vs * slBack), kind);
        this.y += this.vy * dt;
      } else {
        this.vy = this.vs * slAhead;
        this.y = gy;
        this._tryLowRail(prevS);
      }
    } else {
      this.vy -= g * dt;
      this.y += this.vy * dt;
      this.airT += dt;
      this._updateTrick(dt);
      this._clampRoof();
      if (!this._tryRailSnap()) {
        if (this.y <= gy) this._land(gy);
      }
    }

    this.lean += (steer * (this.grounded ? 1 : 0.4) - this.lean) * Math.min(1, dt * 8);
    this._collide(prevS);
    this._collect(prevS);
    this._checkFinish();
  }

  _hw() {
    return this.course.sample(this.s).hw;
  }

  // Vertical velocity of a rider glued to the surface at the current velocity.
  _groundVy() {
    const c = this.course;
    // Gradients are clamped so a sample straddling a ramp edge can't report a cliff.
    const dhds = clamp(c.heightAt(this.s + 0.5, this.x) - c.heightAt(this.s - 0.5, this.x), -1.2, 0.8);
    const dhdx = clamp((c.heightAt(this.s, this.x + 0.25) - c.heightAt(this.s, this.x - 0.25)) * 2, -1.5, 1.5);
    return this.vs * dhds + this.vx * dhdx;
  }

  _action(a, steer = 0) {
    if (this.grounded) {
      if (a === 'jump' || a === 'up') {
        this._takeoff(Math.min(LAUNCH_MAX, this.vy + PHYS.jumpV * Math.sqrt(this.course.gravity / PHYS.G)), 'ollie');
        this.events.push({ type: 'ollie' });
      }
      return;
    }
    const t = this.trick;
    if (a === 'left') {
      t.spinTarget -= Math.PI;
      t.any = true;
    } else if (a === 'right') {
      t.spinTarget += Math.PI;
      t.any = true;
    } else if (a === 'down') {
      t.flipTarget += Math.PI * 2;
      t.any = true;
    } else if (a === 'up' || a === 'jump') {
      t.grabT = 0.65;
      if (!t.grabName) t.grabName = GRABS[Math.floor(Math.random() * GRABS.length)];
      t.any = true;
    }
  }

  // kind: 'ramp' | 'ollie' | 'rail' | 'terrain' (an unplanned pop off a roller or crest)
  _takeoff(vy, kind = 'terrain') {
    this.grounded = false;
    this.vy = vy;
    this.airT = 0;
    this.launchKind = kind;
    this._resetTrick();
    this.events.push({ type: 'takeoff', kind });
  }

  _updateTrick(dt) {
    const t = this.trick;
    const ds = t.spinTarget - t.spin;
    if (ds !== 0) t.spin += Math.sign(ds) * Math.min(Math.abs(ds), PHYS.spinRate * dt);
    const df = t.flipTarget - t.flip;
    if (df !== 0) t.flip += Math.sign(df) * Math.min(Math.abs(df), PHYS.flipRate * dt);
    if (t.grabT > 0) {
      t.grabT -= dt;
      t.grabTotal += dt;
    }
  }

  // Unfinished rotation left on the clock, in radians.
  _remainingRotation() {
    const t = this.trick;
    return Math.max(Math.abs(t.spinTarget - t.spin), Math.abs(t.flipTarget - t.flip));
  }

  _land(gy) {
    const t = this.trick;
    this.y = gy;
    this.grounded = true;
    const remaining = this._remainingRotation();
    const air = this.airT;
    const vyG = this._groundVy();
    const impact = vyG - this.vy;
    this.vy = vyG;
    if (remaining > 2.45) {
      this.events.push({ type: 'land', quality: 'crash', air });
      this._hit('Bailed!');
      return;
    }
    if (remaining > 1.25) {
      this.vs *= 0.7;
      this.combo = 1;
      this.events.push({ type: 'land', quality: 'sketchy', air, impact });
      this._resetTrick();
      return;
    }
    this._scoreAirTrick(air);
    this._payAirtime(air);
    this.events.push({ type: 'land', quality: 'clean', air, impact });
    this._resetTrick();
  }

  // Clean landing (on snow or a rail): score whatever happened in the air.
  _scoreAirTrick(air) {
    const t = this.trick;
    const spinDeg = Math.round(Math.abs(t.spinTarget) / Math.PI) * 180;
    const flips = Math.round(t.flipTarget / (Math.PI * 2));
    let pts = 0;
    const parts = [];
    if (flips > 0) {
      parts.push(flips === 1 ? 'Backflip' : flips === 2 ? 'Double Backflip' : `${flips}x Backflip`);
      pts += 600 * flips * flips;
    }
    if (spinDeg > 0) {
      parts.push(SPIN_NAMES[spinDeg] ?? `${spinDeg}`);
      pts += (spinDeg / 180) * (spinDeg / 180) * 90 + (spinDeg / 180) * 60;
    }
    if (t.grabName) {
      parts.push(t.grabName);
      pts += 150 + Math.round(t.grabTotal * 220);
    }
    if (air > 0.9) pts += Math.round(air * 60);
    // Free "Big Air" only for planned airs (ramps, ollies, rails), so roller pops can't farm boost.
    const planned = this.launchKind !== 'terrain';
    if (pts > 0 && (t.any || (planned && air > 1.4))) {
      if (!parts.length) parts.push(air > 2.5 ? 'Huge Air' : 'Big Air');
      this._award(parts.join(' '), pts, { air });
    }
  }

  _award(name, pts, extra = {}) {
    const total = Math.round(pts * this.combo);
    this.score += total;
    this.boost = Math.min(100, this.boost + total / 40);
    if (!this.bestTrick || total > this.bestTrick.points) this.bestTrick = { name, points: total };
    this.events.push({ type: 'trick', name, points: total, combo: this.combo, ...extra });
    this.combo = Math.min(8, this.combo + 1);
    this.comboT = 5;
  }

  // Airtime pays coins (like the reference game): ~3 coins per second of air.
  _payAirtime(air) {
    if (air < 0.8 || (this.launchKind === 'terrain' && !this.trick.any)) return;
    let n = Math.round(air * 3);
    if (this.power.double > 0) n *= 2;
    this.coins += n;
    this.airCoins += n;
    this.events.push({ type: 'airCoins', coins: n, air });
  }

  crash(reason = 'Wipeout!') {
    if (this.state === 'crash') return;
    this.state = 'crash';
    this.crashT = PHYS.crashTime;
    this.grind = null;
    if (this.vy > 0) this.vy = 0;
    this.combo = 1;
    this.comboT = 0;
    this.vs *= 0.45;
    this.vx = -this.vx * 0.3;
    this._resetTrick();
    this.events.push({ type: 'crash', reason });
  }

  // A hit that a shield can absorb.
  _hit(reason) {
    if (this.power.shield) {
      this.power.shield = false;
      this.ghostT = 1.2;
      this.vs *= 0.85;
      this._resetTrick();
      this.events.push({ type: 'shieldBreak' });
      return false;
    }
    this.crash(reason);
    return true;
  }

  // ---------- obstacles, movers, near misses ----------
  _collide(prevS) {
    if (this.state !== 'ride') return;
    const c = this.course;
    const ghost = this.ghostT > 0;
    const b = c.obstacleBuckets ? c.bucketAt(c.obstacleBuckets, this.s) : EMPTY;
    for (let k = 0; k < b.length; k++) {
      const o = b[k];
      const ds = this.s - o.s;
      const dx = this.x - o.x;
      const rr = o.r + 0.45;
      const d2 = ds * ds + dx * dx;
      if (d2 <= rr * rr) {
        if (ghost) continue;
        const above = this.y - c.terrainHeightAt(o.s, o.x);
        if (above < o.h) {
          const crashed = this._hit(o.kind === 'tree' ? 'Tree hugger!' : 'Wipeout!');
          if (crashed) this.x = o.x + Math.sign(dx || 1) * (o.r + 1.2);
          return;
        }
      } else if (!ghost && prevS < o.s && this.s >= o.s && Math.abs(dx) < rr + NEAR_MISS) {
        this._nearMiss();
      }
    }
    const movers = c.movers;
    if (!movers || !c.moverAt) return;
    for (let k = 0; k < movers.length; k++) {
      const m = movers[k];
      if (Math.abs(m.s - this.s) > 60) continue; // spawn point far away: skip cheaply
      const pos = c.moverAt(m, this.time);
      const ds = this.s - pos.s;
      if (Math.abs(ds) > m.r + 3) continue;
      const dx = this.x - pos.x;
      const rr = m.r + 0.45;
      if (ds * ds + dx * dx <= rr * rr) {
        if (ghost) continue;
        const above = this.y - c.terrainHeightAt(pos.s, pos.x);
        if (above < m.h) {
          const crashed = this._hit(m.kind === 'snowball' ? 'Snowballed!' : 'Wipeout!');
          if (crashed) this.x = pos.x + Math.sign(dx || 1) * (m.r + 1.4);
          return;
        }
      } else if (!ghost && !m._missed && ds > 0 && ds < 1.5 && Math.abs(dx) < rr + NEAR_MISS) {
        m._missed = true; // movers pass once; flag so the bonus fires once
        this._nearMiss();
      }
    }
  }

  _nearMiss() {
    this.nearMisses++;
    const pts = Math.round(75 * this.combo);
    this.score += pts;
    this.boost = Math.min(100, this.boost + 4);
    this.events.push({ type: 'nearMiss', points: pts });
  }

  // ---------- pads, ceilings ----------
  _checkPads() {
    const c = this.course;
    this.onPad = false;
    if (!c.padBuckets) return;
    const b = c.bucketAt(c.padBuckets, this.s);
    for (let k = 0; k < b.length; k++) {
      const p = b[k];
      if (Math.abs(this.s - p.s) > p.len * 0.5 || Math.abs(this.x - p.x) > p.w * 0.5) continue;
      this.onPad = true;
      if (this._lastPad !== p) {
        this._lastPad = p;
        this.vs = Math.min(PHYS.boostMaxSpeed, this.vs + 9);
        this.boost = Math.min(100, this.boost + 8);
        this.events.push({ type: 'pad', pad: p });
      }
      return;
    }
  }

  _clampRoof() {
    const c = this.course;
    if (!c.roofAt) return;
    const roof = c.roofAt(this.s);
    if (!(roof > 0)) return;
    const maxY = c.sample(this.s).py + roof - 1.7;
    if (this.y > maxY) {
      this.y = maxY;
      if (this.vy > 0) this.vy = 0;
    }
  }

  // ---------- rails ----------
  _railAt(r, s) {
    const t = clamp((s - r.s0) / (r.s1 - r.s0), 0, 1);
    const x = r.x0 + (r.x1 - r.x0) * t;
    return { x, y: this.course.terrainHeightAt(s, x) + r.h };
  }

  // Airborne and coming down near a rail → lock on.
  _tryRailSnap() {
    const c = this.course;
    if (!c.railBuckets || this.grindCd > 0 || this.vy > 2) return false;
    const b = c.bucketAt(c.railBuckets, this.s);
    for (let k = 0; k < b.length; k++) {
      const r = b[k];
      if (this.s < r.s0 || this.s > r.s1 - 1.5) continue;
      const p = this._railAt(r, this.s);
      const dy = this.y - p.y;
      if (Math.abs(this.x - p.x) < 1.25 && dy > -0.7 && dy < 1.0) {
        if (this._remainingRotation() > 1.25) return false; // still spinning: no lock-on
        this._scoreAirTrick(this.airT); // tricks into the rail still count
        this._startGrind(r, p);
        return true;
      }
    }
    return false;
  }

  // Low rails (≤ 0.7 m) can be entered straight from the snow near their start.
  _tryLowRail(prevS) {
    const c = this.course;
    if (!c.railBuckets || this.grindCd > 0 || this.state !== 'ride') return;
    const b = c.bucketAt(c.railBuckets, this.s);
    for (let k = 0; k < b.length; k++) {
      const r = b[k];
      if (r.h > 0.7 || this.s < r.s0 || this.s > r.s0 + 4 || prevS > r.s0 + 4) continue;
      const p = this._railAt(r, this.s);
      if (Math.abs(this.x - p.x) < 1.0) {
        this._startGrind(r, p);
        return;
      }
    }
  }

  _startGrind(r, p) {
    this.grind = r;
    this.grindT = 0;
    this.grindPts = 0;
    this.grounded = true;
    this.x = p.x;
    this.y = p.y;
    this.vy = 0;
    this.vx = 0;
    this.airT = 0;
    this._resetTrick();
    this.events.push({ type: 'grindStart', rail: r });
  }

  _updateGrind(dt, input, steer) {
    const r = this.grind;
    const g = this.course.gravity;
    for (const a of input.actions) {
      if (a === 'jump' || a === 'up') {
        this._endGrind();
        this.vx = steer * 6;
        this._takeoff(PHYS.jumpV * Math.sqrt(g / PHYS.G) + 1, 'rail');
        this.events.push({ type: 'ollie' });
        return;
      }
    }
    const p0 = this._railAt(r, this.s - 0.5);
    const p1 = this._railAt(r, this.s + 0.5);
    const slope = p1.y - p0.y;
    const sinA = -slope / Math.sqrt(1 + slope * slope);
    let a = g * sinA - PHYS.mu * 0.4 * g - PHYS.drag * this.vs * this.vs;
    if (this.boosting && this.vs < PHYS.boostMaxSpeed) a += PHYS.boostAccel * 0.6;
    this.vs = Math.max(PHYS.minSpeed, this.vs + a * dt);
    this.s += this.vs * dt;
    this.distance += this.vs * dt;
    this.grindT += dt;
    this.grindPts += dt * 160;
    this.lean += (Math.sin(this.grindT * 9) * 0.25 - this.lean) * Math.min(1, dt * 6); // balance wobble
    if (this.s >= r.s1) {
      // ride off the end: small pop along the rail's slope
      const vy = this.vs * slope + 1.5;
      this._endGrind();
      this._takeoff(vy, 'rail');
      return;
    }
    const p = this._railAt(r, this.s);
    this.vy = (p.y - this.y) / dt;
    this.x = p.x;
    this.y = p.y;
  }

  _endGrind() {
    const pts = Math.round(this.grindPts + 100);
    const secs = this.grindT;
    this.grind = null;
    this.grindCd = 0.3;
    this.events.push({ type: 'grindEnd', points: pts });
    if (secs > 0.25) this._award(secs > 1.6 ? 'Long Boardslide' : 'Boardslide', pts, { grind: secs });
  }

  // ---------- pickups ----------
  _collect(prevS) {
    const c = this.course;
    const py = this.y + PHYS.riderHeight;
    const magnet = this.power.magnet > 0;
    const value = this.power.double > 0 ? 2 : 1;
    const R = magnet ? MAGNET_R : 1.7;
    const sAhead = magnet ? 8 : 1.5;
    for (let off = 0; off <= (magnet ? 10 : 0); off += 10) {
      const b = c.coinBuckets ? c.bucketAt(c.coinBuckets, this.s + off) : EMPTY;
      for (let k = 0; k < b.length; k++) {
        const coin = b[k];
        if (coin.taken) continue;
        if (coin.s < prevS - 1.5 || coin.s > this.s + sAhead) continue;
        const dx = this.x - coin.x;
        const cy = c.terrainHeightAt(coin.s, coin.x) + coin.yOff;
        const dy = py - cy;
        if (dx * dx + dy * dy < R * R) {
          coin.taken = true;
          coin.pulled = magnet;
          this.coins += value;
          this.boost = Math.min(100, this.boost + 2);
          this.events.push({ type: 'coin', coin, value });
        }
      }
    }
    const rb = c.ringBuckets ? c.bucketAt(c.ringBuckets, this.s) : EMPTY;
    for (let k = 0; k < rb.length; k++) {
      const ring = rb[k];
      if (ring.taken) continue;
      if (ring.s < prevS - 0.5 || ring.s > this.s + 0.5) continue;
      const dx = this.x - ring.x;
      const cy = c.terrainHeightAt(ring.s, ring.x) + ring.yOff;
      const dy = py - cy;
      if (dx * dx + dy * dy < 3.4 * 3.4) {
        ring.taken = true;
        this.boost = Math.min(100, this.boost + 25);
        this.vs = Math.min(PHYS.boostMaxSpeed, this.vs + 6);
        this.score += 250 * this.combo;
        this.events.push({ type: 'ring', ring });
      }
    }
    const pb = c.powerupBuckets ? c.bucketAt(c.powerupBuckets, this.s) : EMPTY;
    for (let k = 0; k < pb.length; k++) {
      const q = pb[k];
      if (q.taken) continue;
      if (q.s < prevS - 1.5 || q.s > this.s + 1.5) continue;
      const dx = this.x - q.x;
      const cy = c.terrainHeightAt(q.s, q.x) + (q.yOff ?? 1);
      const dy = py - cy;
      if (dx * dx + dy * dy < 2.2 * 2.2) {
        q.taken = true;
        if (q.type === 'shield') this.power.shield = true;
        else if (q.type === 'magnet' || q.type === 'double') this.power[q.type] = POWER_TIME;
        this.events.push({ type: 'powerup', kind: q.type });
      }
    }
  }

  _checkFinish() {
    if (!this.finished && this.s >= this.course.finishS) {
      if (this.grind) this._endGrind();
      this.finished = true;
      this.state = 'finished';
      this.grounded = true;
      this.events.push({ type: 'finish', time: this.time });
    }
  }
}
