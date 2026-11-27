(function () {
'use strict';

/* ---------- basics ---------- */
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const uid = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const LABEL_W = 70;
const ALLOWED = {
  main: ['video', 'photo'],
  overlay: ['video', 'photo', 'shape'],
  text: ['text', 'shape'],
  audio: ['audio']
};
const SUB_BG = '#127a4b';
const SUB_GOLD = '#e0b43a';
const ROMAN_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
const URDU_FONT = '"NastUrdu", "Noto Nastaliq Urdu", serif';
const DEF_TRACKS = () => [
  { id: 'v1', kind: 'main', name: 'Video' },
  { id: 'o1', kind: 'overlay', name: 'Picture' },
  { id: 't1', kind: 'text', name: 'Text' },
  { id: 'a1', kind: 'audio', name: 'Music' },
  { id: 'a2', kind: 'audio', name: 'Voice' }
];

/* ---------- state ---------- */
const P = { ratio: '9:16', tracks: DEF_TRACKS(), clips: [] };
const MEDIA = new Map();          // id -> {id, kind, name, dur, w, h, url, img}
let SEL = null;
let PH = 0;                       // playhead, seconds
let PLAYING = false;
let PPS = 50;                     // pixels per second
let DIRTY = true;
let undoStack = [], redoStack = [];
let lastSnap = '';
let TEMPLATE_PENDING = false;
let REC = null;                   // voice recording
let EXP = null;                   // export run
const PV = $('preview');
const PCTX = PV.getContext('2d');
const PPOOL = new Map();          // preview media elements by clip id

function snap() { return JSON.stringify({ ratio: P.ratio, tracks: P.tracks, clips: P.clips }); }
function applySnap(s) { const o = JSON.parse(s); P.ratio = o.ratio; P.tracks = o.tracks; P.clips = o.clips; }

function clipById(id) { return P.clips.find((c) => c.id === id) || null; }
function trackById(id) { return P.tracks.find((t) => t.id === id) || null; }
function trackKind(id) { const t = trackById(id); return t ? t.kind : 'main'; }
function clipsOn(tid) { return P.clips.filter((c) => c.track === tid).sort((a, b) => a.start - b.start); }
function endOn(tid) { let e = 0; for (const c of clipsOn(tid)) e = Math.max(e, c.start + c.dur); return e; }
function projectEnd() { let e = 0; for (const c of P.clips) e = Math.max(e, c.start + c.dur); return e; }
function isMedia(c) { return c.type === 'video' || c.type === 'audio'; }

function newClip(type, p) {
  return Object.assign({
    id: uid(), type, media: null, track: 'v1', start: 0, dur: 3,
    inP: 0, speed: 1, rev: false, vol: 1, fi: 0, fo: 0,
    f: { b: 100, c: 100, s: 100, bl: 0, vg: 0, bw: false },
    kb: 'none', tr: 'none', trD: 0.5,
    rect: { x: 0.05, y: 0.1, w: 0.5, h: 0.5 },
    x: 0.5, y: 0.5, text: '', font: 'sans', size: 0.05, color: '#ffffff',
    bg: null, border: null, rtl: false, ww: 0, sub: false, shape: 'rect'
  }, p);
}

function dims(ratio, short) {
  if (ratio === '16:9') { const h = short; return [Math.round(short * 16 / 9 / 2) * 2, h]; }
  if (ratio === '1:1') return [short, short];
  return [short, Math.round(short * 16 / 9 / 2) * 2];
}

function setPreviewSize() {
  const [w, h] = dims(P.ratio, 360);
  PV.width = w; PV.height = h; DIRTY = true;
}

/* ---------- small storage (IndexedDB) ---------- */
let dbP = null;
function dbOpen() {
  return new Promise((res, rej) => {
    if (!self.indexedDB) return rej(new Error('no idb'));
    const r = indexedDB.open('videostudio', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
dbP = dbOpen().catch(() => null);
async function kvPut(k, v) {
  const db = await dbP; if (!db) throw new Error('no db');
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(v, k);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
async function kvGet(k) {
  const db = await dbP; if (!db) return null;
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readonly');
    const q = tx.objectStore('kv').get(k);
    q.onsuccess = () => res(q.result === undefined ? null : q.result);
    q.onerror = () => rej(q.error);
  });
}

let saveT = null;
function setSave(t) { $('saveState').textContent = t; }
function scheduleSave() {
  setSave('Saving...');
  clearTimeout(saveT);
  saveT = setTimeout(doSave, 500);
}
async function doSave() {
  clearTimeout(saveT);
  try {
    const media = [...MEDIA.values()].map((m) => ({ id: m.id, kind: m.kind, name: m.name, dur: m.dur, w: m.w, h: m.h }));
    await kvPut('project', { v: 1, ratio: P.ratio, tracks: P.tracks, clips: P.clips, media, ph: PH, myCombo: P.myCombo || null });
    setSave('Saved on this phone');
  } catch (e) {
    setSave('Not saved: storage is blocked or full');
  }
}

/* ---------- toast ---------- */
let toastT = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------- media probing and import ---------- */
function finiteDur(el) { return isFinite(el.duration) && el.duration > 0 ? el.duration : 0; }
function loadImg(url) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = url;
  });
}
function probe(url, kind) {
  return new Promise((resolve) => {
    if (kind === 'photo') {
      const img = new Image();
      img.onload = () => resolve({ dur: 0, w: img.naturalWidth, h: img.naturalHeight, img });
      img.onerror = () => resolve(null);
      img.src = url;
      return;
    }
    const el = document.createElement(kind === 'video' ? 'video' : 'audio');
    el.preload = 'metadata';
    el.muted = true;
    el.playsInline = true;
    let done = false;
    const fin = () => {
      if (done) return;
      done = true;
      resolve({ dur: finiteDur(el), w: el.videoWidth || 0, h: el.videoHeight || 0 });
    };
    el.onloadedmetadata = () => {
      if (isFinite(el.duration)) return fin();
      // recordings have no duration until we seek to the end once
      el.currentTime = 1e101;
      el.ontimeupdate = () => { el.ontimeupdate = null; el.currentTime = 0; fin(); };
    };
    el.onerror = () => { if (!done) { done = true; resolve(null); } };
    setTimeout(fin, 8000);
    el.src = url;
  });
}

async function importMedia(kind, blob, name) {
  const id = uid();
  const url = URL.createObjectURL(blob);
  const info = await probe(url, kind);
  if (!info) { URL.revokeObjectURL(url); toast('This file cannot be opened. Try another file.'); return null; }
  const rec = { id, kind, name: String(name || kind).slice(0, 60), dur: info.dur || 0, w: info.w || 0, h: info.h || 0, url, img: info.img || null };
  MEDIA.set(id, rec);
  try { await kvPut('m:' + id, blob); } catch (e) { /* keep working in this session */ }
  return id;
}

async function addMediaClip(kind, file) {
  toast('Adding...');
  const id = await importMedia(kind, file, file.name);
  if (!id) return;
  const m = MEDIA.get(id);
  let c;
  if (kind === 'audio') c = newClip('audio', { media: id, track: 'a1', start: PH, dur: m.dur || 5 });
  else if (kind === 'photo') c = newClip('photo', { media: id, track: 'v1', start: endOn('v1'), dur: 4, kb: 'in' });
  else c = newClip('video', { media: id, track: 'v1', start: endOn('v1'), dur: m.dur || 5 });
  P.clips.push(c);
  SEL = c.id;
  commit();
  toast(kind === 'photo' ? 'Picture added' : kind === 'video' ? 'Video added' : 'Music added');
}

async function addTemplate(file) {
  const id = await importMedia('photo', file, file.name);
  if (!id) return;
  const d = 5, t = PH;
  const pic = newClip('photo', { media: id, track: 'o1', start: t, dur: d, kb: 'in', rect: { x: 0.03, y: 0.2, w: 0.46, h: 0.6 } });
  const title = newClip('text', { track: 't1', start: t, dur: d, text: 'Title', x: 0.5, y: 0.1, size: 0.055 });
  const notes = newClip('text', { track: 't1', start: t, dur: d, text: 'Notes', x: 0.75, y: 0.5, size: 0.04, ww: 0.4 });
  P.clips.push(pic, title, notes);
  SEL = title.id;
  commit();
  toast('Template added. Tap the text to change it.');
}

/* ---------- drawing (shared by preview and export) ---------- */
// Old Zoom and pan values map to the motion library so existing projects look the same.
function motionOf(c) {
  if (c.mo) return c.mo;
  if (c.kb === 'in') return { loop: 'ken-in', speed: 1, intensity: 1 };
  if (c.kb === 'out') return { loop: 'ken-out', speed: 1, intensity: 1 };
  if (c.kb === 'pan') return { loop: 'pan-right', speed: 1, intensity: 1 };
  return { speed: 1, intensity: 1 };
}

// Spotlight dims everything outside a circle. Magnifier shows an enlarged circle of the picture.
// Positions and sizes are fractions of the clip box (x, y, rad).
function drawLensSpot(ctx, src, dx, dy, dw, dh, r, c) {
  const S = c.spot, L = c.lens;
  if (S && S.on) {
    const cx = r.x + S.x * r.w, cy = r.y + S.y * r.h, rad = S.rad * Math.min(r.w, r.h);
    ctx.save();
    ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.arc(cx, cy, rad, 0, Math.PI * 2, true);
    ctx.fillStyle = 'rgba(0,0,0,' + (S.dim == null ? 0.6 : S.dim) + ')';
    ctx.fill('evenodd');
    ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,230,150,0.85)'; ctx.lineWidth = Math.max(2, rad * 0.03); ctx.stroke(); ctx.restore();
  }
  if (L && L.on) {
    const cx = r.x + L.x * r.w, cy = r.y + L.y * r.h, rad = L.rad * Math.min(r.w, r.h);
    const z = L.zoom || 2;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.clip();
    ctx.translate(cx, cy); ctx.scale(z, z); ctx.translate(-cx, -cy);
    ctx.drawImage(src, dx, dy, dw, dh);
    ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(2, rad * 0.05); ctx.stroke(); ctx.restore();
  }
}

function filterStr(f, sc) {
  const p = [];
  if (f.b !== 100) p.push('brightness(' + (f.b / 100) + ')');
  if (f.c !== 100) p.push('contrast(' + (f.c / 100) + ')');
  if (f.s !== 100) p.push('saturate(' + (f.s / 100) + ')');
  if (f.bl > 0) p.push('blur(' + (f.bl * sc).toFixed(2) + 'px)');
  if (f.bw) p.push('grayscale(1)');
  return p.length ? p.join(' ') : 'none';
}

function rr(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawClip(ctx, W, H, c, lt, o, pool) {
  o = o || {};
  if (c.type === 'text') {
    if (c.kin && window.KINETIC) return KINETIC.draw(ctx, W, H, c, lt, { urdu: URDU_FONT, alpha: o.alpha });
    return drawText(ctx, W, H, c, o);
  }
  if (c.type === 'shape') return drawShape(ctx, W, H, c, o);
  const m = MEDIA.get(c.media);
  if (!m) return;
  let src = null, vw = 0, vh = 0;
  if (c.type === 'photo') {
    if (!m.img || !m.img.naturalWidth) return;
    src = m.img; vw = m.img.naturalWidth; vh = m.img.naturalHeight;
  } else if (c.type === 'video') {
    const el = pool.get(c.id);
    // while a reversed clip seeks, readyState can drop; keep drawing the last good frame instead of going black
    if (!el || (el.readyState < 2 && !el._ok)) return;
    src = el; vw = el.videoWidth; vh = el.videoHeight;
    if (!vw || !vh) return;
    el._ok = true;
  } else return;
  const onMain = trackKind(c.track) === 'main';
  const r = onMain ? { x: 0, y: 0, w: W, h: H } : { x: c.rect.x * W, y: c.rect.y * H, w: c.rect.w * W, h: c.rect.h * H };
  const st = window.MOTION ? MOTION.stateAt(Object.assign({}, c, { mo: motionOf(c) }), lt, r.w, r.h) : { s: 1, dx: 0, dy: 0, rot: 0, a: 1, bl: 0, fx: 1 };
  const base = Math.max(r.w / vw, r.h / vh) * st.s;
  const dw = vw * base, dh = vh * base;
  const dx = r.x + (r.w - dw) / 2 + st.dx, dy = r.y + (r.h - dh) / 2 + st.dy;
  const cxr = r.x + r.w / 2, cyr = r.y + r.h / 2;
  ctx.save();
  ctx.globalAlpha *= (o.alpha == null ? 1 : o.alpha) * st.a;
  if (o.dx) ctx.translate(o.dx, 0);
  if (o.sc && o.sc !== 1) {
    ctx.translate(cxr, cyr); ctx.scale(o.sc, o.sc); ctx.translate(-cxr, -cyr);
  }
  ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();
  if (st.rot || st.fx !== 1) { ctx.translate(cxr, cyr); ctx.rotate(st.rot); ctx.scale(st.fx, 1); ctx.translate(-cxr, -cyr); }
  const fsc = Math.min(W, H) / 360;
  let fs = filterStr(c.f, fsc);
  if (st.bl > 0.05) fs = (fs === 'none' ? '' : fs + ' ') + 'blur(' + (st.bl * fsc).toFixed(2) + 'px)';
  ctx.filter = fs || 'none';
  ctx.drawImage(src, dx, dy, dw, dh);
  ctx.filter = 'none';
  drawLensSpot(ctx, src, dx, dy, dw, dh, r, c);
  if (c.f.vg > 0) {
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const g = ctx.createRadialGradient(cx, cy, Math.min(r.w, r.h) * 0.3, cx, cy, Math.max(r.w, r.h) * 0.72);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,' + (c.f.vg / 100) + ')');
    ctx.fillStyle = g;
    ctx.fillRect(r.x, r.y, r.w, r.h);
  }
  ctx.restore();
}

function wrapLines(ctx, lines, maxW) {
  const out = [];
  for (const para of lines) {
    const words = para.split(/\s+/);
    let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (cur && ctx.measureText(t).width > maxW) { out.push(cur); cur = w; } else cur = t;
    }
    out.push(cur);
  }
  return out;
}

