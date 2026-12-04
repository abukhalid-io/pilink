'use strict';
// PiLink Hub: a 256x144 one-bit screen in the style of a pocket gadget, driven by keyboard, mouse or touch.
// Everything is drawn black-on-white into `ink`, then thresholded onto the orange LCD canvas.

const W = 384, H = 216, ROW = 16, LIST_Y = 18, ROWS = 11, SOFT_Y = 199;
const CAM_W = 192, CAM_H = 108;                    // must match CAM_W/CAM_H in pilink-hub
const BG = [255, 130, 0], FG = [24, 10, 0];
const TOKEN = location.hash.slice(1);
const FONT = '16px Unifont';            // system font from fonts-unifont, the thin one the Tk hub used

const lcd = document.getElementById('lcd'), out = lcd.getContext('2d');
const camCanvas = document.createElement('canvas');
camCanvas.width = CAM_W; camCanvas.height = CAM_H;
const ink = document.createElement('canvas');
ink.width = W; ink.height = H;
const g = ink.getContext('2d', { willReadFrequently: true });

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

function rr(x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  g.fill();
}

const PAPER = '#fff', INK = '#000';

// 10x10 icons, drawn for this hub.
const ICONS = {
  camera: ['..........', '...###....', '.########.', '.#......#.', '.#..##..#.', '.#.#..#.#.', '.#..##..#.', '.#......#.', '.########.', '..........'],
  mic: ['....##....', '...#..#...', '...#..#...', '...#..#...', '...#..#...', '.#..##..#.', '.#......#.', '..#....#..', '...####...', '....##....'],
  gps: ['...####...', '..#....#..', '.#..##..#.', '.#.#..#.#.', '.#..##..#.', '..#....#..', '..#....#..', '...#..#...', '....##....', '..........'],
  cell: ['..........', '........##', '........##', '........##', '....##..##', '....##..##', '....##..##', '##..##..##', '##..##..##', '##..##..##'],
  wifi: ['..........', '..######..', '.#......#.', '#..####..#', '..#....#..', '.#..##..#.', '...#..#...', '..........', '....##....', '....##....'],
  bt: ['....#.....', '....##....', '..#.#.#...', '...###....', '....#.....', '...###....', '..#.#.#...', '....##....', '....#.....', '..........'],
  nfc: ['..........', '.#..#..#..', '..#..#..#.', '..#..#..#.', '..#..#..#.', '..#..#..#.', '..#..#..#.', '.#..#..#..', '..........', '..........'],
  ir: ['.#.#.#....', '..........', '..#####...', '..#...#...', '..#.#.#...', '..#...#...', '..#.#.#...', '..#...#...', '..#####...', '..........'],
  sensor: ['...####...', '.##....##.', '#...##...#', '#..#..#..#', '#.#....#.#', '#.#....#.#', '#..#..#..#', '#...##...#', '.##....##.', '...####...'],
  globe: ['...####...', '.##.##.##.', '#..#..#..#', '##########', '#..#..#..#', '#..#..#..#', '##########', '#..#..#..#', '.##.##.##.', '...####...'],
  speaker: ['....#.....', '...##..#..', '..#.#...#.', '##..#.#..#', '#...#..#.#', '#...#..#.#', '##..#.#..#', '..#.#...#.', '...##..#..', '....#.....'],
  gear: ['...#..#...', '.#.####.#.', '..#....#..', '##..##..##', '.#.#..#.#.', '.#.#..#.#.', '##..##..##', '..#....#..', '.#.####.#.', '...#..#...'],
  info: ['..######..', '.#......#.', '#...##...#', '#........#', '#...##...#', '#...##...#', '#...##...#', '#...##...#', '.#......#.', '..######..'],
};

function icon(name, x, y) {
  ICONS[name].forEach((row, r) => {
    for (let c = 0; c < 10; c++) if (row[c] === '#') g.fillRect(x + c, y + r, 1, 1);
  });
}

// ------------------------------------------------------------------ state ---

