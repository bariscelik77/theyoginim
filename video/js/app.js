// AsanaReel — main UI.
import { APP, FORMATS } from './config.js';
import { Library, loadSettings, saveSettings, projectKey, loadProject, saveProject, slug } from './store.js';
import { analyseVideo, loadDetector, sampleAt, focusAt } from './detect.js';
import { buildSegments, suggest, refreshSuggestions, featureForRange, steadyForRange, segmentAt, newId } from './segments.js';
import { drawVideo, drawPoseCard, drawCornerMark, drawSkeleton, fadeIn, loadFonts } from './overlay.js';
import { BONES } from './features.js';
import { draftReel, reelLength } from './reel.js';
import { renderVideo, pickMime } from './render.js';
import { encodeVideo, canEncode } from './encode.js';

// ---------- helpers ----------
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = t => {
  if (!Number.isFinite(t)) return '0:00';
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const fmt1 = t => `${fmt(t)}.${Math.floor((t % 1) * 10 + 1e-6)}`;
const parseTime = s => {
  const p = String(s).trim().split(':').map(Number);
  return p.some(n => !Number.isFinite(n)) ? null : p.reduce((a, b) => a * 60 + b, 0);
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let toastTimer;
function toast(msg, ms = 3200) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- state ----------
const lib = new Library();
const S = loadSettings({
  format: 'reel', reelLen: 60, fps: 2, skeleton: false,
  title: '', subtitle: '', handle: APP.handle, youtube: APP.youtube, site: APP.site,
  show: { labels: true, title: true, endCard: true, corner: true },
  vol: { reel: { music: 0.9, orig: 0 }, full: { music: 0.25, orig: 1 } },
});
const persist = () => saveSettings(S);
const st = {
  file: null, url: null, key: null, duration: 0,
  samples: [], segments: [], clips: [], trimStart: 0, trimEnd: null,
  selId: null, previewStop: null, musicUrl: null, music: 'none', tracks: [],
  analysing: null, rendering: null,
};

const srcV = $('#srcVideo'), anaV = $('#anaVideo');
const canvas = $('#preview'), ctx = canvas.getContext('2d');

// ---------- init ----------
async function init() {
  $$('[data-appname]').forEach(el => (el.textContent = APP.name));
  $('[data-tagline]').textContent = APP.tagline;
  $('#ytLink').href = APP.youtubeUrl;
  document.title = `${APP.name} — TheyoginiM`;
  const mobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || !window.MediaRecorder || !('requestVideoFrameCallback' in HTMLVideoElement.prototype);
  $('#deviceNote').hidden = !mobile;

  await lib.load();
  lib.onChange(renderLibrary);
  renderLibrary();
  loadTracks();
  bindUI();
  applySettingsToUI();
  loadFonts();
  requestAnimationFrame(loop);
}

async function loadTracks() {
  try {
    const data = await (await fetch(APP.tracksUrl, { cache: 'no-cache' })).json();
    st.tracks = (data.tracks || []).filter(t => t.file);
    const sel = $('#musicSel'), own = sel.querySelector('[value=own]');
    st.tracks.forEach((t, i) => {
      const o = document.createElement('option');
      o.value = `track:${i}`; o.textContent = `♪ ${t.title}${t.artist ? ' — ' + t.artist : ''}`;
      sel.insertBefore(o, own);
    });
  } catch { /* no bundled tracks yet */ }
}

// ---------- open video ----------
async function openFile(file) {
  if (!file) return;
  if (st.rendering || st.analysing) return toast('Wait for the current job to finish.');
  if (st.url) URL.revokeObjectURL(st.url);
  st.file = file; st.url = URL.createObjectURL(file);
  srcV.src = st.url; anaV.src = st.url;
  try {
    await new Promise((res, rej) => { srcV.onloadedmetadata = res; srcV.onerror = rej; });
  } catch {
    toast('This video could not be opened. iPhone HEVC files need Chrome/Edge with HEVC support — or export as "Most Compatible" (H.264).', 9000);
    return;
  }
  st.duration = srcV.duration;
  st.key = projectKey(file);
  const proj = await loadProject(st.key);
  if (proj) {
    Object.assign(st, { samples: proj.samples || [], segments: proj.segments || [], clips: proj.clips || [], trimStart: proj.trimStart || 0, trimEnd: proj.trimEnd ?? st.duration });
    toast(`Resumed your previous work on ${file.name}`);
  } else {
    Object.assign(st, { samples: [], segments: [], clips: [], trimStart: 0, trimEnd: st.duration });
  }
  st.selId = null;
  $('#drop').hidden = true; $('#viewer').hidden = false;
  $('#posesEmpty').hidden = true; $('#posesBody').hidden = false;
  $('#exportEmpty').hidden = true; $('#exportBody').hidden = false;
  $('#result').hidden = true;
  sizeCanvas();
  renderAll();
  updateAnaInfo();
}

let saveTimer;
function scheduleSave() {
  if (!st.key) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveProject(st.key, {
    name: st.file?.name, duration: st.duration, samples: st.samples, segments: st.segments,
    clips: st.clips, trimStart: st.trimStart, trimEnd: st.trimEnd,
  }), 400);
}

// ---------- preview ----------
function sizeCanvas() {
  const f = FORMATS[S.format];
  canvas.width = f.W / 2; canvas.height = f.H / 2;
}
let fx = 0.5, lastActive = null, scrubbing = false;
function loop() {
  requestAnimationFrame(loop);
  if (!st.url || !srcV.videoWidth) return;
  const t = srcV.currentTime, W = canvas.width, H = canvas.height;
  fx += (focusAt(st.samples, t) - fx) * 0.08;
  const map = drawVideo(ctx, srcV, W, H, fx);
  if (S.show.corner) drawCornerMark(ctx, W, H);
  if (S.skeleton) drawSkeleton(ctx, sampleAt(st.samples, t), map, srcV.videoWidth, srcV.videoHeight, BONES);
  const seg = S.show.labels && segmentAt(st.segments, t, true);
  if (seg) drawPoseCard(ctx, W, H, lib.get(seg.poseId), fadeIn(t, seg.start, seg.end, 0.4));

  if (st.previewStop != null && t >= st.previewStop) { srcV.pause(); st.previewStop = null; }
  $('#playBtn').textContent = srcV.paused ? '▶' : '❚❚';
  $('#timeLbl').textContent = `${fmt(t)} / ${fmt(st.duration)}`;
  if (!scrubbing) $('#scrub').value = Math.round((t / st.duration) * 1000);
  $('#playhead').style.left = `${(t / st.duration) * 100}%`;

  const cur = st.segments.find(s => t >= s.start && t < s.end && s.status !== 'rejected');
  if ((cur?.id ?? null) !== lastActive) {
    lastActive = cur?.id ?? null;
    $$('#segList li').forEach(li => li.classList.toggle('active', li.dataset.id === lastActive));
    const p = cur && lib.get(cur.poseId);
    $('#nowLbl').innerHTML = !cur ? (st.samples.length ? 'Between poses' : '')
      : p ? `<b>${esc(p.sanskrit)}</b> · ${esc(p.en)} — ${cur.status === 'confirmed' ? 'confirmed' : `suggested ${Math.round(cur.conf * 100)}%`}`
      : 'Unknown pose — pick one in the list';
  }
}

const seek = t => { srcV.currentTime = clamp(t, 0, st.duration - 0.05); };

// ---------- timeline & segment list ----------
const segClass = s => (s.status === 'confirmed' ? 'confirmed' : s.status === 'rejected' ? 'rejected' : s.poseId ? 'suggested' : 'unknown');
const sorted = () => st.segments.sort((a, b) => a.start - b.start);

function renderTimeline() {
  const tl = $('#timeline');
  tl.querySelectorAll('.seg').forEach(e => e.remove());
  for (const s of sorted()) {
    const d = document.createElement('div');
    d.className = `seg ${segClass(s)}${s.id === st.selId ? ' sel' : ''}`;
    d.style.left = `${(s.start / st.duration) * 100}%`;
    d.style.width = `${((s.end - s.start) / st.duration) * 100}%`;
    d.title = `${fmt(s.start)}–${fmt(s.end)} · ${s.poseId ? lib.label(s.poseId) : 'Unknown'}`;
    d.dataset.id = s.id;
    tl.appendChild(d);
  }
}

function renderSegList() {
  const ol = $('#segList');
  if (!st.segments.length) {
    ol.innerHTML = st.samples.length
      ? '<li class="fine" style="display:block;cursor:default">No holds found. Try “+ Pose at playhead”, or check that her whole body is in frame.</li>'
      : '';
    return;
  }
  const list = sorted();
  ol.innerHTML = list.map((s, i) => {
    const p = lib.get(s.poseId), cls = segClass(s);
    const pc = Math.round(s.conf * 100);
    const pct = s.status === 'suggested' && s.poseId ? `<span class="pct ${pc >= 70 ? 'hi' : pc < 45 ? 'lo' : ''}">${pc}%</span>` : '';
    const status = { confirmed: 'confirmed', rejected: 'ignored', suggested: s.poseId ? 'suggested' : 'unknown' }[s.status];
    const hasNext = s.status !== 'rejected' && list.slice(i + 1).some(x => x.status !== 'rejected');
    const acts = [];
    if (s.status === 'rejected') {
      acts.push('<button data-act="restore" title="Use this moment again">Restore</button>');
    } else {
      if (s.status !== 'confirmed') acts.push(`<button data-act="confirm" class="ok">✓ ${s.poseId ? 'Confirm' : 'Pick pose'}</button>`);
      acts.push('<button data-act="change">Change…</button>');
      if (s.status === 'confirmed') acts.push('<button data-act="undo">Undo</button>');
      if (hasNext) acts.push('<button data-act="merge" title="Join this moment and the next one into one pose">Merge ↓</button>');
      acts.push('<button data-act="reject" title="Not a pose (e.g. a transition): leave it out of the video and reels">Ignore</button>');
    }
    if (s.manual) acts.push('<button data-act="delete" title="Remove this moment you added">Delete</button>');
    return `<li data-id="${s.id}" class="${s.id === st.selId ? 'sel' : ''}${s.id === lastActive ? ' active' : ''}">
      <span class="bar ${cls}"></span>
      <div class="name">${p ? `${esc(p.sanskrit)}<small>${esc(p.en)}</small>` : 'Unknown pose<small>pick the right one</small>'}</div>
      <div class="meta">
        <span class="nudge" title="Start">${fmt1(s.start)} <button data-act="s-">−</button><button data-act="s+">+</button></span>
        – <span class="nudge" title="End">${fmt1(s.end)} <button data-act="e-">−</button><button data-act="e+">+</button></span>
        <span>${status}</span>${pct}
      </div>
      <div class="acts">${acts.join('')}</div>
    </li>`;
  }).join('');
}

function renderAll() { renderTimeline(); renderSegList(); renderClips(); }
// reel clips only make sense for confirmed moments
const pruneClips = () => { st.clips = st.clips.filter(c => segById(c.segId)?.status === 'confirmed'); };
function changed() { pruneClips(); renderAll(); scheduleSave(); }
const segById = id => st.segments.find(s => s.id === id);

function select(seg, jump = true) {
  st.selId = seg?.id ?? null;
  if (seg && jump) seek(seg.start + 0.01);
  renderTimeline();
  $$('#segList li').forEach(li => li.classList.toggle('sel', li.dataset.id === st.selId));
}

// learning hooks
function forget(seg) {
  if (seg.sampleId) lib.unlearn(seg.learnedPose, seg.sampleId);
  seg.sampleId = null; seg.learnedPose = null;
}
function confirmSeg(seg, poseId) {
  if (poseId) seg.poseId = poseId;
  if (!seg.poseId) return openPicker(seg);
  forget(seg);
  seg.status = 'confirmed';
  if (poseId) seg.conf = 1;
  seg.sampleId = lib.learn(seg.poseId, seg.feat);
  seg.learnedPose = seg.sampleId ? seg.poseId : null;
  refreshSuggestions(st.segments, lib.poses);
  changed();
}
function segAction(seg, act) {
  switch (act) {
    case 'confirm': return confirmSeg(seg);
    case 'change': return openPicker(seg);
    case 'undo': forget(seg); seg.status = 'suggested'; suggest(seg, lib.poses); refreshSuggestions(st.segments, lib.poses); return changed();
    case 'reject': forget(seg); seg.status = 'rejected'; refreshSuggestions(st.segments, lib.poses); return changed();
    case 'restore': seg.status = 'suggested'; suggest(seg, lib.poses); return changed();
    case 'merge': return mergeWithNext(seg);
    case 'delete':
      forget(seg);
      st.segments = st.segments.filter(s => s !== seg);
      st.clips = st.clips.filter(c => c.segId !== seg.id);
      if (st.selId === seg.id) st.selId = null;
      return changed();
    case 's-': case 's+': case 'e-': case 'e+': return nudge(seg, act[0] === 's' ? 'start' : 'end', act[1] === '+' ? 0.5 : -0.5);
  }
}
/** Join a moment with the next (non-ignored) one: one longer moment covering both. */
function mergeWithNext(seg) {
  const list = sorted();
  const nxt = list.slice(list.indexOf(seg) + 1).find(x => x.status !== 'rejected');
  if (!nxt) return;
  // a pose Merve already confirmed wins; otherwise suggest again for the joined range
  const keep = seg.status === 'confirmed' ? seg.poseId : nxt.status === 'confirmed' ? nxt.poseId : null;
  forget(seg); forget(nxt);
  seg.start = Math.min(seg.start, nxt.start);
  seg.end = Math.max(seg.end, nxt.end);
  seg.feat = featureForRange(st.samples, seg.start, seg.end) || seg.feat;
  seg.steadyT = steadyForRange(st.samples, seg.start, seg.end);
  seg.manual = !!(seg.manual && nxt.manual);
  // the next moment, and any ignored moment now inside the joined range, are absorbed
  st.segments = st.segments.filter(x => x !== nxt && !(x !== seg && x.status === 'rejected' && x.start >= seg.start && x.end <= seg.end));
  if (keep) {
    seg.poseId = keep; seg.status = 'confirmed'; seg.conf = 1;
    seg.sampleId = lib.learn(seg.poseId, seg.feat);
    seg.learnedPose = seg.sampleId ? seg.poseId : null;
  } else {
    seg.status = 'suggested';
    suggest(seg, lib.poses);
  }
  refreshSuggestions(st.segments, lib.poses);
  st.selId = seg.id;
  changed();
  toast(`Merged into one moment: ${fmt(seg.start)}–${fmt(seg.end)}${seg.poseId ? ` · ${lib.get(seg.poseId)?.sanskrit}` : ''}.`);
}
function nudge(seg, which, d) {
  if (which === 'start') seg.start = +clamp(seg.start + d, 0, seg.end - 1).toFixed(2);
  else seg.end = +clamp(seg.end + d, seg.start + 1, st.duration).toFixed(2);
  seg.feat = featureForRange(st.samples, seg.start, seg.end) || seg.feat;
  seg.steadyT = steadyForRange(st.samples, seg.start, seg.end);
  if (seg.status === 'confirmed') { forget(seg); seg.sampleId = lib.learn(seg.poseId, seg.feat); seg.learnedPose = seg.sampleId ? seg.poseId : null; }
  else if (seg.status === 'suggested') suggest(seg, lib.poses);
  seek(which === 'start' ? seg.start : seg.end - 0.3);
  changed();
}
function addAtPlayhead() {
  if (!st.url) return;
  const t = srcV.currentTime;
  const end = Math.min(st.duration, t + 5);
  const seg = { id: newId(), start: +t.toFixed(2), end: +end.toFixed(2), status: 'suggested', poseId: null, conf: 0, alts: [], manual: true,
    feat: featureForRange(st.samples, t - 0.5, end), steadyT: steadyForRange(st.samples, t, end) };
  if (seg.feat) suggest(seg, lib.poses);
  st.segments.push(seg);
  st.selId = seg.id;
  changed();
  openPicker(seg);
}

// ---------- analysis ----------
function updateAnaInfo() {
  const n = st.samples.length;
  if (!n) {
    const est = st.duration * S.fps * 0.2 + 10;
    $('#anaInfo').textContent = `Video: ${fmt(st.duration)}. Finding poses takes about ${est > 90 ? Math.round(est / 60) + ' min' : Math.round(est) + ' s'} on a laptop.`;
    $('#analyseBtn').textContent = 'Find poses'; return;
  }
  const body = st.samples.filter(s => s.f).length;
  const c = st.segments.filter(s => s.status === 'confirmed').length;
  $('#anaInfo').textContent = `Analysed. Body visible in ${Math.round((body / n) * 100)}% of frames · ${st.segments.length} holds · ${c} confirmed.`;
  $('#analyseBtn').textContent = 'Analyse again';
  if (body / n < 0.3) $('#anaInfo').textContent += ' Low body visibility — is her whole body in frame?';
}

async function analyse() {
  if (st.analysing || !st.url) return;
  srcV.pause();
  const prog = $('#anaProg'), bar = prog.querySelector('.bar'), lbl = prog.querySelector('.lbl');
  const ac = new AbortController();
  st.analysing = ac;
  prog.hidden = false; bar.style.width = '0'; $('#analyseBtn').disabled = true;
  try {
    await loadDetector(m => (lbl.textContent = m || 'Starting…'));
    if (!anaV.videoWidth) await new Promise(r => { anaV.onloadedmetadata = r; if (anaV.readyState >= 1) r(); });
    const samples = await analyseVideo(anaV, {
      fps: +S.fps, signal: ac.signal,
      onProgress: (p, eta) => { bar.style.width = `${p * 100}%`; lbl.textContent = `Finding poses… ${Math.round(p * 100)}%${eta != null ? ` · about ${eta > 90 ? Math.round(eta / 60) + ' min' : Math.round(eta) + ' s'} left` : ''}`; },
    });
    st.samples = samples;
    const fresh = buildSegments(samples, lib.poses);
    const keep = st.segments.filter(s => s.status === 'confirmed' || s.manual);
    const overlaps = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) > 0.5 * (a.end - a.start);
    st.segments = [...keep, ...fresh.filter(n => !keep.some(k => overlaps(n, k)))];
    changed();
    updateAnaInfo();
    toast(fresh.length ? `Found ${fresh.length} holds. Confirm or correct each one.` : 'No pose holds found. Add them by hand with “+ Pose at playhead”.', 5000);
  } catch (e) {
    if (e.name === 'AbortError') toast('Analysis cancelled.');
    else { console.error(e); toast(`Analysis failed: ${e.message}`, 7000); }
  } finally {
    st.analysing = null; prog.hidden = true; $('#analyseBtn').disabled = false;
  }
}

