/* Image and video motion library: entrance, exit and loop motions, speed, intensity, keyframes.
   stateAt() returns the transform for a clip at local time lt. Pure maths, no drawing. */
(function () {
'use strict';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const easeOut = (p) => 1 - Math.pow(1 - p, 3);
const easeIn = (p) => p * p * p;
const easeBack = (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); };
const smooth = (p) => p * p * (3 - 2 * p);
const bounceOut = (p) => {
  const n = 7.5625, d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
  if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
  return n * (p -= 2.625 / d) * p + 0.984375;
};
const fract = (x) => x - Math.floor(x);
const rnd = (k) => fract(Math.sin(k * 12.9898) * 43758.5453);

// Entrance motions: u goes 0 (start of the move) to 1 (normal place). Returns a state change.
const ENTER = {
  fade: (u) => ({ a: u }),
  'blur-in': (u, I) => ({ a: Math.min(1, u * 1.5), bl: (1 - u) * 12 * I }),
  'zoom-big': (u, I) => ({ s: 1 + (1 - u) * 0.6 * I }),
  'zoom-small': (u, I) => ({ s: Math.max(0.05, 1 - (1 - u) * 0.45 * I) }),
  'slide-left': (u, I) => ({ dx: -(1 - u) * I }),
  'slide-right': (u, I) => ({ dx: (1 - u) * I }),
  'slide-up': (u, I) => ({ dy: (1 - u) * 0.6 * I }),
  'slide-down': (u, I) => ({ dy: -(1 - u) * 0.6 * I }),
  spin: (u, I) => ({ rot: -(1 - u) * Math.PI * I, s: 0.5 + 0.5 * u }),
  flip: (u) => ({ fx: Math.max(0.05, Math.abs(2 * u - 1)) * (u < 0.5 ? -1 : 1) }),
  drop: (u, I) => ({ dy: -(1 - bounceOut(u)) * 0.6 * I }),
  punch: (u) => ({ s: Math.max(0.01, 0.4 + 0.6 * easeBack(u)) })
};

// Exit motions: v goes 0 (normal) to 1 (gone). Returns a state change.
const EXIT = {
  'fade-out': (v) => ({ a: 1 - v }),
  'blur-out': (v, I) => ({ a: 1 - v * 0.5, bl: v * 12 * I }),
  'zoom-out': (v, I) => ({ s: Math.max(0.05, 1 - v * 0.45 * I), a: 1 - v * 0.6 }),
  'zoom-in-out': (v, I) => ({ s: 1 + v * 0.5 * I, a: 1 - v }),
  'slide-left-out': (v, I) => ({ dx: -v * I, a: 1 - v * 0.4 }),
  'slide-right-out': (v, I) => ({ dx: v * I, a: 1 - v * 0.4 }),
  'spin-out': (v, I) => ({ rot: v * Math.PI * I, a: 1 - v * 0.6 }),
  'shrink-spin': (v, I) => ({ s: Math.max(0.02, 1 - v * 0.8 * I), rot: v * Math.PI * I })
};

// Loop motions: p is clip progress 0..1, T is the running time in seconds x speed.
const LOOP = {
  'ken-in': (p, T, I) => ({ s: 1 + 0.25 * p * I }),
  'ken-out': (p, T, I) => ({ s: 1 + 0.25 * (1 - p) * I }),
  'pan-left': (p, T, I, rw) => ({ dx: (0.5 - p) * 0.2 * I, s: 1.2 }),
  'pan-right': (p, T, I, rw) => ({ dx: (p - 0.5) * 0.2 * I, s: 1.2 }),
  'pan-up': (p, T, I, rw, rh) => ({ dy: (0.5 - p) * 0.2 * I, s: 1.2 }),
  'pan-down': (p, T, I, rw, rh) => ({ dy: (p - 0.5) * 0.2 * I, s: 1.2 }),
  drift: (p, T, I, rw, rh) => ({ dx: Math.sin(T * 0.9) * 0.05 * I, dy: Math.cos(T * 0.7) * 0.04 * I, s: 1.15 }),
  shake: (p, T, I, rw) => ({ dx: Math.sin(T * 38) * 0.012 * I, dy: Math.cos(T * 31) * 0.008 * I }),
  pulse: (p, T, I) => ({ s: 1 + 0.05 * I * (0.5 + 0.5 * Math.sin(T * 6)) }),
  swing: (p, T, I) => ({ rot: Math.sin(T * 3) * 0.12 * I }),
  bounce: (p, T, I, rw, rh) => ({ dy: -Math.abs(Math.sin(T * 4)) * 0.05 * I }),
  wiggle: (p, T, I) => ({ rot: Math.sin(T * 14) * 0.03 * I }),
  glitch: (p, T, I, rw) => {
    const k = Math.floor(T * 12);
    const hit = rnd(k) > 0.7;
    return hit ? { dx: (rnd(k + 3) - 0.5) * 0.06 * I, a: 0.75 } : {};
  },
  parallax: (p, T, I, rw) => ({ dx: Math.sin(T * 0.8) * 0.03 * I, s: 1.1 }),
  tilt: (p, T, I) => ({ rot: Math.sin(T * 0.6) * 0.06 * I }),
  'spin-loop': (p, T, I) => ({ rot: T * 0.4 * I })
};

function LABEL_TABLE() {
  return {
    fade: 'Fade in', 'blur-in': 'Blur in', 'zoom-big': 'Zoom in from big', 'zoom-small': 'Zoom in from small',
    'slide-left': 'Slide in from left', 'slide-right': 'Slide in from right', 'slide-up': 'Slide up from bottom',
    'slide-down': 'Slide down from top', spin: 'Spin in', flip: 'Flip in', drop: 'Drop with bounce', punch: 'Zoom punch',
    'fade-out': 'Fade out', 'blur-out': 'Blur out', 'zoom-out': 'Zoom out', 'zoom-in-out': 'Zoom in and out',
    'slide-left-out': 'Slide out left', 'slide-right-out': 'Slide out right', 'spin-out': 'Spin out', 'shrink-spin': 'Shrink and spin',
    'ken-in': 'Slow zoom in', 'ken-out': 'Slow zoom out', 'pan-left': 'Pan left', 'pan-right': 'Pan right',
    'pan-up': 'Pan up', 'pan-down': 'Pan down', drift: 'Diagonal drift', shake: 'Shake', pulse: 'Pulse',
    swing: 'Swing', bounce: 'Bounce', wiggle: 'Wiggle', glitch: 'Glitch', parallax: 'Parallax', tilt: 'Tilt', 'spin-loop': 'Spin round'
  };
}
const NAMES = LABEL_TABLE();
const OPTIONS = {
  enter: [['none', 'None']].concat(Object.keys(ENTER).map((k) => [k, NAMES[k]])),
  exit: [['none', 'None']].concat(Object.keys(EXIT).map((k) => [k, NAMES[k]])),
  loop: [['none', 'None']].concat(Object.keys(LOOP).map((k) => [k, NAMES[k]]))
};
const MOTION_COUNT = Object.keys(ENTER).length + Object.keys(EXIT).length + Object.keys(LOOP).length;

// Keyframes: [{t: 0..1, s: scale, x: offset as fraction of width, y: fraction of height, r: degrees, a: opacity}]
function keyState(keys, p) {
  if (!keys || !keys.length) return null;
  const ks = keys.slice().sort((a, b) => a.t - b.t);
  const val = (k) => ({ s: k.s == null ? 1 : k.s, x: k.x || 0, y: k.y || 0, r: k.r || 0, a: k.a == null ? 1 : k.a });
  if (p <= ks[0].t) return val(ks[0]);
  if (p >= ks[ks.length - 1].t) return val(ks[ks.length - 1]);
  for (let i = 0; i < ks.length - 1; i++) {
    const A = ks[i], B = ks[i + 1];
    if (p >= A.t && p <= B.t) {
      const span = Math.max(1e-6, B.t - A.t);
      const q = smooth((p - A.t) / span);
      const a = val(A), b = val(B);
      const mix = (u, v) => u + (v - u) * q;
      return { s: mix(a.s, b.s), x: mix(a.x, b.x), y: mix(a.y, b.y), r: mix(a.r, b.r), a: mix(a.a, b.a) };
    }
  }
  return null;
}

// Returns the transform for clip c at local time lt. rw, rh = size of the clip's box in pixels.
function stateAt(c, lt, rw, rh) {
  const m = c.mo || {};
  const sp = clamp(m.speed || 1, 0.25, 3);
  const I = clamp(m.intensity == null ? 1 : m.intensity, 0, 2);
  const dur = Math.max(0.05, c.dur || 0.05);
  const T = Math.max(0, lt) * sp;
  const st = { s: 1, dx: 0, dy: 0, rot: 0, a: 1, bl: 0, fx: 1 };
  const apply = (d) => {
    if (!d) return;
    if (d.s != null) st.s *= d.s;
    if (d.dx) st.dx += d.dx * rw;
    if (d.dy) st.dy += d.dy * rh;
    if (d.rot) st.rot += d.rot;
    if (d.a != null) st.a *= d.a;
    if (d.bl) st.bl += d.bl;
    if (d.fx != null) st.fx *= d.fx;
  };
  const p = clamp(lt / dur, 0, 1);
  // Entrance window: at most 0.9 s (scaled by speed), never more than 45% of the clip
  const tin = Math.min(0.9 / sp, dur * 0.45);
  if (m.enter && ENTER[m.enter] && lt < tin) {
    const u = easeOut(clamp(lt / tin, 0, 1));
    apply(ENTER[m.enter](u, I));
  }
  const tout = Math.min(0.9 / sp, dur * 0.45);
  if (m.exit && EXIT[m.exit] && lt > dur - tout) {
    const v = easeIn(clamp((lt - (dur - tout)) / tout, 0, 1));
    apply(EXIT[m.exit](v, I));
  }
  if (m.loop && LOOP[m.loop]) {
    const lp = LOOP[m.loop](p, T, I, rw, rh);
    apply(lp);
  }
  const k = keyState(m.keys, p);
  if (k) {
    st.s *= k.s;
    st.dx += k.x * rw;
    st.dy += k.y * rh;
    st.rot += k.r * Math.PI / 180;
    st.a *= k.a;
  }
  st.a = clamp(st.a, 0, 1);
  return st;
}

window.MOTION = { ENTER, EXIT, LOOP, OPTIONS, NAMES, MOTION_COUNT, stateAt };
})();