function fitText(ctx, s, maxW) {
  if (ctx.measureText(s).width <= maxW) return s;
  let t = s;
  while (t.length > 1 && ctx.measureText(t + '...').width > maxW) t = t.slice(0, -1);
  return t + '...';
}

function drawText(ctx, W, H, c, o) {
  const base = c.size * H;
  const urdu = c.rtl || c.font === 'nast';
  const fam = urdu ? URDU_FONT : ROMAN_FONT;
  const lh = urdu ? 1.9 : 1.3;
  let lines = String(c.text || '').split('\n');
  if (c.sub) lines = [lines.join(' ').trim()];
  if (!lines.join('').length) return;
  ctx.save();
  ctx.globalAlpha *= (o.alpha == null ? 1 : o.alpha);
  ctx.direction = c.rtl ? 'rtl' : 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = base;
  const setF = () => { ctx.font = '700 ' + size + 'px ' + fam; };
  setF();
  const maxW = W * 0.92;
  if (c.sub) {
    let guard = 0;
    while (guard++ < 120 && ctx.measureText(lines[0]).width > maxW && size > base * 0.3) { size *= 0.96; setF(); }
    lines[0] = fitText(ctx, lines[0], maxW);
  } else if (c.ww > 0) {
    lines = wrapLines(ctx, lines, c.ww * W);
  }
  const pad = size * 0.35;
  const lineH = size * lh;
  let maxLW = 0;
  for (const l of lines) maxLW = Math.max(maxLW, ctx.measureText(l).width);
  const bw = maxLW + pad * 2, bh = lines.length * lineH + pad * 2;
  const cx = c.x * W, cy = c.y * H;
  const left = cx - bw / 2, top = cy - bh / 2;
  if (c.bg) { ctx.fillStyle = c.bg; rr(ctx, left, top, bw, bh, size * 0.25); ctx.fill(); }
  if (c.border) { ctx.lineWidth = Math.max(2, size * 0.07); ctx.strokeStyle = c.border; rr(ctx, left, top, bw, bh, size * 0.25); ctx.stroke(); }
  ctx.fillStyle = c.color || '#ffffff';
  lines.forEach((l, i) => ctx.fillText(l, cx, top + pad + lineH * (i + 0.5)));
  ctx.restore();
}

function drawShape(ctx, W, H, c, o) {
  const x = c.rect.x * W, y = c.rect.y * H, w = c.rect.w * W, h = c.rect.h * H;
  ctx.save();
  ctx.globalAlpha *= (o.alpha == null ? 1 : o.alpha);
  const lw = Math.max(3, Math.min(W, H) * 0.012);
  ctx.strokeStyle = c.color; ctx.fillStyle = c.color; ctx.lineWidth = lw;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (c.shape === 'ellipse') {
    ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2); ctx.fill();
  } else if (c.shape === 'arrow') {
    const x1 = x, y1 = y + h, x2 = x + w, y2 = y;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    const a = Math.atan2(y2 - y1, x2 - x1), hl = Math.max(14, lw * 4);
    ctx.beginPath();
    ctx.moveTo(x2, y2); ctx.lineTo(x2 - hl * Math.cos(a - 0.45), y2 - hl * Math.sin(a - 0.45));
    ctx.moveTo(x2, y2); ctx.lineTo(x2 - hl * Math.cos(a + 0.45), y2 - hl * Math.sin(a + 0.45));
    ctx.stroke();
  } else {
    ctx.fillRect(x, y, w, h);
  }
  ctx.restore();
}

function drawMain(ctx, W, H, t, tr, pool) {
  const list = clipsOn(tr.id);
  const cur = list.find((c) => t >= c.start && t < c.start + c.dur);
  if (!cur) return;
  const lt = t - cur.start;
  const td = cur.tr !== 'none' ? Math.max(0.05, cur.trD) : 0;
  if (td && lt < td) {
    const k = clamp(lt / td, 0, 1);
    const prev = list.find((c) => c !== cur && Math.abs(c.start + c.dur - cur.start) < 0.05);
    if (prev) {
      const po = {};
      if (cur.tr === 'slide') po.dx = -k * W;
      drawClip(ctx, W, H, prev, prev.dur, po, pool);
    }
    const o = { alpha: cur.tr === 'slide' ? 1 : k };
    if (cur.tr === 'slide') o.dx = (1 - k) * W;
    if (cur.tr === 'zoom') o.sc = 0.8 + 0.2 * k;
    drawClip(ctx, W, H, cur, lt, o, pool);
  } else {
    drawClip(ctx, W, H, cur, lt, {}, pool);
  }
}