// ---------- pose picker ----------
let pickCb = null, pickSeg = null;
function openPicker(seg, cb) {
  pickSeg = seg;
  pickCb = cb || (id => confirmSeg(seg, id));
  $('#pickerTitle').textContent = seg ? `Which pose is this? (${fmt(seg.start)}–${fmt(seg.end)})` : 'Choose a pose';
  const sugg = (seg?.alts || []).filter(a => lib.get(a.id)).slice(0, 4);
  $('#pickSugg').innerHTML = sugg.map(a => `<button type="button" data-id="${a.id}"><b>${esc(lib.get(a.id).sanskrit)}</b> ${Math.round(a.conf * 100)}%</button>`).join('');
  $('#pickSearch').value = '';
  $('#newSanskrit').value = ''; $('#newEnglish').value = '';
  $('#newPoseBox').open = false;
  renderPickList();
  if (seg) { select(seg); srcV.pause(); }
  $('#picker').showModal();
  $('#pickSearch').focus();
}
function renderPickList() {
  const q = $('#pickSearch').value.trim().toLowerCase();
  const list = lib.poses.filter(p => !q || `${p.sanskrit} ${p.en} ${p.category}`.toLowerCase().includes(q));
  $('#pickList').innerHTML = list.map((p, i) => `<li data-id="${p.id}" class="${i === 0 && q ? 'hl' : ''}"><b>${esc(p.sanskrit)}</b><small>${esc(p.en)}</small></li>`).join('')
    || '<li class="fine">No match — add it below.</li>';
  if (!list.length && q) { $('#newPoseBox').open = true; if (!$('#newEnglish').value) $('#newSanskrit').value = $('#pickSearch').value; }
}
function pick(id) { const cb = pickCb; pickCb = null; $('#picker').close(); cb?.(id); }

