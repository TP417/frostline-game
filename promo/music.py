"""Original 20-second soundtrack for the Frostline promo, synthesized with numpy only.

120 BPM (one beat = 0.5 s, one bar = 2 s), G major, I-V-vi-IV. Hit times come from
promo/timeline.json (shared with compose.html): hits on the title slam, a snare roll into the "ad" gag, where the
mix goes muffled under a cheesy jingle until the ad is smashed, keyboard clicks over the code
card, and a big final chord on the end card.

    python3 promo/music.py out.wav
"""
import json
import os
import sys
import wave

import numpy as np

TL = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'timeline.json')))
HITS = TL['hits']

SR = 48000
DUR = 20.0
N = int(SR * DUR)
BEAT = 0.5
BAR = 2.0
rng = np.random.default_rng(417)


def midi(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def at(t):
    return int(round(t * SR))


def env_ad(n, a=0.005, d=0.2, sus=0.0, rel=None):
    t = np.arange(n) / SR
    e = np.minimum(1.0, t / max(a, 1e-4))
    e *= sus + (1 - sus) * np.exp(-np.maximum(0, t - a) / d)
    if rel:
        e *= np.clip((n / SR - t) / rel, 0, 1)
    return e


def onepole_lp(x, fc):
    """One-pole low-pass; fc may be a scalar or a per-sample array."""
    fc = np.broadcast_to(np.asarray(fc, dtype=float), x.shape[:1])
    a = 1 - np.exp(-2 * np.pi * fc / SR)
    y = np.empty_like(x)
    acc = np.zeros(x.shape[1:]) if x.ndim > 1 else 0.0
    for i in range(len(x)):
        acc = acc + a[i] * (x[i] - acc)
        y[i] = acc
    return y


def fft_filter(x, lo=None, hi=None):
    """Zero-phase brickwall-ish band filter with soft edges (static)."""
    X = np.fft.rfft(x, axis=0)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    g = np.ones_like(f)
    if lo:
        g *= 1 / (1 + (lo / np.maximum(f, 1)) ** 4)
    if hi:
        g *= 1 / (1 + (f / hi) ** 4)
    if x.ndim > 1:
        g = g[:, None]
    return np.fft.irfft(X * g, n=len(x), axis=0)


def saw(freq, n, phase=0.0):
    t = np.arange(n) / SR
    p = (freq * t + phase) % 1.0
    return 2 * p - 1


def add(buf, sig, t0, gain=1.0, pan=0.0):
    i0 = at(t0)
    if i0 >= len(buf):
        return
    sig = sig[: len(buf) - i0]
    if sig.ndim == 1:
        l = np.cos((pan + 1) * np.pi / 4)
        r = np.sin((pan + 1) * np.pi / 4)
        buf[i0 : i0 + len(sig), 0] += sig * gain * l * 1.414
        buf[i0 : i0 + len(sig), 1] += sig * gain * r * 1.414
    else:
        buf[i0 : i0 + len(sig)] += sig * gain


# ---------------- instruments ----------------
def kick():
    n = at(0.42)
    t = np.arange(n) / SR
    f = 46 + 120 * np.exp(-t / 0.035)
    ph = 2 * np.pi * np.cumsum(f) / SR
    body = np.sin(ph) * np.exp(-t / 0.16)
    click = rng.standard_normal(n) * np.exp(-t / 0.002) * 0.3
    return np.tanh((body + click) * 1.6)


def clap():
    n = at(0.3)
    t = np.arange(n) / SR
    noise = fft_filter(rng.standard_normal(n), lo=900, hi=7000)
    e = np.zeros(n)
    for k, off in enumerate([0, 0.011, 0.022]):
        e += np.where(t >= off, np.exp(-(t - off) / (0.012 if k < 2 else 0.11)), 0)
    return noise * e * 0.55


def snare():
    n = at(0.22)
    t = np.arange(n) / SR
    tone = np.sin(2 * np.pi * 190 * t) * np.exp(-t / 0.05)
    noise = fft_filter(rng.standard_normal(n), lo=1500, hi=9000) * np.exp(-t / 0.07)
    return 0.45 * tone + 0.6 * noise


def hat(open_=False):
    n = at(0.25 if open_ else 0.05)
    t = np.arange(n) / SR
    noise = fft_filter(rng.standard_normal(n), lo=7000)
    return noise * np.exp(-t / (0.07 if open_ else 0.012))


def pluck(m, dur=0.22, bright=1.0):
    n = at(dur)
    f = midi(m)
    s = 0.6 * saw(f, n) + 0.4 * np.sign(np.sin(2 * np.pi * f * np.arange(n) / SR))
    e = env_ad(n, 0.002, 0.07 * bright + 0.03)
    # quick filter sweep: bright attack, darker tail
    fc = 600 + 5200 * bright * np.exp(-np.arange(n) / SR / 0.05)
    return onepole_lp(s, fc) * e


def supersaw(m_list, dur, detune=0.12, voices=5):
    n = at(dur)
    out = np.zeros((n, 2))
    for m in m_list:
        for v in range(voices):
            d = (v - (voices - 1) / 2) / ((voices - 1) / 2) * detune
            f = midi(m + d)
            pan = (v / (voices - 1)) * 2 - 1
            s = saw(f, n, phase=rng.random())
            out[:, 0] += s * np.cos((pan * 0.8 + 1) * np.pi / 4)
            out[:, 1] += s * np.sin((pan * 0.8 + 1) * np.pi / 4)
    out /= len(m_list) * voices ** 0.5
    return out * env_ad(n, 0.02, 10, 1.0, rel=0.08)[:, None]


def bass(m, dur):
    n = at(dur)
    f = midi(m)
    t = np.arange(n) / SR
    s = 0.7 * saw(f, n) + 0.5 * np.sin(2 * np.pi * f / 2 * t)
    s = onepole_lp(s, 380 + 900 * np.exp(-t / 0.06))
    return np.tanh(1.5 * s) * env_ad(n, 0.004, 10, 1.0, rel=0.03)


def impact(dur=1.6):
    n = at(dur)
    t = np.arange(n) / SR
    boom = np.sin(2 * np.pi * np.cumsum(38 + 60 * np.exp(-t / 0.08)) / SR) * np.exp(-t / 0.45)
    crash = fft_filter(rng.standard_normal(n), lo=3000) * np.exp(-t / 0.5) * 0.35
    return np.tanh(1.3 * boom) * 0.9 + crash


def whoosh(dur=0.45, up=True):
    n = at(dur)
    t = np.arange(n) / SR
    x = rng.standard_normal(n)
    sweep = (300 + 5000 * (t / dur) ** 2) if up else (5000 * (1 - t / dur) ** 2 + 300)
    y = onepole_lp(x, sweep) - onepole_lp(x, sweep * 0.25)
    return y * np.sin(np.pi * t / dur) ** 2 * 0.9


def riser(dur):
    n = at(dur)
    t = np.arange(n) / SR
    x = rng.standard_normal(n)
    y = onepole_lp(x, 400 + 9000 * (t / dur) ** 2.2)
    f = 200 * 2 ** (3 * t / dur)
    tone = np.sin(2 * np.pi * np.cumsum(f) / SR) * 0.2
    return (y * 0.6 + tone) * (t / dur) ** 1.8


def glass():
    """The ad gets smashed: bright broken-glass pings over a noise burst."""
    n = at(0.9)
    t = np.arange(n) / SR
    out = fft_filter(rng.standard_normal(n), lo=2500) * np.exp(-t / 0.06) * 0.7
    for _ in range(24):
        f = rng.uniform(2500, 9000)
        t0 = rng.uniform(0, 0.35)
        e = np.where(t >= t0, np.exp(-(t - t0) / rng.uniform(0.04, 0.2)), 0)
        out += np.sin(2 * np.pi * f * t) * e * rng.uniform(0.05, 0.18)
    return out


def jingle_note(m, dur):
    """Cheesy 'commercial break' chime: soft sine + bell overtone."""
    n = at(dur)
    t = np.arange(n) / SR
    f = midi(m)
    s = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * f * 2.76 * t) * np.exp(-t / 0.12)
    return s * env_ad(n, 0.01, 0.35)


