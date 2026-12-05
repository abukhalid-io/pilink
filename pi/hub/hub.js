'use strict';
// PiLink Hub: a 256x144 one-bit screen in the style of a pocket gadget, driven by keyboard, mouse or touch.
// Everything is drawn black-on-white into `ink`, then thresholded onto the orange LCD canvas.

const W = 384, H = 216, ROW = 16, LIST_Y = 18, ROWS = 11, SOFT_Y = 199;
const CAM_W = 192, CAM_H = 108;                    // must match CAM_W/CAM_H in pilink-hub
const FG = [255, 130, 0], BG = [16, 10, 4];
const TOKEN = location.hash.slice(1);
const FONT = '16px Unifont';            // system font from fonts-unifont, the thin one the Tk hub used

// Dark, grid-paper LCD backdrop (ref: qFlipper/Lagbot's own window chrome) - a fading orange grid
// over near-black, sampled per-pixel in render()'s composite wherever the ink canvas is background
// (not drawn-on) rather than filling that area with a flat color.
const gridBg = document.createElement('canvas');
gridBg.width = W; gridBg.height = H;
(() => {
  const c = gridBg.getContext('2d');
  c.fillStyle = 'rgb(' + BG.join(',') + ')';
  c.fillRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2, maxDist = Math.hypot(cx, cy);
  c.lineWidth = 1;
  for (let x = 0; x <= W; x += 12) {
    c.strokeStyle = 'rgba(255,130,0,' + (0.3 * (1 - Math.abs(x - cx) / maxDist)).toFixed(3) + ')';
    c.beginPath(); c.moveTo(x + 0.5, 0); c.lineTo(x + 0.5, H); c.stroke();
  }
  for (let y = 0; y <= H; y += 12) {
    c.strokeStyle = 'rgba(255,130,0,' + (0.3 * (1 - Math.abs(y - cy) / maxDist)).toFixed(3) + ')';
    c.beginPath(); c.moveTo(0, y + 0.5); c.lineTo(W, y + 0.5); c.stroke();
  }
})();
const GRID_BG = gridBg.getContext('2d').getImageData(0, 0, W, H).data;

const lcd = document.getElementById('lcd'), out = lcd.getContext('2d');
const camCanvas = document.createElement('canvas');
camCanvas.width = CAM_W; camCanvas.height = CAM_H;
const ink = document.createElement('canvas');
ink.width = W; ink.height = H;
let g = ink.getContext('2d', { willReadFrequently: true });   // let: captureContent() repoints it briefly
const snap = document.createElement('canvas');
snap.width = W; snap.height = H;
const snapCtx = snap.getContext('2d', { willReadFrequently: true });

// ---------------------------------------------------------------- drawing ---

// Text goes to its own layer: depending on the backend, thin glyph strokes come out as light
// anti-aliased grey that a plain threshold would drop, so flushText() turns any coverage into a pixel.
const txt = document.createElement('canvas');
txt.width = W; txt.height = H;
const t2 = txt.getContext('2d', { willReadFrequently: true });
const solid = document.createElement('canvas');
solid.width = W; solid.height = H;

let nudge = [0, 0];      // sub-pixel offset that puts glyphs on the pixel grid (see calibrate)

function text(t, x, y, align = 'left') {
  t2.font = FONT;
  t2.textAlign = align;
  t2.fillStyle = g.fillStyle;
  t2.fillText(t, x + nudge[0], y + nudge[1]);
}

// Some backends place the bitmap font half a pixel off, smearing each stroke over two pixels.
// Try a few offsets once and keep the one whose glyphs have the most fully covered pixels.
function calibrate() {
  let best = -1;
  for (const dx of [0, 0.25, 0.5, 0.75]) for (const dy of [0, 0.25, 0.5, 0.75]) {
    t2.clearRect(0, 0, W, H);
    t2.font = FONT; t2.textAlign = 'left'; t2.fillStyle = '#000';
    t2.fillText('HiMkW0', 10 + dx, 30 + dy);
    const d = t2.getImageData(0, 0, 80, 40).data;
    let full = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 230) full++;
    if (full > best) { best = full; nudge = [dx, dy]; }
  }
  t2.clearRect(0, 0, W, H);
}

function flushText() {
  const img = t2.getImageData(0, 0, W, H), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) { d[i + 3] = 0; continue; }
    const v = d[i] < 128 ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  solid.getContext('2d').putImageData(img, 0, 0);
  g.drawImage(solid, 0, 0);
  t2.clearRect(0, 0, W, H);
}

function textW(t) {
  g.font = FONT;
  return g.measureText(t).width;
}

function clip(t, w) {
  t = String(t);
  if (textW(t) <= w) return t;
  while (t.length > 1 && textW(t + '..') > w) t = t.slice(0, -1);
  return t + '..';
}

function wrap(t, w) {
  const lines = [];
  let line = '';
  for (const word of String(t).split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (line && textW(next) > w) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function boxOutline(x, y, w, h) {
  g.fillRect(x, y, w, 1); g.fillRect(x, y + h - 1, w, 1);
  g.fillRect(x, y, 1, h); g.fillRect(x + w - 1, y, 1, h);
}

// A comic-style speech bubble: white interior, thin black border. The tail is just two
// lines off the bubble's left edge, from (ax,ay) and (bx,by) (both at x == the bubble's
// own x) converging on the tip (tx,ty) (e.g. the dolphin's mouth) - a plain chevron
// pointer, not a filled wedge, so there's no separate shape to seam against the border.
function speechBubble(x, y, w, h, ax, ay, bx, by, tx, ty) {
  g.fillStyle = INK;
  g.beginPath(); g.roundRect(x, y, w, h, 10); g.fill();
  g.fillStyle = PAPER;
  g.beginPath(); g.roundRect(x + 2, y + 2, w - 4, h - 4, 8); g.fill();
  g.strokeStyle = INK;
  g.lineWidth = 2;
  g.beginPath(); g.moveTo(ax, ay); g.lineTo(tx, ty); g.lineTo(bx, by); g.stroke();
  g.fillStyle = INK;
}


function rr(x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  g.fill();
}

const PAPER = '#fff', INK = '#000';

// 10x10 icons, drawn for this hub.
// Every menu icon is drawn as a small vector glyph (stroked lines/arcs) in a 10x10 local box,
// not a pixel/bitmap grid - so it stays smooth (anti-aliased) at any size, matching the text
// instead of clashing with it the way a scaled-up pixel-art icon does.
const ICON_PATHS = {
  camera: g => { g.strokeRect(1, 3, 8, 5.5); g.beginPath(); g.moveTo(3.3, 3); g.lineTo(4, 1.6); g.lineTo(6, 1.6); g.lineTo(6.7, 3); g.stroke(); circ(g, 5, 5.8, 1.7); },
  mic: g => { rr2(g, 3.8, 1, 2.4, 4.5, 1.2); g.beginPath(); g.moveTo(2, 5.2); g.bezierCurveTo(2, 7.3, 3.3, 8.3, 5, 8.3); g.bezierCurveTo(6.7, 8.3, 8, 7.3, 8, 5.2); g.stroke(); line(g, 5, 8.3, 5, 9.4); },
  gps: g => { g.beginPath(); g.moveTo(5, 1.2); g.bezierCurveTo(7.2, 1.2, 8.3, 2.7, 8.3, 4.3); g.bezierCurveTo(8.3, 6.3, 5, 9.4, 5, 9.4); g.bezierCurveTo(5, 9.4, 1.7, 6.3, 1.7, 4.3); g.bezierCurveTo(1.7, 2.7, 2.8, 1.2, 5, 1.2); g.stroke(); circ(g, 5, 4.3, 1.3); },
  cell: g => { [[2, 7, 2], [4, 5.5, 3.5], [6, 4, 5], [8, 2.5, 6.5]].forEach(([x, y, h]) => g.strokeRect(x - 0.7, y, 1.4, h)); },
  wifi: g => { [1.3, 2.6, 3.9].forEach(r => { g.beginPath(); g.arc(5, 8.2, r, Math.PI * 1.22, Math.PI * 1.78, true); g.stroke(); }); dot(g, 5, 8.2, 0.55); },
  bt: g => { g.beginPath(); g.moveTo(5, 1.4); g.lineTo(7, 3.1); g.lineTo(3.4, 5); g.lineTo(7, 6.9); g.lineTo(5, 8.6); g.lineTo(5, 1.4); g.stroke(); line(g, 3.1, 3.1, 6.9, 6.9); },
  nfc: g => { [1.6, 3.1, 4.6].forEach(r => { g.beginPath(); g.arc(2, 8, r, -Math.PI / 2.3, Math.PI / 2.3); g.stroke(); }); dot(g, 2, 8, 0.5); },
  ir: g => { [1.4, 2.7, 4].forEach(r => { g.beginPath(); g.arc(1.4, 5, r, -Math.PI / 3.2, Math.PI / 3.2); g.stroke(); }); dot(g, 1.4, 5, 0.5); },
  sensor: g => { rr2(g, 3, 3, 4, 4, 1); dot(g, 5, 5, 0.8); [2, 3.5, 5, 6.5, 8].forEach(x => { line(g, x, 1.3, x, 3); line(g, x, 7, x, 8.7); }); },
  globe: g => { circ(g, 5, 5, 3.8); g.beginPath(); g.ellipse(5, 5, 1.6, 3.8, 0, 0, 7); g.stroke(); line(g, 1.2, 5, 8.8, 5); },
  speaker: g => { g.beginPath(); g.moveTo(1.6, 3.8); g.lineTo(3.6, 3.8); g.lineTo(6, 1.8); g.lineTo(6, 8.2); g.lineTo(3.6, 6.2); g.lineTo(1.6, 6.2); g.closePath(); g.stroke(); [[7, 1.2], [8.2, 1.7]].forEach(([r, a]) => { g.beginPath(); g.arc(6, 5, r, -a, a); g.stroke(); }); },
  gear: g => { circ(g, 5, 5, 1.8); circ(g, 5, 5, 3.4); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; line(g, 5 + Math.cos(a) * 3.4, 5 + Math.sin(a) * 3.4, 5 + Math.cos(a) * 4.3, 5 + Math.sin(a) * 4.3); } },
  info: g => { circ(g, 5, 5, 4); dot(g, 5, 3, 0.6); line(g, 5, 4.6, 5, 7.4); },
  gpio: g => { rr2(g, 2.5, 2.5, 5, 5, 1); [3.5, 5, 6.5].forEach(x => { line(g, x, 0.8, x, 2.5); line(g, x, 7.5, x, 9.2); }); },
  onewire: g => { line(g, 1.2, 5, 8.8, 5); [3, 5, 7].forEach(x => dot(g, x, 5, 0.75)); },
  archive: g => { g.strokeRect(1.4, 3.2, 7.2, 5.4); line(g, 1.4, 3.2, 8.6, 3.2); line(g, 4, 5.4, 6, 5.4); g.beginPath(); g.moveTo(2.2, 3.2); g.lineTo(2.8, 1.6); g.lineTo(7.2, 1.6); g.lineTo(7.8, 3.2); g.stroke(); },
  music: g => { circ(g, 3, 8); dot(g, 3, 8, 1.1); line(g, 4.1, 8, 4.1, 2); g.beginPath(); g.moveTo(4.1, 2); g.lineTo(7, 2.8); g.lineTo(7, 4.4); g.lineTo(4.1, 3.6); g.stroke(); },
  clock: g => { circ(g, 5, 5, 4); line(g, 5, 5, 5, 2.3); line(g, 5, 5, 6.8, 6); },
  snake: g => { g.beginPath(); g.moveTo(1.5, 6.5); g.lineTo(1.5, 3.5); g.lineTo(4.5, 3.5); g.lineTo(4.5, 6.5); g.lineTo(7.5, 6.5); g.lineTo(7.5, 4.3); g.stroke(); dot(g, 7.9, 3.3, 0.6); },
  uart: g => { g.beginPath(); g.moveTo(1.4, 2.5); g.lineTo(3.6, 5); g.lineTo(1.4, 7.5); g.stroke(); g.beginPath(); g.moveTo(4.6, 2.5); g.lineTo(6.8, 5); g.lineTo(4.6, 7.5); g.stroke(); line(g, 4.6, 8.6, 8.6, 8.6); },
  ai: g => { star(g, 5, 5, 3.6); star(g, 8, 2.4, 1.4); },
  chat: g => { rr2(g, 1.3, 1.6, 7.4, 5, 1.4); g.beginPath(); g.moveTo(3.4, 6.6); g.lineTo(3, 8.6); g.lineTo(5.2, 6.6); g.stroke(); },
  sys: g => { g.beginPath(); g.moveTo(1, 5.5); g.lineTo(3, 5.5); g.lineTo(4, 2); g.lineTo(5.6, 8.5); g.lineTo(6.6, 5.5); g.lineTo(9, 5.5); g.stroke(); },
  folder: g => { g.beginPath(); g.moveTo(1.2, 3); g.lineTo(4, 3); g.lineTo(4.8, 4); g.lineTo(8.8, 4); g.lineTo(8.8, 8); g.lineTo(1.2, 8); g.closePath(); g.stroke(); },
};
function line(g, x1, y1, x2, y2) { g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }
function circ(g, x, y, r) { g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke(); }
function dot(g, x, y, r) { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
function rr2(g, x, y, w, h, r) { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); g.stroke(); }
function star(g, cx, cy, r) {
  g.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2;
    g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    const a2 = a + Math.PI / 4;
    g.lineTo(cx + Math.cos(a2) * r * 0.32, cy + Math.sin(a2) * r * 0.32);
  }
  g.closePath(); g.fill();
}

