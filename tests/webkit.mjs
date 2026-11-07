// WebKit smoke test: runs the built game in WebKitGTK (the same WebKit + JavaScriptCore engine
// family as iPhone Safari) under Xvfb, driven over raw W3C WebDriver HTTP calls (no Selenium).
//
// Usage:
//   node build.mjs && node tests/webkit.mjs [--mountains powder,neon,lunar] [--times 3,10,20]
//        [--landscape] [--root <dir with dist/dev.html>] [--no-ui] [--no-input] [--no-legacy]
//        [--no-nogl] [--no-leak] [--no-ctxloss] [--strict] [--display :0]
//
// Needs (Ubuntu 24.04): apt-get install -y webkit2gtk-driver xvfb  (Mesa llvmpipe gives WebGL 2;
// WebKit reports it as "Apple GPU"). Nothing else: no Selenium, no Playwright WebKit build.
// Writes the test pages, screenshots and report.json to tests/out/webkit/. Never touches dist/.
// --root lets you test another checkout (e.g. a git worktree of the last commit) after running
// `node build.mjs` inside it; three.js is always served from this project's node_modules.
//
// Scenarios:
//   run      per mountain: load, menu shot, setAutopilot(true) + startRun(id), simulate --times,
//            snapshot() must show state 'run', s rising, coins collected, draw calls > 0, and the
//            screenshot must contain a real rendered frame (pixel variance); then a few real rAF
//            frames, then simulate to the finish and expect the results screen.
//   ui       real WebDriver clicks (trusted gestures): mountain card -> countdown -> run, pause
//            button -> pause screen -> resume. Also records the AudioContext state after the tap.
//   input    real touch pointer events on #stage: drag steers, tap jumps.
//   legacy   emulates iOS 15.0-15.3 (no structuredClone / Array#at / Object.hasOwn): must boot.
//   leak     4 restarts: renderer.info.memory geometries/textures and scene children must not grow.
//   ctxloss  WEBGL_lose_context lose + restore mid-run: the game must render again.
//   nogl     WebGL unavailable: the page must show a message instead of a blank screen.
// leak, ctxloss, legacy + nogl failures are reported as WARN unless --strict (they track REVIEW.md items).
// Exit code: 0 = all hard checks passed, 1 = a hard check failed, 2 = setup problem.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (k) => args.includes('--' + k);
const gameRoot = path.resolve(opt('root', project));
const mountains = opt('mountains', 'powder,neon,lunar').split(',').filter(Boolean);
const times = opt('times', '3,10,20').split(',').map(Number);
const landscape = flag('landscape');
const strict = flag('strict');
const VW = landscape ? 844 : 390; // iPhone 14 CSS viewport
const VH = landscape ? 390 : 844;
const tagSfx = landscape ? '-land' : '';
const outDir = path.join(project, 'tests/out/webkit');
fs.mkdirSync(outDir, { recursive: true });

const THREE_CDN = 'https://cdn.jsdelivr.net/npm/three@0.159.0/build/three.min.js';
const THREE_LOCAL = path.join(project, 'node_modules/three/build/three.min.js');
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const procs = [];
const log = (...a) => console.error('[webkit]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function cleanup() {
  for (const p of procs.reverse()) {
    try {
      process.kill(-p.pid, 'SIGTERM'); // whole process group (driver -> MiniBrowser -> web procs)
    } catch {
      try {
        p.kill('SIGTERM');
      } catch {}
    }
  }
  procs.length = 0;
}
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => (cleanup(), process.exit(130)));

