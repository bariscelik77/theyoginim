// Drawing: video framing (crop / fit) and TheyoginiM-styled overlays on a canvas.
import { APP, COLORS } from './config.js';

const SERIF = '"Cormorant Garamond", Georgia, serif';
const SANS = '"Jost", system-ui, sans-serif';
let bgCanvas = null;

export async function loadFonts() {
  try {
    await Promise.all([
      document.fonts.load(`italic 500 80px ${SERIF}`),
      document.fonts.load(`600 80px ${SERIF}`),
      document.fonts.load(`500 80px ${SERIF}`),
      document.fonts.load(`400 40px ${SANS}`),
      document.fonts.load(`300 40px ${SANS}`),
    ]);
  } catch {}
}

/**
 * Draws the video frame into W×H. Narrower output (vertical from landscape) = cover crop following focusX.
 * Wider output (landscape from portrait) = blurred background + contained frame.
 * Returns the mapping {sx,sy,sw,sh,dx,dy,dw,dh} for drawing landmarks.
 */
export function drawVideo(ctx, video, W, H, focusX = 0.5) {
  // accepts a <video> or a canvas holding a decoded frame
  const vw = video.videoWidth ?? video.width, vh = video.videoHeight ?? video.height;
  if (!vw || !vh) { ctx.fillStyle = COLORS.ink; ctx.fillRect(0, 0, W, H); return null; }
  const A = W / H, a = vw / vh;
  if (Math.abs(A - a) / A < 0.04) {
    ctx.drawImage(video, 0, 0, W, H);
    return { sx: 0, sy: 0, sw: vw, sh: vh, dx: 0, dy: 0, dw: W, dh: H };
  }
  if (A < a) {
    const sw = vh * A;
    const sx = Math.max(0, Math.min(vw - sw, focusX * vw - sw / 2));
    ctx.drawImage(video, sx, 0, sw, vh, 0, 0, W, H);
    return { sx, sy: 0, sw, sh: vh, dx: 0, dy: 0, dw: W, dh: H };
  }
  // narrower source in wider output: blurred fill behind. Blurring a tiny copy and scaling it up
  // looks the same as blurring the full frame and is ~50× cheaper.
  const sh = vw / A, sy = (vh - sh) / 2;
  const sw = 96, shh = Math.max(1, Math.round(sw / A));
  if (!bgCanvas) bgCanvas = document.createElement('canvas');
  if (bgCanvas.width !== sw || bgCanvas.height !== shh) { bgCanvas.width = sw; bgCanvas.height = shh; }
  const b = bgCanvas.getContext('2d');
  b.filter = 'blur(2px) brightness(0.75)';
  b.drawImage(video, 0, sy, vw, sh, -4, -4, sw + 8, shh + 8);
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bgCanvas, 0, 0, W, H);
  ctx.restore();
  const dh = H, dw = H * a, dx = (W - dw) / 2;
  ctx.drawImage(video, dx, 0, dw, dh);
  return { sx: 0, sy: 0, sw: vw, sh: vh, dx, dy: 0, dw, dh };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function fitText(ctx, text, font, size, maxW) {
  let s = size;
  ctx.font = font.replace('{s}', s);
  while (s > 10 && ctx.measureText(text).width > maxW) { s -= 2; ctx.font = font.replace('{s}', s); }
  return s;
}

/** "The yogini M" wordmark, matching the site logo (yogini in italic clay). */
export function drawWordmark(ctx, x, y, size, color = COLORS.cream, align = 'left', shadow = true) {
  const { pre, mid, post } = APP.brand;
  const f1 = `600 ${size}px ${SERIF}`, f2 = `italic 500 ${size}px ${SERIF}`;
  ctx.font = f1; const w1 = ctx.measureText(pre).width, w3 = ctx.measureText(post).width;
  ctx.font = f2; const w2 = ctx.measureText(mid).width;
  const total = w1 + w2 + w3;
  let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  ctx.save();
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  if (shadow) { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = size * 0.25; }
  ctx.fillStyle = color; ctx.font = f1; ctx.fillText(pre, cx, y); cx += w1;
  ctx.fillStyle = COLORS.clay; ctx.font = f2; ctx.fillText(mid, cx, y); cx += w2;
  ctx.fillStyle = color; ctx.font = f1; ctx.fillText(post, cx, y);
  ctx.restore();
}