function drawIconPath(name, lw) {
  if (!ICON_PATHS[name]) return;
  g.strokeStyle = g.fillStyle; g.lineWidth = lw; g.lineCap = 'round'; g.lineJoin = 'round';
  ICON_PATHS[name](g);
}

function icon(name, x, y) {
  g.save();
  g.translate(x, y);
  drawIconPath(name, 0.9);
  g.restore();
}

// Same icon, scaled up and centered at (cx, cy) - for the Home carousel's big icons.
function iconScaled(name, cx, cy, scale) {
  g.save();
  g.translate(cx - 5 * scale, cy - 5 * scale);
  g.scale(scale, scale);
  drawIconPath(name, 0.9);
  g.restore();
}

// ------------------------------------------------------------------ state ---

const S = {
  daemon: false, connected: false, info: null, infoAt: 0, sensors: {}, mic: [], autostart: true, time: '--:--',
  seq: 0, started: false, loc: null, gnss: null, gpsOn: false, cell: null, wifi: null, bt: {}, bonded: [],
  btScanning: false, nfc: null, irFiles: null, irDir: '', irSignals: null, uart: [], uartBaud: 9600,
  ai: null, aiChat: [],
  explorer: {},
};
let stack = [], toast = null, busy = null, camImg = null, dirty = true;
let lastInput = performance.now();
let transition = null;           // slide animation between menu screens, see captureBand/startTransition
const TRANS_MS = 160;

const cur = () => stack[stack.length - 1];
const on = name => !!(S.info && S.info.on && S.info.on[name]);
const has = name => !!(S.info && S.info.has && S.info.has[name]);
const onoff = name => (S.info ? (on(name) ? 'ON' : 'OFF') : '');
const num = (v, d = 1, unit = '') => (v === null || v === undefined ? '-' : (+v).toFixed(d) + unit);

async function api(path, body) {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Hub-Token': TOKEN, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return path === '/api/camera' ? r.arrayBuffer() : r.json();
}

function say(msg) {
  g.font = FONT;
  toast = { lines: wrap(msg, 290).slice(0, 6), until: performance.now() + 3000 };
  dirty = true;
}

// Send a command to the tablet; errors become a message on the screen.
// Flipper Zero's own notification tunes (notification_messages.c in its firmware), played as a
// square wave like its buzzer: [note, ms], null = silence.
const NOTES = {
  c4: 261.63, d4: 293.66, e4: 329.63, f4: 349.23, g4: 392, a4: 440, b4: 493.88,
  c5: 523.25, d5: 587.33, e5: 659.25, f5: 698.46, g5: 783.99, a5: 880, b5: 987.77, c6: 1046.5,
};
const TUNES = {
  success: [['c5', 50], ['e5', 50], ['g5', 50], ['c6', 50]],
  semi: [['c4', 50], ['e4', 50], ['g4', 50], [null, 50], ['c5', 50]],
  error: [['c5', 100], [null, 100], ['c5', 100]],
  move: [['b5', 12]],                       // a single short tick, like Flipper's own menu-scroll click
  select: [['e5', 18], ['c6', 24]],         // a slightly longer two-note blip, for opening an app
};
let actx = null;

function beep(name) {
  if (!S.sound) return;
  try {
    actx = actx || new AudioContext();
    if (actx.state === 'suspended') actx.resume();
    let t = actx.currentTime + 0.02;
    for (const [note, ms] of TUNES[name]) {
      if (note) {
        const o = actx.createOscillator(), v = actx.createGain();
        o.type = 'square';
        o.frequency.value = NOTES[note];
        v.gain.value = 0.05;
        o.connect(v).connect(actx.destination);
        o.start(t);
        o.stop(t + ms / 1000);
      }
      t += ms / 1000;
    }
  } catch (e) { /* no audio output: stay silent */ }
}

async function cmd(msg, busyText) {
  if (busyText) { busy = busyText; dirty = true; }
  let r;
  try {
    r = await api('/api/cmd', msg);
  } catch (e) {
    r = { ok: false, error: 'Hub: ' + e.message };
  }
  if (busyText) busy = null;
  if (!r.ok) { say(r.error || 'Gagal'); beep('error'); }
  dirty = true;
  return r;
}

async function refreshInfo() {
  S.infoAt = performance.now();
  const r = await cmd({ cmd: 'info' });
  if (r.ok) S.info = r;
}

async function setFeature(name, value) {
  const r = await cmd({ cmd: 'feature', name, on: value }, value ? 'Menyalakan...' : 'Mematikan...');
  if (r.ok) { refreshInfo(); beep(value ? 'success' : 'semi'); }
}

async function flipCamera() {
  if (!S.info) return;
  const r = await cmd({ cmd: 'camera_front', front: !S.info.camera_front });
  if (r.ok) S.info.camera_front = !S.info.camera_front;
}

function onEvent(m) {
  switch (m.event) {
    case 'connected': refreshInfo(); beep('success'); break;
    case 'disconnected': S.info = null; S.gpsOn = false; say('Tablet terputus'); beep('error'); break;
    case 'feature':
      if (S.info && S.info.on) S.info.on[m.name] = m.on;
      if (m.error) { say(m.error); beep('error'); }
      break;
    case 'camera_front': if (S.info) S.info.camera_front = m.front; break;
    case 'location': S.loc = Object.assign({ seen: Date.now() }, m); break;
    case 'gnss': S.gnss = m; break;
    case 'bt_device': S.bt[m.address] = m; break;
    case 'bt_done': S.btScanning = false; beep('semi'); break;
    case 'nfc_tag': S.nfc = m; say('Tag NFC terbaca: ' + m.uid); beep('success'); break;
  }
}

async function poll() {
  try {
    const r = await api('/api/poll?since=' + S.seq);
    const was = S.connected;
    Object.assign(S, { daemon: r.daemon, connected: r.connected, sensors: r.sensors, mic: r.mic, autostart: r.autostart, sound: r.sound, time: r.time });
    if (S.started) r.events.forEach(onEvent);     // older events are history from before this window opened
    S.started = true;
    S.seq = r.seq;
    if (!S.connected) S.info = null;
    else if ((!was || !S.info) && performance.now() - S.infoAt > 3000) refreshInfo();
    S.hubDown = false;
  } catch (e) {
    S.daemon = S.connected = false;
    S.hubDown = true;
  }
  dirty = true;
  setTimeout(poll, 150);
}

// ---------------------------------------------------------------- screens ---

const BACK = { label: 'KEMBALI', fn: () => press('back') };

function List(title, rows, opts = {}) {
  return Object.assign({ title, rows, sel: 0, top: 0, soft: () => [BACK] }, opts);
}

// A popup of 2-4 side-by-side choices, slid between with left/right and confirmed with OK —
// the pattern from Flipper One's own "Send:" screen (ref: @Flipper_RND satellite-demo Short,
// 2026-12). `cb(value)` runs on confirm; Back cancels without calling it.
function Picker(title, items, cb) {
  return List(title, () => [], {
    draw() {
      const n = items.length, cw = 92, ch = 100, gap = 8;
      const x0 = (W - (n * cw + (n - 1) * gap)) / 2, y0 = LIST_Y + 24;
      items.forEach((it, i) => {
        const x = x0 + i * (cw + gap), chosen = i === this.sel;
        if (chosen) { boxOutline(x, y0, cw, ch); boxOutline(x + 2, y0 + 2, cw - 4, ch - 4); }
        else boxOutline(x + 8, y0 + 14, cw - 16, ch - 28);
        if (it.icon) icon(it.icon, x + cw / 2 - 5, y0 + (chosen ? 18 : 28));
        wrap(it.label, cw - 14).forEach((l, li) => text(l, x + cw / 2, y0 + (chosen ? 56 : 58) + li * 16, 'center'));
      });
    },
    key(k) {
      if (k === 'left') { this.sel = this.sel > 0 ? this.sel - 1 : items.length - 1; return true; }
      if (k === 'right') { this.sel = this.sel < items.length - 1 ? this.sel + 1 : 0; return true; }
      if (k === 'ok') { pop(); cb(items[this.sel].value); return true; }
      return false;
    },
  });
}

function toggleSoft(name) {
  return { label: on(name) ? 'MATIKAN' : 'NYALAKAN', fn: () => setFeature(name, !on(name)) };
}

function Feature(title, name, lines) {
  return List(title, () => [
    { label: 'Status', value: onoff(name), act: () => setFeature(name, !on(name)) },
    ...lines.map(t => ({ label: t })),
  ], { soft: () => [BACK, null, toggleSoft(name)] });
}