// ---------- test pages (copies of dist/dev.html: local three.js + error collector) ----------
const distPage = path.join(gameRoot, 'dist/dev.html');
if (!fs.existsSync(distPage)) {
  console.error(`${distPage} missing: run \`node build.mjs\` first`);
  process.exit(2);
}
if (!fs.existsSync(THREE_LOCAL)) {
  console.error('node_modules/three missing: run `npm install`');
  process.exit(2);
}
// Injected first in <head>: window.onerror-style collector (capturing 'error' listener, which
// also sees failed <script> loads) + unhandledrejection + console.error/warn mirror.
const COLLECTOR = `<script>
(function(){
  var E = window.__wkErrors = [];
  var push = function(kind, msg){ try { E.push(kind + ': ' + String(msg).slice(0, 400)); } catch (e) {} };
  window.addEventListener('error', function(e){
    if (e.target && e.target !== window && (e.target.src || e.target.href)) push('resource', e.target.src || e.target.href);
    else push('error', (e.message || e) + (e.filename ? ' @' + e.filename.split('/').pop() + ':' + e.lineno + ':' + e.colno : ''));
  }, true);
  window.addEventListener('unhandledrejection', function(e){ push('unhandledrejection', e.reason && (e.reason.stack || e.reason.message) || e.reason); });
  ['error','warn'].forEach(function(k){ var o = console[k]; console[k] = function(){ push('console.' + k, Array.prototype.map.call(arguments, String).join(' ')); return o.apply(console, arguments); }; });
})();
</script>`;
// iOS 15.0-15.3 lack these (added in Safari 15.4). Delete them before the game script runs.
const LEGACY = `<script>
  try { delete window.structuredClone; } catch (e) {}
  try { delete Array.prototype.at; delete String.prototype.at; delete Object.hasOwn; } catch (e) {}
  window.__legacyEmulated = typeof structuredClone === 'undefined';
</script>`;
const NOGL = `<script>
  (function(){ var g = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(t){ return /webgl/i.test(t) ? null : g.apply(this, arguments); }; })();
</script>`;

function makePage(name, extraHead = '') {
  let html = fs.readFileSync(distPage, 'utf8');
  if (!html.includes(THREE_CDN)) throw new Error('three.js CDN URL not found in dist/dev.html');
  html = html.replace(THREE_CDN, '/__three.min.js');
  // Google Fonts is unreachable from this container; drop it so load isn't held up.
  html = html.replace(/<link[^>]+fonts\.(googleapis|gstatic)\.com[^>]*>\n?/g, '');
  html = html.replace(/<head>/i, `<head>\n${COLLECTOR}\n${extraHead}`);
  fs.writeFileSync(path.join(outDir, name), html);
  return '/' + name;
}

// ---------- static server: test pages from tests/out/webkit + local three.js ----------
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = u === '/__three.min.js' ? THREE_LOCAL : path.join(outDir, path.normalize(u));
  if (!f.startsWith(outDir) && f !== THREE_LOCAL) return res.writeHead(403).end();
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return res.writeHead(404).end('not found');
  const type = f.endsWith('.html') ? 'text/html; charset=utf-8' : f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
server.unref();

// ---------- PNG decode (8-bit RGB/RGBA, non-interlaced: what WebKit screenshots produce) ----------
function decodePng(buf) {
  let p = 8;
  let w = 0;
  let h = 0;
  let ct = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) return null;
      ct = data[9];
    } else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0;
  if (!bpp) return null;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[row + i - bpp] : 0;
      const b = y > 0 ? px[row - stride + i] : 0;
      const c = i >= bpp && y > 0 ? px[row - stride + i - bpp] : 0;
      let v = src[i];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[row + i] = v & 255;
    }
  }
  return { w, h, bpp, px };
}
// Luma spread + rough colour count over the middle band of the frame (skips the HUD strips).
function frameStats(img) {
  if (!img) return null;
  const { w, h, bpp, px } = img;
  let n = 0;
  let sum = 0;
  let sq = 0;
  const colours = new Set();
  for (let y = Math.floor(h * 0.15); y < h * 0.8; y += 3) {
    for (let x = 0; x < w; x += 3) {
      const i = (y * w + x) * bpp;
      const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      sum += l;
      sq += l * l;
      n++;
      colours.add(((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4));
    }
  }
  const mean = sum / n;
  return { meanLuma: Math.round(mean), lumaStd: +Math.sqrt(Math.max(0, sq / n - mean * mean)).toFixed(1), colours: colours.size };
}

// ---------- Xvfb + WebKitWebDriver ----------
async function freePort() {
  return new Promise((res) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
}

async function startXvfb() {
  if (opt('display')) return opt('display');
  const x = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1600x1200x24', '-nolisten', 'tcp'], {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
    detached: true,
  });
  procs.push(x);
  let errText = '';
  x.stderr.on('data', (d) => (errText += d));
  const num = await new Promise((res, rej) => {
    let buf = '';
    x.stdio[3].on('data', (d) => {
      buf += d;
      if (buf.includes('\n')) res(buf.trim());
    });
    x.on('error', (e) => rej(new Error(`Xvfb failed to start (${e.message}); apt-get install -y xvfb`)));
    x.on('exit', (c) => rej(new Error(`Xvfb exited ${c}: ${errText}`)));
    setTimeout(() => rej(new Error('Xvfb did not report a display')), 10000);
  });
  return ':' + num;
}