function drawFrame(ctx, W, H, t, pool) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  for (const tr of P.tracks) {
    if (tr.kind === 'audio') continue;
    if (tr.kind === 'main') { drawMain(ctx, W, H, t, tr, pool); continue; }
    for (const c of clipsOn(tr.id)) {
      if (t >= c.start && t < c.start + c.dur) drawClip(ctx, W, H, c, t - c.start, {}, pool);
    }
  }
}

/* ---------- media playback (preview and export) ---------- */
const DUCK = 0.25;  // music goes down to a quarter of its volume while a voice (track a2) plays
function voiceSpans() {
  return P.clips.filter((x) => x.type === 'audio' && x.track === 'a2').map((x) => [x.start, x.start + x.dur]);
}
// Volume envelope of an audio clip in timeline seconds: fade in, fade out and ducking under voice.
function gainPoints(c, vol) {
  const s = c.start, e = c.start + c.dur;
  const pts = [[s, c.fi > 0 ? 0 : vol]];
  if (c.fi > 0) pts.push([s + c.fi, vol]);
  if (c.track === 'a1') {
    for (const [a, b] of voiceSpans()) {
      const ac = Math.max(a, s), bc = Math.min(b, e);
      if (ac >= bc) continue;
      pts.push([Math.max(s, ac - 0.25), vol], [ac, vol * DUCK], [bc, vol * DUCK], [Math.min(e, bc + 0.4), vol]);
    }
  }
  if (c.fo > 0) pts.push([e - c.fo, vol], [e, 0]);
  else pts.push([e, vol]);
  pts.sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const p of pts) {
    if (out.length && Math.abs(out[out.length - 1][0] - p[0]) < 1e-6) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}
function envAt(pts, t) {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i][0]) {
      const [t0, v0] = pts[i - 1], [t1, v1] = pts[i];
      return t1 > t0 ? v0 + (v1 - v0) * (t - t0) / (t1 - t0) : v1;
    }
  }
  return pts[pts.length - 1][1];
}

function getEl(c, pool, forExport) {
  let el = pool.get(c.id);
  if (el) return el;
  const m = MEDIA.get(c.media);
  if (!m) return null;
  el = document.createElement(c.type === 'video' ? 'video' : 'audio');
  el.preload = 'auto';
  el.playsInline = true;
  el.src = m.url;
  el.addEventListener('seeked', () => { DIRTY = true; });
  el.addEventListener('loadeddata', () => { DIRTY = true; });
  pool.set(c.id, el);
  if (forExport && EXP) {
    const src = EXP.ac.createMediaElementSource(el);
    const g = EXP.ac.createGain();
    src.connect(g);
    g.connect(EXP.dest);
    const T0 = EXP.T0;
    const vol = c.rev ? 0 : c.vol;  // reversed sound cannot be played backwards here, so that part is left silent
    const pts = gainPoints(c, vol);
    g.gain.setValueAtTime(pts[0][1], T0 + pts[0][0]);
    for (let i = 1; i < pts.length; i++) g.gain.linearRampToValueAtTime(pts[i][1], T0 + pts[i][0]);
    el._g = g;
  }
  return el;
}

function syncMedia(t, pool, playing, forExport) {
  const hold = new Set();
  for (const tr of P.tracks) {
    if (tr.kind !== 'main') continue;
    const list = clipsOn(tr.id);
    const cur = list.find((c) => t >= c.start && t < c.start + c.dur);
    if (cur && cur.tr !== 'none' && t - cur.start < cur.trD) {
      const prev = list.find((c) => c !== cur && Math.abs(c.start + c.dur - cur.start) < 0.05);
      if (prev) hold.add(prev.id);
    }
  }
  for (const c of P.clips) {
    if (!isMedia(c)) continue;
    const m = MEDIA.get(c.media);
    if (!m) continue;
    const lt = t - c.start;
    const active = lt >= 0 && lt < c.dur;
    const isHold = !active && hold.has(c.id);
    if (!active && !isHold) {
      const old = pool.get(c.id);
      if (old && !old.paused) old.pause();
      continue;
    }
    const el = getEl(c, pool, forExport);
    if (!el) continue;
    if (isHold) {
      if (!el.paused) el.pause();
      const endT = clamp(c.inP + c.dur * c.speed, 0, Math.max(0, (m.dur || 1e9) - 0.02));
      if (Math.abs(el.currentTime - endT) > 0.05 && !el.seeking) el.currentTime = endT;
      continue;
    }
    const rev = !!c.rev;  // reversed picture is seeked frame by frame, in preview and in the export
    let target = rev ? c.inP + (c.dur - lt) * c.speed : c.inP + lt * c.speed;
    target = clamp(target, 0, Math.max(0, (m.dur || 1e9) - 0.02));
    const rate = clamp(c.speed, 0.25, 4);
    if (el.playbackRate !== rate) el.playbackRate = rate;
    if (!forExport) el.volume = c.rev ? 0 : clamp(envAt(gainPoints(c, c.vol), t), 0, 1);
    if (rev || !playing) {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - target) > (playing ? 0.1 : 0.04) && !el.seeking) el.currentTime = target;
    } else if (el.paused) {
      if (!el.ended && Math.abs(el.currentTime - target) > 0.05) el.currentTime = target;
      if (!el.ended) el.play().catch(() => {});
    } else if (Math.abs(el.currentTime - target) > 0.3 && !el.seeking) {
      el.currentTime = target;
    }
  }
  // drop media elements of deleted clips
  for (const k of [...pool.keys()]) {
    if (!P.clips.some((c) => c.id === k)) { const el = pool.get(k); el.pause(); pool.delete(k); }
  }
}

/* ---------- preview loop ---------- */
function renderPreview() {
  drawFrame(PCTX, PV.width, PV.height, PH, PPOOL);
  syncMedia(PH, PPOOL, PLAYING, false);
  updateTransport();
}

let lastTs = 0;
function loop(ts) {
  const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
  lastTs = ts;
  if (PLAYING) {
    PH += dt;
    const end = projectEnd();
    if (PH >= end) { PH = end; PLAYING = false; }
    DIRTY = true;
    followPlayhead();
  }
  if (DIRTY) { DIRTY = false; renderPreview(); }
  requestAnimationFrame(loop);
}

function fmt(t) {
  t = Math.max(0, t);
  const m = Math.floor(t / 60), s = Math.floor(t % 60), d = Math.floor((t * 10) % 10);
  return m + ':' + String(s).padStart(2, '0') + '.' + d;
}

function updateTransport() {
  $('timeLabel').textContent = fmt(PH) + ' / ' + fmt(projectEnd());
  $('btnPlay').textContent = PLAYING ? 'Pause' : 'Play';
  updatePh();
}

function updatePh() {
  const ph = document.getElementById('ph');
  if (ph) ph.style.left = (LABEL_W + PH * PPS) + 'px';
}

function followPlayhead() {
  const tl = $('timeline');
  const x = LABEL_W + PH * PPS;
  if (x < tl.scrollLeft + LABEL_W || x > tl.scrollLeft + tl.clientWidth - 30) tl.scrollLeft = Math.max(0, x - tl.clientWidth / 2);
}

function play(on) {
  if (on) {
    if (PH >= projectEnd()) PH = 0;
    if (!P.clips.length) { toast('Add a video or picture first'); return; }
    PLAYING = true;
  } else PLAYING = false;
  DIRTY = true;
  updateTransport();
}

/* ---------- timeline ---------- */
function clipLabel(c) {
  if (c.type === 'text') return (c.text || 'Text').split('\n')[0].slice(0, 24);
  if (c.type === 'shape') return c.shape === 'arrow' ? 'Arrow' : c.shape === 'ellipse' ? 'Circle' : 'Box';
  const m = MEDIA.get(c.media);
  const base = m ? m.name : c.type;
  return (c.type === 'photo' ? 'Pic: ' : c.type === 'video' ? '' : c.type === 'audio' ? 'Music: ' : '') + base;
}

function renderTimeline() {
  const tl = $('timeline');
  const keep = tl.scrollLeft;
  const end = Math.max(projectEnd() + 8, 30);
  const width = Math.ceil(end * PPS) + 80;
  const inner = document.createElement('div');
  inner.className = 'tl-inner';
  inner.style.width = (width + LABEL_W) + 'px';
  for (const tr of P.tracks) {
    const row = document.createElement('div');
    row.className = 'trow';
    row.dataset.track = tr.id;
    const lab = document.createElement('div');
    lab.className = 'tlab';
    lab.textContent = tr.name;
    row.appendChild(lab);
    const area = document.createElement('div');
    area.className = 'tarea';
    area.dataset.track = tr.id;
    area.style.width = width + 'px';
    area.addEventListener('click', (e) => {
      if (e.target.closest('.clip')) return;
      const r = area.getBoundingClientRect();
      PH = Math.max(0, (e.clientX - r.left) / PPS);
      SEL = null;
      PLAYING = false;
      DIRTY = true;
      renderSelection();
    });
    for (const c of clipsOn(tr.id)) area.appendChild(clipEl(c));
    row.appendChild(area);
    inner.appendChild(row);
  }
  const ph = document.createElement('div');
  ph.className = 'ph';
  ph.id = 'ph';
  inner.appendChild(ph);
  tl.innerHTML = '';
  tl.appendChild(inner);
  tl.scrollLeft = keep;
  updatePh();
}