const Camera = List('Kamera', () => [], {
  camera: true,
  draw() {
    const cw = CAM_W * 1.5, ch = CAM_H * 1.5;
    g.fillRect(3, LIST_Y, cw + 2, ch + 2);
    g.fillStyle = PAPER;
    g.fillRect(4, LIST_Y + 1, cw, ch);
    g.fillStyle = INK;
    if (camImg) {
      camCanvas.getContext('2d').putImageData(camImg, 0, 0);
      g.imageSmoothingEnabled = false;
      g.drawImage(camCanvas, 4, LIST_Y + 1, cw, ch);
    } else text(on('camera') ? 'Menunggu gambar...' : 'Kamera mati', 4 + cw / 2, LIST_Y + ch / 2 + 6, 'center');
    const x = cw + 12;
    text('Status', x, 34); text(on('camera') ? 'ON' : 'OFF', x, 50);
    text('Lensa', x, 76); text(S.info && S.info.camera_front ? 'Depan' : 'Blkg', x, 92);
    text('OK: nyala', x, 150); text('C: balik', x, 166);
  },
  key(k) {
    if (k === 'ok') { setFeature('camera', !on('camera')); return true; }
    return k === 'up' || k === 'down' || k === 'right';
  },
  soft: () => [BACK, toggleSoft('camera'), { label: 'BALIK', fn: flipCamera }],
});

const Mic = List('Mikrofon', () => [], {
  mic: true,
  draw() {
    const levels = S.mic.slice(-60), base = 192;
    g.fillRect(3, base + 1, 242, 1);
    levels.forEach((db, i) => {
      const h = Math.max(1, Math.round((Math.max(-60, db) + 60) * 2.6));
      g.fillRect(4 + i * 4, base - h, 3, h);
    });
    const x = 262;
    text('Level', x, 34);
    text(levels.length ? levels[levels.length - 1].toFixed(0) + ' dB' : '-', x, 50);
    text('Mik tablet', x, 76); text(on('mic') ? 'ON' : 'OFF', x, 92);
    if (!on('mic')) { text('OK: nyalakan', x, 150); text('untuk mendengar', x, 166); }
  },
  key(k) {
    if (k === 'ok') { setFeature('mic', !on('mic')); return true; }
    return k === 'up' || k === 'down' || k === 'right';
  },
  soft: () => [BACK, toggleSoft('mic')],
});

async function gps(value) {
  const r = await cmd({ cmd: 'gps', on: value }, value ? 'Menyalakan GPS...' : null);
  S.gpsOn = value && r.ok;
}

const Gps = List('GPS', () => {
  const l = S.loc || {}, n = S.gnss;
  return [
    { label: 'GPS', value: S.gpsOn ? 'ON' : 'OFF', act: () => gps(!S.gpsOn) },
    { label: 'Lintang', value: num(l.lat, 6) },
    { label: 'Bujur', value: num(l.lon, 6) },
    { label: 'Ketinggian', value: num(l.alt, 0, ' m') },
    { label: 'Akurasi', value: num(l.acc, 0, ' m') },
    { label: 'Kecepatan', value: l.speed == null ? '-' : (l.speed * 3.6).toFixed(1) + ' km/j' },
    { label: 'Arah', value: num(l.bearing, 0, '°') },
    { label: 'Satelit', value: n ? n.used + ' / ' + n.visible : '-' },
    { label: 'Sumber', value: l.provider || '-' },
    { label: 'Umur data', value: l.seen ? Math.round((Date.now() - l.seen) / 1000) + ' dtk' : '-' },
  ];
}, {
  enter: () => gps(true),
  leave: () => { if (S.gpsOn) gps(false); },
  soft: () => [BACK, null, { label: S.gpsOn ? 'MATIKAN' : 'NYALAKAN', fn: () => gps(!S.gpsOn) }],
});

async function readCell() {
  const r = await cmd({ cmd: 'cell' }, 'Membaca seluler...');
  if (r.ok) { S.cell = r; beep('semi'); }
}

const Cell = List('Seluler', () => {
  const c = S.cell;
  if (!c) return [{ label: 'Belum dibaca' }];
  const cells = (c.cells || []).filter(x => x.id == null || ![65535, 2147483647, -1].includes(x.id));
  return [
    { label: 'Operator', value: c.operator || '-' },
    { label: 'SIM', value: c.sim || '-' },
    { label: 'Jaringan', value: c.network || '-' },
    { label: 'Data', value: c.data || '-' },
    { label: 'Sinyal', value: (c.level == null ? '-' : c.level + '/4') + (c.dbm == null ? '' : ' ' + c.dbm + ' dBm') },
    ...cells.map(x => ({ label: (x.registered ? '* ' : '') + x.type + ' ' + (x.id == null ? '' : x.id), value: num(x.dbm, 0, ' dBm') })),
  ];
}, { enter: readCell, soft: () => [BACK, null, { label: 'ULANGI', fn: readCell }] });

async function scanWifi() {
  const r = await cmd({ cmd: 'wifi', scan: true }, 'Memindai WiFi...');
  if (r.ok) { S.wifi = r; beep('semi'); }
}

function Detail(title, pairs, extraSoft) {
  const rows = () => pairs.map(([k, v]) => ({ label: k, value: v == null ? '-' : String(v) }));
  return extraSoft ? List(title, rows, { soft: () => [BACK, ...extraSoft] }) : List(title, rows);
}

// RSSI (dBm) -> a 5-bar strength reading, roughly matching a phone's own signal icon.
function rssiBars(rssi) {
  return rssi == null ? 0 : rssi >= -50 ? 5 : rssi >= -60 ? 4 : rssi >= -70 ? 3 : rssi >= -80 ? 2 : 1;
}

// A live RSSI "getting warmer/colder" tracker for one already-scanned WiFi network or
// Bluetooth device, opened via the LACAK soft key on its Detail screen. `poll()` is called
// right away and then every `ms`; it should update and return the latest rssi (or null if
// the target isn't currently seen). `extraRow()` builds one more row, re-evaluated on every
// render (so it can show live status like "Memindai...").
function SignalTracker(label, poll, ms, extraRow) {
  let rssi = null, lastRssi = null, timer = null;
  const tick = async () => {
    const r = await poll();
    if (r != null) { lastRssi = rssi; rssi = r; }
    dirty = true;
  };
  return List('Lacak: ' + label, () => [
    { label: 'Sinyal', value: rssi == null ? 'Tidak terdeteksi' : rssi + ' dBm' },
    { label: 'Kekuatan', value: '#'.repeat(rssiBars(rssi)) + '-'.repeat(5 - rssiBars(rssi)) },
    { label: 'Arah', value: lastRssi == null || rssi == null ? '-' : rssi > lastRssi ? 'Mendekat' : rssi < lastRssi ? 'Menjauh' : 'Tetap' },
    extraRow(),
  ], {
    enter() { rssi = null; lastRssi = null; tick(); timer = setInterval(tick, ms); },
    leave() { clearInterval(timer); timer = null; },
  });
}

function trackWifi(bssid, label) {
  return SignalTracker(label, async () => {
    const r = await cmd({ cmd: 'wifi', scan: true });
    if (!r.ok) return null;
    S.wifi = r;
    const hit = (r.current && r.current.bssid === bssid) ? r.current : (r.networks || []).find(n => n.bssid === bssid);
    return hit ? hit.rssi : null;
  }, 4000, () => ({ label: 'Pindai ulang tiap', value: '~4 detik' }));
}

function trackBt(address, label) {
  return SignalTracker(label, async () => {
    if (!S.btScanning) await scanBt();
    const d = S.bt[address];
    return d ? d.rssi : null;
  }, 1000, () => ({ label: 'Status', value: S.btScanning ? 'Memindai...' : 'Menunggu putaran berikutnya' }));
}

const Wifi = List('WiFi', () => {
  const w = S.wifi;
  if (!w) return [{ label: 'Belum dipindai' }];
  if (!w.enabled) return [{ label: 'WiFi tablet mati' }];
  const rows = [];
  if (w.current && w.current.ssid && w.current.ssid !== '<unknown ssid>') {
    const c = w.current;
    rows.push({ label: '> ' + c.ssid, value: c.rssi + ' dBm', act: () => open(Detail(c.ssid, [
      ['Status', 'Tersambung'], ['BSSID', c.bssid], ['Sinyal', c.rssi + ' dBm'], ['Frekuensi', c.freq + ' MHz'], ['Kecepatan', c.mbps + ' Mbps']],
      [{ label: 'LACAK', fn: () => open(trackWifi(c.bssid, c.ssid)) }])) });
  }
  [...w.networks].sort((a, b) => b.rssi - a.rssi).forEach(n => rows.push({
    label: (n.ssid || '(tersembunyi)'), value: n.rssi + (n.freq > 4000 ? ' 5G' : ' 2G'),
    act: () => open(Detail(n.ssid || '(tersembunyi)', [
      ['BSSID', n.bssid], ['Sinyal', n.rssi + ' dBm'], ['Frekuensi', n.freq + ' MHz'], ['Keamanan', n.secure ? 'Terkunci' : 'Terbuka']],
      [{ label: 'LACAK', fn: () => open(trackWifi(n.bssid, n.ssid || '(tersembunyi)')) }])),
  }));
  return rows.length ? rows : [{ label: 'Tidak ada jaringan' }];
}, { enter: scanWifi, soft: () => [BACK, null, { label: 'PINDAI', fn: scanWifi }] });

async function scanBt() {
  S.bt = {};
  const r = await cmd({ cmd: 'bt_scan', seconds: 12 }, 'Mulai memindai...');
  if (r.ok) { S.bonded = r.bonded || []; S.btScanning = true; }
}

const Bt = List('Bluetooth', () => {
  const rows = [{ label: S.btScanning ? 'Memindai...' : 'Pindai selesai', value: Object.keys(S.bt).length + ' alat' }];
  S.bonded.forEach(d => rows.push({ label: d.name || d.address, value: 'pasangan',
    act: () => open(Detail(d.name || d.address, [['Alamat', d.address], ['Status', 'Sudah dipasangkan']],
      [{ label: 'LACAK', fn: () => open(trackBt(d.address, d.name || d.address)) }])) }));
  Object.values(S.bt).sort((a, b) => (b.rssi || -200) - (a.rssi || -200)).forEach(d => rows.push({
    label: d.name || d.address, value: d.rssi == null ? '' : d.rssi + ' dBm',
    act: () => open(Detail(d.name || d.address, [['Alamat', d.address], ['Sinyal', d.rssi + ' dBm'], ['Jenis', d.ble ? 'BLE' : 'Klasik']],
      [{ label: 'LACAK', fn: () => open(trackBt(d.address, d.name || d.address)) }])),
  }));
  return rows;
}, { enter: scanBt, soft: () => [BACK, null, { label: 'PINDAI', fn: scanBt }] });

const Nfc = List('NFC', () => {
  if (!has('nfc')) return [{ label: 'Tablet ini tidak punya NFC' }];
  const t = S.nfc;
  if (!t) return [{ label: 'Tempelkan tag ke tablet' }];
  return [
    { label: 'UID', value: t.uid },
    { label: 'Jenis', value: (t.tech || []).map(x => x.replace(/^.*\./, '')).join(' ') },
    ...(t.ndef || []).map((r, i) => ({ label: 'Isi ' + (i + 1), value: r.text || r.type || '' })),
  ];
}, {
  enter: () => { S.nfc = null; if (has('nfc')) cmd({ cmd: 'nfc', on: true }); },
  leave: () => { if (has('nfc')) cmd({ cmd: 'nfc', on: false }); },
});

async function loadIr() {
  try {
    const r = await api('/api/ir');
    S.irFiles = r.files || [];
    S.irDir = r.dir || '';
  } catch (e) { say('Hub: ' + e.message); }
  dirty = true;
}