// ---------- reel / export ----------
function setFormat(f) {
  S.format = f; persist();
  $$('[data-format]').forEach(b => b.classList.toggle('on', b.dataset.format === f));
  $('#reelOpts').hidden = f !== 'reel'; $('#fullOpts').hidden = f !== 'full';
  $('#musicVol').value = S.vol[f].music; $('#origVol').value = S.vol[f].orig;
  sizeCanvas();
}

function renderClips() {
  const ol = $('#clipList');
  ol.innerHTML = st.clips.map((c, i) => {
    const seg = segById(c.segId), p = seg && lib.get(seg.poseId);
    return `<li data-i="${i}">
      <span>${i + 1}</span>
      <span class="nm"><i>${esc(p?.sanskrit || '—')}</i> · ${fmt(c.start)}</span>
      <button data-act="d-" title="Shorter">−</button><span>${c.dur.toFixed(1)} s</span><button data-act="d+" title="Longer">+</button>
      <button data-act="play" title="Preview">▶</button>
      <button data-act="up" title="Move up">↑</button><button data-act="down" title="Move down">↓</button>
      <button data-act="del" title="Remove">✕</button>
    </li>`;
  }).join('');
  const confirmed = st.segments.filter(s => s.status === 'confirmed').length;
  $('#clipInfo').textContent = st.clips.length
    ? `${st.clips.length} clips · ${reelLength(st.clips, S.show.endCard).toFixed(0)} s total${S.show.endCard ? ' (incl. 3 s end card)' : ''}`
    : confirmed ? `${confirmed} confirmed poses ready — press Auto-draft.` : 'Confirm poses in the Poses tab first; the reel is built from them.';
  $('#trimStart').value = fmt(st.trimStart);
  $('#trimEnd').value = fmt(st.trimEnd ?? st.duration);
}
function clipAction(i, act) {
  const c = st.clips[i], seg = segById(c.segId);
  if (act === 'del') st.clips.splice(i, 1);
  else if (act === 'up' && i > 0) [st.clips[i - 1], st.clips[i]] = [st.clips[i], st.clips[i - 1]];
  else if (act === 'down' && i < st.clips.length - 1) [st.clips[i + 1], st.clips[i]] = [st.clips[i], st.clips[i + 1]];
  else if (act === 'd-' || act === 'd+') {
    const d = act === 'd+' ? 0.5 : -0.5;
    const lo = seg ? seg.start : 0, hi = seg ? seg.end : st.duration;
    c.dur = +clamp(c.dur + d, 1, hi - lo).toFixed(2);
    c.start = +clamp(c.start - d / 2, lo, hi - c.dur).toFixed(2);
  } else if (act === 'play') { seek(c.start); st.previewStop = c.start + c.dur; srcV.play(); return; }
  renderClips(); scheduleSave();
}

