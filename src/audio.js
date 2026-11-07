// WebAudio-synthesized sound. Nothing loads from the network. Must be unlocked from a
// user gesture (iOS). All methods are safe no-ops before unlock or when muted.
export class Audio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.master = null;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
    } catch {
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.enabled ? 0.8 : 0;
    this.master.connect(ctx.destination);
    // looping noise -> wind + carve layers
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    const mk = (type, freq, q) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(this.master);
      src.start();
      return { f, g };
    };
    this.wind = mk('bandpass', 500, 0.6);
    this.carve = mk('highpass', 2500, 0.7);
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.master) this.master.gain.setTargetAtTime(on ? 0.8 : 0, this.ctx.currentTime, 0.05);
  }

  // continuous layers, call every frame
  ride(speed, carve, airborne, active) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const sp = Math.min(1, speed / 45);
    this.wind.g.gain.setTargetAtTime(active ? 0.05 + sp * 0.22 : 0, t, 0.15);
    this.wind.f.frequency.setTargetAtTime(300 + sp * 900 + (airborne ? 300 : 0), t, 0.2);
    this.carve.g.gain.setTargetAtTime(active && !airborne ? carve * 0.18 + sp * 0.05 : 0, t, 0.06);
  }

  _tone(freq, dur, type = 'sine', vol = 0.2, when = 0, slide = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  _noise(dur, freq, vol = 0.3, type = 'lowpass') {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  coin(streak = 0) {
    const base = 880 * Math.pow(2, (Math.min(streak, 12) % 13) / 24);
    this._tone(base, 0.09, 'triangle', 0.14);
    this._tone(base * 1.5, 0.14, 'triangle', 0.1, 0.05);
  }
  jump() {
    this._noise(0.25, 1200, 0.15, 'bandpass');
  }
  land(hard) {
    this._noise(hard ? 0.35 : 0.18, hard ? 400 : 700, hard ? 0.45 : 0.25);
  }
  trick(points) {
    const n = Math.min(4, 1 + Math.floor(points / 500));
    for (let i = 0; i < n; i++) this._tone(523 * Math.pow(1.26, i), 0.18, 'square', 0.06, i * 0.07);
  }
  ring() {
    this._tone(660, 0.4, 'sawtooth', 0.08, 0, 2.2);
  }
  crash() {
    this._noise(0.6, 300, 0.5);
    this._tone(180, 0.4, 'sawtooth', 0.08, 0, 0.4);
  }
  boost() {
    this._tone(220, 0.5, 'sawtooth', 0.05, 0, 3);
  }
  airCoins(n) {
    for (let i = 0; i < Math.min(5, n); i++) this._tone(988 * Math.pow(1.12, i), 0.1, 'triangle', 0.1, i * 0.05);
  }
  whoosh() {
    this._noise(0.35, 1800, 0.18, 'bandpass');
  }
  grind(on) {
    if (!this.ctx) return;
    if (on && !this.grindSrc) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 3200;
      f.Q.value = 4;
      const g = ctx.createGain();
      g.gain.value = 0.12;
      src.connect(f).connect(g).connect(this.master);
      src.start();
      this.grindSrc = { src, g };
    } else if (!on && this.grindSrc) {
      const { src, g } = this.grindSrc;
      g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
      src.stop(this.ctx.currentTime + 0.15);
      this.grindSrc = null;
    }
  }
  powerup() {
    [660, 880, 1320].forEach((f, i) => this._tone(f, 0.18, 'square', 0.06, i * 0.06));
  }
  shieldBreak() {
    this._noise(0.4, 4000, 0.3, 'highpass');
    this._tone(1200, 0.3, 'triangle', 0.1, 0, 0.3);
  }
  pad() {
    this._tone(330, 0.35, 'sawtooth', 0.06, 0, 3);
  }
  countdown(go) {
    this._tone(go ? 880 : 440, go ? 0.45 : 0.15, 'square', 0.08);
  }
  finish() {
    [523, 659, 784, 1047].forEach((f, i) => this._tone(f, 0.3, 'triangle', 0.12, i * 0.1));
  }
}