function IrFile(file) {
  let signals = null;
  api('/api/ir?file=' + encodeURIComponent(file)).then(r => {
    if (!r.ok) say(r.error);
    signals = r.signals || [];
    dirty = true;
  });
  return List(file.split('/').pop(), () => (signals === null ? [{ label: 'Membaca...' }] : signals.map((s, i) => ({
    label: s.name, value: s.proto,
    act: async () => {
      if (!has('ir')) return say('Tablet ini tidak punya pemancar inframerah');
      busy = 'Mengirim...';
      let r;
      try { r = await api('/api/ir_send', { file, index: i }); } catch (e) { r = { ok: false, error: e.message }; }
      busy = null;
      say(r.ok ? 'Terkirim: ' + s.name : r.error || 'Gagal');
      beep(r.ok ? 'success' : 'error');
    },
  }))));
}

const Ir = List('Inframerah', () => {
  const rows = has('ir') ? [] : [{ label: 'Tablet tanpa pemancar IR' }];
  if (S.irFiles === null) return rows.concat({ label: 'Membaca...' });
  if (!S.irFiles.length) return rows.concat({ label: 'Belum ada file .ir di' }, { label: S.irDir });
  return rows.concat(S.irFiles.map(f => ({ label: f, act: () => open(IrFile(f)) })));
}, { enter: loadIr, soft: () => [BACK, null, { label: 'ULANGI', fn: loadIr }] });

function SensorDetail(name) {
  const axes = ['X', 'Y', 'Z', '4', '5', '6'];
  return List(name, () => {
    const r = S.sensors[name];
    if (!r) return [{ label: 'Tidak ada data' }];
    return (r.values || []).map((v, i) => ({ label: (r.values.length > 1 ? axes[i] || i : 'Nilai'), value: (+v).toFixed(2) }));
  }, {
    list: true,
    draw() {
      drawList(this, 260);
      const r = S.sensors[name];
      if (!/accel/i.test(name) || !r || !r.values) return;
      const cx = 322, cy = 100, R = 44;
      g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
      g.fillStyle = PAPER; g.beginPath(); g.arc(cx, cy, R - 1, 0, 7); g.fill(); g.fillStyle = INK;
      g.fillRect(cx - 4, cy, 9, 1); g.fillRect(cx, cy - 4, 1, 9);
      const k = (R - 6) / 9.8, bx = cx - Math.max(-9.8, Math.min(9.8, r.values[0])) * k, by = cy + Math.max(-9.8, Math.min(9.8, r.values[1])) * k;
      g.beginPath(); g.arc(bx, by, 5, 0, 7); g.fill();
      text('Waterpass', cx, cy + R + 18, 'center');
    },
  });
}

const Sensors = List('Sensor', () => {
  const rows = [{ label: 'Kirim ke Pi', value: onoff('sensors'), act: () => setFeature('sensors', !on('sensors')) }];
  Object.keys(S.sensors).sort().forEach(n => {
    const v = S.sensors[n].values || [];
    rows.push({ label: n, value: v.length ? (+v[0]).toFixed(1) : '', act: () => open(SensorDetail(n)) });
  });
  if (rows.length === 1) rows.push({ label: on('sensors') ? 'Menunggu data...' : 'Nyalakan untuk melihat data' });
  return rows;
}, { soft: () => [BACK, null, toggleSoft('sensors')] });

const Internet = Feature('Internet', 'internet', ['Internet tablet (4G/WiFi)', 'dipakai Pi lewat kabel USB']);
// Speaker: the Pi's sound plays on the tablet; its media volume can be set from here.
async function volume(change) {
  const r = await cmd(Object.assign({ cmd: 'volume' }, change || {}));
  if (r.ok) S.vol = r;
}

const Speaker = List('Speaker', () => {
  const v = S.vol, bar = v ? '[' + '#'.repeat(v.level) + '-'.repeat(v.max - v.level) + ']' : '';
  return [
    { label: 'Speaker tablet', value: onoff('audio'), act: () => setFeature('audio', !on('audio')) },
    { label: 'Volume', value: v ? v.level + ' / ' + v.max : '-' },
    { label: bar },
    { label: 'Uji bunyi', value: 'OK', act: () => { if (!on('audio')) say('Nyalakan speaker tablet dulu'); beep('success'); } },
    { label: '< > atau X/C: volume' },
    { label: 'Suara Pi diputar di speaker tablet' },
  ];
}, {
  enter: () => volume(),
  key(k) {
    if (k === 'left' || k === 'right') { volume({ step: k === 'right' ? 1 : -1 }); return true; }
    return false;
  },
  soft: () => [BACK, { label: 'VOL -', fn: () => volume({ step: -1 }) }, { label: 'VOL +', fn: () => volume({ step: 1 }) },
    toggleSoft('audio')],
});

async function setAutostart(value) {
  try { await api('/api/autostart', { on: value }); S.autostart = value; } catch (e) { say('Hub: ' + e.message); }
}

async function setSound(value) {
  try { await api('/api/sound', { on: value }); S.sound = value; beep('success'); } catch (e) { say('Hub: ' + e.message); }
}

const Settings = List('Pengaturan', () => {
  const f = (label, name) => ({ label, value: onoff(name), act: () => setFeature(name, !on(name)) });
  const rows = [{ label: 'Buka hub saat tersambung', value: S.autostart ? 'ON' : 'OFF', act: () => setAutostart(!S.autostart) },
    { label: 'Suara hub (nada Flipper)', value: S.sound ? 'ON' : 'OFF', act: () => setSound(!S.sound) }];
  if (S.info) rows.push(f('Speaker tablet', 'audio'), f('Mikrofon ke Pi', 'mic'), f('Sensor ke Pi', 'sensors'),
    f('Kamera ke Pi', 'camera'), { label: 'Lensa kamera', value: S.info.camera_front ? 'Depan' : 'Belakang', act: flipCamera },
    f('Internet tablet', 'internet'));
  else rows.push({ label: 'Sambungkan tablet untuk' }, { label: 'mengatur fitur' });
  return rows;
});

const Info = List('Info', () => {
  const i = S.info;
  const rows = [
    { label: 'PiLink di Pi', value: S.daemon ? 'Jalan' : 'Mati' },
    { label: 'Tablet', value: S.connected ? 'Tersambung' : 'Belum' },
  ];
  if (!i) return rows;
  const yes = k => (i.has[k] ? 'Ada' : 'Tidak');
  return rows.concat([
    { label: 'Model', value: i.maker + ' ' + i.model },
    { label: 'Android', value: i.android },
    { label: 'Baterai', value: i.battery == null ? '-' : i.battery + '%' + (i.charging ? ' +' : '') },
    { label: 'Jalur', value: i.link || '-' },
    { label: 'GPS', value: yes('gps') }, { label: 'Seluler', value: yes('cell') }, { label: 'WiFi', value: yes('wifi') },
    { label: 'Bluetooth', value: yes('bt') }, { label: 'NFC', value: yes('nfc') }, { label: 'Inframerah', value: yes('ir') },
    { label: 'Kamera', value: yes('camera') }, { label: 'Sensor', value: (i.sensors || []).length + ' buah' },
  ]);
}, { soft: () => [BACK, null, { label: 'SEGARKAN', fn: refreshInfo }] });

// ---------------------------------------------------------------- GPIO ---

async function loadGpio() {
  try {
    const r = await api('/api/gpio');
    S.gpio = r.pins || [];
    S.gpioOk = r.lgpio;
  } catch (e) { say('Hub: ' + e.message); }
  dirty = true;
}

// Each call updates the pin locally before the server answers, so repeated fast presses (e.g. holding
// left/right for PWM) build on what was just requested instead of a response that hasn't arrived yet.
async function setGpioMode(pin, mode) {
  const row = pinRow(pin);
  row.mode = mode; row.value = mode === 'out' ? 0 : null; row.pwm = null;
  dirty = true;
  try { const r = await api('/api/gpio', { pin, mode }); S.gpio = r.pins; } catch (e) { say('Hub: ' + e.message); }
  dirty = true;
}

async function gpioWrite(pin, value) {
  const row = pinRow(pin);
  row.mode = 'out'; row.value = value ? 1 : 0; row.pwm = null;
  dirty = true;
  try { const r = await api('/api/gpio', { pin, write: value ? 1 : 0 }); S.gpio = r.pins; } catch (e) { say('Hub: ' + e.message); }
  dirty = true;
}

async function gpioPwm(pin, duty) {
  const row = pinRow(pin);
  row.mode = 'out'; row.pwm = duty;
  dirty = true;
  try { const r = await api('/api/gpio', { pin, pwm: duty }); S.gpio = r.pins; } catch (e) { say('Hub: ' + e.message); }
  dirty = true;
}

async function gpioRead(pin) {
  try {
    const r = await api('/api/gpio?read=' + pin);
    const row = (S.gpio || []).find(p => p.pin === pin);
    if (row) row.value = r.value;
  } catch (e) { /* the next poll shows the hub as disconnected */ }
  dirty = true;
}

function pinRow(pin) { return (S.gpio || []).find(p => p.pin === pin) || {}; }

function GpioPin(pin) {
  return List('GPIO ' + pin, () => [], {
    gpioPin: pin,
    draw() {
      const row = pinRow(pin), p = dolphinPanel('gpio', 'GPIO ' + pin);
      text('Mode: ' + (row.mode === 'out' ? 'OUTPUT' : row.mode === 'in' ? 'INPUT' : '-'), p.x, p.y);
      text('Nilai: ' + (row.value == null ? '-' : (row.value ? 'HIGH' : 'LOW')), p.x, p.y + 16);
      text('PWM: ' + (row.pwm == null ? '-' : row.pwm + '%'), p.x, p.y + 32);
      wrap('◀ ▶ : ubah duty PWM (hanya output)', p.w).forEach((l, i) => text(l, p.x, p.y + 56 + i * 16));
    },
    soft: () => [BACK,
      { label: 'MODE', fn: () => open(Picker('Mode GPIO ' + pin, [
        { label: 'INPUT', icon: 'gpio', value: 'in' },
        { label: 'OUTPUT', icon: 'gpio', value: 'out' },
      ], mode => setGpioMode(pin, mode))) },
      { label: 'TOGGLE', fn: () => { const row = pinRow(pin); if (row.mode === 'out') gpioWrite(pin, !row.value); else say('Jadikan output dulu'); } }],
    key(k) {
      if (k === 'left' || k === 'right') {
        const row = pinRow(pin);
        if (row.mode !== 'out') { say('Jadikan output dulu'); return true; }
        gpioPwm(pin, Math.max(0, Math.min(100, (row.pwm || 0) + (k === 'right' ? 10 : -10))));
        return true;
      }
      return false;
    },
  });
}

const Gpio = List('GPIO', () => {
  if (!S.gpio) return [{ label: 'Membaca...' }];
  if (S.gpioOk === false) return [{ label: 'python3-lgpio belum' }, { label: 'terpasang di Pi' }];
  return S.gpio.map(p => ({
    label: 'GPIO ' + p.pin,
    value: p.mode === 'out' ? (p.pwm != null ? p.pwm + '%' : (p.value ? 'HIGH' : 'LOW'))
      : p.mode === 'in' ? (p.value == null ? '' : (p.value ? 'HIGH' : 'LOW')) : '-',
    act: () => open(GpioPin(p.pin)),
  }));
}, { enter: loadGpio, soft: () => [BACK, null, { label: 'SEGARKAN', fn: loadGpio }] });

// ----------------------------------------------------------------- UART ---