def key_click():
    n = at(0.04)
    t = np.arange(n) / SR
    return fft_filter(rng.standard_normal(n), lo=1800, hi=8000) * np.exp(-t / 0.006) + np.sin(2 * np.pi * 1900 * t) * np.exp(
        -t / 0.004
    ) * 0.4


def coin(m):
    n = at(0.35)
    t = np.arange(n) / SR
    s = np.sign(np.sin(2 * np.pi * midi(m) * t)) * 0.5 + np.sin(2 * np.pi * midi(m + 12) * t) * 0.5
    return onepole_lp(s, 6000) * np.exp(-t / 0.09)


# ---------------- arrangement ----------------
G = dict(pad=[55, 59, 62], root=43)
D = dict(pad=[54, 57, 62], root=38)
Em = dict(pad=[55, 59, 64], root=40)
C = dict(pad=[55, 60, 64], root=36)
END = HITS['end']
AD_IN, AD_SMASH = HITS['adIn'], HITS['adSmash']
# (start, length, chord): I-V-vi-IV per bar, with a one-beat-pair D just before the end card
# so the final chord lands on the tonic exactly at END
CYCLE = [G, D, Em, C]
CHORDS = []
b = 0.0
while b + BAR <= END - 1:
    CHORDS.append((b, BAR, CYCLE[int(b / BAR) % 4]))
    b += BAR
