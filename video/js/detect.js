// In-browser pose detection (MediaPipe Pose Landmarker). Nothing leaves the device.
import { MEDIAPIPE } from './config.js';
import { computeFeatures, KEEP } from './features.js';

let landmarker = null;
let loading = null;
let tsClock = 0; // MediaPipe needs strictly increasing timestamps across all calls

export async function loadDetector(onStatus = () => {}) {
  if (landmarker) return landmarker;
  if (loading) return loading;
  loading = (async () => {
    onStatus('Loading pose model (first time ≈ 10 MB)…');
    const { FilesetResolver, PoseLandmarker } = await import(MEDIAPIPE.bundle);
    const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE.wasm);
    const opts = d => ({
      baseOptions: { modelAssetPath: MEDIAPIPE.model, delegate: d },
      runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { landmarker = await PoseLandmarker.createFromOptions(fileset, opts('GPU')); }
    catch (e) { console.warn('GPU delegate failed, using CPU', e); landmarker = await PoseLandmarker.createFromOptions(fileset, opts('CPU')); }
    onStatus('');
    return landmarker;
  })();
  try { return await loading; } finally { loading = null; }
}

// Seek, then wait until the new picture is actually presented: 'seeked' can fire before it is,
// and reading too early would analyse the previous frame again.
const seek = (v, t) => new Promise((res, rej) => {
  let presented = false, seeked = false;
  const finish = () => { if (seeked && presented) { cleanup(); res(); } };
  const done = () => { seeked = true; setTimeout(() => { presented = true; finish(); }, 250); finish(); };
  const fail = () => { cleanup(); rej(new Error('Video seek failed')); };
  const cleanup = () => { v.removeEventListener('seeked', done); v.removeEventListener('error', fail); };
  v.requestVideoFrameCallback?.(() => { presented = true; finish(); });
  if (!v.requestVideoFrameCallback) presented = true;
  v.addEventListener('seeked', done); v.addEventListener('error', fail);
  v.currentTime = t;
});

/**
 * Walks through the video at `fps` samples per second.
 * Returns samples: { t, f (13 angles|null), m (motion, torso-lengths/s), c [cx,cy], p [[x,y]×13] }
 */
export async function analyseVideo(video, { fps = 2, onProgress = () => {}, signal } = {}) {
  // start every analysis with a fresh tracker, so the same video always gives the same result
  // (VIDEO mode smooths over previous frames, which would carry over from the last run)
  if (landmarker) { try { landmarker.close(); } catch {} landmarker = null; }
  const lm = await loadDetector();
  const dur = video.duration;
  const aspect = video.videoWidth / video.videoHeight;
  const step = 1 / fps;
  const samples = [];
  let prev = null;
  const t0 = performance.now();
  for (let t = 0; t < dur; t += step) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    await seek(video, Math.min(t, dur - 0.05));
    tsClock += Math.round(step * 1000) + 1;
    const r = lm.detectForVideo(video, tsClock);
    const s = { t: +t.toFixed(2), f: null, m: null, c: null, p: null };
    const L = r.landmarks?.[0], W = r.worldLandmarks?.[0];
    if (L && W) {
      s.f = computeFeatures(L, W, aspect);
      s.p = KEEP.map(i => [+L[i].x.toFixed(4), +L[i].y.toFixed(4), (L[i].visibility ?? 1) > 0.5 ? 1 : 0]);
      const body = [11, 12, 23, 24].map(i => L[i]);
      s.c = [+(body.reduce((a, b) => a + b.x, 0) / 4).toFixed(4), +(body.reduce((a, b) => a + b.y, 0) / 4).toFixed(4)];
      if (prev?.p) {
        const torso = Math.hypot(((L[11].x + L[12].x) / 2 - (L[23].x + L[24].x) / 2) * aspect, (L[11].y + L[12].y) / 2 - (L[23].y + L[24].y) / 2) || 0.2;
        let d = 0;
        for (let k = 0; k < s.p.length; k++) d += Math.hypot((s.p[k][0] - prev.p[k][0]) * aspect, s.p[k][1] - prev.p[k][1]);
        s.m = +(d / s.p.length / torso / (s.t - prev.t)).toFixed(3);
      }
    }
    samples.push(s);
    prev = s.p ? s : null;
    const done = Math.min(1, (t + step) / dur);
    const el = (performance.now() - t0) / 1000;
    onProgress(done, done > 0.02 ? el / done - el : null);
  }
  return samples;
}

/** Samples near time t (binary search) */
export function sampleAt(samples, t) {
  if (!samples?.length) return null;
  let lo = 0, hi = samples.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (samples[m].t <= t) lo = m; else hi = m - 1; }
  const a = samples[lo], b = samples[Math.min(lo + 1, samples.length - 1)];
  return Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a;
}

/** Interpolated body centre x at time t, for following her in vertical crops */
export function focusAt(samples, t) {
  if (!samples?.length) return 0.5;
  let lo = 0, hi = samples.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (samples[m].t <= t) lo = m; else hi = m - 1; }
  // nearest samples with a body, within 3 s
  const find = (i, dir) => { for (let k = i; k >= 0 && k < samples.length && Math.abs(samples[k].t - t) < 3; k += dir) if (samples[k].c) return samples[k]; return null; };
  const a = find(lo, -1), b = find(lo + 1, 1);
  if (a && b) { const u = (t - a.t) / (b.t - a.t || 1); return a.c[0] + (b.c[0] - a.c[0]) * Math.max(0, Math.min(1, u)); }
  return (a || b)?.c[0] ?? 0.5;
}