const BAUDS = [9600, 19200, 38400, 57600, 115200];

async function pollUart() {
  try {
    const r = await api('/api/uart?baud=' + S.uartBaud);
    S.uart = r.lines || [];
  } catch (e) { /* the hub-down card already covers this */ }
  dirty = true;
}

function cycleBaud() {
  S.uartBaud = BAUDS[(BAUDS.indexOf(S.uartBaud) + 1) % BAUDS.length];
  dirty = true;
}

function sendUart(text) {
  api('/api/uart', { send: text }).catch(e => say('Hub: ' + e.message));
}

// A small HTML text box over the LCD, for typing on the Pi's own keyboard: used by UART send,
// the AI chat box, and the AI settings fields. `cb(value)` runs on Enter; Esc cancels.
let promptCallback = null;

function textPrompt(placeholder, initial, cb, masked) {
  const el = document.getElementById('uartin');
  el.type = masked ? 'password' : 'text';
  el.placeholder = placeholder || '';
  el.value = initial || '';
  promptCallback = cb;
  document.getElementById('uartbar').classList.add('show');
  el.focus();
  el.select();
}

const UartScreen = List('UART', () => [], {
  draw() {
    const lines = (S.uart || []).slice(-10);
    lines.forEach((l, i) => text(clip(l, 370), 4, LIST_Y + 14 + i * 16));
    text('Baud: ' + S.uartBaud, W - 4, LIST_Y + 14, 'right');
  },
  enter: () => { S.uart = []; pollUart(); },
  soft: () => [BACK, { label: 'KIRIM', fn: () => textPrompt('Ketik lalu Enter untuk kirim...', '', sendUart) }, { label: 'BAUD', fn: cycleBaud }],
});

// -------------------------------------------------------------- 1-Wire ---

async function loadOnewire() {
  try { S.onewire = await api('/api/onewire'); } catch (e) { S.onewire = { ok: false, error: e.message }; }
  dirty = true;
}

const Onewire = List('1-Wire', () => [], {
  enter: loadOnewire,
  soft: () => [BACK, null, { label: 'SEGARKAN', fn: loadOnewire }],
  draw() {
    const r = S.onewire, p = dolphinPanel('onewire', '1-Wire');
    let y = p.y;
    if (!r) { text('Membaca...', p.x, y); return; }
    if (!r.ok) { wrap(r.error, p.w).forEach(l => { text(l, p.x, y); y += 16; }); return; }
    if (!r.devices.length) { text('Tidak ada alat 1-Wire', p.x, y); text('Tempelkan DS18B20 / iButton', p.x, y + 16); return; }
    r.devices.forEach(d => {
      const label = d.family === '28' ? 'Suhu ' + d.id.slice(3) : 'iButton ' + d.id;
      const value = d.temp != null ? d.temp.toFixed(1) + '°C' : d.family;
      text(clip(label, p.w - 60), p.x, y);
      text(value, p.x + p.w, y, 'right');
      y += 16;
    });
  },
});

// -------------------------------------------------------------- Archive ---

async function loadArchive() {
  try {
    const r = await api('/api/archive');
    S.archive = r.files || [];
    S.archiveDir = r.dir || '';
  } catch (e) { say('Hub: ' + e.message); }
  dirty = true;
}

function ArchiveFile(path) {
  return List(path.split('/').pop(), () => [
    { label: 'Path', value: path },
  ], {
    soft: () => [BACK, null, {
      label: 'HAPUS', fn: () => open(Picker('Hapus file?', [
        { label: 'Batal', value: false },
        { label: 'Hapus', value: true },
      ], async ok => {
        if (!ok) return;
        try { await api('/api/archive', { delete: path }); } catch (e) { say('Hub: ' + e.message); return; }
        pop(); dirty = true; loadArchive();
      })),
    }],
  });
}

const Archive = List('Archive', () => {
  if (!S.archive) return [{ label: 'Membaca...' }];
  if (!S.archive.length) return [{ label: 'Belum ada file di' }, { label: S.archiveDir }];
  return S.archive.map(f => ({ label: f.path, value: (f.size / 1024).toFixed(1) + ' KB', act: () => open(ArchiveFile(f.path)) }));
}, { enter: loadArchive, soft: () => [BACK, null, { label: 'SEGARKAN', fn: loadArchive }] });

// ------------------------------------------------------------- Explorer ---
// A real directory browser, like qFlipper's own Files tab (Internal Flash/SD Card) - one screen
// per folder level pushed on the stack, so Back naturally goes up a directory. Read-only: it's
// for looking around the Pi and the tablet's storage, not managing files (Archive above already
// covers delete for the app's own saved files).

async function loadExplorerDir(apiPath, path, key) {
  try {
    S.explorer[key] = await api(apiPath, { path });
  } catch (e) {
    S.explorer[key] = { ok: false, error: 'Hub: ' + e.message };
  }
  dirty = true;
}

function ExplorerDir(apiPath, path, label) {
  const key = apiPath + '|' + path;
  return List(label, () => {
    const d = S.explorer[key];
    if (!d) return [{ label: 'Membaca...' }];
    if (!d.ok) return [{ label: 'Gagal' }, { label: d.error || '' }];
    if (!d.entries.length) return [{ label: '(kosong)' }];
    return d.entries.map(e => ({
      icon: e.dir ? 'folder' : undefined,
      label: e.name,
      value: e.dir ? '' : (e.size / 1024).toFixed(1) + ' KB',
      act: e.dir ? () => {
        const childPath = d.path.replace(/\/$/, '') + '/' + e.name;
        open(ExplorerDir(apiPath, childPath, childPath));
      } : undefined,
    }));
  }, {
    enter: () => loadExplorerDir(apiPath, path, key),
    soft: () => [BACK, null, { label: 'SEGARKAN', fn: () => loadExplorerDir(apiPath, path, key) }],
  });
}

const ExplorerMenu = List('Eksplorer', () => [
  { icon: 'folder', label: 'Raspberry Pi', act: () => open(ExplorerDir('/api/pi_fs', '', 'Raspberry Pi')) },
  {
    icon: 'folder', label: 'Tablet/HP',
    act: () => (S.connected ? open(ExplorerDir('/api/phone_fs', '', 'Tablet/HP'))
      : say(S.daemon ? 'Tablet belum tersambung. Buka aplikasi PiLink di tablet.' : 'PiLink tidak berjalan di Pi.')),
  },
]);

// --------------------------------------------------------- Music Player ---

const SONGS = {
  scale: [['c4', 180], ['d4', 180], ['e4', 180], ['f4', 180], ['g4', 180], ['a4', 180], ['b4', 180], ['c5', 280]],
  fanfare: [['c4', 150], ['e4', 150], ['g4', 150], ['c5', 300], [null, 100], ['g4', 150], ['c5', 450]],
};

function playSong(name) {
  if (!S.sound) return say('Nyalakan "Suara hub" di Pengaturan dulu');
  try {
    actx = actx || new AudioContext();
    if (actx.state === 'suspended') actx.resume();
    let t = actx.currentTime + 0.02;
    for (const [note, ms] of SONGS[name]) {
      if (note) {
        const o = actx.createOscillator(), v = actx.createGain();
        o.type = 'square'; o.frequency.value = NOTES[note]; v.gain.value = 0.05;
        o.connect(v).connect(actx.destination);
        o.start(t); o.stop(t + ms / 1000);
      }
      t += ms / 1000;
    }
  } catch (e) { /* no audio output: stay silent */ }
}

const Music = List('Music Player', () => [
  { label: 'Skala Do Re Mi', act: () => playSong('scale') },
  { label: 'Fanfare', act: () => playSong('fanfare') },
  { label: 'Nada tersambung', act: () => beep('success') },
  { label: 'Nada terputus', act: () => beep('error') },
]);

// ---------------------------------------------------------------- Clock ---

const DAYS_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const Clock = List('Jam', () => [], {
  tick: true,
  draw() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0'), mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    g.font = '40px Unifont';
    text(hh + ':' + mm, W / 2, 110, 'center');
    g.font = FONT;
    text(ss + ' dtk', W / 2, 132, 'center');
    text(DAYS_ID[now.getDay()] + ', ' + now.toLocaleDateString('id-ID'), W / 2, 154, 'center');
  },
});

// --------------------------------------------------------------- Snake ---

const SNAKE_CELL = 6, SNAKE_COLS = Math.floor(W / SNAKE_CELL), SNAKE_ROWS = Math.floor((SOFT_Y - LIST_Y) / SNAKE_CELL);

function randFood(body) {
  let f;
  do { f = [Math.floor(Math.random() * SNAKE_COLS), Math.floor(Math.random() * SNAKE_ROWS)]; }
  while (body.some(s => s[0] === f[0] && s[1] === f[1]));
  return f;
}

function newSnake() {
  const body = [[8, 8], [7, 8], [6, 8]];
  return { body, dir: [1, 0], nextDir: [1, 0], food: randFood(body), score: 0, over: false, last: 0, step: 140 };
}

let snk = newSnake();

function snakeStep(now) {
  if (snk.over || now - snk.last < snk.step) return;
  snk.last = now;
  snk.dir = snk.nextDir;
  const head = snk.body[0];
  const nh = [head[0] + snk.dir[0], head[1] + snk.dir[1]];
  if (nh[0] < 0 || nh[0] >= SNAKE_COLS || nh[1] < 0 || nh[1] >= SNAKE_ROWS || snk.body.some(s => s[0] === nh[0] && s[1] === nh[1])) {
    snk.over = true; beep('error'); return;
  }
  snk.body.unshift(nh);
  if (nh[0] === snk.food[0] && nh[1] === snk.food[1]) { snk.score++; snk.food = randFood(snk.body); beep('semi'); }
  else snk.body.pop();
}

const Snake = List('Snake', () => [], {
  tick: true,
  draw() {
    snakeStep(performance.now());
    const ox = (W - SNAKE_COLS * SNAKE_CELL) / 2, oy = LIST_Y;
    snk.body.forEach(([x, y]) => g.fillRect(ox + x * SNAKE_CELL, oy + y * SNAKE_CELL, SNAKE_CELL - 1, SNAKE_CELL - 1));
    g.fillRect(ox + snk.food[0] * SNAKE_CELL + 1, oy + snk.food[1] * SNAKE_CELL + 1, SNAKE_CELL - 3, SNAKE_CELL - 3);
    text('Skor: ' + snk.score, W / 2, SOFT_Y - 4, 'center');
    if (snk.over) text('Tekan OK untuk ulang', W / 2, LIST_Y + 20, 'center');
  },
  key(k) {
    const map = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
    if (map[k]) {
      const d = map[k];
      if (!(d[0] === -snk.dir[0] && d[1] === -snk.dir[1])) snk.nextDir = d;
      return true;
    }
    if (k === 'ok') { if (snk.over) snk = newSnake(); return true; }
    return false;
  },
  leave() { snk = newSnake(); },
});

// ------------------------------------------------------------------- AI ---
// A chat connection to any OpenAI-compatible /chat/completions endpoint (OpenAI, a local
// server such as Ollama/LM Studio, OpenRouter, etc.) — the user points it at their own choice.

async function loadAiConf() {
  try {
    S.ai = await api('/api/ai');
    if (!S.aiProviders) S.aiProviders = (await api('/api/ai_providers')).providers || [];
  } catch (e) { say('Hub: ' + e.message); }
  dirty = true;
}