/** Pose card: Sanskrit (serif italic) over English (sans caps). */
export function drawPoseCard(ctx, W, H, pose, alpha) {
  if (!pose || alpha <= 0) return;
  const vertical = H > W;
  const u = (Math.min(W, H) / 1080) * (vertical ? 1.3 : 1);
  const maxW = vertical ? W * 0.88 : W * 0.46;
  ctx.save();
  ctx.globalAlpha = alpha;
  const sSize = fitText(ctx, pose.sanskrit, `italic 500 {s}px ${SERIF}`, Math.round(64 * u), maxW - 90 * u);
  ctx.font = `italic 500 ${sSize}px ${SERIF}`;
  const w1 = ctx.measureText(pose.sanskrit).width;
  const eText = pose.en.toUpperCase();
  const eSize = fitText(ctx, eText, `400 {s}px ${SANS}`, Math.round(25 * u), maxW - 90 * u);
  ctx.font = `400 ${eSize}px ${SANS}`;
  ctx.letterSpacing = `${2.5 * u}px`;
  const w2 = ctx.measureText(eText).width;
  const pad = 34 * u, bar = 8 * u;
  const cw = Math.max(w1, w2) + pad * 2 + bar, ch = sSize * 1.05 + eSize * 1.6 + pad * 1.5;
  const x = vertical ? (W - cw) / 2 : 70 * u;
  const y = vertical ? H * 0.66 : H - ch - 70 * u;
  const slide = (1 - alpha) * 18 * u;
  ctx.translate(0, slide);
  ctx.shadowColor = 'rgba(0,0,0,.25)'; ctx.shadowBlur = 30 * u; ctx.shadowOffsetY = 8 * u;
  ctx.fillStyle = 'rgba(251,248,243,0.92)';
  roundRect(ctx, x, y, cw, ch, 18 * u); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = COLORS.sage;
  roundRect(ctx, x, y, bar + 10 * u, ch, 18 * u); ctx.fill();
  ctx.fillStyle = 'rgba(251,248,243,0.92)'; ctx.fillRect(x + bar, y, 12 * u, ch);
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.ink; ctx.font = `italic 500 ${sSize}px ${SERIF}`; ctx.letterSpacing = '0px';
  ctx.fillText(pose.sanskrit, x + bar + pad, y + pad * 0.75);
  ctx.fillStyle = COLORS.sageD; ctx.font = `400 ${eSize}px ${SANS}`; ctx.letterSpacing = `${2.5 * u}px`;
  ctx.fillText(eText, x + bar + pad, y + pad * 0.75 + sSize * 1.12);
  ctx.restore();
}

/** Small corner wordmark during the whole video. */
export function drawCornerMark(ctx, W, H) {
  const u = Math.min(W, H) / 1080;
  const vertical = H > W;
  drawWordmark(ctx, vertical ? W / 2 : W - 60 * u, vertical ? 150 * u : 90 * u, Math.round(46 * u), COLORS.cream, vertical ? 'center' : 'right');
}

/** Opening title over the first seconds. */
export function drawTitle(ctx, W, H, title, subtitle, alpha) {
  if (alpha <= 0 || (!title && !subtitle)) return;
  const u = Math.min(W, H) / 1080;
  ctx.save();
  ctx.globalAlpha = alpha;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(47,42,37,0.15)'); g.addColorStop(0.5, 'rgba(47,42,37,0.55)'); g.addColorStop(1, 'rgba(47,42,37,0.15)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 20 * u;
  const maxW = W * 0.86;
  if (title) {
    const s = fitText(ctx, title, `500 {s}px ${SERIF}`, Math.round(110 * u), maxW);
    ctx.fillStyle = COLORS.cream; ctx.font = `500 ${s}px ${SERIF}`;
    ctx.fillText(title, W / 2, H / 2 - 20 * u);
  }
  if (subtitle) {
    const t = subtitle.toUpperCase();
    ctx.letterSpacing = `${5 * u}px`;
    const s = fitText(ctx, t, `300 {s}px ${SANS}`, Math.round(30 * u), maxW);
    ctx.fillStyle = COLORS.sand; ctx.font = `300 ${s}px ${SANS}`;
    ctx.fillText(t, W / 2, H / 2 + 75 * u);
  }
  ctx.restore();
}

/** Closing card: brand, handle, site. Drawn over a dimmed last frame. */
export function drawEndCard(ctx, W, H, alpha, handle, site, youtube) {
  if (alpha <= 0) return;
  const u = Math.min(W, H) / 1080;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = COLORS.sand; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = COLORS.line; ctx.lineWidth = 2 * u;
  const m = 50 * u; ctx.strokeRect(m, m, W - 2 * m, H - 2 * m);
  drawWordmark(ctx, W / 2, H / 2 - 10 * u, Math.round(150 * u), COLORS.ink, 'center', false);
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.sageD; ctx.font = `400 ${Math.round(40 * u)}px ${SANS}`; ctx.letterSpacing = `${2 * u}px`;
  const social = [handle && `Instagram ${handle}`, youtube && `YouTube ${youtube}`].filter(Boolean);
  let y = H / 2 + 50 * u;
  for (const line of social) { ctx.fillText(line, W / 2, y); y += 56 * u; }
  ctx.fillStyle = COLORS.muted; ctx.font = `300 ${Math.round(28 * u)}px ${SANS}`; ctx.letterSpacing = '0px';
  if (site) ctx.fillText(site, W / 2, y + 10 * u);
  ctx.restore();
}

/** Skeleton for the editor preview (never rendered into exports). */
export function drawSkeleton(ctx, sample, map, vw, vh, bones) {
  if (!sample?.p || !map) return;
  const P = sample.p.map(([x, y, v]) => [map.dx + ((x * vw - map.sx) / map.sw) * map.dw, map.dy + ((y * vh - map.sy) / map.sh) * map.dh, v]);
  ctx.save();
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(138,154,123,.9)'; ctx.fillStyle = COLORS.clay;
  for (const [a, b] of bones) { if (!P[a][2] || !P[b][2]) continue; ctx.beginPath(); ctx.moveTo(P[a][0], P[a][1]); ctx.lineTo(P[b][0], P[b][1]); ctx.stroke(); }
  for (const p of P) if (p[2]) { ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill(); }
  ctx.restore();
}

/** Fade helper: 0→1→0 across [a,b] with `f` seconds ramps. */
export const fadeIn = (t, a, b, f) => Math.max(0, Math.min(1, (t - a) / f, (b - t) / f));