const t0All = Date.now();
const display = await startXvfb().catch((e) => {
  console.error(e.message);
  process.exit(2);
});
// MiniBrowser's toolbar keeps GTK windows >= ~447 px wide. A private GTK stylesheet shrinks
// the browser chrome (not the web content) so the CSS viewport can be exactly 390 px.
const xdg = path.join(outDir, 'xdg');
fs.mkdirSync(path.join(xdg, 'gtk-3.0'), { recursive: true });
fs.writeFileSync(path.join(xdg, 'gtk-3.0/gtk.css'), '* { min-width: 0; min-height: 0; padding: 0; margin: 0; font-size: 2px; }\n');
const wdPort = await freePort();
const wdLog = fs.createWriteStream(path.join(outDir, 'webdriver.log'));
const browserConsole = [];
const wd = spawn('WebKitWebDriver', [`--port=${wdPort}`], {
  // LIBGL_ALWAYS_SOFTWARE: Mesa llvmpipe (no GPU in CI). DMABUF renderer off: Xvfb has no DRI3.
  env: { ...process.env, DISPLAY: display, XDG_CONFIG_HOME: xdg, LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1', GDK_BACKEND: 'x11' },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
procs.push(wd);
wd.on('error', (e) => {
  console.error(`WebKitWebDriver failed to start (${e.message}); apt-get install -y webkit2gtk-driver`);
  process.exit(2);
});
for (const s of [wd.stdout, wd.stderr]) {
  s.on('data', (d) => {
    wdLog.write(d);
    for (const line of String(d).split('\n')) if (/CONSOLE (JS|JAVASCRIPT) ERROR|CONSOLE.*(Error|error)/.test(line)) browserConsole.push(line.trim());
  });
}

const W = `http://127.0.0.1:${wdPort}`;
async function call(method, p, body) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(W + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok || j.value?.error) throw Object.assign(new Error(`${method} ${p}: ${j.value?.error} ${j.value?.message ?? ''}`), { wd: j.value });
      return j.value;
    } catch (e) {
      if (e.wd || attempt > 40) throw e;
      await sleep(250); // driver still starting
    }
  }
}

const session = await call('POST', '/session', {
  capabilities: {
    alwaysMatch: {
      'webkitgtk:browserOptions': {
        args: ['--automation', `--user-agent=${IPHONE_UA}`, '--enable-write-console-messages-to-stdout=true', '--enable-webgl=true'],
      },
      timeouts: { script: 120000, pageLoad: 60000 },
    },
  },
});
const sid = session.sessionId;
const S = (p) => `/session/${sid}${p}`;
const exec = (fn, ...a) => call('POST', S('/execute/sync'), { script: `return (${fn}).apply(null, arguments)`, args: a });
const execAsync = (fn, ...a) =>
  call('POST', S('/execute/async'), {
    script: `const done = arguments[arguments.length - 1]; Promise.resolve((${fn}).apply(null, Array.prototype.slice.call(arguments, 0, -1))).then(done, (e) => done({ __err: String(e && e.stack || e) }));`,
    args: a,
  });