if END - 1 > b:
    CHORDS.append((b, END - 1 - b, CYCLE[int(b / BAR) % 4]))
CHORDS.append((END - 1, 1.0, D))

drums = np.zeros((N, 2))
music = np.zeros((N, 2))  # pads, bass, arps (sidechained, muffled during the ad)
fx = np.zeros((N, 2))
send = np.zeros((N, 2))  # reverb send

K, CL, SN = kick(), clap(), snare()
HC, HO = hat(), hat(True)

kick_times = []
for b in np.arange(0, END, BEAT):
    if AD_IN <= b < AD_SMASH:
        continue
    add(drums, K, b, 0.95)
    kick_times.append(b)
    beat_in_bar = int(round((b % BAR) / BEAT))
    if beat_in_bar in (1, 3) and not (AD_IN - 1.0 <= b < AD_SMASH):
        add(drums, CL, b, 0.75, pan=0.05)
        add(send, CL, b, 0.25)
    if not (AD_IN <= b + 0.25 < AD_SMASH):
        add(drums, HO, b + 0.25, 0.22, pan=0.25)
    for k in range(4):
        tt = b + k * 0.125
        if not (AD_IN <= tt < AD_SMASH):
            add(drums, HC, tt, 0.12 if k % 2 else 0.07, pan=-0.3)

# snare roll into the ad gag (end of the montage), 16ths then 32nds, rising
for i, tt in enumerate(np.arange(AD_IN - 1.0, AD_IN - 0.5, 0.125)):
    add(drums, SN, tt, 0.25 + 0.05 * i, pan=0.1)
for i, tt in enumerate(np.arange(AD_IN - 0.5, AD_IN, 0.0625)):
    add(drums, SN, tt, 0.35 + 0.04 * i, pan=-0.1)

# chords, bass, arps
for t0, ln, ch in CHORDS:
    pad = supersaw(ch['pad'], ln)
    pad = fft_filter(pad, hi=3200)
    add(music, pad, t0, 0.38)
    add(send, pad, t0, 0.12)
    for k in range(int(ln / 0.25)):
        tt = t0 + k * 0.25
        if (k % 2) == 1:  # offbeat 8ths: pumping bass
            add(music, bass(ch['root'], 0.22), tt, 0.5)
    tones = ch['pad'] + [ch['pad'][0] + 12, ch['pad'][1] + 12]
    order = [0, 2, 4, 1, 3, 4, 2, 3]
    for k in range(int(ln / 0.125)):
        tt = t0 + k * 0.125
        m = tones[order[k % len(order)]] + 12
        pl = pluck(m, 0.2, bright=0.6 + 0.4 * ((k % 4) == 0))
        add(music, pl, tt, 0.16, pan=0.35 if k % 2 else -0.35)
        add(send, pl, tt, 0.05)

# hook motif on top for the first 8 bars-worth of energy (bars 0-3 and 6-7)
motif = [(0.0, 74), (0.25, 71), (0.5, 74), (0.75, 76), (1.0, 74), (1.5, 79), (1.75, 78)]
for bar0 in (0, 4, 12):
    for off, m in motif:
        tt = bar0 + off
        if tt < END:
            pl = pluck(m, 0.3, 1.0)
            add(music, pl, tt, 0.2, pan=0.1)
            add(send, pl, tt, 0.09)

# sidechain pump on the music bus
pump = np.ones(N)
t_idx = np.arange(N) / SR
for kt in kick_times:
    i0 = at(kt)
    seg = np.arange(min(at(0.3), N - i0)) / SR
    pump[i0 : i0 + len(seg)] = np.minimum(pump[i0 : i0 + len(seg)], 1 - 0.55 * np.exp(-seg / 0.09))