async function startRender() {
  if (st.rendering) return;
  if (!st.url) return;
  const f = S.format;
  let clips;
  if (f === 'reel') {
    if (!st.clips.length) { st.clips = draftReel(st.segments, +S.reelLen, { endCard: S.show.endCard }); renderClips(); }
    if (!st.clips.length) return toast('Confirm some poses first — the reel is built from them.');
    clips = st.clips.map(c => ({ start: c.start, dur: c.dur }));
  } else {
    const a = st.trimStart || 0, b = st.trimEnd ?? st.duration;
    if (b - a < 1) return toast('Check the start and end times.');
    clips = [{ start: a, dur: b - a }];
  }
  const fast = canEncode(); // frame-accurate WebCodecs encoder; otherwise real-time recording
  const mime = fast ? 'video/mp4' : pickMime();
  const ext = mime.includes('mp4') ? 'mp4' : 'webm';
  const name = `${slug(S.title || 'theyoginim')}-${f}-${new Date().toISOString().slice(0, 10)}.${ext}`;

  // long renders stream straight to disk to avoid running out of memory
  let writable = null, savedName = null;
  if (f === 'full' && window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Video', accept: { [mime.split(';')[0]]: [`.${ext}`] } }] });
      writable = await h.createWritable();
      savedName = h.name;
    } catch (e) { if (e.name === 'AbortError') return; console.warn(e); }
  }

  srcV.pause();
  const ac = new AbortController();
  st.rendering = ac;
  const prog = $('#renProg'), bar = prog.querySelector('.bar'), lbl = prog.querySelector('.lbl');
  prog.hidden = false; bar.style.width = '0'; $('#renderBtn').disabled = true; $('#result').hidden = true;
  const total = clips.reduce((a, c) => a + c.dur, 0);
  const t0 = performance.now();
  try {
    const out = await (fast ? encodeVideo : renderVideo)({
      file: st.file, src: st.url, samples: st.samples, segments: st.segments, library: lib, format: f, clips,
      title: S.title, subtitle: S.subtitle, show: { ...S.show }, handle: S.handle, youtube: S.youtube, site: S.site,
      musicUrl: st.music !== 'none' ? st.musicUrl : null, musicVol: +S.vol[f].music, origVol: +S.vol[f].orig,
      writable, signal: ac.signal,
      onProgress: (p, note) => {
        bar.style.width = `${p * 100}%`;
        if (!note) { const left = (1 - p) * total; note = `${left > 90 ? Math.round(left / 60) + ' min' : Math.round(left) + ' s'} left`; }
        lbl.textContent = `Rendering… ${Math.round(p * 100)}% · ${note}`;
      },
    });
    const took = Math.round((performance.now() - t0) / 1000);
    if (out.saved) {
      $('#renInfo').innerHTML = `✓ Saved as <b>${esc(savedName || name)}</b> in the folder you chose (took ${took} s).`;
      toast('Saved. Your video is in the file you chose.', 6000);
      $('#renInfo').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      $('#renInfo').textContent = `✓ Rendered in ${took} s. Preview it, then click Download — it goes to your Downloads folder.`;
      const url = URL.createObjectURL(out.blob);
      $('#resultVideo').src = url;
      const a = $('#downloadLink'); a.href = url; a.download = name;
      a.textContent = `Download ${ext.toUpperCase()} (${(out.blob.size / 1e6).toFixed(0)} MB)`;
      $('#result').hidden = false;
      $('#result').scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('Done! Preview it below, then download.');
    }
    if (ext === 'webm') $('#renInfo').textContent = 'This browser can only record WebM. Instagram prefers MP4 — use an up-to-date Chrome or Edge for MP4.';
  } catch (e) {
    try { await writable?.abort(); } catch {}
    if (e.name === 'AbortError') toast('Render cancelled.');
    else { console.error(e); toast(`Render failed: ${e.message}`, 8000); }
  } finally {
    st.rendering = null; prog.hidden = true; $('#renderBtn').disabled = false;
  }
}