function clipEl(c) {
  const d = document.createElement('div');
  d.className = 'clip ' + c.type + (c.id === SEL ? ' sel' : '');
  d.dataset.id = c.id;
  d.style.left = (c.start * PPS) + 'px';
  d.style.width = Math.max(14, c.dur * PPS) + 'px';
  d.textContent = clipLabel(c);
  if (c.type === 'text' && (c.rtl || c.font === 'nast')) {
    d.style.fontFamily = URDU_FONT;
    d.style.direction = 'rtl';
    d.style.justifyContent = 'flex-end';
  }
  d.addEventListener('pointerdown', onClipDown);
  return d;
}

function renderSelection() {
  document.querySelectorAll('.clip').forEach((el) => el.classList.toggle('sel', el.dataset.id === SEL));
  renderInspector();
  DIRTY = true;
  updateTransport();
}

function snapT(v) { return Math.round(v * 10) / 10; }
// Snap a time to the edges of other clips, the playhead or 0 when it is within 8 screen pixels.
function snapEdge(v, exceptId) {
  const thr = 8 / PPS;
  let best = v, bd = thr;
  const pts = [0, PH];
  for (const c of P.clips) if (c.id !== exceptId) pts.push(c.start, c.start + c.dur);
  for (const p of pts) { const d = Math.abs(p - v); if (d < bd) { bd = d; best = p; } }
  return best;
}

function trackAtY(y) {
  const rows = document.querySelectorAll('.trow');
  for (const r of rows) {
    const b = r.getBoundingClientRect();
    if (y >= b.top && y < b.bottom) return r.dataset.track;
  }
  return null;
}

function onClipDown(e) {
  e.stopPropagation();
  const el = e.currentTarget;
  const c = clipById(el.dataset.id);
  if (!c) return;
  SEL = c.id;
  const rect = el.getBoundingClientRect();
  const zone = (e.clientX - rect.left < 16) ? 'l' : (rect.right - e.clientX < 16) ? 'r' : 'm';
  const orig = { start: c.start, dur: c.dur, inP: c.inP };
  const x0 = e.clientX, y0 = e.clientY;
  let moved = false, newTrack = null;
  const m = MEDIA.get(c.media);
  const mv = (ev) => {
    const dxPx = ev.clientX - x0;
    if (!moved && Math.abs(dxPx) < 6 && Math.abs(ev.clientY - y0) < 6) return;
    moved = true;
    const dx = dxPx / PPS;
    if (zone === 'm') {
      let st = orig.start + dx, snapped = false;
      const sNap = snapEdge(st, c.id);
      if (sNap !== st) { st = sNap; snapped = true; }
      else { const eNap = snapEdge(st + c.dur, c.id); if (eNap !== st + c.dur) { st = eNap - c.dur; snapped = true; } }
      c.start = Math.max(0, snapped ? st : snapT(st));
      const tid = trackAtY(ev.clientY);
      if (tid) {
        const k = trackKind(tid);
        newTrack = (ALLOWED[k] || []).includes(c.type) ? tid : null;
      }
      el.style.left = (c.start * PPS) + 'px';
    } else if (zone === 'l') {
      let delta = clamp(dx, -orig.start, orig.dur - 0.2);
      const lNap = snapEdge(orig.start + delta, c.id);
      delta = lNap !== orig.start + delta ? lNap - orig.start : snapT(delta);
      delta = clamp(delta, -orig.start, orig.dur - 0.2);
      c.start = orig.start + delta;
      c.dur = orig.dur - delta;
      if (isMedia(c)) c.inP = Math.max(0, orig.inP + delta * c.speed);
      el.style.left = (c.start * PPS) + 'px';
      el.style.width = Math.max(14, c.dur * PPS) + 'px';
    } else {
      let nd = Math.max(0.2, snapT(orig.dur + dx));
      const rNap = snapEdge(c.start + nd, c.id);
      if (rNap !== c.start + nd) nd = Math.max(0.2, rNap - c.start);
      if (isMedia(c) && m && m.dur) nd = Math.min(nd, Math.max(0.2, (m.dur - c.inP) / c.speed));
      c.dur = nd;
      el.style.width = Math.max(14, c.dur * PPS) + 'px';
    }
    DIRTY = true;
  };
  const up = () => {
    window.removeEventListener('pointermove', mv);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (moved) {
      if (zone === 'm' && newTrack) c.track = newTrack;
      else if (zone === 'm') { c.start = orig.start; }
      commit();
    } else {
      renderSelection();
    }
  };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  renderSelection();
}

/* ---------- inspector ---------- */
function h(tag, attrs, kids) {
  const e = document.createElement(tag);
  attrs = attrs || {};
  for (const k in attrs) {
    if (k === 'on') { for (const ev in attrs.on) e.addEventListener(ev, attrs.on[ev]); }
    else if (k === 'class') e.className = attrs[k];
    else if (k === 'text') e.textContent = attrs[k];
    else e.setAttribute(k, attrs[k]);
  }
  for (const kd of (kids || [])) {
    if (kd == null || kd === false) continue;
    e.append(kd instanceof Node ? kd : document.createTextNode(String(kd)));
  }
  return e;
}

function numField(label, obj, key, min, max, step, opts) {
  opts = opts || {};
  const fmtFn = opts.fmt || ((v) => String(Math.round(v * 100) / 100));
  const out = h('b', { class: 'val' }, [fmtFn(obj[key])]);
  const inp = h('input', { type: 'range', min: min, max: max, step: step, value: obj[key] });
  inp.addEventListener('input', () => {
    const v = parseFloat(inp.value);
    obj[key] = v;
    out.textContent = fmtFn(v);
    if (opts.live) opts.live();
    DIRTY = true;
  });
  inp.addEventListener('change', () => commit());
  return h('label', { class: 'fld' }, [h('span', {}, [label, out]), inp]);
}

function selField(label, obj, key, options, after) {
  const s = h('select', { class: 'inp' });
  const isNum = typeof obj[key] === 'number';
  for (const [v, t] of options) {
    const o = h('option', { value: v }, [t]);
    if (String(obj[key]) === String(v)) o.selected = true;
    s.append(o);
  }
  s.addEventListener('change', () => {
    obj[key] = isNum ? parseFloat(s.value) : s.value;
    commit();
    if (after) after();
  });
  return h('label', { class: 'fld' }, [h('span', {}, [label]), s]);
}

function chkField(label, obj, key, after) {
  const i = h('input', { type: 'checkbox' });
  i.checked = !!obj[key];
  i.addEventListener('change', () => { obj[key] = i.checked; commit(); if (after) after(); });
  return h('label', { class: 'chk' }, [i, label]);
}

function colorField(label, obj, key, after) {
  const i = h('input', { type: 'color', value: obj[key] || '#ffffff' });
  i.addEventListener('input', () => { obj[key] = i.value; DIRTY = true; });
  i.addEventListener('change', () => { commit(); if (after) after(); });
  return h('label', { class: 'fld' }, [h('span', {}, [label]), i]);
}

function btn(label, fn, cls) {
  const b = h('button', { class: 'btn ' + (cls || ''), type: 'button' }, [label]);
  b.addEventListener('click', fn);
  return b;
}

function sec(t) { return h('div', { class: 'ins-sec' }, [t]); }