async function shot(name) {
  const b64 = await call('GET', S('/screenshot'));
  const buf = Buffer.from(b64, 'base64');
  fs.writeFileSync(path.join(outDir, name), buf);
  let stats = null;
  try {
    stats = frameStats(decodePng(buf));
  } catch {}
  return { file: 'tests/out/webkit/' + name, stats };
}
async function waitFor(fn, timeoutMs, ...a) {
  const t0 = Date.now();
  for (;;) {
    const v = await exec(fn, ...a).catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(200);
  }
}
const elementId = (el) => Object.values(el)[0];
async function click(css) {
  const el = await call('POST', S('/element'), { using: 'css selector', value: css });
  await call('POST', S(`/element/${elementId(el)}/click`), {});
}

// size the window so the CSS viewport is iPhone 14 sized (MiniBrowser adds a toolbar)
await call('POST', S('/window/rect'), { width: VW, height: VH });
{
  const vp = await exec(() => ({ w: innerWidth, h: innerHeight }));
  if (vp.w !== VW || vp.h !== VH) await call('POST', S('/window/rect'), { width: VW + (VW - vp.w), height: VH + (VH - vp.h) });
}

const report = { engine: session.capabilities, gameRoot, display, base, viewport: null, env: null, scenarios: [], checks: [] };
const check = (scenario, name, ok, detail, soft = false) => {
  report.checks.push({ scenario, name, ok: !!ok, soft, detail });
  log(`${ok ? 'PASS' : soft && !strict ? 'WARN' : 'FAIL'} [${scenario}] ${name}${detail !== undefined ? ' - ' + JSON.stringify(detail) : ''}`);
};
const pageErrors = () => exec(() => window.__wkErrors || []);
// r159's global build always warns that build/three.min.js is deprecated: expected, not ours.
const isNoise = (e) => /fonts\.(googleapis|gstatic)/.test(e) || /build\/three(\.min)?\.js" are deprecated/.test(e);

// Resolves once the game booted, showed its fallback text, or threw during boot.
async function load(url, timeoutMs = 20000) {
  await call('POST', S('/url'), { url: base + url });
  return waitFor(
    () =>
      window.__frostline ? 'booted' : document.body.innerText.includes('Could not') ? 'fallback' : (window.__wkErrors || []).some((e) => e.indexOf('error: ') === 0) ? 'threw' : null,
    timeoutMs
  );
}

// ---------- environment probe ----------
const mainUrl = makePage('dev.html');
await load(mainUrl);
report.viewport = await exec(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio }));
report.env = await exec(() => {
  const c = document.createElement('canvas');
  const g2 = c.getContext('webgl2');
  const g = g2 || document.createElement('canvas').getContext('webgl');
  const ext = g && g.getExtension('WEBGL_debug_renderer_info');
  const fr = window.__frostline;
  return {
    ua: navigator.userAgent,
    webgl: g ? g.getParameter(g.VERSION) : null,
    renderer: g ? (ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)) : null,
    maxTexture: g && g.getParameter(g.MAX_TEXTURE_SIZE),
    threeRev: window.THREE && THREE.REVISION,
    gameRendererIsWebGL2: fr ? fr.game.renderer.capabilities.isWebGL2 : null,
    features: {
      structuredClone: typeof structuredClone,
      arrayAt: typeof [].at,
      wakeLock: !!navigator.wakeLock,
      pointerEvents: typeof PointerEvent,
      audioContext: typeof (window.AudioContext || window.webkitAudioContext),
      localStorage: (() => {
        try {
          localStorage.setItem('__t', '1');
          localStorage.removeItem('__t');
          return true;
        } catch {
          return false;
        }
      })(),
      cssDvh: CSS.supports('height', '100dvh'),
      cssSafeArea: CSS.supports('padding-top', 'env(safe-area-inset-top)'),
      cssTextWrapBalance: CSS.supports('text-wrap', 'balance'),
      cssBackdrop: CSS.supports('backdrop-filter', 'blur(2px)') || CSS.supports('-webkit-backdrop-filter', 'blur(2px)'),
      cssConic: CSS.supports('background', 'conic-gradient(red, blue)'),
    },
  };
});
log('engine', report.engine.browserName, report.engine.browserVersion, '| WebGL:', report.env.webgl, '| viewport', report.viewport);
check('env', 'WebGL available', !!report.env.webgl, report.env.webgl);
check('env', 'viewport is iPhone 14 sized', report.viewport.w === VW && report.viewport.h === VH, report.viewport);

