// Body-shape features and pose classification.
import { TUNING } from './config.js';

// Feature vector layout (13 angles, degrees). L/R pairs are mirrored when matching.
export const KEYS = ['eL', 'eR', 'sL', 'sR', 'hL', 'hR', 'kL', 'kR', 't', 'lL', 'lR', 'aL', 'aR'];
const MIRROR = [1, 0, 3, 2, 5, 4, 7, 6, 8, 10, 9, 12, 11];
const WEIGHT = [1, 1, 1, 1, 1, 1, 1, 1, 1.8, 1.4, 1.4, 1.1, 1.1];

// MediaPipe landmark indices
const I = { LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16, LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };
// The 13 points kept per sample (for skeleton preview + motion): nose + 12 body joints
export const KEEP = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
export const BONES = [[1, 2], [1, 3], [3, 5], [2, 4], [4, 6], [1, 7], [2, 8], [7, 8], [7, 9], [9, 11], [8, 10], [10, 12]];

const VIS = 0.5;
const deg = r => (r * 180) / Math.PI;

function angle3(a, b, c) {
  const v1 = [a.x - b.x, a.y - b.y, a.z - b.z];
  const v2 = [c.x - b.x, c.y - b.y, c.z - b.z];
  const d = v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2];
  const n = Math.hypot(...v1) * Math.hypot(...v2);
  return n ? deg(Math.acos(Math.max(-1, Math.min(1, d / n)))) : null;
}
// 2D direction of (from→to) vs a reference direction, in image pixels (y down)
function dir2(from, to, ref, aspect) {
  const vx = (to.x - from.x) * aspect, vy = to.y - from.y;
  const n = Math.hypot(vx, vy);
  return n ? deg(Math.acos(Math.max(-1, Math.min(1, (vx * ref[0] + vy * ref[1]) / n)))) : null;
}
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2, visibility: Math.min(a.visibility ?? 1, b.visibility ?? 1) });
const ok = (...p) => p.every(q => (q.visibility ?? 1) >= VIS);

/** lm = normalized image landmarks, w = world landmarks, aspect = videoWidth / videoHeight */
export function computeFeatures(lm, w, aspect) {
  const j = (a, b, c) => (ok(lm[a], lm[b], lm[c]) ? angle3(w[a], w[b], w[c]) : null);
  const DOWN = [0, 1], UP = [0, -1];
  const sm = mid(lm[I.LS], lm[I.RS]), hm = mid(lm[I.LH], lm[I.RH]);
  const f = [
    j(I.LS, I.LE, I.LW), j(I.RS, I.RE, I.RW),
    j(I.LH, I.LS, I.LE), j(I.RH, I.RS, I.RE),
    j(I.LS, I.LH, I.LK), j(I.RS, I.RH, I.RK),
    j(I.LH, I.LK, I.LA), j(I.RH, I.RK, I.RA),
    ok(sm, hm) ? dir2(hm, sm, UP, aspect) : null,
    ok(lm[I.LH], lm[I.LA]) ? dir2(lm[I.LH], lm[I.LA], DOWN, aspect) : null,
    ok(lm[I.RH], lm[I.RA]) ? dir2(lm[I.RH], lm[I.RA], DOWN, aspect) : null,
    ok(lm[I.LS], lm[I.LW]) ? dir2(lm[I.LS], lm[I.LW], DOWN, aspect) : null,
    ok(lm[I.RS], lm[I.RW]) ? dir2(lm[I.RS], lm[I.RW], DOWN, aspect) : null,
  ];
  return f.map(v => (v == null ? null : Math.round(v)));
}

/** Expand a poses.json "ref" ({k:[100,178], t:0, ...}) into a 13-slot vector */
export function expandRef(ref) {
  if (!ref) return null;
  const out = new Array(13).fill(null);
  const pair = { e: [0, 1], s: [2, 3], h: [4, 5], k: [6, 7], l: [9, 10], a: [11, 12] };
  for (const [key, val] of Object.entries(ref)) {
    if (key === 't') out[8] = val;
    else if (pair[key]) {
      const [L, R] = pair[key];
      if (Array.isArray(val)) { out[L] = val[0]; out[R] = val[1]; }
      else { out[L] = val; out[R] = val; }
    }
  }
  return out;
}

function dist(a, b) {
  let s = 0, wsum = 0, n = 0;
  for (let i = 0; i < 13; i++) {
    if (a[i] == null || b[i] == null) continue;
    s += Math.abs(a[i] - b[i]) * WEIGHT[i];
    wsum += WEIGHT[i];
    n++;
  }
  return n >= 4 ? s / wsum : Infinity;
}
const mirror = v => MIRROR.map(i => v[i]);

/** Distance from a sample to a pose = best of (seed ref, learned samples), either side. */
export function poseDistance(f, pose) {
  let best = Infinity;
  const fm = mirror(f);
  if (pose._ref) best = Math.min(best, dist(f, pose._ref), dist(fm, pose._ref));
  for (const s of pose.samples || []) {
    // learned references come from her own body + camera, so they're trusted a bit more
    best = Math.min(best, 0.85 * Math.min(dist(f, s.f), dist(fm, s.f)));
  }
  return best;
}

/** Returns [{id, conf}] best first */
export function classify(f, poses, top = 4) {
  if (!f || f.filter(v => v != null).length < 5) return [];
  const out = [];
  for (const p of poses) {
    const d = poseDistance(f, p);
    if (Number.isFinite(d)) out.push({ id: p.id, conf: Math.exp(-d / TUNING.confScale) });
  }
  out.sort((a, b) => b.conf - a.conf);
  return out.slice(0, top);
}

export function medianFeature(list) {
  const out = new Array(13).fill(null);
  for (let i = 0; i < 13; i++) {
    const v = list.map(f => f[i]).filter(x => x != null).sort((a, b) => a - b);
    if (v.length >= Math.max(1, list.length * 0.3)) out[i] = v[Math.floor(v.length / 2)];
  }
  return out;
}