function motionPanel(c) {
  const mo0 = motionOf(c);
  const ensure = () => { if (!c.mo) c.mo = Object.assign({}, mo0); return c.mo; };
  const M = window.MOTION;
  const wrap = h('div', {}, []);
  wrap.append(sec('Motion (image or video)'));
  const pick = (label, key, list) => {
    const s = h('select', { class: 'inp' });
    for (const [v, t] of list) {
      const o = h('option', { value: v }, [t]);
      if (String(mo0[key] || 'none') === v) o.selected = true;
      s.append(o);
    }
    s.addEventListener('change', () => { ensure()[key] = s.value; commit(); renderInspector(); });
    return h('label', { class: 'fld' }, [h('span', {}, [label]), s]);
  };
  if (!M) return wrap;
  wrap.append(pick('Come in', 'enter', M.OPTIONS.enter));
  wrap.append(pick('Go out', 'exit', M.OPTIONS.exit));
  wrap.append(pick('Keep moving (loop)', 'loop', M.OPTIONS.loop));
  wrap.append(numField('Motion speed', ensure(), 'speed', 0.25, 3, 0.05, { fmt: (v) => v.toFixed(2) + 'x' }));
  wrap.append(numField('Motion strength', ensure(), 'intensity', 0, 2, 0.05, { fmt: (v) => Math.round(v * 100) + '%' }));
  wrap.append(sec('Keyframes (move through the clip)'));
  const keys = ensure().keys || (ensure().keys = []);
  const pc = (v) => Math.round(v * 100) + '%';
  keys.forEach((k, i) => {
    const num = (key, mn, mx, st) => {
      const inp = h('input', { type: 'number', class: 'inp', min: mn, max: mx, step: st, value: k[key] == null ? (key === 's' || key === 'a' ? 1 : 0) : k[key] });
      inp.addEventListener('change', () => { k[key] = parseFloat(inp.value) || 0; ensure().keys.sort((a, b) => a.t - b.t); commit(); });
      return h('label', { class: 'fld' }, [h('span', {}, [key === 't' ? 'At' : key === 's' ? 'Size' : key === 'x' ? 'Move X' : key === 'y' ? 'Move Y' : key === 'r' ? 'Turn deg' : 'Opacity']), inp]);
    };
    wrap.append(h('div', { class: 'kf-row' }, [
      num('t', 0, 1, 0.05), num('s', 0.2, 3, 0.05), num('x', -1, 1, 0.01), num('y', -1, 1, 0.01), num('r', -360, 360, 5), num('a', 0, 1, 0.05),
      h('button', { class: 'btn', on: { click: () => { ensure().keys.splice(i, 1); commit(); renderInspector(); } } }, ['Remove'])
    ]));
  });
  wrap.append(h('button', { class: 'btn', on: { click: () => { ensure().keys.push({ t: 1, s: 1.2, x: 0, y: 0, r: 0, a: 1 }); ensure().keys.sort((a, b) => a.t - b.t); commit(); renderInspector(); } } }, ['Add keyframe']));
  wrap.append(sec('Magnifier and spotlight'));
  if (!c.lens) c.lens = { on: false, x: 0.5, y: 0.5, rad: 0.18, zoom: 2 };
  if (!c.spot) c.spot = { on: false, x: 0.5, y: 0.5, rad: 0.25, dim: 0.6 };
  wrap.append(chkField('Magnifying glass on', c.lens, 'on'));
  wrap.append(numField('Lens size', c.lens, 'rad', 0.05, 0.4, 0.01, { fmt: pc }));
  wrap.append(numField('Lens zoom', c.lens, 'zoom', 1.2, 4, 0.1, { fmt: (v) => v.toFixed(1) + 'x' }));
  wrap.append(numField('Lens across', c.lens, 'x', 0, 1, 0.01, { fmt: pc }));
  wrap.append(numField('Lens down', c.lens, 'y', 0, 1, 0.01, { fmt: pc }));
  wrap.append(chkField('Spotlight on', c.spot, 'on'));
  wrap.append(numField('Spotlight size', c.spot, 'rad', 0.08, 0.6, 0.01, { fmt: pc }));
  wrap.append(numField('Spotlight dims outside', c.spot, 'dim', 0, 1, 0.05, { fmt: pc }));
  wrap.append(numField('Spotlight across', c.spot, 'x', 0, 1, 0.01, { fmt: pc }));
  wrap.append(numField('Spotlight down', c.spot, 'y', 0, 1, 0.01, { fmt: pc }));
  return wrap;
}

function kinSection(c) {
  const k = c.kin;
  const wrap = h('div', {}, []);
  wrap.append(sec('Kinetic typography'));
  const optSel = h('select', { class: 'inp' }, []);
  optSel.append(h('option', { value: '' }, ['Pick one of the 15 options...']));
  KINETIC.options(P.myCombo).forEach((o, i) => optSel.append(h('option', { value: String(i) }, [o.label])));
  optSel.addEventListener('change', () => {
    if (optSel.value === '') return;
    const d = KINETIC.defaultKin(parseInt(optSel.value, 10), P.myCombo);
    Object.assign(k, d);
    c.color = d.color;
    commit();
    renderInspector();
  });
  wrap.append(h('label', { class: 'fld' }, [h('span', {}, ['Option (15 choices)']), optSel]));
  wrap.append(selField('Style', k, 'style', Object.entries(KINETIC.STYLES).map(([id, st]) => [id, st.name])));
  wrap.append(selField('Font', k, 'font', KINETIC.FONT_LIST));
  wrap.append(selField('Animation', k, 'anim', KINETIC.ANIMS));
  wrap.append(numField('Speed', k, 'speed', 0.25, 3, 0.05, { fmt: (v) => v.toFixed(2) + 'x' }));
  wrap.append(colorField('Text colour', k, 'color'));
  wrap.append(colorField('Highlight colour', k, 'hl'));
  wrap.append(h('div', { class: 'row wrap' }, [
    btn('Save as my combo', () => {
      P.myCombo = Object.assign({}, k);
      commit();
      toast('Saved as "My combo". It is option 15 now.');
    }, 'gold'),
    btn('Make normal text', () => { c.kin = null; commit(); renderInspector(); })
  ]));
  return wrap;
}

function renderInspector() {
  const box = $('inspector');
  box.innerHTML = '';
  const c = clipById(SEL);
  if (!c) {
    box.append(h('p', { class: 'muted' }, ['Tap a clip in the timeline to change it. Use the buttons above to add a video, picture, music, text or shape.']));
    return;
  }
  const m = MEDIA.get(c.media);
  const kindName = { video: 'Video', photo: 'Picture', audio: 'Music or voice', text: 'Text', shape: 'Shape' }[c.type];
  const rerender = () => { renderTimeline(); renderInspector(); };
  box.append(h('div', { class: 'ins-head' }, [
    h('b', {}, [kindName]),
    h('span', { class: 'muted' }, [fmt(c.start) + ' to ' + fmt(c.start + c.dur)])
  ]));

  // timing and track
  const tracks = P.tracks.filter((t) => (ALLOWED[t.kind] || []).includes(c.type));
  box.append(numField('Start (seconds)', c, 'start', 0, Math.max(60, projectEnd() + 10), 0.1,
    { fmt: (v) => v.toFixed(1) + 's', live: () => { renderTimeline(); } }));
  box.append(numField('Length (seconds)', c, 'dur', 0.2, Math.max(60, c.dur * 1.5, m && m.dur ? m.dur : 0), 0.1,
    { fmt: (v) => v.toFixed(1) + 's' }));
  if (tracks.length > 1) {
    box.append(selField('Track', c, 'track', tracks.map((t) => [t.id, t.name]), rerender));
  }

  if (isMedia(c)) {
    box.append(sec('Clip sound and speed'));
    box.append(numField('Start inside clip', c, 'inP', 0, Math.max(0.1, m ? m.dur : 0.1), 0.1, { fmt: (v) => v.toFixed(1) + 's' }));
    box.append(selField('Speed', c, 'speed', [[0.25, '0.25x'], [0.5, '0.5x'], [1, 'Normal'], [1.5, '1.5x'], [2, '2x'], [3, '3x'], [4, '4x']], renderTimeline));
    box.append(numField('Volume', c, 'vol', 0, 1, 0.05, { fmt: (v) => Math.round(v * 100) + '%' }));
    box.append(numField('Fade in', c, 'fi', 0, 3, 0.1, { fmt: (v) => v.toFixed(1) + 's' }));
    box.append(numField('Fade out', c, 'fo', 0, 3, 0.1, { fmt: (v) => v.toFixed(1) + 's' }));
    if (c.type === 'video') box.append(chkField('Reverse (picture only, the sound of this clip is left out)', c, 'rev'));
  }

  if (c.type === 'video' || c.type === 'photo') {
    box.append(sec('Look'));
    box.append(numField('Brightness', c.f, 'b', 50, 150, 1, { fmt: (v) => v + '%' }));
    box.append(numField('Contrast', c.f, 'c', 50, 150, 1, { fmt: (v) => v + '%' }));
    box.append(numField('Colour strength', c.f, 's', 0, 200, 1, { fmt: (v) => v + '%' }));
    box.append(numField('Blur', c.f, 'bl', 0, 20, 1));
    box.append(numField('Vignette (dark edges)', c.f, 'vg', 0, 100, 5, { fmt: (v) => v + '%' }));
    box.append(chkField('Black and white', c.f, 'bw'));
    box.append(sec('Motion and change'));
    box.append(motionPanel(c));
    box.append(selField('Change into this clip', c, 'tr', [['none', 'Cut (none)'], ['fade', 'Fade'], ['slide', 'Slide'], ['zoom', 'Zoom']]));
    box.append(numField('Change length', c, 'trD', 0.2, 2, 0.1, { fmt: (v) => v.toFixed(1) + 's' }));
  }

  if (c.type === 'video' || c.type === 'photo' || c.type === 'shape') {
    if (trackKind(c.track) !== 'main') {
      box.append(sec('Position on screen'));
      box.append(numField('Left', c.rect, 'x', 0, 0.95, 0.01, { fmt: (v) => Math.round(v * 100) + '%' }));
      box.append(numField('Top', c.rect, 'y', 0, 0.95, 0.01, { fmt: (v) => Math.round(v * 100) + '%' }));
      box.append(numField('Width', c.rect, 'w', 0.05, 1, 0.01, { fmt: (v) => Math.round(v * 100) + '%' }));
      box.append(numField('Height', c.rect, 'h', 0.05, 1, 0.01, { fmt: (v) => Math.round(v * 100) + '%' }));
    }
  }

  if (c.type === 'shape') {
    box.append(sec('Shape'));
    box.append(selField('Kind', c, 'shape', [['rect', 'Box'], ['ellipse', 'Circle'], ['arrow', 'Arrow']]));
    box.append(colorField('Colour', c, 'color'));
  }

  if (c.type === 'text') {
    box.append(sec('Text'));
    const ta = h('textarea', { class: 'inp', rows: 4 }, []);
    ta.value = c.text || '';
    ta.addEventListener('input', () => { c.text = ta.value; DIRTY = true; });
    ta.addEventListener('change', () => commit());
    box.append(h('label', { class: 'fld' }, [h('span', {}, ['Words (new line = new line of text)']), ta]));
    if (!c.kin) box.append(selField('Font', c, 'font', [['sans', 'Roman (normal letters)'], ['nast', 'Urdu (Nastaliq)']]));
    box.append(chkField('Right to left (Urdu or Arabic text)', c, 'rtl'));
    box.append(numField('Size', c, 'size', 0.02, 0.12, 0.005, { fmt: (v) => Math.round(v * 1000) / 10 + '%' }));
    box.append(numField('Place left to right', c, 'x', 0, 1, 0.01, { fmt: (v) => Math.round(v * 100) + '%' }));
    box.append(numField('Place top to bottom', c, 'y', 0, 1, 0.01, { fmt: (v) => Math.round(v * 100) + '%' }));
    if (c.kin) box.append(kinSection(c));
    if (!c.kin) {
    box.append(numField('Wrap width (0 means off)', c, 'ww', 0, 1, 0.05, { fmt: (v) => v ? Math.round(v * 100) + '%' : 'Off' }));
    box.append(colorField('Text colour', c, 'color'));
    box.append(h('label', { class: 'chk' }, [
      (() => { const i = h('input', { type: 'checkbox' }); i.checked = !!c.bg; i.addEventListener('change', () => { c.bg = i.checked ? SUB_BG : null; commit(); renderInspector(); }); return i; })(),
      'Background box'
    ]));
    if (c.bg) box.append(colorField('Box colour', c, 'bg'));
    box.append(h('label', { class: 'chk' }, [
      (() => { const i = h('input', { type: 'checkbox' }); i.checked = !!c.border; i.addEventListener('change', () => { c.border = i.checked ? SUB_GOLD : null; commit(); renderInspector(); }); return i; })(),
      'Gold border'
    ]));
    box.append(h('div', { class: 'row wrap' }, [
      btn('Make kinetic text (15 looks)', () => {
        const d = KINETIC.defaultKin(0, P.myCombo);
        c.kin = d; c.color = d.color; commit(); renderInspector();
        toast('Now kinetic. Pick one of the 15 looks in the panel below.');
      }, 'gold')
    ]));
    box.append(h('div', { class: 'row wrap' }, [
      btn(c.sub ? 'Normal text style' : 'Subtitle style (green box, gold border, bottom)', () => {
        if (c.sub) { c.sub = false; c.bg = null; c.border = null; c.y = 0.5; }
        else {
          c.sub = true; c.bg = SUB_BG; c.border = SUB_GOLD; c.color = '#ffffff';
          c.x = 0.5; c.y = 0.86; c.size = 0.045; c.ww = 0; c.font = c.rtl ? 'nast' : 'sans';
        }
        commit(); renderInspector();
      }, 'gold')
    ]));
    }
  }

  box.append(sec('Edit this clip'));
  box.append(h('div', { class: 'actions' }, [
    btn('Split at playhead', () => splitSel()),
    btn('Duplicate', () => duplicateSel()),
    btn('Move earlier', () => moveOrder(c, -1)),
    btn('Move later', () => moveOrder(c, 1)),
    btn('Delete', () => deleteSel(), 'red')
  ]));
}

