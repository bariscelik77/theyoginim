// Frame-accurate renderer: WebCodecs (H.264 + AAC) → MP4 (mp4-muxer).
// The video is stepped frame by frame (seek → draw → encode at exact 30 fps timestamps),
// so playback hiccups, a busy laptop or a background tab can never freeze or stretch the
// result; they only make the render take longer.
import { FORMATS, TUNING } from './config.js';
import { drawVideo, drawPoseCard, drawCornerMark, drawTitle, drawEndCard, fadeIn, loadFonts } from './overlay.js';
import { focusAt } from './detect.js';
import { segmentAt } from './segments.js';
import { END_CARD } from './reel.js';

const MUXER_URL = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs';
const MP4BOX_URL = 'https://cdn.jsdelivr.net/npm/mp4box@0.5.2/dist/mp4box.all.min.js';
const FPS = 30;
const TITLE_LEN = 3.5;

export const canEncode = () => ['VideoEncoder', 'AudioEncoder', 'VideoFrame', 'AudioData'].every(k => k in window);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const abortErr = () => new DOMException('Cancelled', 'AbortError');
const once = (el, ev) => new Promise((res, rej) => {
  const ok = () => { off(); res(); }, bad = () => { off(); rej(new Error(`Media error while waiting for ${ev}`)); };
  const off = () => { el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
  el.addEventListener(ev, ok); el.addEventListener('error', bad);
});
function loadScript(src) {
  if (document.querySelector(`script[src="${src}"]`)) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => rej(new Error(`Could not load ${src}`)); document.head.appendChild(s);
  });
}

// ---------- source audio (demux with mp4box, decode with AudioDecoder) ----------
async function openAudioTrack(file) {
  try {
    await loadScript(MP4BOX_URL);
    const mp4 = window.MP4Box.createFile();
    mp4.discardMdatData = true; // only need the index; sample bytes are read from the File directly
    let info = null, failed = false;
    mp4.onReady = i => (info = i);
    mp4.onError = () => (failed = true);
    let pos = 0;
    const CH = 1 << 20;
    while (!info && !failed && pos < file.size) {
      const buf = await file.slice(pos, pos + CH).arrayBuffer();
      buf.fileStart = pos;
      const next = mp4.appendBuffer(buf);
      pos = next > pos ? next : pos + CH; // mp4box asks to skip over mdat when it can
    }
    const tr = info?.audioTracks?.[0];
    if (!tr) return null;
    const trak = mp4.getTrackById(tr.id);
    let description;
    for (const e of trak.mdia.minf.stbl.stsd.entries) if (e.esds) description = e.esds.esd.descs[0].descs[0].data;
    const cfg = { codec: tr.codec, sampleRate: tr.audio.sample_rate, numberOfChannels: tr.audio.channel_count, description };
    if (!(await AudioDecoder.isConfigSupported(cfg)).supported) return null;
    return { cfg, samples: mp4.getTrackSamplesInfo(tr.id) };
  } catch (e) {
    console.warn('No usable audio track', e);
    return null;
  }
}

/** Mixes source audio + looping music, applies gains/fade, feeds the AAC encoder in order. */
class Mixer {
  constructor(enc, rate, totalSec, music, musicGain, origGain) {
    Object.assign(this, { enc, rate, music, mg: musicGain, og: origGain });
    this.total = Math.round(totalSec * rate);
    this.cursor = 0;
    this.fade = Math.round(2 * rate);
  }
  push(start, L, R) {
    if (start >= this.total) return;
    if (start > this.cursor) this.silence(start - this.cursor);
    const skip = this.cursor - start;
    if (skip >= L.length) return;
    if (skip > 0) { L = L.subarray(skip); R = R.subarray(skip); }
    const n = Math.min(L.length, this.total - this.cursor);
    this.emit(L.subarray(0, n), R.subarray(0, n), this.og);
  }
  silence(n) {
    n = Math.min(n, this.total - this.cursor);
    for (let o = 0; o < n; o += 4096) { const z = new Float32Array(Math.min(4096, n - o)); this.emit(z, z, 0); }
  }
  finish() { this.silence(this.total - this.cursor); }
  emit(L, R, g) {
    for (let o = 0; o < L.length; o += 4096) {
      const k = Math.min(4096, L.length - o);
      const d = new Float32Array(2 * k);
      for (let i = 0; i < k; i++) {
        const f = this.cursor + i;
        let l = L[o + i] * g, r = R[o + i] * g;
        if (this.music) {
          const mi = f % this.music.len;
          const left = this.total - f;
          const mg = left < this.fade ? (this.mg * left) / this.fade : this.mg;
          l += this.music.L[mi] * mg; r += this.music.R[mi] * mg;
        }
        d[i] = l > 1 ? 1 : l < -1 ? -1 : l;
        d[k + i] = r > 1 ? 1 : r < -1 ? -1 : r;
      }
      const ad = new AudioData({ format: 'f32-planar', sampleRate: this.rate, numberOfFrames: k, numberOfChannels: 2, timestamp: Math.round((this.cursor / this.rate) * 1e6), data: d });
      this.enc.encode(ad); ad.close();
      this.cursor += k;
    }
  }
}

