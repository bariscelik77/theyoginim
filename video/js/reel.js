// Auto-draft a reel from confirmed poses: the calmest seconds of each hold, in class order.
export const END_CARD = 3; // seconds

export function draftReel(segments, length, { endCard = true } = {}) {
  const segs = segments.filter(s => s.status === 'confirmed' && s.poseId).sort((a, b) => a.start - b.start);
  if (!segs.length) return [];
  const budget = Math.max(5, length - (endCard ? END_CARD : 0));
  const MIN = 2.5, MAX = 6;
  let chosen = segs;
  const maxClips = Math.floor(budget / MIN);
  if (segs.length > maxClips) {
    // keep the longest/most confident holds, spread over the class, then restore class order
    chosen = [...segs]
      .map(s => ({ s, score: (s.end - s.start) * (0.5 + (s.conf || 0.5)) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, maxClips)
      .map(x => x.s)
      .sort((a, b) => a.start - b.start);
  }
  const per = Math.min(MAX, Math.max(MIN, budget / chosen.length));
  const clips = chosen.map(s => {
    const len = Math.min(per, s.end - s.start);
    const c = s.steadyT ?? (s.start + s.end) / 2;
    const start = Math.max(s.start, Math.min(s.end - len, c - len / 2));
    return { id: `c${s.id}`, segId: s.id, start: +start.toFixed(2), dur: +len.toFixed(2) };
  });
  // hand any leftover time to clips that have room
  let left = budget - clips.reduce((a, c) => a + c.dur, 0);
  for (let pass = 0; pass < 3 && left > 0.2; pass++) {
    const room = clips.map(c => { const s = segs.find(x => x.id === c.segId); return Math.max(0, Math.min(s.end - s.start, MAX * 1.5) - c.dur); });
    const total = room.reduce((a, b) => a + b, 0);
    if (total < 0.1) break;
    clips.forEach((c, i) => {
      const add = Math.min(room[i], (left * room[i]) / total);
      const s = segs.find(x => x.id === c.segId);
      c.dur = +(c.dur + add).toFixed(2);
      c.start = +Math.max(s.start, Math.min(s.end - c.dur, c.start - add / 2)).toFixed(2);
    });
    left = budget - clips.reduce((a, c) => a + c.dur, 0);
  }
  return clips;
}

export const reelLength = (clips, endCard) => clips.reduce((a, c) => a + c.dur, 0) + (endCard ? END_CARD : 0);