/* ---------- editing actions ---------- */
function splitSel() {
  const c = clipById(SEL);
  if (!c || !(PH > c.start + 0.05 && PH < c.start + c.dur - 0.05)) {
    toast('Select a clip and put the playhead inside it, then split.');
    return;
  }
  const cut = PH - c.start;
  const b = JSON.parse(JSON.stringify(c));
  b.id = uid();
  b.start = PH;
  b.dur = c.dur - cut;
  b.tr = 'none';
  if (isMedia(c)) b.inP = c.inP + cut * c.speed;
  c.dur = cut;
  P.clips.push(b);
  SEL = b.id;
  commit();
  toast('Clip split');
}

function duplicateSel() {
  const c = clipById(SEL);
  if (!c) return toast('Select a clip first');
  const n = JSON.parse(JSON.stringify(c));
  n.id = uid();
  n.start = c.start + c.dur;
  n.tr = 'none';
  P.clips.push(n);
  SEL = n.id;
  commit();
  toast('Copy added after it');
}

let CLIPBOARD = null;
function copySel() {
  const c = clipById(SEL);
  if (!c) return toast('Select a clip first');
  CLIPBOARD = JSON.parse(JSON.stringify(c));
  toast('Copied. Put the playhead where you want it and tap Paste.');
}
function pasteClip() {
  if (!CLIPBOARD) return toast('Copy a clip first');
  const n = JSON.parse(JSON.stringify(CLIPBOARD));
  n.id = uid();
  n.tr = 'none';
  const clash = clipsOn(n.track).some((x) => PH < x.start + x.dur - 0.01 && PH + n.dur > x.start + 0.01);
  n.start = clash ? endOn(n.track) : PH;
  P.clips.push(n);
  SEL = n.id;
  commit();
  toast('Pasted');
}

function moveOrder(c, dir) {
  const list = clipsOn(c.track);
  const idx = list.findIndex((x) => x.id === c.id);
  const nb = list[idx + dir];
  if (!nb) return toast(dir < 0 ? 'Already first' : 'Already last');
  const first = list[Math.min(idx, idx + dir)];
  const second = list[Math.max(idx, idx + dir)];
  const pos = first.start;
  second.start = pos;
  first.start = pos + second.dur;
  commit();
}

function deleteSel() {
  const c = clipById(SEL);
  if (!c) return;
  P.clips = P.clips.filter((x) => x.id !== c.id);
  SEL = null;
  commit();
  toast('Deleted');
}

function addTextClip() {
  const c = newClip('text', { track: 't1', start: PH, dur: 3, text: 'Your text', x: 0.5, y: 0.5, size: 0.06 });
  P.clips.push(c);
  SEL = c.id;
  commit();
}

function addShapeClip() {
  const c = newClip('shape', { track: 'o1', start: PH, dur: 3, rect: { x: 0.3, y: 0.35, w: 0.4, h: 0.2 }, shape: 'rect', color: SUB_GOLD });
  P.clips.push(c);
  SEL = c.id;
  commit();
}

function addLayer() {
  const id = 'o' + Date.now().toString(36).slice(-5);
  const idx = P.tracks.findIndex((t) => t.kind === 'text');
  const n = P.tracks.filter((t) => t.kind === 'overlay').length + 1;
  const tr = { id, kind: 'overlay', name: 'Layer ' + n };
  P.tracks.splice(idx < 0 ? P.tracks.length : idx, 0, tr);
  commit();
  toast('New layer added above the text layer');
}

// Split one subtitle line into pieces that each fit on ONE line at the subtitle size.
function splitOneLine(text, rtl) {
  const [W, H] = dims(P.ratio, 360);
  const cx = document.createElement('canvas').getContext('2d');
  const size = 0.045 * H;
  cx.font = '700 ' + size + 'px ' + (rtl ? URDU_FONT : ROMAN_FONT);
  const maxW = W * 0.9;
  const words = text.split(/\s+/).filter(Boolean);
  const out = [];
  let cur = '';
  for (const w of words) {
    const tryS = cur ? cur + ' ' + w : w;
    if (cur && cx.measureText(tryS).width > maxW) { out.push(cur); cur = w; } else cur = tryS;
  }
  if (cur) out.push(cur);
  return out.length ? out : [text];
}

function openKinetic() {
  const box = $('kinOptions');
  box.innerHTML = '';
  KINETIC.options(P.myCombo).forEach((o, i) => {
    const b = h('button', { class: 'btn kin-opt', type: 'button' }, [o.label]);
    b.addEventListener('click', () => addKineticClip(i));
    box.append(b);
  });
  $('kinText').value = '';
  $('dlgKinetic').showModal();
  setTimeout(() => $('kinText').focus(), 50);
}

function addKineticClip(idx) {
  const lines = $('kinText').value.split('\n').map((x) => x.trim()).filter(Boolean);
  if (!lines.length) { toast('Type the words first'); return; }
  const text = lines.join('\n');
  const rtl = /[\u0600-\u06FF]/.test(text);
  const kin = KINETIC.defaultKin(idx, P.myCombo);
  const clip = newClip('text', {
    track: 't1', start: PH, dur: 3, text, kin, x: 0.5, y: 0.5, size: 0.1,
    font: rtl ? 'nast' : 'sans', rtl: rtl, color: kin.color, bg: null, border: null
  });
  P.clips.push(clip);
  SEL = clip.id;
  $('dlgKinetic').close();
  commit();
  toast('Kinetic text added. Change style, colour or speed in the panel below.');
}

function addSubtitlesFromDialog() {
  const lines = $('subsText').value.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!lines.length) { toast('Paste some text first'); return; }
  const d = clamp(parseFloat($('subsDur').value) || 2.5, 0.5, 10);
  let t = PH;
  let last = null;
  let count = 0;
  for (const line of lines) {
    const rtl = /[\u0600-\u06FF]/.test(line);
    const pieces = splitOneLine(line, rtl);
    for (const piece of pieces) {
      const pd = d;
      last = newClip('text', {
        track: 't1', start: t, dur: pd, text: piece, sub: true, x: 0.5, y: 0.86, size: 0.045,
        bg: SUB_BG, border: SUB_GOLD, color: '#ffffff', font: rtl ? 'nast' : 'sans', rtl: rtl
      });
      P.clips.push(last);
      t += pd;
      count++;
    }
  }
  SEL = last.id;
  commit();
  toast(count + ' subtitles added');
}

