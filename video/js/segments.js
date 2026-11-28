// Turns per-frame samples into pose "holds" with suggestions.
import { TUNING } from './config.js';
import { classify, medianFeature } from './features.js';

let nextId = 1;
export const newId = () => `s${Date.now().toString(36)}${(nextId++).toString(36)}`;

function mode(arr) {
  const c = new Map(); let best = null, n = 0;
  for (const x of arr) { const k = (c.get(x) || 0) + 1; c.set(x, k); if (k > n) { n = k; best = x; } }
  return best;
}

/** Build segments from scratch. */
export function buildSegments(samples, poses) {
  const step = samples.length > 1 ? samples[1].t - samples[0].t : 0.5;
  const stable = samples.map(s => s.f && s.m != null && s.m < TUNING.holdMotion);
  const top = samples.map((s, i) => (stable[i] ? classify(s.f, poses, 1)[0]?.id ?? '?' : null));
  // smooth labels (mode filter, window 5)
  const sm = top.map((lab, i) => {
    if (lab == null) return null;
    const w = []; for (let k = i - 2; k <= i + 2; k++) if (top[k] != null) w.push(top[k]);
    return mode(w);
  });

  const groups = [];
  // a hold survives brief movement (adjusting a hand, a breath) of up to TUNING.holdGap seconds
  const maxGap = Math.max(1, Math.round(TUNING.holdGap / step));
  let cur = null, gap = 0;
  for (let i = 0; i < samples.length; i++) {
    if (sm[i] == null) {
      if (cur && ++gap > maxGap) { groups.push(cur); cur = null; }
      continue;
    }
    if (cur && sm[i] !== cur.label) {
      // only split if the new label persists for 3 samples
      const persists = sm.slice(i, i + 3).every(x => x === sm[i]);
      if (persists) { groups.push(cur); cur = null; }
    }
    gap = 0;
    if (!cur) cur = { label: sm[i], idx: [] };
    cur.idx.push(i);
  }
  if (cur) groups.push(cur);

  const segs = groups
    .map(g => {
      const a = samples[g.idx[0]], b = samples[g.idx[g.idx.length - 1]];
      return { idx: g.idx, start: a.t, end: +(b.t + step).toFixed(2) };
    })
    .filter(g => g.end - g.start >= TUNING.minHold)
    .map(g => {
      const ss = g.idx.map(i => samples[i]);
      const seg = {
        id: newId(), start: g.start, end: g.end, status: 'suggested',
        poseId: null, conf: 0, alts: [],
        feat: medianFeature(ss.map(s => s.f).filter(Boolean)),
        steadyT: steadiest(ss, step),
        auto: true,
      };
      suggest(seg, poses);
      return seg;
    });
  return mergeSplitHolds(segs, samples, poses);
}

/**
 * One hold often gets split in two when she shifts weight or adjusts for a moment
 * (e.g. Downward Dog 4.0–8.5 s and 9.5–16.0 s). Back-to-back moments with the same
 * suggested pose and only a short gap between them are joined into one.
 */
export function mergeSplitHolds(segs, samples, poses, maxGap = TUNING.mergeGap) {
  const out = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (prev && s.poseId && prev.poseId === s.poseId && s.start - prev.end <= maxGap
        && prev.status === 'suggested' && s.status === 'suggested') {
      prev.end = s.end;
      prev.feat = featureForRange(samples, prev.start, prev.end) || prev.feat;
      prev.steadyT = steadyForRange(samples, prev.start, prev.end);
      suggest(prev, poses);
      // the merged shape may now match a different pose; keep it unless nothing matches
      if (!prev.poseId) prev.poseId = s.poseId;
      continue;
    }
    out.push(s);
  }
  return out;
}

/** Time of the calmest ~2 s inside the hold (used for reel clips). */
function steadiest(ss, step) {
  const win = Math.max(1, Math.round(2 / step));
  let best = ss[0].t, bestM = Infinity;
  for (let i = 0; i + win <= ss.length; i++) {
    const m = ss.slice(i, i + win).reduce((a, s) => a + (s.m ?? 1), 0);
    if (m < bestM) { bestM = m; best = ss[i + (win >> 1)].t; }
  }
  return best;
}

/** (Re)compute suggestion for one segment from its median shape. */
export function suggest(seg, poses) {
  const c = classify(seg.feat, poses, 4);
  seg.alts = c.map(x => ({ id: x.id, conf: +x.conf.toFixed(3) }));
  const best = c[0];
  if (best && best.conf >= TUNING.minConfidence) { seg.poseId = best.id; seg.conf = +best.conf.toFixed(3); }
  else { seg.poseId = null; seg.conf = best ? +best.conf.toFixed(3) : 0; }
  return seg;
}

/** Re-suggest every unconfirmed segment (after the library learned something). */
export function refreshSuggestions(segments, poses) {
  for (const s of segments) if (s.status === 'suggested') suggest(s, poses);
}

/** Median feature for an arbitrary time range (manual segments, edited bounds). */
export function featureForRange(samples, start, end) {
  const list = samples.filter(s => s.t >= start && s.t <= end && s.f).map(s => s.f);
  return list.length ? medianFeature(list) : null;
}

export function steadyForRange(samples, start, end) {
  const ss = samples.filter(s => s.t >= start && s.t <= end);
  if (ss.length < 2) return (start + end) / 2;
  return steadiest(ss, ss[1].t - ss[0].t);
}

export function segmentAt(segments, t, confirmedOnly = true) {
  return segments.find(s => t >= s.start && t < s.end && (!confirmedOnly || s.status === 'confirmed'));
}