music *= pump[:, None]

# the ad gag: muffle the music (low-pass) and duck everything, play the cheesy chime
muff = np.ones(N)
i_in, i_out = at(AD_IN), at(AD_SMASH)
muff[i_in:i_out] = 0
lp_music = onepole_lp(music, 500)
mix_m = np.where(muff[:, None] > 0.5, music, lp_music * 0.6)
music = mix_m
for k, (off, m) in enumerate([(0.0, 79), (0.12, 76), (0.24, 72)]):
    add(fx, jingle_note(m, 0.4), AD_IN + off, 0.32)
    add(send, jingle_note(m, 0.4), AD_IN + off, 0.15)

# ---------------- FX ----------------
add(fx, impact(), 0.0, 0.55)
add(fx, impact(), HITS['logo'], 0.75)  # FROSTLINE title slam
add(send, impact(), HITS['logo'], 0.2)
montage = [s['t0'] for s in TL['segments'] if s.get('name')][1:]
for tt in TL['cuts']:
    if tt in montage:
        add(fx, whoosh(0.25), tt - 0.18, 0.18, pan=rng.uniform(-0.4, 0.4))
    else:
        add(fx, whoosh(0.4), tt - 0.3, 0.32, pan=rng.uniform(-0.4, 0.4))
add(fx, riser(1.0), AD_IN - 1.0, 0.35)
add(fx, glass(), AD_SMASH, 0.55)
add(fx, impact(), AD_SMASH, 0.8)
add(send, glass(), AD_SMASH, 0.25)
# keyboard clicks, one per edit the code card shows (backspace, '0', '.', '5')
ts, te = HITS['typeStart'], HITS['typeEnd']
for i in range(1, 5):
    add(fx, key_click(), ts + (te - ts) * i / 4, 0.3, pan=rng.uniform(-0.2, 0.2))
add(fx, coin(88), te + 0.08, 0.06)
# gold medal sparkle on the results screen
for k, m in enumerate([84, 88, 91, 96]):
    add(fx, coin(m), HITS['medal'] + k * 0.07, 0.1)
# end card: big tonic chord, sub boom, coin sparkle, long tail
fin = supersaw([43, 55, 59, 62, 67, 71], DUR - END, detune=0.15, voices=7)  # rings to the last frame
fin *= np.exp(-np.arange(len(fin)) / SR / 1.3)[:, None]
add(music, fin, END, 0.55)
add(send, fin, END, 0.35)
add(fx, impact(2.0), END, 0.85)
add(fx, K, END, 0.9)
for k, m in enumerate([79, 83, 86, 91, 95]):
    add(fx, coin(m), END + 0.1 + k * 0.06, 0.1, pan=(k - 2) * 0.2)
    add(send, coin(m), END + 0.1 + k * 0.06, 0.06)

# ---------------- reverb (FFT convolution with a decaying noise IR) ----------------
ir_n = at(1.6)
ir_t = np.arange(ir_n) / SR
ir = rng.standard_normal((ir_n, 2)) * np.exp(-ir_t / 0.45)[:, None]
ir = fft_filter(ir, lo=250, hi=7000)
ir /= np.sqrt((ir ** 2).sum(axis=0))
L = 1 << int(np.ceil(np.log2(N + ir_n)))
wet = np.fft.irfft(np.fft.rfft(send, L, axis=0) * np.fft.rfft(ir, L, axis=0), L, axis=0)[:N]

mix = drums * 0.9 + music + fx + wet * 0.5
# gentle fade-out on the last 0.6 s and a short fade-in so the first frame isn't a click
fade = np.ones(N)
fade[-at(0.6):] = np.linspace(1, 0, at(0.6)) ** 1.5
fade[: at(0.01)] = np.linspace(0, 1, at(0.01))
mix *= fade[:, None]
# master: normalize, then a gentle soft clip that only rounds the peaks
print('pre-master peak %.2f' % np.max(np.abs(mix)))
mix /= np.percentile(np.abs(mix), 99.95)
mix = np.tanh(mix * 0.9)
mix *= 10 ** (-1 / 20) / np.max(np.abs(mix))

out = sys.argv[1] if len(sys.argv) > 1 else 'music.wav'
with wave.open(out, 'wb') as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((mix * 32767).astype('<i2').tobytes())
print('wrote', out)