async function decodeClipAudio(file, track, clip, outOffset, mixer, signal) {
  const a0 = clip.start - 0.25, a1 = clip.start + clip.dur + 0.25;
  const list = track.samples.filter(s => { const t = s.cts / s.timescale; return t >= a0 && t <= a1; });
  if (!list.length) return;
  let err = null;
  const dec = new AudioDecoder({
    output: ad => {
      try {
        const ts = ad.timestamp / 1e6, sr = ad.sampleRate, n = ad.numberOfFrames;
        const a = Math.max(ts, clip.start), b = Math.min(ts + n / sr, clip.start + clip.dur);
        if (b > a) {
          const L = new Float32Array(n); ad.copyTo(L, { planeIndex: 0, format: 'f32-planar' });
          let R = L;
          if (ad.numberOfChannels > 1) { R = new Float32Array(n); ad.copyTo(R, { planeIndex: 1, format: 'f32-planar' }); }
          const i0 = Math.round((a - ts) * sr), i1 = Math.round((b - ts) * sr);
          mixer.push(Math.round((outOffset + a - clip.start) * mixer.rate), L.subarray(i0, i1), R.subarray(i0, i1));
        }
      } finally { ad.close(); }
    },
    error: e => (err = e),
  });
  dec.configure(track.cfg);
  let i = 0;
  while (i < list.length) {
    if (signal?.aborted) throw abortErr();
    if (err) throw err;
    let j = i, end = list[i].offset + list[i].size;
    while (j + 1 < list.length && list[j + 1].offset === end && end - list[i].offset < 2e6) { j++; end += list[j].size; }
    const buf = new Uint8Array(await file.slice(list[i].offset, end).arrayBuffer());
    for (let k = i; k <= j; k++) {
      const s = list[k], o = s.offset - list[i].offset;
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((s.cts / s.timescale) * 1e6), duration: Math.round((s.duration / s.timescale) * 1e6), data: buf.subarray(o, o + s.size) }));
    }
    i = j + 1;
    while (dec.decodeQueueSize > 64) await sleep(1);
  }
  await dec.flush();
  dec.close();
  if (err) throw err;
}

async function loadMusic(url, rate) {
  const buf = await (await fetch(url)).arrayBuffer();
  const ab = await new OfflineAudioContext(2, 1, rate).decodeAudioData(buf); // resampled to `rate`
  const L = ab.getChannelData(0), R = ab.numberOfChannels > 1 ? ab.getChannelData(1) : L;
  return { L, R, len: ab.length };
}

/**
 * job = { file, src, samples, segments, library, format, clips:[{start,dur}], title, subtitle,
 *         show, handle, youtube, site, musicUrl, musicVol, origVol, writable?, signal, onProgress(p, note) }
 */