/* ---------- undo, redo, commit ---------- */
function commit() {
  const now = snap();
  if (now !== lastSnap) {
    undoStack.push(lastSnap);
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
    lastSnap = now;
  }
  afterChange();
}
function afterChange() {
  if (SEL && !clipById(SEL)) SEL = null;
  renderTimeline();
  renderInspector();
  setPreviewSize();
  DIRTY = true;
  updateButtons();
  scheduleSave();
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(snap());
  applySnap(undoStack.pop());
  lastSnap = snap();
  afterChange();
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(snap());
  applySnap(redoStack.pop());
  lastSnap = snap();
  afterChange();
}
function updateButtons() {
  $('btnUndo').disabled = !undoStack.length;
  $('btnRedo').disabled = !redoStack.length;
  $('btnVoice').textContent = REC ? 'Stop voice' : 'Voice';
  $('btnVoice').classList.toggle('on', !!REC);
  $('selRatio').value = P.ratio;
}

/* ---------- voice recording ---------- */
function pickAudioMime() {
  const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  for (const m of list) if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  return '';
}
async function toggleVoice() {
  if (REC) { try { REC.rec.stop(); } catch (e) { REC = null; updateButtons(); } return; }
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('Voice recording is not supported in this browser'); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { toast('Microphone is blocked. Allow it for this site in phone settings.'); return; }
  const mime = pickAudioMime();
  const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  const chunks = [];
  const startT = PH;
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    REC = null;
    play(false);
    const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
    if (!blob.size) { toast('Nothing was recorded'); updateButtons(); return; }
    const id = await importMedia('audio', blob, 'Voice');
    if (id) {
      const m = MEDIA.get(id);
      P.clips.push(newClip('audio', { media: id, track: 'a2', start: startT, dur: m.dur || 3 }));
      SEL = P.clips[P.clips.length - 1].id;
      commit();
      toast('Voice added on the Voice layer');
    }
    updateButtons();
  };
  rec.start(500);
  REC = { rec };
  PH = PH >= projectEnd() ? 0 : PH;
  PLAYING = true;
  DIRTY = true;
  updateButtons();
  toast('Recording. Speak now. Tap Stop voice when done.');
}

/* ---------- export ---------- */
function pickMime() {
  const list = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4',
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'
  ];
  for (const m of list) if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  return '';
}