// ---------- run scenario per mountain ----------
for (const m of mountains) {
  const tS = Date.now();
  const sc = { scenario: 'run', mountain: m, shots: [], snaps: [] };
  report.scenarios.push(sc);
  const booted = (await load(mainUrl)) === 'booted';
  check(m, 'boots (window.__frostline present)', booted);
  if (!booted) {
    sc.errors = await pageErrors();
    continue;
  }
  await sleep(1200); // let the attract run render a few frames
  sc.menuState = await exec(() => window.__frostline.game.state);
  sc.shots.push(await shot(`wk-${m}${tagSfx}-menu.png`));
  await exec((id) => {
    window.__frostline.setAutopilot(true);
    window.__frostline.startRun(id);
  }, m);
  const counted = await waitFor(() => ['countdown', 'run'].includes(window.__frostline.game.state), 30000);
  check(m, 'startRun reaches countdown', counted, await exec(() => window.__frostline.game.state));
  if (!counted) {
    sc.errors = await pageErrors();
    continue;
  }
  let t = 0;
  const runShots = [];
  for (const target of times) {
    const step = target - t;
    if (step > 0) await exec((s) => window.__frostline.simulate(s), step);
    t = target;
    await sleep(300); // real frames: rAF loop, spray, coin spin
    const snap = await exec(() => window.__frostline.snapshot());
    sc.snaps.push({ t: target, ...snap });
    const sh = await shot(`wk-${m}${tagSfx}-t${target}.png`);
    sc.shots.push(sh);
    runShots.push(sh);
    if (snap.state !== 'run') break;
  }
  const sn = sc.snaps;
  check(m, "snapshot state is 'run'", sn.length && sn.every((q) => q.state === 'run'), sn.map((q) => q.state));
  check(m, 's increases', sn.length > 1 && sn.every((q, i) => i === 0 || q.s > sn[i - 1].s), sn.map((q) => Math.round(q.s)));
  check(m, 'coins collected', sn.length && sn[sn.length - 1].coins > 0, sn.map((q) => q.coins));
  check(m, 'renders (draw calls > 0)', sn.length && sn[sn.length - 1].drawCalls > 0, sn.map((q) => q.drawCalls));
  // A real frame has texture: a black/blank canvas (lost context, shader compile failure) does not.
  const st = runShots.map((s) => s.stats);
  check(m, 'screenshots show a rendered scene (luma std > 6, > 40 colours)', st.length && st.every((q) => q && q.lumaStd > 6 && q.colours > 40), st);
  // real-time loop keeps advancing on its own (rAF in WebKit)
  const rt = await execAsync(
    () =>
      new Promise((res) => {
        const f = window.__frostline;
        const t0 = f.game.player.time;
        let n = 0;
        const p0 = performance.now();
        const tick = () => {
          if (++n < 30) requestAnimationFrame(tick);
          else res({ dtGame: f.game.player.time - t0, fps: Math.round((30 * 1000) / (performance.now() - p0)), ctxLost: f.game.renderer.getContext().isContextLost() });
        };
        requestAnimationFrame(tick);
      })
  );
  sc.realtime = rt;
  // where the frame time goes: game logic vs GPU submit (gl.finish forces the software GL work)
  sc.frameBudget = await exec(() => {
    const g = window.__frostline.game;
    const gl = g.renderer.getContext();
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) g.tick(1 / 60);
    const t1 = performance.now();
    for (let i = 0; i < 5; i++) g.render();
    gl.finish();
    const t2 = performance.now();
    return { tickMs: +((t1 - t0) / 20).toFixed(2), renderMs: +((t2 - t1) / 5).toFixed(1) };
  }).catch((e) => ({ error: e.message.slice(0, 120) }));
  log(`${m}: rAF ${rt?.fps} fps; tick ${sc.frameBudget.tickMs} ms, render ${sc.frameBudget.renderMs} ms (software GL)`);
  check(m, 'rAF loop advances game time', rt && rt.dtGame > 0, rt);
  check(m, 'WebGL context not lost', rt && !rt.ctxLost);
  // finish the run and check the results screen
  const end = await exec(() => {
    const f = window.__frostline;
    for (let i = 0; i < 600 && f.game.state === 'run'; i++) f.simulate(1);
    return f.snapshot();
  });
  // results appear after a 1.6 s real-time finish animation (dt is clamped to 50 ms per frame,
  // so on slow software GL this can take several seconds of wall time)
  await waitFor(() => window.__frostline.game.state === 'results', 20000);
  await sleep(300);
  sc.end = await exec(() => ({
    ...window.__frostline.snapshot(),
    resultsVisible: !!document.getElementById('results') && !document.getElementById('results').hidden,
    title: document.getElementById('res-title')?.textContent,
  }));
  sc.shots.push(await shot(`wk-${m}${tagSfx}-end.png`));
  check(m, 'reaches finish -> results screen', sc.end.state === 'results' && sc.end.resultsVisible, { endSim: end.state, now: sc.end.state, time: end.time });
  const errs = (await pageErrors()).filter((e) => !isNoise(e));
  sc.errors = errs;
  check(m, 'no JS errors', errs.length === 0, errs.slice(0, 5));
  sc.seconds = Math.round((Date.now() - tS) / 1000);
}

