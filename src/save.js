// Per-device progress in localStorage. Every access is guarded: storage can be missing or
// throw (private mode, previews), and the game must run fine without it.
// No structuredClone: iOS 15.0–15.3 Safari lacks it.
const KEY = 'frostline.save.v1';
const fresh = () => ({
  bank: 0,
  unlocked: ['powder', 'glacier'],
  best: {}, // id -> { time, score, coins, medal, splits: [s at each whole second] }
  settings: { sound: true },
  seenHelp: false,
  rider: 'pip',
  ownedRiders: ['pip'],
});

export function loadSave() {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return fresh();
    const d = JSON.parse(raw);
    const base = fresh();
    const out = { ...base, ...d, settings: { ...base.settings, ...(d.settings || {}) } };
    if (!Array.isArray(out.ownedRiders)) out.ownedRiders = ['pip'];
    if (!out.ownedRiders.includes('pip')) out.ownedRiders.unshift('pip');
    if (!out.ownedRiders.includes(out.rider)) out.rider = 'pip';
    if (!Array.isArray(out.unlocked)) out.unlocked = base.unlocked;
    if (!out.best || typeof out.best !== 'object') out.best = {};
    return out;
  } catch {
    return fresh();
  }
}

export function writeSave(save) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(save));
  } catch {
    /* storage unavailable: progress lasts for this session only */
  }
}