const S = {
  daemon: false, connected: false, info: null, infoAt: 0, sensors: {}, mic: [], autostart: true, time: '--:--',
  seq: 0, started: false, loc: null, gnss: null, gpsOn: false, cell: null, wifi: null, bt: {}, bonded: [],
  btScanning: false, nfc: null, irFiles: null, irDir: '', irSignals: null,
};
let stack = [], toast = null, busy = null, camImg = null, dirty = true;
let lastInput = performance.now();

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
const NOTES = { c4: 261.63, e4: 329.63, g4: 392, c5: 523.25, e5: 659.25, g5: 783.99, c6: 1046.5 };
const TUNES = {
  success: [['c5', 50], ['e5', 50], ['g5', 50], ['c6', 50]],
  semi: [['c4', 50], ['e4', 50], ['g4', 50], [null, 50], ['c5', 50]],
  error: [['c5', 100], [null, 100], ['c5', 100]],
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

function Detail(title, pairs) {
  return List(title, () => pairs.map(([k, v]) => ({ label: k, value: v == null ? '-' : String(v) })));
}

const Wifi = List('WiFi', () => {
  const w = S.wifi;
  if (!w) return [{ label: 'Belum dipindai' }];
  if (!w.enabled) return [{ label: 'WiFi tablet mati' }];
  const rows = [];
  if (w.current && w.current.ssid && w.current.ssid !== '<unknown ssid>') {
    const c = w.current;
    rows.push({ label: '> ' + c.ssid, value: c.rssi + ' dBm', act: () => open(Detail(c.ssid, [
      ['Status', 'Tersambung'], ['BSSID', c.bssid], ['Sinyal', c.rssi + ' dBm'], ['Frekuensi', c.freq + ' MHz'], ['Kecepatan', c.mbps + ' Mbps']])) });
  }
  [...w.networks].sort((a, b) => b.rssi - a.rssi).forEach(n => rows.push({
    label: (n.ssid || '(tersembunyi)'), value: n.rssi + (n.freq > 4000 ? ' 5G' : ' 2G'),
    act: () => open(Detail(n.ssid || '(tersembunyi)', [
      ['BSSID', n.bssid], ['Sinyal', n.rssi + ' dBm'], ['Frekuensi', n.freq + ' MHz'], ['Keamanan', n.secure ? 'Terkunci' : 'Terbuka']])),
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
    act: () => open(Detail(d.name || d.address, [['Alamat', d.address], ['Status', 'Sudah dipasangkan']])) }));
  Object.values(S.bt).sort((a, b) => (b.rssi || -200) - (a.rssi || -200)).forEach(d => rows.push({
    label: d.name || d.address, value: d.rssi == null ? '' : d.rssi + ' dBm',
    act: () => open(Detail(d.name || d.address, [['Alamat', d.address], ['Sinyal', d.rssi + ' dBm'], ['Jenis', d.ble ? 'BLE' : 'Klasik']])),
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
  ['gear', 'Pengaturan', Settings, () => '', true],
  ['info', 'Info', Info, () => '', true],
];

const Home = List('PiLink', () => APPS.map(([ic, label, scr, val, offline]) => ({
  icon: ic, label, value: val(),
  act: () => (offline || S.connected ? open(scr) : say(S.daemon ? 'Tablet belum tersambung. Buka aplikasi PiLink di tablet.' : 'PiLink tidak berjalan di Pi.')),
})), { soft: () => [] });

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
};
for (const [name, a] of Object.entries(ANIMS)) {
  a.img = [];
  for (let i = 0; i < a.frames; i++) {
    const im = new Image();
    im.src = 'dolphin/' + name + '-' + i + '.png';
    a.img.push(im);
  }
}

function drawMascot() {
  const now = performance.now();
  const name = !S.connected ? 'sleep' : Math.floor(now / 20000) % 2 ? 'laptop' : 'books';
  const a = ANIMS[name], im = a.img[a.order[Math.floor(now * a.fps / 1000) % a.order.length]];
  if (im.complete && im.naturalWidth) {
    const w = im.naturalWidth * 2, h = im.naturalHeight * 2;
    g.imageSmoothingEnabled = false;
    g.drawImage(im, (W - w) >> 1, LIST_Y + 4 + ((160 - h) >> 1), w, h);
  }
  text(!S.connected ? 'Menunggu tablet...' : 'Tekan apa saja untuk ke menu', W >> 1, 194, 'center');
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

let shownSoft = '';
function render() {
  const s = cur(), soft = s.soft();
  g.fillStyle = PAPER; g.fillRect(0, 0, W, H);
  g.fillStyle = INK;
  drawStatus(s);
  const resting = idle();
  if (resting) drawMascot(); else if (s.draw) s.draw(); else drawList(s);
  drawSoft(resting ? [] : soft);
  if (S.hubDown) drawCard(['Hub di Pi berhenti.', 'Tutup jendela ini lalu buka', 'PiLink Hub dari menu.']);
  else if (busy) drawCard([busy]);
  else if (toast) drawCard(toast.lines);
  flushText();
  const img = g.getImageData(0, 0, W, H), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const c = d[i] < 128 ? FG : BG;
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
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
  if (dirty) { dirty = false; render(); }
  requestAnimationFrame(loop);
}

// ------------------------------------------------------------------ input ---

function open(s) {
  s.sel = 0; s.top = 0;
  stack.push(s);
  if (s.enter) s.enter();
  dirty = true;
}

function pop() {
  const s = stack.pop();
  if (s.leave) s.leave();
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