async function saveAiConf(patch) {
  try { S.ai = await api('/api/ai', patch); beep('success'); } catch (e) { say('Hub: ' + e.message); return; }
  dirty = true;
}

function pickAiProvider() {
  const items = (S.aiProviders || []).map(p => ({ label: p.label, value: p.id }));
  if (!items.length) return;
  open(Picker('Penyedia AI', items, providerId => {
    const preset = S.aiProviders.find(p => p.id === providerId);
    if (preset && preset.needs_key && providerId !== 'custom') {
      textPrompt('sk-...', '', v => saveAiConf({ provider: providerId, api_key: v }), true);
    } else {
      saveAiConf({ provider: providerId });
    }
  }));
}

const AiSettings = List('Pengaturan AI', () => {
  const c = S.ai || {};
  const preset = (S.aiProviders || []).find(p => p.id === c.provider);
  return [
    { label: 'Penyedia AI', value: preset ? preset.label : (c.provider || '-'), act: pickAiProvider },
    { label: 'Base URL', value: c.base_url || '-', act: () => textPrompt('https://api.openai.com/v1', c.base_url || '', v => saveAiConf({ base_url: v })) },
    { label: 'Model', value: c.model || '-', act: () => textPrompt('gpt-4o-mini', c.model || '', v => saveAiConf({ model: v })) },
    { label: 'API Key', value: c.has_key ? 'Sudah diisi' : 'Belum diisi', act: () => textPrompt('sk-...', '', v => saveAiConf({ api_key: v }), true) },
    ...(!c.provider || c.provider === 'custom' ? [{ label: 'Harus server gaya OpenAI' }, { label: '(chat completions)' }] : []),
  ];
}, { enter: loadAiConf, soft: () => [BACK, null, { label: 'SEGARKAN', fn: loadAiConf }] });

async function loadAiChat() {
  try { const r = await api('/api/ai_chat'); S.aiChat = r.history || []; } catch (e) { /* the hub-down card covers this */ }
  dirty = true;
}

async function sendAiChat(msg) {
  if (!msg || !msg.trim()) return;
  S.aiChat = (S.aiChat || []).concat([{ role: 'user', content: msg }]);
  S.aiSkill = null;
  busy = 'Menunggu AI...'; dirty = true;
  let r;
  try { r = await api('/api/ai_chat', { message: msg }); } catch (e) { r = { ok: false, error: 'Hub: ' + e.message }; }
  busy = null;
  if (r.ok) { S.aiChat = r.history || S.aiChat; S.aiSkill = r.skill || null; beep('success'); } else { say(r.error || 'Gagal'); beep('error'); }
  dirty = true;
}

async function clearAiChat() {
  try { await api('/api/ai_chat', { clear: true }); } catch (e) { /* cleared locally anyway */ }
  S.aiChat = [];
  S.aiSkill = null;
  dirty = true;
}

async function runPendingSkill() {
  if (!S.aiSkill) return;
  busy = 'Menjalankan skrip...'; dirty = true;
  let r;
  try { r = await api('/api/skill_run', { code: S.aiSkill.code }); } catch (e) { r = { ok: false, error: 'Hub: ' + e.message }; }
  busy = null; dirty = true;
  if (r.ok) { say((r.output || '').trim() || 'Selesai, tanpa keluaran'); beep('success'); }
  else { say(r.error || 'Gagal'); beep('error'); }
}

async function savePendingSkill() {
  if (!S.aiSkill) return;
  let r;
  try { r = await api('/api/skill_save', { name: S.aiSkill.name, code: S.aiSkill.code }); } catch (e) { r = { ok: false, error: 'Hub: ' + e.message }; }
  if (r.ok) { say('Skill disimpan: ' + S.aiSkill.name); beep('success'); } else { say(r.error || 'Gagal'); beep('error'); }
}

const AiChat = List('Chat AI', () => [], {
  tick: true,
  draw() {
    // A rounded input bar along the bottom, the dolphin at the left above it, and the
    // speech bubble filling the rest of the row to the right (not spanning the full width).
    const ih = 20, ix = 4, iw = W - 8, iy = SOFT_Y - ih - 4;
    const fw = 100, fx = 4, fy = LIST_Y + 2, fh = iy - 6 - fy;
    const a = busy ? ANIMS.furippaTalk : ANIMS.furippa1, im = a.img[a.order[Math.floor(performance.now() * a.fps / 1000) % a.order.length]];
    let mouthX = fx + fw - 6, mouthY = fy + fh / 2;   // roughly where the mouth is once the image loads
    if (im.complete && im.naturalWidth) {
      const scale = Math.min((fw - 8) / im.naturalWidth, (fh - 8) / im.naturalHeight, 2.2);
      const w = im.naturalWidth * scale, h = im.naturalHeight * scale;
      const dx = fx + ((fw - w) >> 1), dy = fy + ((fh - h) >> 1);
      g.imageSmoothingEnabled = true;
      g.drawImage(inverted(im), dx, dy, w, h);
      mouthX = dx + w * 0.8; mouthY = dy + h * 0.68;
    }
    const bx = fx + fw + 6, by = fy, bw = W - 4 - bx, bh = fh;
    speechBubble(bx, by, bw, bh, bx, by + bh * 0.4, bx, by + bh * 0.4 + 16, mouthX, mouthY);
    const last = (S.aiChat || [])[(S.aiChat || []).length - 1];
    const msg = S.aiSkill ? ('Skill: ' + S.aiSkill.name + '\n' + S.aiSkill.code)
      : last ? (last.role === 'user' ? 'Anda: ' : '') + last.content : 'Tekan KIRIM untuk mulai ngobrol';
    const maxLines = Math.floor((bh - 16) / 16);
    let y = by + 16;
    wrap(msg, bw - 20).slice(0, maxLines).forEach(l => { text(l, bx + 10, y); y += 16; });

    g.fillStyle = INK; rr(ix, iy, iw, ih, 8);
    g.fillStyle = PAPER; rr(ix + 1, iy + 1, iw - 2, ih - 2, 7);
    g.fillStyle = INK; text('Ketik pesan...', ix + 10, iy + 14);
  },
  enter: loadAiChat,
  soft: () => S.aiSkill
    ? [BACK, { label: 'KIRIM', fn: () => textPrompt('Tulis pesan...', '', sendAiChat) },
       { label: 'JALANKAN', fn: runPendingSkill }, { label: 'SIMPAN', fn: savePendingSkill },
       { label: 'BERSIHKAN', fn: clearAiChat }]
    : [BACK, { label: 'KIRIM', fn: () => textPrompt('Tulis pesan...', '', sendAiChat) }, { label: 'BERSIHKAN', fn: clearAiChat }],
});

async function loadSkills() {
  try { const r = await api('/api/skills'); S.skills = r.skills || []; } catch (e) { S.skills = []; }
  dirty = true;
}

async function runSavedSkill(skill) {
  busy = 'Menjalankan skrip...'; dirty = true;
  let r;
  try { r = await api('/api/skill_run', { code: skill.code }); } catch (e) { r = { ok: false, error: 'Hub: ' + e.message }; }
  busy = null; dirty = true;
  if (r.ok) { say((r.output || '').trim() || 'Selesai, tanpa keluaran'); beep('success'); }
  else { say(r.error || 'Gagal'); beep('error'); }
}

async function deleteSavedSkill(skill) {
  try { await api('/api/skill_delete', { name: skill.name }); } catch (e) { /* refresh below anyway */ }
  pop();
  loadSkills();
}

function SkillDetail(skill) {
  const rows = () => skill.code.split('\n').map(l => ({ label: l }));
  return List(skill.name, rows, {
    soft: () => [BACK,
      { label: 'JALANKAN', fn: () => runSavedSkill(skill) },
      { label: 'HAPUS', fn: () => deleteSavedSkill(skill) }],
  });
}

const Skills = List('Skill Saya', () => {
  if (!S.skills) return [{ label: 'Membaca...' }];
  if (!S.skills.length) return [{ label: 'Belum ada skill tersimpan' }];
  return S.skills.map(s => ({ label: s.name, act: () => open(SkillDetail(s)) }));
}, { enter: loadSkills, soft: () => [BACK, null, { label: 'SEGARKAN', fn: loadSkills }] });

const AiMenu = List('AI', () => [
  { label: 'Obrolan', act: () => open(AiChat) },
  { label: 'Skill Saya', act: () => open(Skills) },
  { label: 'Pengaturan AI', act: () => open(AiSettings) },
]);

let sysStatsTimer = null;

async function loadSysStats() {
  try { S.sysStats = await api('/api/sysstats'); } catch (e) { /* keep showing the last reading */ }
  dirty = true;
}

const SysStatsScreen = List('Status Pi', () => {
  const s = S.sysStats || {};
  return [
    { label: 'Suhu CPU', value: s.temp_c == null ? '-' : s.temp_c + ' C' },
    { label: 'Pemakaian CPU', value: s.cpu_percent == null ? 'Mengukur...' : s.cpu_percent + ' %' },
    { label: 'RAM dipakai', value: s.mem_used_mb == null ? '-' : s.mem_used_mb + ' / ' + s.mem_total_mb + ' MB' },
    { label: 'RAM (%)', value: s.mem_percent == null ? '-' : s.mem_percent + ' %' },
  ];
}, {
  enter() { loadSysStats(); sysStatsTimer = setInterval(loadSysStats, 2000); },
  leave() { clearInterval(sysStatsTimer); sysStatsTimer = null; },
  soft: () => [BACK, null, { label: 'SEGARKAN', fn: loadSysStats }],
});

const APPS = [
  ['camera', 'Kamera', Camera, () => onoff('camera')],
  ['mic', 'Mikrofon', Mic, () => onoff('mic')],
  ['gps', 'GPS', Gps, () => (S.info && !has('gps') ? 'tidak ada' : '')],
  ['cell', 'Seluler', Cell, () => (S.info && !has('cell') ? 'tidak ada' : '')],
  ['wifi', 'WiFi', Wifi, () => ''],
  ['bt', 'Bluetooth', Bt, () => (S.info && !has('bt') ? 'tidak ada' : '')],
  ['nfc', 'NFC', Nfc, () => (S.info && !has('nfc') ? 'tidak ada' : '')],
  ['ir', 'Inframerah', Ir, () => (S.info && !has('ir') ? 'tidak ada' : '')],
  ['sensor', 'Sensor', Sensors, () => onoff('sensors')],
  ['globe', 'Internet', Internet, () => onoff('internet')],
  ['speaker', 'Speaker', Speaker, () => onoff('audio')],
  ['gpio', 'GPIO', Gpio, () => '', true],
  ['uart', 'UART', UartScreen, () => '', true],
  ['onewire', '1-Wire', Onewire, () => '', true],
  ['archive', 'Archive', Archive, () => '', true],
  ['folder', 'Eksplorer', ExplorerMenu, () => '', true],
  ['music', 'Music Player', Music, () => '', true],
  ['clock', 'Jam', Clock, () => '', true],
  ['snake', 'Snake', Snake, () => '', true],
  ['ai', 'AI', AiMenu, () => '', true],
  ['sys', 'Status Pi', SysStatsScreen, () => '', true],
  ['gear', 'Pengaturan', Settings, () => '', true],
  ['info', 'Info', Info, () => '', true],
];

