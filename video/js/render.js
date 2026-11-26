// Renders the finished video in the browser: canvas compositing + Web Audio mix + MediaRecorder.
// Real-time: a 60 s reel takes ~60 s; a 60 min class takes ~60 min (tab must stay in front).
import { FORMATS, TUNING } from './config.js';
import { drawVideo, drawPoseCard, drawCornerMark, drawTitle, drawEndCard, fadeIn, loadFonts } from './overlay.js';
import { focusAt } from './detect.js';
import { segmentAt } from './segments.js';
import { END_CARD } from './reel.js';

const TITLE_LEN = 3.5;

export function pickMime() {
  const c = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  return c.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

const once = (el, ev) => new Promise((res, rej) => {
  const ok = () => { el.removeEventListener(ev, ok); el.removeEventListener('error', bad); res(); };
  const bad = () => { el.removeEventListener(ev, ok); el.removeEventListener('error', bad); rej(new Error(`Media error while waiting for ${ev}`)); };
  el.addEventListener(ev, ok); el.addEventListener('error', bad);
});

/**
 * job = { src, samples, segments, library, format:'reel'|'full', clips:[{start,dur}], title, subtitle,
 *         show:{labels,title,endCard,corner}, handle, site, musicUrl, musicVol, origVol, writable?, signal, onProgress }
 */
export async function renderVideo(job) {
  const ac = new AudioContext(); // created synchronously inside the click
  const { W, H, bitrate } = FORMATS[job.format];
  await loadFonts();

  const v = document.createElement('video');
  v.src = job.src; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
  // Attach as a `hidden` element: Chrome throttles detached or tiny "off-screen" videos
  // that have no audio track (e.g. WhatsApp exports), leaving playback stuck in 'waiting'.
  v.hidden = true;
  document.body.appendChild(v);
  await once(v, 'loadedmetadata');

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');

  // audio graph → recorder only (silent while rendering)
  const dest = ac.createMediaStreamDestination();
  const gO = ac.createGain(); gO.gain.value = job.origVol;
  ac.createMediaElementSource(v).connect(gO).connect(dest);
  let music = null, gM = null;
  if (job.musicUrl && job.musicVol > 0) {
    music = new Audio(job.musicUrl); music.loop = true; music.crossOrigin = 'anonymous';
    gM = ac.createGain(); gM.gain.value = job.musicVol;
    ac.createMediaElementSource(music).connect(gM).connect(dest);
    await once(music, 'canplay').catch(() => { music = null; });
  }
  await ac.resume();

  const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const mime = pickMime();
  const rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: bitrate, audioBitsPerSecond: 192_000 });
  const chunks = [];
  let writeChain = Promise.resolve();
  rec.ondataavailable = e => {
    if (!e.data.size) return;
    if (job.writable) writeChain = writeChain.then(() => job.writable.write(e.data));
    else chunks.push(e.data);
  };
  const stopped = new Promise(r => (rec.onstop = r));

  const clips = job.clips;
  const total = clips.reduce((a, c) => a + c.dur, 0) + (job.show.endCard ? END_CARD : 0);
  let done = 0;                 // output seconds finished in previous clips
  let clip = null;
  let phase = 'clip';
  let endStart = 0;
  let fx = 0.5;
  let alive = true;

  const draw = () => {
    if (!alive) return;
    const vt = v.currentTime;
    if (phase === 'clip' && clip) {
      const target = focusAt(job.samples, vt);
      fx += (target - fx) * 0.06;
      drawVideo(ctx, v, W, H, fx);
      if (job.show.corner) drawCornerMark(ctx, W, H);
      if (job.show.labels) {
        const seg = segmentAt(job.segments, vt, true);
        if (seg) {
          const a = Math.min(fadeIn(vt, seg.start, seg.end, TUNING.fade), job.format === 'reel' ? fadeIn(vt, clip.start, clip.start + clip.dur, 0.25) : 1);
          drawPoseCard(ctx, W, H, job.library.get(seg.poseId), a);
        }
      }
      const outT = done + Math.max(0, vt - clip.start);
      if (job.show.title && outT < TITLE_LEN) drawTitle(ctx, W, H, job.title, job.subtitle, fadeIn(outT, -1, TITLE_LEN, 0.6));
      job.onProgress?.(Math.min(1, outT / total));
    } else if (phase === 'end') {
      const et = (performance.now() - endStart) / 1000;
      drawVideo(ctx, v, W, H, fx);
      drawEndCard(ctx, W, H, Math.min(1, et / 0.6), job.handle, job.site, job.youtube);
      job.onProgress?.(Math.min(1, (done + et) / total));
    }
    requestAnimationFrame(draw);
  };

  const abortErr = () => new DOMException('Cancelled', 'AbortError');
  try {
    for (let i = 0; i < clips.length; i++) {
      if (job.signal?.aborted) throw abortErr();
      const c = clips[i];
      if (rec.state === 'recording') rec.pause();
      music?.pause();
      v.currentTime = c.start;
      await once(v, 'seeked');
      fx = focusAt(job.samples, c.start);
      clip = c; phase = 'clip';
      if (i === 0) { requestAnimationFrame(draw); await new Promise(r => setTimeout(r, 120)); rec.start(1000); }
      else rec.resume();
      if (music) music.play().catch(() => {});
      await v.play();
      await new Promise((res, rej) => {
        let finished = false, lastT = -1, lastMove = performance.now(), recovering = false;
        const end = err => { if (finished) return; finished = true; clearInterval(iv); v.removeEventListener('ended', onEnd); err ? rej(err) : res(); };
        // Chrome sometimes leaves a fully-buffered video stuck in 'waiting' (seen with WhatsApp
        // exports that have no audio). A tiny seek un-sticks it; the recorder pauses meanwhile.
        const recover = async () => {
          recovering = true;
          if (rec.state === 'recording') rec.pause();
          music?.pause();
          v.currentTime = Math.min(v.currentTime + 0.02, v.duration - 0.05);
          await once(v, 'seeked').catch(() => {});
          if (rec.state === 'paused') rec.resume();
          music?.play().catch(() => {});
          await v.play().catch(() => {});
          lastMove = performance.now(); recovering = false;
        };
        const check = () => {
          if (finished || recovering) return;
          if (job.signal?.aborted) return end(abortErr());
          if (v.currentTime >= c.start + c.dur - 0.02 || v.ended) return end();
          if (v.currentTime !== lastT) { lastT = v.currentTime; lastMove = performance.now(); }
          else if (!v.paused && performance.now() - lastMove > 700) recover();
        };
        const onEnd = () => end();
        // frame callbacks stop once the video ends/pauses, so also poll + listen for 'ended'
        const tick = () => { check(); if (!finished && v.requestVideoFrameCallback) v.requestVideoFrameCallback(tick); };
        const iv = setInterval(check, 100);
        v.addEventListener('ended', onEnd);
        tick();
      });
      v.pause();
      done += c.dur;
    }
    if (job.show.endCard) {
      phase = 'end'; endStart = performance.now();
      if (gM) gM.gain.setTargetAtTime(0, ac.currentTime + END_CARD - 2, 0.6);
      await new Promise(r => setTimeout(r, END_CARD * 1000));
    } else if (gM) {
      gM.gain.setTargetAtTime(0, ac.currentTime, 0.2);
      await new Promise(r => setTimeout(r, 400));
    }
    rec.stop();
    await stopped;
  } catch (e) {
    if (rec.state !== 'inactive') { rec.stop(); await stopped; }
    throw e;
  } finally {
    alive = false;
    v.pause(); music?.pause();
    v.removeAttribute('src'); v.load(); v.remove();
    ac.close();
  }

  await writeChain;
  if (job.writable) { await job.writable.close(); return { saved: true, mime }; }
  const type = (mime || 'video/webm').split(';')[0];
  return { blob: new Blob(chunks, { type }), mime: type, ext: type.includes('mp4') ? 'mp4' : 'webm' };
}