// ---------- ui scenario: real clicks through the menu and pause flow ----------
if (!flag('no-ui')) {
  const sc = { scenario: 'ui' };
  report.scenarios.push(sc);
  await load(mainUrl);
  await sleep(600);
  try {
    await click('#mountain-list .card:not(.locked)'); // trusted gesture -> startRun + audio.unlock
    const ran = await waitFor(() => ['countdown', 'run'].includes(window.__frostline.game.state), 20000);
    check('ui', 'tapping a mountain card starts a run', ran, await exec(() => window.__frostline.game.state));
    sc.audio = await exec(() => {
      const a = window.__frostline.game.audio;
      return a && a.ctx ? a.ctx.state : 'no AudioContext';
    });
    log('ui: AudioContext after card tap =', sc.audio, '(informational: WebKitGTK has no iOS ringer/interruption model)');
    await waitFor(() => window.__frostline.game.state === 'run', 20000); // 3.2 s countdown, real time
    const before = await exec(() => window.__frostline.game.state);
    await click('#btn-pause');
    const paused = await waitFor(() => window.__frostline.game.state === 'paused' && !document.getElementById('pause').hidden, 5000);
    check('ui', 'pause button pauses and shows the pause screen', paused, await exec(() => window.__frostline.game.state));
    sc.shot = await shot(`wk-ui${tagSfx}-pause.png`);
    await click('#btn-resume');
    const resumed = await waitFor((st) => window.__frostline.game.state === st && document.getElementById('pause').hidden, 5000, before);
    check('ui', `resume button returns to '${before}'`, resumed, await exec(() => window.__frostline.game.state));
  } catch (e) {
    check('ui', 'menu/pause flow is clickable', false, e.message.slice(0, 200));
  }
  sc.errors = (await pageErrors()).filter((e) => !isNoise(e));
  check('ui', 'no JS errors', sc.errors.length === 0, sc.errors.slice(0, 5));
}