// The main menu, as a horizontal carousel (ref: Flipper Zero's own app menu) rather than a list -
// one app centered and drawn big, its neighbors smaller to either side, scrolled with left/right.
const Home = List('PiLink', () => APPS.map(([ic, label, scr, val, offline]) => ({
  icon: ic, label, value: val(),
  act: () => (offline || S.connected ? open(scr) : say(S.daemon ? 'Tablet belum tersambung. Buka aplikasi PiLink di tablet.' : 'PiLink tidak berjalan di Pi.')),
})), {
  soft: () => [],
  draw() {
    const items = this.rows(), n = items.length, cy = Math.round(LIST_Y + (SOFT_Y - LIST_Y) / 2) - 8, gap = 118;
    for (const off of [-1, 0, 1]) {
      const i = ((this.sel + off) % n + n) % n, it = items[i], x = W / 2 + off * gap, mid = off === 0;
      if (mid) { boxOutline(x - 56, cy - 58, 112, 116); boxOutline(x - 54, cy - 56, 108, 112); }
      iconScaled(it.icon, x, cy - (mid ? 16 : 10), mid ? 4 : 2.2);
      wrap(it.label, mid ? 100 : 66).slice(0, 2).forEach((l, li) => text(l, x, cy + (mid ? 44 : 28) + li * 14, 'center'));
    }
  },
  key(k) {
    const n = this.rows().length;
    if (k === 'left') { this.sel = (this.sel - 1 + n) % n; beep('move'); return true; }
    if (k === 'right') { this.sel = (this.sel + 1) % n; beep('move'); return true; }
    if (k === 'ok') { const it = this.rows()[this.sel]; beep('select'); it.act(); return true; }
    return false;
  },
});

// ---------------------------------------------------------------- mascot ---
// The Flipper Zero dolphin (animations from flipperdevices/flipperzero-firmware, GPL-3.0, see
// dolphin/LICENSE). It shows on the main menu after a short rest: asleep while no tablet is
// connected, otherwise reading or at its laptop.

const IDLE_MS = 8000;
const idle = () => stack.length === 1 && !toast && !busy && !S.hubDown && performance.now() - lastInput > IDLE_MS;

const ANIMS = {   // frame order and rate from each animation's meta.txt
  sleep: { frames: 4, order: [0, 1, 0, 1, 0, 1, 2, 3, 2, 3], fps: 2 },
  books: { frames: 9, order: [0, 1, 0, 2, 3, 3, 4, 0, 1, 5, 6, 1, 1, 7, 8], fps: 2 },
  laptop: { frames: 8, order: [0, 1, 2, 3, 4, 5, 6, 7], fps: 2 },
  // L1_Furippa1_128x64: a close-up, expressive dolphin face (checked several candidates —
  // L1_My_dude and L1_Waves turn out to be wide scenes with the dolphin small/distant,
  // L1_Senpai isn't the dolphin at all). Only frames 0-9 are the close-up head — the dolphin
  // "says" its own name (フリッパー) by opening its mouth wider each frame; frames 10-18 cut
  // away to a wide swimming scene, which isn't wanted here. frame 0 alone (mouth closed) is the
  // idle pose on the AI chat screen; furippaTalk below ping-pongs 0-9 as the talking/mouth-flap
  // loop while the AI is answering.
  furippa1: { frames: 19, order: [0], fps: 2 },
};
for (const [name, a] of Object.entries(ANIMS)) {
  a.img = [];
  for (let i = 0; i < a.frames; i++) {
    const im = new Image();
    im.src = 'dolphin/' + name + '-' + i + '.png';
    a.img.push(im);
  }
}
ANIMS.furippaTalk = { img: ANIMS.furippa1.img, order: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 8, 7, 6, 5, 4, 3, 2, 1], fps: 4 };

// The mascot sprites are white-body/black-ink; the dark-bg/orange-ink screen needs them inverted
// so the body reads as a filled orange character. Canvas2D's `filter: invert(1)` would do this in
// one line, but isn't honoured by the WebKitGTK build on the Pi (silently ignored, no error) - so
// invert the pixels by hand once per image into a cached canvas instead, which works everywhere.
const invertedCache = new WeakMap();
function inverted(im) {
  let c = invertedCache.get(im);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = im.naturalWidth; c.height = im.naturalHeight;
  const cg = c.getContext('2d');
  cg.drawImage(im, 0, 0);
  const img = cg.getImageData(0, 0, c.width, c.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; }
  cg.putImageData(img, 0, 0);
  invertedCache.set(im, c);
  return c;
}

function drawMascot() {
  const now = performance.now();
  const name = !S.connected ? 'sleep' : Math.floor(now / 20000) % 2 ? 'laptop' : 'books';
  const a = ANIMS[name], im = a.img[a.order[Math.floor(now * a.fps / 1000) % a.order.length]];
  if (im.complete && im.naturalWidth) {
    const w = im.naturalWidth * 2, h = im.naturalHeight * 2;
    g.imageSmoothingEnabled = true;
    g.drawImage(inverted(im), (W - w) >> 1, LIST_Y + 4 + ((160 - h) >> 1), w, h);
  }
  text(!S.connected ? 'Menunggu tablet...' : 'Tekan apa saja untuk ke menu', W >> 1, 194, 'center');
}

// A dolphin at the left, a bordered titled panel at the right — the layout on the Flipper One's
// own screen (ref: @flipper_net Wi-Fi-scan Short, 2026-12), reused here for scan/read results.
// Draws the frame and header; returns where the caller's own body text goes.
function dolphinPanel(headerIcon, headerTitle) {
  const dw = 150;
  const now = performance.now();
  const name = !S.connected ? 'sleep' : Math.floor(now / 20000) % 2 ? 'laptop' : 'books';
  const a = ANIMS[name], im = a.img[a.order[Math.floor(now * a.fps / 1000) % a.order.length]];
  if (im.complete && im.naturalWidth) {
    const scale = Math.min((dw - 8) / im.naturalWidth, (SOFT_Y - LIST_Y - 8) / im.naturalHeight, 2.2);
    const w = im.naturalWidth * scale, h = im.naturalHeight * scale;
    g.imageSmoothingEnabled = true;
    g.drawImage(inverted(im), 4 + ((dw - 8 - w) >> 1), LIST_Y + 4 + ((SOFT_Y - LIST_Y - 8 - h) >> 1), w, h);
  }
  const px = dw + 6, pw = W - px - 4, py = LIST_Y, ph = SOFT_Y - LIST_Y;
  boxOutline(px, py, pw, ph);
  g.fillRect(px + 1, py + 1, pw - 2, 16);
  g.fillStyle = PAPER;
  if (headerIcon) icon(headerIcon, px + 5, py + 4);
  text(clip(headerTitle, pw - (headerIcon ? 26 : 10)), px + (headerIcon ? 18 : 6), py + 13);
  g.fillStyle = INK;
  return { x: px + 6, y: py + 32, w: pw - 12, bottom: py + ph - 4 };
}

// ------------------------------------------------------------- rendering ---

function drawStatus(s) {
  text(S.time, 3, 13);
  text(clip(s.title, 200), W >> 1, 13, 'center');
  // battery
  const b = S.info && S.info.battery;
  g.fillRect(358, 3, 21, 10); g.fillRect(379, 6, 3, 4);
  g.fillStyle = PAPER; g.fillRect(359, 4, 19, 8); g.fillStyle = INK;
  if (b != null) g.fillRect(360, 5, Math.round(17 * b / 100), 6);
  const link = !S.daemon ? 'OFF' : !S.connected ? '--' : (S.info && S.info.link ? String(S.info.link).slice(0, 3).toUpperCase() : 'ON');
  text((b != null ? b + '% ' : '') + link, 352, 13, 'right');
  g.fillRect(0, 16, W, 1);
}

function drawList(s, width = W) {
  const rows = s.rows();
  s.sel = Math.max(0, Math.min(s.sel, rows.length - 1));
  if (s.sel < s.top) s.top = s.sel;
  if (s.sel >= s.top + ROWS) s.top = s.sel - ROWS + 1;
  s.top = Math.max(0, Math.min(s.top, Math.max(0, rows.length - ROWS)));
  const right = width - (rows.length > ROWS ? 8 : 4);
  for (let v = 0; v < ROWS && s.top + v < rows.length; v++) {
    const i = s.top + v, row = rows[i], y = LIST_Y + v * ROW;
    if (i === s.sel) { rr(1, y, right - 1, ROW - 1, 3); g.fillStyle = PAPER; }
    let x = 5;
    if (row.icon) { icon(row.icon, 4, y + 3); x = 18; }
    const value = row.value == null ? '' : String(row.value);
    const vw = value ? Math.min(textW(value), (right - x) / 2) : 0;
    text(clip(row.label, right - x - vw - (value ? 8 : 4)), x, y + 13);
    if (value) text(clip(value, vw), right - 4, y + 13, 'right');
    g.fillStyle = INK;
  }
  if (rows.length > ROWS) {
    const trackH = ROWS * ROW - 2, th = Math.max(6, Math.round(trackH * ROWS / rows.length));
    const ty = LIST_Y + Math.round((trackH - th) * s.top / (rows.length - ROWS));
    for (let y = LIST_Y; y < LIST_Y + trackH; y += 2) g.fillRect(width - 3, y, 1, 1);
    g.fillRect(width - 4, ty, 3, th);
  }
}

function drawSoft(soft) {
  g.fillRect(0, SOFT_Y, W, 1);
  for (let i = 0; i < 5; i++) {
    const x0 = Math.round(i * W / 5), x1 = Math.round((i + 1) * W / 5);
    if (i) for (let y = SOFT_Y + 3; y < H - 1; y += 2) g.fillRect(x0, y, 1, 1);
    const b = soft[i];
    if (b && b.label) text(clip(b.label.charAt(0) + b.label.slice(1).toLowerCase(), x1 - x0 - 6), (x0 + x1 + 1) >> 1, SOFT_Y + 14, 'center');
  }
}

function drawCard(lines) {
  flushText();
  const w = 300, h = 12 + lines.length * 16, x = (W - w) >> 1, y = (H - h) >> 1;
  rr(x - 2, y - 2, w + 4, h + 4, 7);
  g.fillStyle = PAPER; rr(x, y, w, h, 5);
  g.fillStyle = INK; rr(x + 2, y + 2, w - 4, h - 4, 4);
  g.fillStyle = PAPER; rr(x + 3, y + 3, w - 6, h - 6, 3);
  g.fillStyle = INK;
  lines.forEach((t, i) => text(t, W >> 1, y + 17 + i * 16, 'center'));
}

// Rotating-arc spinner, like qFlipper's install/update progress indicator.
function drawSpinner(cx, cy, r) {
  const n = 8, lit = Math.floor(performance.now() / 100) % n;
  for (let i = 0; i < n; i++) {
    const d = (lit - i + n) % n;
    if (d > 3) continue;
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    g.globalAlpha = 1 - d / 4;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
    g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    g.stroke();
  }
  g.globalAlpha = 1;
}

function drawBusyCard(msg) {
  flushText();
  const w = 240, h = 48, x = (W - w) >> 1, y = (H - h) >> 1;
  rr(x - 2, y - 2, w + 4, h + 4, 7);
  g.fillStyle = PAPER; rr(x, y, w, h, 5);
  g.fillStyle = INK; rr(x + 2, y + 2, w - 4, h - 4, 4);
  g.fillStyle = PAPER; rr(x + 3, y + 3, w - 6, h - 6, 3);
  g.fillStyle = INK;
  drawSpinner(x + 28, y + h / 2, 11);
  text(msg, x + 48, y + h / 2 + 4);
}

