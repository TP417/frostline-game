// Frostline entry: renderer, game state machine, camera, HUD wiring, test hooks.
import { Audio } from './audio.js';
import { Course } from './course.js';
import { Input, makeAutopilot } from './input.js';
import { MOUNTAINS, randomMountain } from './mountains.js';
import { PHYS } from './physics.js';
import { Player } from './player.js';
import { RIDERS, Rider } from './rider.js';
import { loadSave, writeSave } from './save.js';
import { clamp, damp, fmtInt, fmtTime } from './util.js';
import { World } from './world.js';

const $ = (id) => document.getElementById(id);
const STEP = 1 / 120;

class Game {
  constructor() {
    this.save = loadSave();
    this.audio = new Audio();
    this.audio.enabled = this.save.settings.sound;
    this.state = 'boot';
    this.stage = $('stage');
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); // throws without WebGL (caught in boot)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.stage.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.25, 2400);
    this.camLook = new THREE.Vector3();
    this.camShake = 0;
    this.input = new Input(this.stage, $('btn-boost'));
    this.autopilot = makeAutopilot(this);
    this.acc = 0;
    this.last = performance.now();
    this.hudCache = {};
    this.coinStreak = 0;
    this.coinStreakT = 0;
    this._v = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 200));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'run') this.pause();
    });
    this.resize();
    this._bindUI();
    this.showMenu();
    requestAnimationFrame((t) => this.frame(t));
  }

  // ---------- loading ----------
  mountainDef(id) {
    if (id === 'random') return randomMountain((Math.random() * 1e9) | 0);
    return MOUNTAINS.find((m) => m.id === id) ?? MOUNTAINS[0];
  }

  load(def) {
    if (this.world) this.world.dispose();
    if (this.rider) this.rider.dispose(this.scene);
    this.def = def;
    this.course = new Course(def);
    this.world = new World(this.course, this.scene, this.renderer);
    this.rider = new Rider(this.scene, this.course, this.save.rider || 'pip');
    this.player = new Player(this.course);
    this.splits = [];
    this.snapCamera();
  }

  resetCourseFlags() {
    const c = this.course;
    for (const list of [c.coins, c.rings, c.powerups, c.pads, c.movers]) {
      for (const q of list ?? []) {
        q.taken = false;
        delete q._missed;
        delete q.hit;
      }
    }
  }

  setRider(id) {
    if (!RIDERS.some((r) => r.id === id) || !this.save.ownedRiders.includes(id)) return;
    this.save.rider = id;
    writeSave(this.save);
    if (this.rider) {
      this.rider.dispose(this.scene);
      this.rider = new Rider(this.scene, this.course, id);
    }
  }

  // ---------- states ----------
  showMenu() {
    this.state = 'menu';
    this.input.clear();
    $('hud').hidden = true;
    $('pause').hidden = true;
    $('results').hidden = true;
    $('countdown').hidden = true;
    // attract mode: a bot rides Powder Bowl behind the menu
    if (!this.course || this.attractId !== this.def.id || this.player.finished) {
      this.load(this.mountainDef(this.save.lastMountain ?? 'powder'));
    }
    this.attractId = this.def.id;
    this.input.autopilot = this.autopilot;
    this.renderMenu();
    $('menu').hidden = false;
  }

  startRun(id) {
    this.audio.unlock();
    $('menu').hidden = true;
    $('results').hidden = true;
    $('pause').hidden = true;
    $('loading').hidden = false;
    // let the loading label paint before the (blocking) build
    requestAnimationFrame(() =>
      setTimeout(() => {
        const def = typeof id === 'object' ? id : this.mountainDef(id);
        this.load(def);
        this.attractId = null;
        this.save.lastMountain = def.id === 'random' ? this.save.lastMountain : def.id;
        writeSave(this.save);
        $('loading').hidden = true;
        this.input.autopilot = this.forceAutopilot ? this.autopilot : null;
        this.input.clear();
        this.beginCountdown();
      }, 30)
    );
  }

  beginCountdown() {
    this.state = 'countdown';
    $('hud').hidden = false;
    this.countT = 3.2;
    this.lastCount = null;
    this.updateHud(true);
    const help = $('hud-help');
    help.hidden = this.save.seenHelp;
    if (!this.save.seenHelp) {
      // restart the fade animation
      help.style.animation = 'none';
      void help.offsetWidth;
      help.style.animation = '';
      this.save.seenHelp = true;
      writeSave(this.save);
    }
    navigator.wakeLock?.request?.('screen').then((l) => (this.wakeLock = l)).catch(() => {});
  }

  pause() {
    if (this.state !== 'run' && this.state !== 'countdown') return;
    this.prevState = this.state;
    this.state = 'paused';
    $('pause').hidden = false;
    this.audio.ride(0, 0, false, false);
  }

  resume() {
    if (this.state !== 'paused') return;
    $('pause').hidden = true;
    this.state = this.prevState;
    this.last = performance.now();
    this.input.clear();
  }

  finishRun() {
    this.state = 'finishing';
    this.finishT = 1.6;
    this.audio.finish();
  }

  showResults() {
    this.state = 'results';
    const p = this.player;
    const def = this.def;
    const medals = this.course.medalTimes();
    const medal = p.time <= medals.gold ? 'gold' : p.time <= medals.silver ? 'silver' : p.time <= medals.bronze ? 'bronze' : 'none';
    const prev = this.save.best[def.id];
    const rank = { none: 0, bronze: 1, silver: 2, gold: 3 };
    const isBest = !prev || p.time < prev.time;
    if (def.id !== 'random') {
      this.save.best[def.id] = {
        time: isBest ? p.time : prev.time,
        score: Math.max(p.score, prev?.score ?? 0),
        coins: Math.max(p.coins, prev?.coins ?? 0),
        medal: rank[medal] >= rank[prev?.medal ?? 'none'] ? medal : prev.medal,
        splits: isBest ? this.splits.slice(0, 600) : prev?.splits ?? [],
      };
    }
    this.save.bank += p.coins;
    writeSave(this.save);
    $('res-medal').className = 'medal ' + medal;
    $('res-medal').textContent = medal === 'none' ? '' : medal[0].toUpperCase();
    $('res-title').textContent = isBest && prev ? 'New best!' : medal === 'gold' ? 'Gold run' : 'Finished';
    $('res-mountain').textContent = def.name;
    $('res-time').textContent = fmtTime(p.time);
    $('res-coins').textContent = `${p.coins} / ${this.course.coinTotal}`;
    $('res-score').textContent = fmtInt(p.score);
    $('res-trick').textContent = p.bestTrick ? `${p.bestTrick.name} (${fmtInt(p.bestTrick.points)})` : '–';
    $('res-medals').innerHTML = `<span>Gold ${fmtTime(medals.gold)}</span><span>Silver ${fmtTime(medals.silver)}</span><span>Bronze ${fmtTime(medals.bronze)}</span>`;
    const order = MOUNTAINS.map((m) => m.id);
    const nextId = order[(order.indexOf(def.id) + 1) % order.length];
    $('btn-next').hidden = def.id === 'random' || !this.save.unlocked.includes(nextId);
    this.nextId = nextId;
    $('hud').hidden = true;
    $('results').hidden = false;
  }

  // ---------- menu ----------
  renderRiders() {
    const list = $('rider-list');
    list.innerHTML = '';
    const look = { pip: ['#ff7b54', '#7cf7ff'], bolt: ['#c9d3e6', '#39e6ff'], puff: ['#f4f1ff', '#ff8ad8'] };
    for (const r of RIDERS) {
      const owned = this.save.ownedRiders.includes(r.id);
      const on = this.save.rider === r.id;
      const b = document.createElement('button');
      b.className = 'rider' + (on ? ' on' : '') + (owned ? '' : ' locked');
      b.setAttribute('role', 'listitem');
      b.setAttribute('aria-pressed', String(on));
      b.title = r.blurb;
      const [rc, rv] = look[r.id] ?? ['#ff6a3d', '#39e6ff'];
      b.style.setProperty('--rc', rc);
      b.style.setProperty('--rv', rv);
      const canBuy = this.save.bank >= r.cost;
      b.innerHTML = `<span class="face"></span><span class="name">${r.name}</span>${owned ? '' : `<span class="cost"><span class="coin-ico"></span>${canBuy ? 'Get ' : ''}${r.cost}</span>`}`;
      b.addEventListener('click', () => {
        this.audio.unlock();
        if (!owned) {
          if (this.save.bank < r.cost) return;
          this.save.bank -= r.cost;
          this.save.ownedRiders.push(r.id);
        }
        this.setRider(r.id);
        this.renderMenu();
      });
      list.appendChild(b);
    }
  }

  renderMenu() {
    $('bank').textContent = fmtInt(this.save.bank);
    this.renderRiders();
    const list = $('mountain-list');
    list.innerHTML = '';
    const defs = [...MOUNTAINS, { ...randomMountain(1), id: 'random', name: 'Random Peak', tagline: 'A brand-new mountain every drop.', length: 0 }];
    for (const def of defs) {
      const unlocked = def.id === 'random' || this.save.unlocked.includes(def.id);
      const best = this.save.best[def.id];
      const card = document.createElement('button');
      card.className = 'card' + (unlocked ? '' : ' locked');
      card.setAttribute('role', 'listitem');
      card.style.setProperty('--card-sky', `linear-gradient(180deg, ${def.palette.skyTop}, ${def.palette.horizon})`);
      card.style.setProperty('--card-accent', def.palette.accent);
      const pips = Array.from({ length: 4 }, (_, i) => `<i class="${i < def.difficulty ? 'on' : ''}"></i>`).join('');
      const len = def.length ? `${(def.length / 1000).toFixed(1)} km` : '2–4 km';
      const canAfford = this.save.bank >= def.cost;
      card.innerHTML = `
        <div class="peak">${peakSvg(def)}</div>
        <h3>${def.name}</h3>
        <p>${def.tagline}</p>
        <div class="meta"><span>${len}</span><span class="pips" aria-label="Difficulty ${def.difficulty} of 4">${pips}</span></div>
        ${unlocked
          ? `<div class="best">${best ? `<span class="medal-dot ${best.medal}"></span>Best ${fmtTime(best.time)} · ${best.coins} coins` : def.id === 'random' ? 'New seed every run' : 'Not ridden yet'}</div>`
          : `<div class="lock"><span class="coin-ico"></span>${canAfford ? `Unlock for ${def.cost}` : `${def.cost} coins to unlock`}</div>`}`;
      card.addEventListener('click', () => {
        this.audio.unlock();
        if (!unlocked) {
          if (this.save.bank >= def.cost) {
            this.save.bank -= def.cost;
            this.save.unlocked.push(def.id);
            writeSave(this.save);
            this.renderMenu();
          }
          return;
        }
        this.startRun(def.id);
      });
      list.appendChild(card);
    }
  }

  _bindUI() {
    $('btn-pause').addEventListener('click', () => this.pause());
    $('btn-retry').addEventListener('click', () => {
      if (this.state === 'run' || this.state === 'countdown' || this.state === 'paused') this.startRun(this.def);
    });
    $('btn-resume').addEventListener('click', () => this.resume());
    $('btn-restart').addEventListener('click', () => this.startRun(this.def));
    $('btn-quit').addEventListener('click', () => this.showMenu());
    $('btn-again').addEventListener('click', () => this.startRun(this.def.id === 'random' ? 'random' : this.def));
    $('btn-next').addEventListener('click', () => this.startRun(this.nextId));
    $('btn-menu').addEventListener('click', () => this.showMenu());
    const snd = $('btn-sound');
    const syncSnd = () => {
      snd.textContent = this.save.settings.sound ? 'Sound on' : 'Sound off';
      snd.setAttribute('aria-pressed', String(this.save.settings.sound));
    };
    syncSnd();
    snd.addEventListener('click', () => {
      this.save.settings.sound = !this.save.settings.sound;
      this.audio.unlock();
      this.audio.setEnabled(this.save.settings.sound);
      writeSave(this.save);
      syncSnd();
    });
    // Keyboard: Escape pauses / resumes
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || e.key === 'p') this.state === 'paused' ? this.resume() : this.pause();
    });
  }

  // ---------- loop ----------
  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (!(dt > 0)) dt = 0;
    dt = Math.min(dt, 0.05);
    this.tick(dt);
    this.render();
  }

  tick(dt) {
    if (!this.player || this.state === 'paused' || this.state === 'boot') return;
    const st = this.state;
    if (st === 'countdown') {
      this.countT -= dt;
      const n = Math.ceil(this.countT - 0.2);
      if (n !== this.lastCount) {
        this.lastCount = n;
        const el = $('countdown');
        el.hidden = false;
        el.textContent = n > 0 ? String(n) : 'GO';
        el.classList.remove('tick');
        void el.offsetWidth;
        el.classList.add('tick');
        this.audio.countdown(n <= 0);
      }
      if (this.countT <= 0) {
        this.state = 'run';
        setTimeout(() => ($('countdown').hidden = true), 600);
      }
      this.updateCamera(dt);
      this.world.update(dt, this.player, this.camera);
      this.rider.update(dt, this.player);
      this.updateHud();
      return;
    }

    const simulate = st === 'run' || st === 'menu' || st === 'finishing' || st === 'results';
    if (simulate) {
      const inp = this.input.poll();
      if (st === 'results') inp.actions.length = 0;
      this.acc += dt;
      let first = true;
      while (this.acc >= STEP) {
        this.player.update(STEP, first ? inp : { ...inp, actions: [] });
        first = false;
        this.acc -= STEP;
      }
      this.handleEvents();
      // attract mode restarts when the bot finishes
      if (st === 'menu' && this.player.finished && this.player.vs < 2) {
        this.player.reset();
        this.world.dispose();
        this.world = new World(this.course, this.scene, this.renderer);
        this.resetCourseFlags();
        this.snapCamera();
      }
    }
    if (st === 'finishing') {
      this.finishT -= dt;
      if (this.finishT <= 0) this.showResults();
    }
    this.updateCamera(dt);
    this.world.update(dt, this.player, this.camera);
    this.rider.update(dt, this.player);
    const p = this.player;
    const carve = Math.abs(p.vx) / (PHYS.latBase + PHYS.latPerSpeed * p.vs);
    this.audio.ride(p.vs, carve, !p.grounded, st === 'run' || st === 'finishing');
    if (st === 'run' || st === 'finishing') this.updateHud();
  }

  handleEvents() {
    const p = this.player;
    const live = this.state === 'run';
    for (const e of p.events.splice(0)) {
      if (!live && e.type !== 'finish') continue;
      switch (e.type) {
        case 'coin':
          this.coinStreak = this.coinStreakT > 0 ? this.coinStreak + 1 : 0;
          this.coinStreakT = 0.6;
          this.audio.coin(this.coinStreak);
          this.flash($('hud-coins').parentElement, 'bump');
          break;
        case 'ollie':
          this.audio.jump();
          break;
        case 'land':
          if (e.quality === 'sketchy') this.showTrick('Sketchy landing', null, true);
          this.audio.land(e.air > 1.2);
          if (e.air > 0.5) {
            this.camShake = Math.min(0.5, 0.12 + e.air * 0.08);
            this.rider.emit(this.rider.root.position, 22, 5, 3);
          }
          break;
        case 'airCoins':
          this.showPop(`Air time +${e.coins}`, true);
          this.audio.airCoins(e.coins);
          this.flash($('hud-coins').parentElement, 'bump');
          break;
        case 'nearMiss':
          this.showPop(`Close call +${fmtInt(e.points)}`, false, 'cool');
          this.audio.whoosh();
          break;
        case 'grindStart':
          this.audio.grind(true);
          break;
        case 'grindEnd':
          this.audio.grind(false);
          if (e.points) this.showTrick('Rail grind', e.points);
          break;
        case 'powerup':
          this.audio.powerup();
          this.showPop({ magnet: 'Magnet!', shield: 'Shield!', double: 'Double coins!' }[e.kind] ?? 'Power-up!', false, 'cool');
          break;
        case 'shieldBreak':
          this.audio.shieldBreak();
          this.camShake = 0.35;
          this.showPop('Shield saved you', false, 'cool');
          break;
        case 'pad':
          this.audio.pad();
          this.camShake = Math.max(this.camShake, 0.12);
          break;
        case 'trick':
          this.showTrick(e.name, e.points);
          this.audio.trick(e.points);
          break;
        case 'ring':
          this.audio.ring();
          this.showTrick('Boost ring', 250 * p.combo);
          break;
        case 'crash':
          this.audio.crash();
          this.audio.grind(false);
          this.camShake = 0.6;
          this.showTrick(e.reason, null, true);
          break;
        case 'finish':
          if (this.state === 'run') this.finishRun();
          break;
      }
    }
    if (this.coinStreakT > 0) this.coinStreakT -= 1 / 60;
    // ghost splits for the BEST marker: run distance at each whole second
    if (live) while (this.splits.length <= p.time) this.splits.push(Math.round(p.s));
  }

  // ---------- camera ----------
  snapCamera() {
    this.updateCamera(1, true);
  }

  // Low, close chase cam (REFERENCE.md): ~2.2 m above the snow, ~6 m behind, looking ~30 m
  // down the course. Smoothing happens in course coordinates (s is locked to the rider), so
  // the follow distance never stretches with speed. Pitch is solved so the rider sits at
  // RIDER_Y of the screen height; in the air the camera lags and rises.
  updateCamera(dt, snap = false) {
    const p = this.player;
    const c = this.course;
    if (!p) return;
    const portrait = window.innerHeight >= window.innerWidth;
    const back = portrait ? 6.0 : 6.4;
    const up = portrait ? 2.2 : 2.3;
    const riderY = portrait ? 0.56 : 0.6;
    const camS = Math.max(0, p.s - back);
    const f = c.sample(camS);
    const xLim = Math.max(0, f.hw - (f.wall > 0.5 ? 2.2 : 1.5));
    const tx = clamp(p.x - clamp(p.vx * 0.06, -0.8, 0.8), -xLim, xLim);
    const gCam = c.heightAt(camS, tx);
    const gRider = c.heightAt(p.s, p.x);
    const air = Math.max(0, p.y - gRider);
    let ty = Math.max(gCam + up, p.y + 1.25);
    if (!p.grounded) ty = Math.max(gCam + up, p.y + 1.5 + air * 0.15);
    if (snap || this.camX === undefined) {
      this.camX = tx;
      this.camY = ty;
    } else {
      this.camX += (tx - this.camX) * damp(14, dt);
      this.camY += (ty - this.camY) * damp(p.grounded ? 9 : 2.6, dt);
    }
    // never inside the snow: check under the camera and halfway to the rider
    const mid = c.heightAt(Math.max(0, p.s - back * 0.5), (this.camX + p.x) * 0.5);
    this.camY = Math.max(this.camY, c.heightAt(camS, this.camX) + 0.9, mid + 0.7);
    // and below the roof in tunnels
    if (c.roofAt(camS)) this.camY = Math.min(this.camY, f.py + c.roofAt(camS) - 1.1);
    const cam = this.camera;
    c.worldAt(camS, this.camX, this.camY, cam.position);
    if (this.camShake > 0) {
      this.camShake = Math.max(0, this.camShake - dt * 1.8);
      const a = this.camShake * 0.3;
      cam.position.x += (Math.random() - 0.5) * a;
      cam.position.y += (Math.random() - 0.5) * a;
    }
    // look point ~30 m ahead along the course; its height frames the rider at riderY
    const ahead = 30;
    const look = c.worldAt(p.s + ahead, p.x * 0.92 + clamp(p.vx * 0.35, -4, 4), 0, this._v2);
    const rider = c.worldAt(p.s, p.x, p.y + 0.8, this._v);
    const dr = Math.hypot(rider.x - cam.position.x, rider.z - cam.position.z);
    const dl = Math.hypot(look.x - cam.position.x, look.z - cam.position.z);
    const fovR = (cam.fov * Math.PI) / 360;
    const phi = Math.atan2(rider.y - cam.position.y, Math.max(1, dr)) + Math.atan((riderY - 0.5) * 2 * Math.tan(fovR));
    const ly = cam.position.y + Math.tan(phi) * dl;
    if (snap || this.lookY === undefined) this.lookY = ly - cam.position.y;
    else this.lookY += (ly - cam.position.y - this.lookY) * damp(10, dt);
    look.y = cam.position.y + this.lookY;
    this.camLook.copy(look);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.camLook);
    cam.rotateZ(-p.lean * 0.035);
    const base = portrait ? 72 : 54;
    const fov = clamp(base + Math.max(0, p.vs - 14) * 0.3 + (p.boosting ? 7 : 0), base - 2, base + 16);
    cam.fov += (fov - cam.fov) * (snap ? 1 : damp(3, dt));
    cam.updateProjectionMatrix();
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  // ---------- HUD ----------
  setText(id, v) {
    if (this.hudCache[id] === v) return;
    this.hudCache[id] = v;
    $(id).textContent = v;
  }

  updateHud(force = false) {
    const p = this.player;
    const c = this.course;
    if (force) this.hudCache = {};
    const H = this.hudCache;
    this.setText('hud-time', fmtTime(p.time));
    this.setText('hud-score', fmtInt(p.score));
    this.setText('hud-coins', String(p.coins));
    this.setText('hud-dist', String(Math.max(0, Math.round(p.s - 6))));
    const kmh = Math.round(p.vs * 3.6);
    this.setText('hud-speed', String(kmh));
    if (H.kmh !== kmh) {
      H.kmh = kmh;
      const f = clamp(kmh / 200, 0, 1);
      $('speed-arc').style.strokeDasharray = `${(f * 254.5).toFixed(1)} 339.3`;
      $('speed-arc').parentElement.parentElement.classList.toggle('fast', kmh >= 150);
    }
    const prog = clamp(p.s / c.finishS, 0, 1);
    const pk = (prog * 1000) | 0;
    if (H.prog !== pk) {
      H.prog = pk;
      $('track-fill').style.height = `${prog * 100}%`;
      $('track-dot').style.bottom = `${prog * 100}%`;
      this.setText('track-pct', `${Math.floor(prog * 100)}%`);
    }
    // BEST: where your best run was at this moment
    const best = this.save.best[this.def.id]?.splits;
    const bk = best?.length ? (() => {
      const t = p.time;
      const i = Math.min(best.length - 1, Math.floor(t));
      const j = Math.min(best.length - 1, i + 1);
      const sb = best[i] + (best[j] - best[i]) * (t - i);
      return ((clamp(sb / c.finishS, 0, 1) * 1000) | 0) / 10;
    })() : -1;
    if (H.best !== bk) {
      H.best = bk;
      const el = $('track-best');
      el.hidden = bk < 0;
      if (bk >= 0) el.style.bottom = `${bk}%`;
    }
    const b = Math.round(p.boost);
    if (H.boost !== b) {
      H.boost = b;
      $('boost-ring').style.setProperty('--b', String(b / 100));
      $('btn-boost').classList.toggle('ready', b >= 25);
    }
    const combo = p.combo > 1 ? `x${p.combo}` : '';
    if (H.combo !== combo) {
      H.combo = combo;
      const el = $('hud-combo');
      el.textContent = combo;
      el.classList.toggle('on', !!combo);
    }
    // power-ups: icon + draining ring
    const pw = p.power ?? {};
    const key = `${Math.ceil((pw.magnet ?? 0) * 4)}|${Math.ceil((pw.double ?? 0) * 4)}|${pw.shield ? 1 : 0}`;
    if (H.pw !== key) {
      const was = H.pwSet ?? '';
      H.pw = key;
      const items = [];
      if (pw.magnet > 0) items.push(['magnet', pw.magnet / 8]);
      if (pw.double > 0) items.push(['double', pw.double / 8]);
      if (pw.shield) items.push(['shield', 1]);
      const set = items.map((i) => i[0]).join(',');
      const el = $('hud-powers');
      if (set !== was) {
        H.pwSet = set;
        el.innerHTML = items.map(([k]) => `<div class="power ${k} in" data-k="${k}">${POWER_ICON[k]}</div>`).join('');
      }
      for (const [k, t] of items) el.querySelector(`[data-k="${k}"]`)?.style.setProperty('--t', clamp(t, 0, 1).toFixed(3));
    }
  }

  showPop(text, coin = false, cls = '') {
    const el = $('hud-pop');
    el.className = 'pop' + (cls ? ' ' + cls : '');
    el.innerHTML = '';
    el.append(document.createTextNode(text));
    if (coin) {
      const i = document.createElement('span');
      i.className = 'coin-ico';
      el.append(i);
    }
    this.flash(el, 'show');
  }

  showTrick(name, points, bad = false) {
    const el = $('hud-trick');
    el.innerHTML = '';
    el.append(document.createTextNode(name));
    if (points) {
      const s = document.createElement('span');
      s.className = 'pts';
      s.textContent = `+${fmtInt(points)}`;
      el.append(s);
    }
    el.classList.toggle('bad', bad);
    this.flash(el, 'show');
  }

  flash(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }
}