async function runExport(short) {
  if (!P.clips.length) { toast('Add something to the timeline first'); return; }
  if (!window.MediaRecorder) { toast('Export is not supported in this browser. Try Chrome.'); return; }
  play(false);
  const total = projectEnd();
  const [W, H] = dims(P.ratio, short);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const cx = cv.getContext('2d');
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  try { await ac.resume(); } catch (e) { /* ignore */ }
  const dest = ac.createMediaStreamDestination();
  const pool = new Map();
  const mime = pickMime();
  const exp = $('expProg'), info = $('expInfo'), link = $('expLink');
  link.innerHTML = '';
  $('expStart').disabled = true;
  $('expClose').disabled = true;
  $('expStop').hidden = false;
  info.textContent = 'Recording ' + W + 'x' + H + ' in ' + (mime.indexOf('mp4') >= 0 ? 'MP4' : 'WebM') + '. Keep this screen open and the phone awake.';
  exp.value = 0;
  let out = null;
  try {
    EXP = { ac, dest, T0: ac.currentTime + 0.4, running: true };
    for (const c of P.clips) if (isMedia(c)) getEl(c, pool, true);
    const vs = cv.captureStream(30);
    const stream = new MediaStream([...vs.getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const rec = mime
      ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: short >= 1080 ? 8000000 : 4000000, audioBitsPerSecond: 128000 })
      : new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((res) => { rec.onstop = res; });
    rec.start(1000);
    await new Promise((resolve) => {
      const tick = () => {
        if (!EXP || !EXP.running) return resolve();
        const t = Math.max(0, ac.currentTime - EXP.T0);
        drawFrame(cx, W, H, t, pool);
        syncMedia(t, pool, true, true);
        exp.value = Math.min(1, t / total);
        if (t >= total) return resolve();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await new Promise((r) => setTimeout(r, 250));
    rec.stop();
    await stopped;
    out = new Blob(chunks, { type: mime ? mime.split(';')[0] : 'video/webm' });
  } catch (e) {
    toast('Export failed on this phone. Try 720p or a shorter video.');
  } finally {
    EXP && EXP.running === true && (EXP.running = false);
    pool.forEach((el) => { try { el.pause(); el.removeAttribute('src'); el.load(); } catch (e) { /* ignore */ } });
    try { await ac.close(); } catch (e) { /* ignore */ }
    EXP = null;
    $('expStart').disabled = false;
    $('expClose').disabled = false;
    $('expStop').hidden = true;
  }
  if (out && out.size) {
    const ext = out.type.indexOf('mp4') >= 0 ? 'mp4' : 'webm';
    const url = URL.createObjectURL(out);
    const a = h('a', { href: url, download: 'video-studio-' + Date.now().toString(36) + '.' + ext }, ['Save the video (' + (out.size / 1048576).toFixed(1) + ' MB)']);
    link.append(a);
    info.textContent = 'Done. Tap the link to save. On iPhone, open the file and choose Save or Share.';
    exp.value = 1;
  } else if (!out) {
    info.textContent = 'The export did not finish. Try again.';
  }
}

/* ---------- fonts and service worker ---------- */
async function loadFonts() {
  try {
    const f = new FontFace('NastUrdu', 'url(fonts/NotoNastaliqUrdu.ttf)');
    await f.load();
    document.fonts.add(f);
    DIRTY = true;
  } catch (e) { /* Urdu falls back to a system font */ }
}
function registerSW() {
  if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

/* ---------- start-up ---------- */
async function loadSaved() {
  let p = null;
  try { p = await kvGet('project'); } catch (e) { p = null; }
  if (!p || !p.clips) return;
  P.ratio = p.ratio || '9:16';
  P.tracks = p.tracks && p.tracks.length ? p.tracks : DEF_TRACKS();
  PH = p.ph || 0;
  P.myCombo = p.myCombo || null;
  for (const meta of p.media || []) {
    let blob = null;
    try { blob = await kvGet('m:' + meta.id); } catch (e) { blob = null; }
    if (!blob) continue;
    const url = URL.createObjectURL(blob);
    const rec = Object.assign({}, meta, { url, img: null });
    if (meta.kind === 'photo') rec.img = await loadImg(url);
    MEDIA.set(meta.id, rec);
  }
  P.clips = (p.clips || []).filter((c) => MEDIA.has(c.media) || c.type === 'text' || c.type === 'shape');
}

/* ---------- auto caption: Whisper in a worker, phone voice as fallback ---------- */
let CAP_WORKER = null, CAP_ID = 0, CAP_VOICE = null;
const CAP_PEND = new Map();
const CAP_FILES = {};
const CAP_MODEL_NOTE = { base: 'about 77 MB', small: 'about 250 MB' };
const CAP_LANG_TAG = { urdu: 'ur-PK', english: 'en-US', hindi: 'hi-IN', arabic: 'ar-SA' };

function capSetStatus(t) { $('capStatus').textContent = t; }

function capWorker() {
  if (CAP_WORKER) return CAP_WORKER;
  CAP_WORKER = new Worker('caption-worker.js', { type: 'module' });
  CAP_WORKER.onmessage = (e) => {
    const m = e.data || {};
    if (m.type === 'progress') { capProgress(m); return; }
    const p = CAP_PEND.get(m.id);
    if (!p) return;
    CAP_PEND.delete(m.id);
    if (m.type === 'error') p.rej(new Error(m.message)); else p.res(m);
  };
  CAP_WORKER.onerror = () => {
    for (const [id, p] of CAP_PEND) { p.rej(new Error('worker')); CAP_PEND.delete(id); }
    if (CAP_WORKER) CAP_WORKER.terminate();
    CAP_WORKER = null;
  };
  return CAP_WORKER;
}

function capCall(msg, transfer) {
  return new Promise((res, rej) => {
    const id = ++CAP_ID;
    CAP_PEND.set(id, { res, rej });
    capWorker().postMessage(Object.assign({ id }, msg), transfer || []);
  });
}

function capProgress(m) {
  CAP_FILES[m.file] = m.pct;
  const vals = Object.values(CAP_FILES);
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  const bar = $('capBar');
  bar.hidden = false;
  bar.value = Math.round(avg);
  capSetStatus('Downloading the speech model (' + (CAP_MODEL_NOTE[$('capModel').value] || '') + ', once): ' + Math.round(avg) + '%');
}

function openCaption() {
  const bar = $('capBar');
  bar.hidden = true; bar.value = 0;
  for (const k of Object.keys(CAP_FILES)) delete CAP_FILES[k];
  const srcs = P.clips.filter((c) => (c.type === 'video' || c.type === 'audio') && c.media && MEDIA.get(c.media));
  capSetStatus(srcs.length ? 'Ready. ' + srcs.length + ' video or music clip(s) on the timeline.' : 'Add a video or music clip first.');
  $('dlgCaption').showModal();
}

async function capAudio(url, from, to) {
  const buf = await (await fetch(url)).arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  let decoded;
  try { decoded = await ac.decodeAudioData(buf); } finally { ac.close(); }
  const len = Math.max(1, Math.ceil((to - from) * 16000));
  const off = new OfflineAudioContext(1, len, 16000);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start(0, from, to - from);
  const out = await off.startRendering();
  return out.getChannelData(0).slice();
}

function capMakeClips(chunks, c, span16) {
  const made = [];
  const sp = c.speed || 1;
  for (const ch of chunks) {
    const txt = String(ch.text || '').trim();
    if (!txt) continue;
    const ts = ch.timestamp || [0, span16];
    const s0 = clamp(ts[0] == null ? 0 : ts[0], 0, span16);
    const s1 = clamp(ts[1] == null ? s0 + 2 : ts[1], s0, span16);
    const t0 = c.start + s0 / sp, t1 = c.start + s1 / sp;
    const rtl = /[\u0600-\u06FF]/.test(txt);
    const pieces = splitOneLine(txt, rtl);
    const total = pieces.reduce((a, p) => a + p.length, 0) || 1;
    const span = Math.max(0.6 * pieces.length, t1 - t0);
    let t = t0;
    for (const piece of pieces) {
      const d = Math.max(0.6, span * piece.length / total);
      made.push(newClip('text', {
        track: 't1', start: t, dur: d, text: piece, sub: true, x: 0.5, y: 0.86, size: 0.045,
        bg: SUB_BG, border: SUB_GOLD, color: '#ffffff', font: rtl ? 'nast' : 'sans', rtl: rtl
      }));
      t += d;
    }
  }
  return made;
}

function capFinish(made) {
  const bar = $('capBar');
  bar.hidden = true;
  if (!made.length) { capSetStatus('No speech found in the clips. Try another language or a clearer clip.'); return; }
  for (const c of made) P.clips.push(c);
  SEL = made[made.length - 1].id;
  commit();
  capSetStatus(made.length + ' captions added to the timeline.');
  toast(made.length + ' captions added');
}

async function capRun() {
  const lang = $('capLang').value;
  const srcs = P.clips.filter((c) => (c.type === 'video' || c.type === 'audio') && c.media && MEDIA.get(c.media) && c.vol !== 0).sort((a, b) => a.start - b.start);
  if (!srcs.length) { capSetStatus('Add a video or music clip first.'); return; }
  $('capStart').disabled = true;
  const bar = $('capBar');
  bar.hidden = false; bar.value = 0;
  capSetStatus('Getting the speech model ready...');
  for (const k of Object.keys(CAP_FILES)) delete CAP_FILES[k];
  const made = [];
  try {
    await capCall({ type: 'load', model: $('capModel').value });
    for (let i = 0; i < srcs.length; i++) {
      const c = srcs[i];
      const m = MEDIA.get(c.media);
      const sp = c.speed || 1;
      const from = c.inP || 0;
      const to = Math.min(m.dur || from + c.dur * sp, from + c.dur * sp);
      if (to - from < 0.3) continue;
      capSetStatus('Listening to clip ' + (i + 1) + ' of ' + srcs.length + '...');
      const audio = await capAudio(m.url, from, to);
      const out = await capCall({ type: 'run', audio: audio, language: lang, model: $('capModel').value }, [audio.buffer]);
      made.push(...capMakeClips(out.chunks || [], c, to - from));
    }
    capFinish(made);
  } catch (e) {
    bar.hidden = true;
    capSetStatus('Could not make captions here. Check the internet once for the speech model (it is kept after the first download), or use phone voice (live).');
  } finally {
    $('capStart').disabled = false;
  }
}

function capVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { capSetStatus('This browser has no voice recognition. Use Start instead.'); return; }
  const lang = $('capLang').value;
  const rec = new SR();
  rec.lang = CAP_LANG_TAG[lang] || 'ur-PK';
  rec.continuous = true;
  rec.interimResults = false;
  const t0 = PH;
  const wall0 = performance.now();
  const heard = [];
  rec.onresult = (ev) => {
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      if (ev.results[i].isFinal) heard.push({ at: (performance.now() - wall0) / 1000, text: ev.results[i][0].transcript.trim() });
    }
  };
  rec.onend = () => {
    play(false);
    CAP_VOICE = null;
    $('capStart').textContent = 'Start';
    const made = [];
    let prev = 0;
    for (const h of heard) {
      if (!h.text) continue;
      const rtl = /[\u0600-\u06FF]/.test(h.text);
      const dur = Math.max(1, Math.min(4, h.at - prev));
      const start = t0 + Math.max(0, h.at - dur);
      for (const piece of splitOneLine(h.text, rtl)) {
        made.push(newClip('text', { track: 't1', start: start, dur: dur, text: piece, sub: true, x: 0.5, y: 0.86, size: 0.045, bg: SUB_BG, border: SUB_GOLD, color: '#ffffff', font: rtl ? 'nast' : 'sans', rtl: rtl }));
      }
      prev = h.at;
    }
    capFinish(made);
    capSetStatus(made.length ? made.length + ' captions added. Timing from voice is rough, so check them.' : 'Nothing was heard.');
  };
  rec.start();
  play(true);
  CAP_VOICE = rec;
  $('capStart').textContent = 'Stop voice';
  capSetStatus('Listening through the phone mic. Play the video with the speaker on, then tap Stop voice.');
}

function wire() {
  document.querySelectorAll('[data-add]').forEach((b) => {
    b.addEventListener('click', () => {
      const k = b.dataset.add;
      if (k === 'video') $('inVideo').click();
      else if (k === 'photo') { TEMPLATE_PENDING = false; $('inPhoto').click(); }
      else if (k === 'music') $('inMusic').click();
      else if (k === 'text') addTextClip();
      else if (k === 'shape') addShapeClip();
      else if (k === 'subs') { $('dlgSubs').showModal(); }
      else if (k === 'kinetic') openKinetic();
      else if (k === 'caption') openCaption();
      else if (k === 'template') { TEMPLATE_PENDING = true; $('inPhoto').click(); }
      else if (k === 'layer') addLayer();
      else if (k === 'split') splitSel();
      else if (k === 'copy') copySel();
      else if (k === 'paste') pasteClip();
    });
  });
  $('inVideo').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) addMediaClip('video', f); });
  $('inPhoto').addEventListener('change', (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    if (TEMPLATE_PENDING) { TEMPLATE_PENDING = false; addTemplate(f); }
    else addMediaClip('photo', f);
  });
  $('inMusic').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) addMediaClip('audio', f); });
  $('btnVoice').addEventListener('click', toggleVoice);
  $('btnUndo').addEventListener('click', undo);
  $('btnRedo').addEventListener('click', redo);
  $('btnStart').addEventListener('click', () => { play(false); PH = 0; DIRTY = true; renderSelection(); followPlayhead(); });
  $('btnPlay').addEventListener('click', () => play(!PLAYING));
  $('selRatio').addEventListener('change', (e) => { P.ratio = e.target.value; commit(); toast('Frame set to ' + P.ratio); });
  $('zoomIn').addEventListener('click', () => { PPS = clamp(PPS * 1.25, 15, 240); renderTimeline(); });
  $('zoomOut').addEventListener('click', () => { PPS = clamp(PPS / 1.25, 15, 240); renderTimeline(); });
  $('btnExport').addEventListener('click', () => {
    if (PLAYING) play(false);
    $('expInfo').textContent = 'Export runs in real time: a one minute video takes about one minute. Keep this screen open and the phone awake.';
    $('expProg').value = 0;
    $('expLink').innerHTML = '';
    $('dlgExport').showModal();
  });
  $('expStart').addEventListener('click', () => {
    const short = parseInt(document.querySelector('input[name=res]:checked').value, 10);
    runExport(short);
  });
  $('expStop').addEventListener('click', () => { if (EXP) EXP.running = false; });
  $('expClose').addEventListener('click', () => $('dlgExport').close());
  $('capStart').addEventListener('click', () => { if (CAP_VOICE) CAP_VOICE.stop(); else capRun(); });
  $('capVoice').addEventListener('click', () => capVoice());
  $('dlgSubs').addEventListener('close', () => { if ($('dlgSubs').returnValue === 'ok') addSubtitlesFromDialog(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    if (PLAYING) play(false);
    if (undoStack.length || P.clips.length) doSave();
  });
  window.addEventListener('pagehide', () => { if (undoStack.length || P.clips.length) doSave(); });
  document.addEventListener('keydown', (e) => {
    if (e.target.matches && e.target.matches('input, textarea, select')) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Z')) { e.preventDefault(); redo(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'c') { copySel(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'v') { e.preventDefault(); pasteClip(); }
    if (e.key === ' ') { e.preventDefault(); play(!PLAYING); }
  });
}

async function start() {
  wire();
  loadFonts();
  if (window.KINETIC) KINETIC.init(() => { DIRTY = true; });
  setPreviewSize();
  try { await loadSaved(); } catch (e) { /* start empty */ }
  lastSnap = snap();
  renderTimeline();
  renderInspector();
  updateButtons();
  updateTransport();
  setSave(P.clips.length ? 'Saved on this phone' : 'Nothing yet. Tap + Video to start.');
  registerSW();
  requestAnimationFrame(loop);
}

start();
})();