// ---------- input scenario: real touch pointer events through WebKit ----------
if (!flag('no-input')) {
  const sc = { scenario: 'input' };
  report.scenarios.push(sc);
  await load(mainUrl);
  await exec(() => {
    window.__frostline.setAutopilot(false);
    window.__frostline.startRun('powder');
  });
  await waitFor(() => window.__frostline.game.state === 'countdown', 30000);
  await exec(() => window.__frostline.simulate(1)); // skip countdown -> run
  const x0 = await exec(() => window.__frostline.game.player.x);
  const cx = Math.round(VW / 2);
  const cy = Math.round(VH * 0.6);
  const drag = async (type) =>
    call('POST', S('/actions'), {
      actions: [
        {
          type: 'pointer',
          id: 'p1',
          parameters: { pointerType: type },
          actions: [
            { type: 'pointerMove', origin: 'viewport', x: cx, y: cy, duration: 0 },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerMove', origin: 'viewport', x: cx + 60, y: cy, duration: 120 },
            { type: 'pause', duration: 700 },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    });
  let pointerType = 'touch';
  try {
    await drag('touch');
  } catch (e) {
    sc.touchError = e.message;
    pointerType = 'mouse';
    await drag('mouse');
  }
  await call('DELETE', S('/actions')).catch(() => {});
  const x1 = await exec(() => window.__frostline.game.player.x);
  sc.pointerType = pointerType;
  check('input', `drag right steers right (${pointerType})`, x1 - x0 > 0.5, { x0, x1 });
  // tap -> ollie when grounded (or a grab if a roller had already popped the rider airborne)
  await exec(() => {
    const f = window.__frostline;
    f.__tap = null;
    const p = f.game.player;
    const orig = p._action.bind(p);
    p._action = (a) => {
      f.__tap = f.__tap || { action: a, grounded: p.grounded };
      return orig(a);
    };
  });
  await call('POST', S('/actions'), {
    actions: [
      {
        type: 'pointer',
        id: 'p2',
        parameters: { pointerType },
        actions: [
          { type: 'pointerMove', origin: 'viewport', x: cx, y: cy, duration: 0 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 60 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  });
  await sleep(300);
  sc.tap = await exec(() => window.__frostline.__tap);
  check('input', `tap is read as jump (${pointerType})`, sc.tap && sc.tap.action === 'jump', sc.tap);
  sc.errors = (await pageErrors()).filter((e) => !isNoise(e));
  check('input', 'no JS errors', sc.errors.length === 0, sc.errors.slice(0, 5));
}

// ---------- leak: GPU resources must not grow across restarts ----------
if (!flag('no-leak')) {
  const sc = { scenario: 'leak', memory: [] };
  report.scenarios.push(sc);
  await load(mainUrl);
  for (let k = 0; k < 4; k++) {
    await exec(() => {
      window.__frostline.setAutopilot(true);
      window.__frostline.startRun('powder');
    });
    await waitFor(() => window.__frostline.game.state === 'countdown', 30000);
    await exec(() => window.__frostline.simulate(2));
    await sleep(150);
    sc.memory.push(await exec(() => ({ ...window.__frostline.game.renderer.info.memory, programs: window.__frostline.game.renderer.info.programs.length, sceneChildren: window.__frostline.game.scene.children.length })));
  }
  const [a, , , d] = sc.memory;
  check('leak', 'restarting a run does not leak geometries/textures/scene nodes', d.geometries <= a.geometries && d.textures <= a.textures && d.sceneChildren <= a.sceneChildren, sc.memory, true);
}

// ---------- WebGL context loss + restore (iOS drops contexts of backgrounded tabs) ----------
if (!flag('no-ctxloss')) {
  const sc = { scenario: 'ctxloss' };
  report.scenarios.push(sc);
  await load(mainUrl);
  await exec(() => {
    window.__frostline.setAutopilot(true);
    window.__frostline.startRun('powder');
  });
  await waitFor(() => window.__frostline.game.state === 'countdown', 30000);
  await exec(() => window.__frostline.simulate(4));
  const lost = await exec(() => {
    const ext = window.__frostline.game.renderer.getContext().getExtension('WEBGL_lose_context');
    if (!ext) return 'no WEBGL_lose_context';
    window.__ctxExt = ext;
    ext.loseContext();
    return 'lost';
  });
  sc.lost = lost;
  if (lost === 'lost') {
    await sleep(500);
    await exec(() => window.__ctxExt.restoreContext());
    await sleep(800);
    await exec(() => window.__frostline.simulate(1));
    await sleep(400);
    sc.after = await exec(() => ({ lost: window.__frostline.game.renderer.getContext().isContextLost(), snap: window.__frostline.snapshot() }));
    sc.shot = await shot(`wk-ctxloss${tagSfx}.png`);
    sc.errors = (await pageErrors()).filter((e) => !isNoise(e) && !/CONTEXT_LOST|context lost/i.test(e));
    check('ctxloss', 'renders again after WebGL context loss + restore', !sc.after.lost && sc.shot.stats && sc.shot.stats.lumaStd > 6 && sc.errors.length === 0, { stats: sc.shot.stats, errors: sc.errors.slice(0, 3) }, true);
  }
}

// ---------- legacy iOS 15.0-15.3 API emulation ----------
if (!flag('no-legacy')) {
  const sc = { scenario: 'legacy' };
  report.scenarios.push(sc);
  const url = makePage('dev-legacy.html', LEGACY);
  // Fresh profile state matters: a stored save takes the structuredClone path too.
  await load(mainUrl);
  await exec(() => localStorage.removeItem('frostline.save.v1'));
  const ok = await load(url, 8000);
  sc.emulated = await exec(() => window.__legacyEmulated);
  sc.booted = ok === 'booted';
  sc.errors = (await pageErrors()).filter((e) => !isNoise(e));
  sc.shot = await shot(`wk-legacy${tagSfx}-menu.png`);
  check('legacy', 'boots without structuredClone/Array#at/Object.hasOwn (iOS 15.0-15.3)', sc.booted && sc.errors.length === 0, sc.errors.slice(0, 3), true);
}

// ---------- WebGL unavailable ----------
if (!flag('no-nogl')) {
  const sc = { scenario: 'nogl' };
  report.scenarios.push(sc);
  const url = makePage('dev-nogl.html', NOGL);
  sc.outcome = await load(url, 8000);
  await sleep(500);
  sc.errors = (await pageErrors()).filter((e) => !isNoise(e));
  sc.visibleText = await exec(() => document.body.innerText.slice(0, 300));
  sc.shot = await shot(`wk-nogl${tagSfx}.png`);
  const graceful = /webgl|3d|graphics|could not|can't|cannot|unsupported/i.test(sc.visibleText) && (await exec(() => document.getElementById('menu')?.hidden !== false));
  check('nogl', 'shows a message when WebGL is unavailable', graceful, { outcome: sc.outcome, errors: sc.errors.slice(0, 2), text: sc.visibleText.slice(0, 80) }, true);
}

report.browserConsole = browserConsole.slice(0, 50);
await call('DELETE', S('')).catch(() => {});
const hard = report.checks.filter((c) => !c.ok && (!c.soft || strict));
const soft = report.checks.filter((c) => !c.ok && c.soft && !strict);
report.summary = { passed: report.checks.filter((c) => c.ok).length, failed: hard.length, warnings: soft.length, seconds: Math.round((Date.now() - t0All) / 1000) };
fs.writeFileSync(path.join(outDir, `report${tagSfx}.json`), JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    { summary: report.summary, engine: `${report.engine.browserName} ${report.engine.browserVersion}`, webgl: report.env.webgl, renderer: report.env.renderer, viewport: report.viewport, failures: hard, warnings: soft },
    null,
    2
  )
);
cleanup();
process.exit(hard.length ? 1 : 0);