const POWER_ICON = {
  magnet: '<svg viewBox="0 0 24 24"><path d="M6 4v8a6 6 0 0 0 12 0V4M6 8h4M14 8h4"/></svg>',
  double: '<b>2×</b>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/></svg>',
};

// Little card header: a silhouette of the mountain's profile, drawn from its def.
function peakSvg(def) {
  let a = (def.seed || 7) >>> 0;
  const r = () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pts = [];
  for (let i = 0; i <= 10; i++) pts.push(`${i * 26},${18 + r() * 26 - (i === 4 || i === 5 ? 14 : 0)}`);
  const pts2 = [];
  for (let i = 0; i <= 10; i++) pts2.push(`${i * 26},${32 + r() * 16}`);
  return `<svg viewBox="0 0 260 50" preserveAspectRatio="none" aria-hidden="true">
    <polygon points="0,50 ${pts.join(' ')} 260,50" fill="${def.palette.shade}" opacity=".85"/>
    <polygon points="0,50 ${pts2.join(' ')} 260,50" fill="${def.palette.snow}"/>
  </svg>`;
}

// ---------- boot + test hooks ----------
function boot() {
  if (!window.THREE) {
    document.body.insertAdjacentHTML('beforeend', '<p style="position:fixed;inset:auto 16px 40% 16px;text-align:center;color:#eef6ff;font:16px system-ui">Could not load the 3D engine. Check your connection and reload.</p>');
    return;
  }
  let game;
  try {
    game = new Game();
  } catch (err) {
    document.body.insertAdjacentHTML('beforeend', '<p style="position:fixed;inset:auto 16px 40% 16px;text-align:center;color:#eef6ff;font:16px system-ui">This device could not start 3D graphics (WebGL). Try another browser or turn off Low Power Mode, then reload.</p>');
    console.warn('Frostline could not start:', err && err.message);
    return;
  }
  window.__frostline = {
    game,
    startRun: (id) => game.startRun(id),
    setAutopilot: (on) => {
      game.forceAutopilot = on;
      game.input.autopilot = on ? game.autopilot : null;
    },
    // advance simulation headless (no rendering) — deterministic except autopilot tricks
    simulate: (seconds) => {
      const n = Math.round(seconds / STEP);
      for (let i = 0; i < n; i++) {
        if (game.state === 'countdown') {
          game.countT = 0;
          game.state = 'run';
          $('countdown').hidden = true;
        }
        if (game.state !== 'run' && game.state !== 'menu') break;
        const inp = game.input.poll();
        game.player.update(STEP, inp);
        game.handleEvents();
      }
      game.updateCamera(1, true);
      game.world.update(1 / 60, game.player, game.camera);
      game.rider.update(1 / 60, game.player);
      game.updateHud();
      game.render();
    },
    snapshot: () => {
      const p = game.player;
      return {
        state: game.state,
        mountain: game.def?.id,
        s: p?.s, x: p?.x, y: p?.y, vs: p?.vs, grounded: p?.grounded,
        coins: p?.coins, coinTotal: game.course?.coinTotal, score: p?.score, time: p?.time,
        finishS: game.course?.finishS, nominalTime: game.course?.nominalTime,
        drawCalls: game.renderer.info.render.calls, triangles: game.renderer.info.render.triangles,
      };
    },
  };
}
boot();