export async function encodeVideo(job) {
  const { W, H, bitrate } = FORMATS[job.format];
  const { signal } = job;
  const clips = job.clips;
  const total = clips.reduce((a, c) => a + c.dur, 0) + (job.show.endCard ? END_CARD : 0);
  const report = (p, note) => job.onProgress?.(Math.max(0, Math.min(1, p)), note);

  report(0, 'Preparing…');
  const [{ Muxer, ArrayBufferTarget, FileSystemWritableFileStreamTarget }] = await Promise.all([import(MUXER_URL), loadFonts()]);

  // ----- audio setup -----
  const track = job.origVol > 0 ? await openAudioTrack(job.file) : null;
  let rate = track?.cfg.sampleRate || 48000;
  const aCfg = r => ({ codec: 'mp4a.40.2', sampleRate: r, numberOfChannels: 2, bitrate: 192_000 });
  if (!(await AudioEncoder.isConfigSupported(aCfg(rate))).supported) rate = 48000;
  const useTrack = track && track.cfg.sampleRate === rate ? track : null;
  const music = job.musicUrl && job.musicVol > 0 ? await loadMusic(job.musicUrl, rate).catch(e => { console.warn('music failed', e); return null; }) : null;

  const target = job.writable ? new FileSystemWritableFileStreamTarget(job.writable) : new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: W, height: H, frameRate: FPS },
    audio: { codec: 'aac', numberOfChannels: 2, sampleRate: rate },
    fastStart: job.writable ? false : 'in-memory',
    firstTimestampBehavior: 'offset',
  });
  let encErr = null;
  const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => (encErr = e) });
  aenc.configure(aCfg(rate));
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => (encErr = e) });
  const vCfg = { codec: 'avc1.640028', width: W, height: H, bitrate, framerate: FPS, latencyMode: 'quality', avc: { format: 'avc' } };
  if (!(await VideoEncoder.isConfigSupported(vCfg)).supported) vCfg.codec = 'avc1.4d0028';
  venc.configure(vCfg);

  // ----- audio pass (fast, decoding only) -----
  report(0, 'Preparing sound…');
  const mixer = new Mixer(aenc, rate, total, music, job.musicVol, job.origVol);
  if (useTrack) {
    let off = 0;
    for (const c of clips) { await decodeClipAudio(job.file, useTrack, c, off, mixer, signal); off += c.dur; }
  }
  mixer.finish();
  await aenc.flush();
  if (encErr) throw encErr;

  // ----- video pass -----
  const v = document.createElement('video');
  v.src = job.src; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.hidden = true;
  document.body.appendChild(v);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');

  let fx = 0.5, lastTs = -1, lastKey = -10;
  const t0 = performance.now();

  const compose = (mt, outT, clip) => {
    fx += (focusAt(job.samples, mt) - fx) * 0.06;
    drawVideo(ctx, v, W, H, fx);
    if (job.show.corner) drawCornerMark(ctx, W, H);
    if (job.show.labels) {
      const seg = segmentAt(job.segments, mt, true);
      if (seg) {
        const a = Math.min(fadeIn(mt, seg.start, seg.end, TUNING.fade), job.format === 'reel' ? fadeIn(mt, clip.start, clip.start + clip.dur, 0.25) : 1);
        drawPoseCard(ctx, W, H, job.library.get(seg.poseId), a);
      }
    }
    if (job.show.title && outT < TITLE_LEN) drawTitle(ctx, W, H, job.title, job.subtitle, fadeIn(outT, -1, TITLE_LEN, 0.6));
  };
  const emit = async outT => {
    const ts = Math.round(outT * 1e6);
    if (ts <= lastTs) return;
    while (venc.encodeQueueSize > 8) await sleep(2); // let the encoder catch up; never drop frames
    const frame = new VideoFrame(canvas, { timestamp: ts, duration: Math.round(1e6 / FPS) });
    const key = outT - lastKey >= 2;
    if (key) lastKey = outT;
    venc.encode(frame, { keyFrame: key });
    frame.close();
    lastTs = ts;
    const el = (performance.now() - t0) / 1000, p = outT / total;
    report(p, p > 0.02 ? `${(outT / el).toFixed(1)}× real time · ${fmtLeft(el / p - el)} left` : 'starting…');
  };
  // Seek to an exact time. Retries with a tiny offset if the decoder never answers.
  const seekTo = async t => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const target = Math.min(t + attempt * 0.005, v.duration - 0.01);
      if (Math.abs(v.currentTime - target) < 1e-4 && v.readyState >= 2) return;
      const ok = await Promise.race([once(v, 'seeked').then(() => true), sleep(3000).then(() => false), (v.currentTime = target, null)].filter(Boolean));
      if (ok && v.readyState >= 2) return;
    }
    throw new Error(`The video could not be read at ${t.toFixed(1)} s`);
  };

  try {
    await once(v, 'loadedmetadata');
    // Output frame k of a clip shows the source at clip.start + k/30 and is stamped exactly at
    // off + k/30. Frames come from normal playback while it runs smoothly (fast); whenever no
    // frame arrives in time (stall, background tab), that frame is fetched by seeking instead.
    // Either way the result has a steady 30 fps and the right length.
    let off = 0, rate = 1.5, misses = 0;
    const nextFrame = ms => new Promise(res => {
      let done = false;
      const id = v.requestVideoFrameCallback((now, meta) => { if (!done) { done = true; res(meta.mediaTime); } });
      setTimeout(() => { if (!done) { done = true; v.cancelVideoFrameCallback?.(id); res(null); } }, ms);
    });
    for (const clip of clips) {
      fx = focusAt(job.samples, clip.start);
      const n = Math.max(1, Math.round(clip.dur * FPS));
      let k = 0, playing = false, winNew = 0, winDup = 0;
      await seekTo(clip.start);
      while (k < n) {
        if (signal?.aborted) throw abortErr();
        if (encErr) throw encErr;
        const want = clip.start + k / FPS;
        if (misses < 6) {
          if (!playing) { v.playbackRate = rate; await v.play().catch(() => {}); playing = true; }
          const mt = await nextFrame(150);
          if (mt != null && mt <= want + 1.5 / FPS) {
            misses = 0;
            if (mt + 0.5 / FPS < want) continue; // frame is older than the one we need
            // emit every output frame this source frame covers (more than one = playback ran ahead)
            let used = 0;
            while (k < n && clip.start + k / FPS <= mt + 0.5 / FPS) {
              compose(clip.start + k / FPS, off + k / FPS, clip);
              await emit(off + k / FPS);
              k++; used++;
            }
            if (used) { winNew++; winDup += used - 1; }
            if (winNew >= 60) { // tune speed: as fast as possible without repeating frames
              if (winDup > 6 && rate > 1) rate = Math.max(1, rate - 0.25);
              else if (winDup === 0 && rate < 3) rate += 0.25;
              v.playbackRate = rate; winNew = winDup = 0;
            }
            continue;
          }
          // no frame in time, or playback jumped ahead (frames skipped): fetch this one exactly
          misses++;
          if (mt != null && rate > 1) { rate = Math.max(1, rate - 0.25); v.playbackRate = rate; }
        }
        // fallback: exact seek for this frame
        if (playing) { v.pause(); playing = false; }
        await seekTo(want);
        compose(want, off + k / FPS, clip);
        await emit(off + k / FPS);
        k++;
        if (misses >= 6 && k % 90 === 0) misses = 3; // retry playback every ~3 s of output
      }
      v.pause();
      off += clip.dur;
    }

    // end card: synthetic frames, no playback needed
    if (job.show.endCard) {
      for (let t = 0; t < END_CARD; t += 1 / FPS) {
        if (signal?.aborted) throw abortErr();
        drawVideo(ctx, v, W, H, fx);
        drawEndCard(ctx, W, H, Math.min(1, t / 0.6), job.handle, job.site, job.youtube);
        await emit(off + t);
      }
    }
    report(1, 'Finishing…');
    await venc.flush();
    if (encErr) throw encErr;
    muxer.finalize();
  } finally {
    v.pause(); v.removeAttribute('src'); v.load(); v.remove();
    if (venc.state !== 'closed') venc.close();
    if (aenc.state !== 'closed') aenc.close();
  }

  if (job.writable) { await job.writable.close(); return { saved: true, mime: 'video/mp4', ext: 'mp4' }; }
  return { blob: new Blob([target.buffer], { type: 'video/mp4' }), mime: 'video/mp4', ext: 'mp4' };
}

function fmtLeft(s) { return !Number.isFinite(s) ? '…' : s > 90 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`; }