// ---------- library tab ----------
function renderLibrary() {
  const q = ($('#libSearch').value || '').trim().toLowerCase();
  const list = lib.poses.filter(p => !q || `${p.sanskrit} ${p.en} ${p.category}`.toLowerCase().includes(q));
  const learned = lib.poses.reduce((a, p) => a + p.samples.length, 0);
  const del = lib.deleted.length;
  $('#libInfo').innerHTML = `${lib.poses.length} poses · ${learned} learned shapes · saved in this browser`
    + (del ? ` · ${del} deleted <button class="link" type="button" data-act="restore">Restore deleted</button>` : '');
  $('#libList').innerHTML = list.map(p => `<li data-id="${p.id}">
    <div class="nm"><b>${esc(p.sanskrit)}</b><small>${esc(p.en)} · ${esc(p.category || '')}</small></div>
    ${p.samples.length ? `<span class="badge learn" title="Learned from confirmed videos">${p.samples.length} learned</span>` : ''}
    ${p.origin === 'custom' ? '<span class="badge custom">added</span>' : ''}
    ${p.draft ? '<span class="badge" title="Not shown on the Yoga Poses page until it has steps">draft</span>' : ''}
    <button class="link" data-act="edit">Edit</button>
    ${p.samples.length ? '<button class="link" data-act="clear" title="Forget learned shapes">Forget</button>' : ''}
    ${p.origin === 'custom' ? '<button class="link danger" data-act="del">Delete</button>' : ''}
  </li>`).join('');
}
/** Delete a pose Merve added herself (website poses are never deleted from the app). */
function deletePose(p) {
  if (p.origin !== 'custom') return;
  const used = st.segments.filter(s => s.poseId === p.id).length;
  const msg = [`Delete ${p.sanskrit} (${p.en}), which you added yourself?`];
  if (used) msg.push(`${used} moment${used > 1 ? 's' : ''} in this video ${used > 1 ? 'are' : 'is'} labelled with it and will need a new pose.`);
  if (!confirm(msg.join('\n\n'))) return;
  lib.remove(p.id);
  for (const s of st.segments) {
    if (s.poseId !== p.id) continue;
    s.poseId = null; s.sampleId = null; s.learnedPose = null; s.conf = 0;
    if (s.status === 'confirmed') s.status = 'suggested';
    suggest(s, lib.poses);
  }
  const confirmedIds = new Set(st.segments.filter(s => s.status === 'confirmed').map(s => s.id));
  st.clips = st.clips.filter(c => confirmedIds.has(c.segId));
  refreshSuggestions(st.segments, lib.poses);
  renderAll(); scheduleSave();
  toast(`Deleted ${p.sanskrit}.`);
}
let editId = null;
function openPoseEdit(p) {
  editId = p?.id ?? null;
  $('#peSanskrit').value = p?.sanskrit || ''; $('#peEnglish').value = p?.en || ''; $('#peCategory').value = p?.category || 'standing';
  $('#poseEdit').showModal();
}

