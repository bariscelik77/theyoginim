// Browser storage: pose library, projects (analysis + timeline) and settings.
import { APP, TUNING } from './config.js';
import { expandRef } from './features.js';

// ---------- tiny IndexedDB key/value ----------
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(APP.storagePrefix, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
export async function kvGet(key) {
  try {
    const d = await db();
    return await new Promise((res, rej) => { const q = d.transaction('kv').objectStore('kv').get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  } catch (e) { console.warn('storage read failed', e); return undefined; }
}
export async function kvSet(key, val) {
  try {
    const d = await db();
    await new Promise((res, rej) => { const tx = d.transaction('kv', 'readwrite'); tx.objectStore('kv').put(val, key); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  } catch (e) { console.warn('storage write failed', e); }
}
export async function kvDel(key) {
  try { const d = await db(); await new Promise(res => { const tx = d.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(key); tx.oncomplete = res; tx.onerror = res; }); } catch {}
}

// ---------- settings (small, localStorage) ----------
const SKEY = `${APP.storagePrefix}.settings`;
export function loadSettings(defaults) {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(SKEY) || '{}') }; } catch { return { ...defaults }; }
}
export function saveSettings(s) { try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch {} }

// ---------- pose library ----------
export const slug = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `pose-${Date.now()}`;

export class Library {
  constructor() { this.poses = []; this.siteVersion = null; this.listeners = new Set(); }

  async load() {
    let site = { poses: [] };
    try { site = await (await fetch(APP.posesUrl, { cache: 'no-cache' })).json(); } catch (e) { console.warn('Could not load site poses.json', e); }
    this.siteVersion = site.updated || null;
    this.meta = { ...site }; delete this.meta.poses; // categories, levels… kept as-is on export
    this.categories = site.categories || [];
    const local = await kvGet('library');
    const byId = new Map(site.poses.map(p => [p.id, { ...p, origin: 'site' }]));
    if (local?.poses) {
      for (const p of local.poses) byId.set(p.id, { ...byId.get(p.id), ...p });
      for (const id of local.deleted || []) byId.delete(id);
    }
    this.deleted = local?.deleted || [];
    this.poses = [...byId.values()];
    this.poses.forEach(p => { p.samples ||= []; p._ref = expandRef(p.ref); });
  }

  get(id) { return this.poses.find(p => p.id === id); }
  label(id) { const p = this.get(id); return p ? `${p.sanskrit} · ${p.en}` : 'Unknown pose'; }
  onChange(fn) { this.listeners.add(fn); }

  async save() {
    await kvSet('library', { poses: this.poses.map(strip), deleted: this.deleted, saved: Date.now() });
    this.listeners.forEach(fn => fn());
  }

  // New poses are drafts: hidden on the Yoga Poses page until someone writes steps (tr/en) for them.
  add({ sanskrit, en, category = 'standing' }) {
    let id = slug(sanskrit || en);
    while (this.get(id)) id += '-2';
    const p = { id, sanskrit: sanskrit.trim(), tr: '', en: en.trim(), category, level: 'beginner', draft: true, ref: null, samples: [], origin: 'custom', _ref: null };
    this.poses.push(p);
    this.save();
    return p;
  }

  update(id, fields) { Object.assign(this.get(id), fields); this.save(); }

  remove(id) {
    const p = this.get(id);
    this.poses = this.poses.filter(x => x.id !== id);
    // website poses are remembered as deleted (so they stay hidden and can be restored)
    if (p?.origin !== 'custom' && !this.deleted.includes(id)) this.deleted.push(id);
    this.save();
  }

  /** Bring back deleted website poses. Returns how many came back. */
  async restoreDeleted() {
    const before = this.poses.length;
    this.deleted = [];
    await this.save();
    await this.load();
    this.listeners.forEach(fn => fn());
    return this.poses.length - before;
  }

  /** Learn: store a confirmed body shape as a reference. Returns sample id. */
  learn(poseId, f) {
    const p = this.get(poseId);
    if (!p || !f || f.filter(v => v != null).length < 5) return null;
    const sid = `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    p.samples.push({ id: sid, f });
    if (p.samples.length > TUNING.maxSamplesPerPose) p.samples.shift();
    this.save();
    return sid;
  }
  unlearn(poseId, sid) {
    const p = this.get(poseId);
    if (!p || !sid) return;
    p.samples = p.samples.filter(s => s.id !== sid);
    this.save();
  }
  clearSamples(id) { this.get(id).samples = []; this.save(); }

  exportJSON() {
    return JSON.stringify({
      ...this.meta,
      updated: new Date().toISOString().slice(0, 10),
      poses: this.poses.map(p => { const o = strip(p); delete o.origin; return o; }),
    }, null, 2) + '\n';
  }

  async importJSON(text) {
    const data = JSON.parse(text);
    if (!Array.isArray(data.poses)) throw new Error('Not a poses.json file');
    const byId = new Map(this.poses.map(p => [p.id, p]));
    for (const p of data.poses) {
      if (!p.id || !p.sanskrit) continue;
      const cur = byId.get(p.id);
      if (cur) {
        const { samples, ...rest } = p;
        Object.assign(cur, rest, { ref: p.ref ?? cur.ref });
        const have = new Set(cur.samples.map(s => s.id));
        for (const s of p.samples || []) if (!have.has(s.id)) cur.samples.push(s);
        cur.samples = cur.samples.slice(-TUNING.maxSamplesPerPose);
      } else {
        byId.set(p.id, { ...p, samples: p.samples || [], origin: 'custom' });
      }
    }
    this.poses = [...byId.values()];
    this.poses.forEach(p => { p._ref = expandRef(p.ref); });
    this.deleted = this.deleted.filter(id => !byId.has(id));
    await this.save();
    return data.poses.length;
  }

  async resetToSite() { await kvDel('library'); await this.load(); this.listeners.forEach(fn => fn()); }
}

function strip(p) { const o = { ...p }; delete o._ref; return o; }

// ---------- projects ----------
export const projectKey = file => `project:${file.name}|${file.size}`;
export const loadProject = key => kvGet(key);
export const saveProject = (key, data) => kvSet(key, { ...data, saved: Date.now() });