// Grabs the LIST_Y..SOFT_Y content band of a rendered canvas as a small
// standalone canvas, for use as a slide-transition frame (drawImage, not
// putImageData, so it still respects the clip region at composite time).
function captureBand(canvas) {
  const c = document.createElement('canvas');
  c.width = W; c.height = SOFT_Y - LIST_Y;
  c.getContext('2d').drawImage(canvas, 0, LIST_Y, W, SOFT_Y - LIST_Y, 0, 0, W, SOFT_Y - LIST_Y);
  return c;
}

// Renders screen s's content into the offscreen snap canvas (briefly
// repointing g at it) and returns its content band, without touching
// whatever is currently on screen.
function captureContent(s) {
  const prevG = g;
  g = snapCtx;
  g.fillStyle = PAPER; g.fillRect(0, 0, W, H);
  g.fillStyle = INK;
  if (s.draw) s.draw(); else drawList(s);
  flushText();
  const band = captureBand(snap);
  g = prevG;
  return band;
}

function startTransition(fromBand, toScreen, dir) {
  transition = { from: fromBand, to: captureContent(toScreen), start: performance.now(), dir };
  dirty = true;
}

let shownSoft = '';
function render() {
  const s = cur(), soft = s.soft();
  g.fillStyle = PAPER; g.fillRect(0, 0, W, H);
  g.fillStyle = INK;
  drawStatus(s);
  const resting = idle();
  if (transition) {
    const t = Math.min(1, (performance.now() - transition.start) / TRANS_MS);
    const e = 1 - Math.pow(1 - t, 2);   // Easing.OutQuad
    const off = Math.round(transition.dir * (1 - e) * W);
    g.save();
    g.beginPath(); g.rect(0, LIST_Y, W, SOFT_Y - LIST_Y); g.clip();
    g.drawImage(transition.from, off - transition.dir * W, LIST_Y);
    g.drawImage(transition.to, off, LIST_Y);
    g.restore();
    if (t >= 1) transition = null;
  } else if (resting) drawMascot(); else if (s.draw) s.draw(); else drawList(s);
  drawSoft(resting ? [] : soft);
  if (S.hubDown) drawCard(['Hub di Pi berhenti.', 'Tutup jendela ini lalu buka', 'PiLink Hub dari menu.']);
  else if (busy) drawBusyCard(busy);
  else if (toast) drawCard(toast.lines);
  flushText();
  const img = g.getImageData(0, 0, W, H), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] < 128) { d[i] = FG[0]; d[i + 1] = FG[1]; d[i + 2] = FG[2]; }
    else { d[i] = GRID_BG[i]; d[i + 1] = GRID_BG[i + 1]; d[i + 2] = GRID_BG[i + 2]; }
    d[i + 3] = 255;
  }
  out.putImageData(img, 0, 0);

  const key = soft.map(b => (b && b.label) || '').join('|');
  if (key !== shownSoft) {
    shownSoft = key;
    document.querySelectorAll('#soft button').forEach((el, i) => { el.firstChild.textContent = (soft[i] && soft[i].label) || ''; });
  }
  const led = (id, lit) => document.getElementById(id).classList.toggle('on', lit);
  led('led-link', S.connected); led('led-net', on('internet')); led('led-mic', on('mic')); led('led-cam', on('camera')); led('led-spk', on('audio'));
}

function loop() {
  if (toast && performance.now() > toast.until) { toast = null; dirty = true; }
  if (cur().tick) dirty = true;
  if (transition || busy) dirty = true;
  if (dirty) { dirty = false; render(); }
  requestAnimationFrame(loop);
}

// ------------------------------------------------------------------ input ---

function open(s) {
  const fromBand = (stack.length > 0 && !busy && !toast && !idle()) ? captureBand(ink) : null;
  s.sel = 0; s.top = 0;
  stack.push(s);
  if (s.enter) s.enter();
  if (fromBand) startTransition(fromBand, s, 1);
  dirty = true;
}

function pop() {
  const fromBand = (stack.length > 1 && !busy && !toast && !idle()) ? captureBand(ink) : null;
  const s = stack.pop();
  if (s.leave) s.leave();
  if (fromBand) startTransition(fromBand, cur(), -1);
  dirty = true;
}

// Show which physical button a key or tap stands for.
function flash(k) {
  const el = k.startsWith('soft') ? document.querySelectorAll('#soft button')[+k[4]]
    : k === 'back' ? document.getElementById('back')
    : document.querySelector('#pad [data-k="' + k + '"]');
  if (!el) return;
  el.classList.add('pressed');
  setTimeout(() => el.classList.remove('pressed'), 120);
}

function press(k) {
  dirty = true;
  flash(k);
  const wasIdle = idle();
  lastInput = performance.now();
  if (wasIdle) return;          // the first key or tap only wakes the menu
  if (toast) { toast = null; if (k !== 'back' && !k.startsWith('soft')) return; }
  if (busy) return;
  const s = cur();
  if (k === 'home') { while (stack.length > 1) pop(); return; }
  if (k.startsWith('soft')) { const b = s.soft()[+k[4]]; if (b && b.fn) b.fn(); return; }
  if (s.key && s.key(k)) return;
  if (k === 'back' || k === 'left') { if (stack.length > 1) pop(); return; }
  if (s.draw && !s.list) return;
  const rows = s.rows();
  if (k === 'up') s.sel = s.sel > 0 ? s.sel - 1 : rows.length - 1;
  else if (k === 'down') s.sel = s.sel < rows.length - 1 ? s.sel + 1 : 0;
  else if ((k === 'ok' || k === 'right') && rows[s.sel] && rows[s.sel].act) rows[s.sel].act();
}

function toggleHelp() { document.getElementById('help').classList.toggle('show'); }

const KEYS = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok', ' ': 'ok',
  Backspace: 'back', Escape: 'back', Tab: 'home', z: 'soft0', x: 'soft1', c: 'soft2', v: 'soft3', b: 'soft4',
};
document.addEventListener('keydown', e => {
  const help = document.getElementById('help');
  if (help.classList.contains('show')) { help.classList.remove('show'); e.preventDefault(); return; }
  if (e.key.toLowerCase() === 'h') { toggleHelp(); return; }
  const k = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!k || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  press(k);
});
document.getElementById('help').addEventListener('click', toggleHelp);

// Canvas: tap selects a row, tapping the selected row opens it; dragging scrolls; the bottom strip is the soft keys.
const toCanvas = e => {
  const r = lcd.getBoundingClientRect();
  return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height, scale: r.height / H };
};
let drag = null;
lcd.addEventListener('pointerdown', e => {
  lcd.setPointerCapture(e.pointerId);
  drag = { y: e.clientY, moved: false };
});
lcd.addEventListener('pointermove', e => {
  if (!drag) return;
  const step = ROW * toCanvas(e).scale;
  while (Math.abs(e.clientY - drag.y) >= step) {
    const up = e.clientY < drag.y;
    press(up ? 'down' : 'up');
    drag.y += up ? -step : step;
    drag.moved = true;
  }
});
lcd.addEventListener('pointerup', e => {
  if (!drag) return;
  const moved = drag.moved;
  drag = null;
  if (moved) return;
  const p = toCanvas(e), s = cur();
  if (toast) { press('ok'); return; }
  if (p.y >= SOFT_Y) return press('soft' + Math.min(4, Math.floor(p.x * 5 / W)));
  if (p.y < LIST_Y) return;
  if (s.draw && !s.list) return press('ok');
  const i = s.top + Math.floor((p.y - LIST_Y) / ROW);
  if (i >= s.rows().length) return;
  if (i === s.sel) press('ok'); else { s.sel = i; dirty = true; }
});
lcd.addEventListener('wheel', e => { e.preventDefault(); press(e.deltaY > 0 ? 'down' : 'up'); }, { passive: false });

const softEl = document.getElementById('soft');
'ZXCVB'.split('').forEach((letter, i) => {
  const el = document.createElement('button');
  el.tabIndex = -1;
  el.innerHTML = '<b></b>' + letter;
  el.addEventListener('mousedown', e => e.preventDefault());
  el.addEventListener('click', () => press('soft' + i));
  softEl.appendChild(el);
});
document.querySelectorAll('#pad div').forEach(el => el.addEventListener('click', () => press(el.dataset.k)));
for (const id of ['back', 'helpbtn', 'min', 'close']) {
  const el = document.getElementById(id);
  el.tabIndex = -1;
  el.addEventListener('mousedown', e => e.preventDefault());
}
document.getElementById('back').addEventListener('click', () => press('back'));
document.getElementById('helpbtn').addEventListener('click', toggleHelp);

document.getElementById('uartin').addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    const v = e.target.value;
    document.getElementById('uartbar').classList.remove('show');
    e.target.blur();
    const cb = promptCallback; promptCallback = null;
    if (cb) cb(v);
  } else if (e.key === 'Escape') {
    document.getElementById('uartbar').classList.remove('show');
    e.target.blur();
    promptCallback = null;
  }
});

// The GTK window in pilink-hub has no frame: the page asks it to fit the device body, to move and to close.
const host = msg => window.webkit && webkit.messageHandlers && webkit.messageHandlers.hub && webkit.messageHandlers.hub.postMessage(JSON.stringify(msg));
const dev = document.getElementById('dev');

// Largest whole-number scale of the screen that fits the monitor, then size the window to the body.
function rescale() {
  const s = Math.max(1, Math.floor(Math.min((screen.availWidth - 560) / W, (screen.availHeight - 210) / H)));
  document.documentElement.style.setProperty('--s', s);
  const r = dev.getBoundingClientRect();
  host({ t: 'size', w: Math.ceil(r.width), h: Math.ceil(r.height) });
}
dev.addEventListener('pointerdown', e => {
  if (e.button === 0 && ['dev', 'left', 'mid', 'right', 'bezel'].includes(e.target.id)) host({ t: 'drag' });
});
document.getElementById('min').addEventListener('click', () => host({ t: 'minimize' }));
document.getElementById('close').addEventListener('click', () => host({ t: 'close' }));
addEventListener('resize', rescale);
rescale();

// ------------------------------------------------------------- background ---

setInterval(() => {
  const s = cur();
  if (s.camera || s.mic) api('/api/preview', { camera: !!s.camera, mic: !!s.mic }).catch(() => {});
  if (s.gpioPin != null && pinRow(s.gpioPin).mode === 'in') gpioRead(s.gpioPin);
  if (s === UartScreen) pollUart();
}, 1000);

async function camLoop() {
  if (cur().camera) {
    try {
      const b = new Uint8Array(await api('/api/camera'));
      if (b.length === CAM_W * CAM_H) {
        camImg = new ImageData(CAM_W, CAM_H);
        for (let i = 0; i < b.length; i++) {
          camImg.data[i * 4] = camImg.data[i * 4 + 1] = camImg.data[i * 4 + 2] = b[i];
          camImg.data[i * 4 + 3] = 255;
        }
      } else camImg = null;
      dirty = true;
    } catch (e) { /* the next poll shows the hub as disconnected */ }
  } else camImg = null;
  setTimeout(camLoop, 120);
}

stack = [Home];
document.fonts.load(FONT).finally(() => {
  calibrate(); dirty = true; loop(); poll(); camLoop(); });