function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- settings ↔ UI ----------
function applySettingsToUI() {
  $('#fpsSel').value = String(S.fps);
  $('#reelLen').value = String(S.reelLen);
  $('#titleIn').value = S.title; $('#subIn').value = S.subtitle;
  $('#handleIn').value = S.handle; $('#ytIn').value = S.youtube; $('#siteIn').value = S.site;
  $$('[data-show]').forEach(c => (c.checked = !!S.show[c.dataset.show]));
  $('#skelChk').checked = S.skeleton;
  setFormat(S.format);
}

// ---------- events ----------
function bindUI() {
  const fi = $('#fileInput');
  $('#openBtn').onclick = $('#dropBtn').onclick = () => fi.click();
  fi.onchange = () => { openFile(fi.files[0]); fi.value = ''; };
  const stage = $('.stage'), drop = $('#drop');
  stage.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  stage.addEventListener('dragleave', () => drop.classList.remove('over'));
  stage.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); const f = [...e.dataTransfer.files].find(x => x.type.startsWith('video/')); if (f) openFile(f); });

  $$('.tab').forEach(b => (b.onclick = () => {
    $$('.tab').forEach(x => x.classList.toggle('active', x === b));
    $$('.tabpane').forEach(p => (p.hidden = p.id !== `tab-${b.dataset.tab}`));
  }));

  $('#playBtn').onclick = () => { st.previewStop = null; srcV.paused ? srcV.play() : srcV.pause(); };
  const scrub = $('#scrub');
  scrub.oninput = () => { scrubbing = true; seek((scrub.value / 1000) * st.duration); };
  scrub.onchange = () => (scrubbing = false);
  $$('[data-format]').forEach(b => (b.onclick = () => setFormat(b.dataset.format)));
  $('#skelChk').onchange = e => { S.skeleton = e.target.checked; persist(); };
  $('#timeline').onclick = e => {
    const seg = e.target.dataset.id && segById(e.target.dataset.id);
    if (seg) return select(seg);
    const r = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * st.duration);
  };

  $('#fpsSel').onchange = e => { S.fps = +e.target.value; persist(); updateAnaInfo(); };
  $('#analyseBtn').onclick = analyse;
  $('#anaCancel').onclick = () => st.analysing?.abort();
  $('#addSegBtn').onclick = addAtPlayhead;
  $('#confirmHighBtn').onclick = () => {
    const list = st.segments.filter(s => s.status === 'suggested' && s.poseId && s.conf >= 0.7);
    if (!list.length) return toast('No suggestions at 70% or more.');
    list.forEach(s => { s.status = 'confirmed'; s.sampleId = lib.learn(s.poseId, s.feat); s.learnedPose = s.sampleId ? s.poseId : null; });
    refreshSuggestions(st.segments, lib.poses);
    changed(); toast(`Confirmed ${list.length} poses.`);
  };
  $('#segList').onclick = e => {
    const li = e.target.closest('li[data-id]'); if (!li) return;
    const seg = segById(li.dataset.id);
    const act = e.target.closest('button')?.dataset.act;
    if (act) segAction(seg, act); else select(seg);
  };

  // picker
  $('#pickSearch').oninput = renderPickList;
  $('#pickSearch').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); const li = $('#pickList li[data-id]'); if (li) pick(li.dataset.id); } };
  $('#pickList').onclick = e => { const li = e.target.closest('li[data-id]'); if (li) pick(li.dataset.id); };
  $('#pickSugg').onclick = e => { const b = e.target.closest('button[data-id]'); if (b) pick(b.dataset.id); };
  $('#newPoseAdd').onclick = () => {
    const s = $('#newSanskrit').value.trim(), en = $('#newEnglish').value.trim();
    if (!s || !en) return toast('Enter both the Sanskrit and English name.');
    const p = lib.add({ sanskrit: s, en });
    toast(`Added ${p.sanskrit} to your library.`);
    pick(p.id);
  };

  // export
  $('#reelLen').onchange = e => { S.reelLen = +e.target.value; persist(); };
  $('#draftBtn').onclick = () => {
    st.clips = draftReel(st.segments, +S.reelLen, { endCard: S.show.endCard });
    if (!st.clips.length) toast('Confirm some poses first — the reel is built from them.');
    renderClips(); scheduleSave();
  };
  $('#clipList').onclick = e => { const b = e.target.closest('button[data-act]'); if (b) clipAction(+b.closest('li').dataset.i, b.dataset.act); };
  const trim = (id, key) => ($(id).onchange = e => { const t = parseTime(e.target.value); if (t != null) st[key] = clamp(t, 0, st.duration); renderClips(); scheduleSave(); });
  trim('#trimStart', 'trimStart'); trim('#trimEnd', 'trimEnd');
  $('#trimStartNow').onclick = () => { st.trimStart = srcV.currentTime; renderClips(); scheduleSave(); };
  $('#trimEndNow').onclick = () => { st.trimEnd = srcV.currentTime; renderClips(); scheduleSave(); };
  const txt = (id, key) => ($(id).oninput = e => { S[key] = e.target.value; persist(); });
  txt('#titleIn', 'title'); txt('#subIn', 'subtitle'); txt('#handleIn', 'handle'); txt('#ytIn', 'youtube'); txt('#siteIn', 'site');
  $$('[data-show]').forEach(c => (c.onchange = () => { S.show[c.dataset.show] = c.checked; persist(); renderClips(); }));
  $('#musicSel').onchange = e => {
    const v = e.target.value;
    if (v === 'own') return $('#musicFile').click();
    st.music = v;
    if (v.startsWith('track:')) {
      const t = st.tracks[+v.slice(6)];
      st.musicUrl = `music/${t.file}`;
      $('#musicInfo').textContent = [t.artist, t.license].filter(Boolean).join(' · ');
    } else { st.musicUrl = null; $('#musicInfo').textContent = ''; }
  };
  $('#musicFile').onchange = e => {
    const f = e.target.files[0];
    if (!f) { $('#musicSel').value = st.music; return; }
    if (st.music === 'own' && st.musicUrl) URL.revokeObjectURL(st.musicUrl);
    st.music = 'own'; st.musicUrl = URL.createObjectURL(f);
    $('#musicInfo').textContent = `${f.name} — make sure you have the rights to use it.`;
  };
  $('#musicVol').oninput = e => { S.vol[S.format].music = +e.target.value; persist(); };
  $('#origVol').oninput = e => { S.vol[S.format].orig = +e.target.value; persist(); };
  $('#renderBtn').onclick = startRender;
  $('#renCancel').onclick = () => st.rendering?.abort();

  // library
  $('#libSearch').oninput = renderLibrary;
  $('#libAdd').onclick = () => openPoseEdit(null);
  $('#libList').onclick = e => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const p = lib.get(b.closest('li').dataset.id);
    if (b.dataset.act === 'edit') openPoseEdit(p);
    if (b.dataset.act === 'clear' && confirm(`Forget the ${p.samples.length} learned shapes for ${p.sanskrit}?`)) lib.clearSamples(p.id);
    if (b.dataset.act === 'del') deletePose(p);
  };
  $('#libInfo').onclick = async e => {
    if (!e.target.closest('[data-act=restore]')) return;
    const n = await lib.restoreDeleted();
    refreshSuggestions(st.segments, lib.poses); renderAll();
    toast(n ? `Restored ${n} pose${n > 1 ? 's' : ''} from the website library.` : 'Nothing to restore: poses you added yourself cannot be brought back.');
  };
  $('#poseEdit').addEventListener('close', () => {
    if ($('#poseEdit').returnValue !== 'ok') return;
    const fields = { sanskrit: $('#peSanskrit').value.trim(), en: $('#peEnglish').value.trim(), category: $('#peCategory').value.trim() || 'standing' };
    if (!fields.sanskrit || !fields.en) return toast('Both names are needed.');
    if (editId) lib.update(editId, fields); else lib.add(fields);
    renderSegList(); renderClips();
  });
  $('#libExport').onclick = () => { download('poses.json', lib.exportJSON()); toast('Exported. Replace poses.json in the theyoginim repo root with it and push to publish.', 6000); };
  $('#libImport').onclick = () => $('#libImportFile').click();
  $('#libImportFile').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try { const n = await lib.importJSON(await f.text()); refreshSuggestions(st.segments, lib.poses); renderAll(); toast(`Imported ${n} poses.`); }
    catch (err) { toast(`Import failed: ${err.message}`); }
  };
  $('#libReset').onclick = async () => {
    if (!confirm('Reset the library to the website version? Poses you added and learned shapes that were not exported will be lost.')) return;
    await lib.resetToSite(); refreshSuggestions(st.segments, lib.poses); renderAll(); toast('Library reset.');
  };

  // keyboard
  document.addEventListener('keydown', e => {
    if (!st.url || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest('input,select,textarea,dialog') || document.querySelector('dialog[open]')) return;
    const cur = st.segments.find(s => srcV.currentTime >= s.start && srcV.currentTime < s.end && s.status !== 'rejected');
    if (e.code === 'Space') { e.preventDefault(); $('#playBtn').click(); }
    else if (e.key === 'ArrowLeft') seek(srcV.currentTime - 2);
    else if (e.key === 'ArrowRight') seek(srcV.currentTime + 2);
    else if (e.key.toLowerCase() === 'c' && cur) confirmSeg(cur);
    else if (e.key.toLowerCase() === 'a') addAtPlayhead();
  });
  window.addEventListener('beforeunload', e => { if (st.rendering || st.analysing) { e.preventDefault(); e.returnValue = ''; } });
}

init();
