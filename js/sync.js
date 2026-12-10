'use strict';
/* Sync through a PRIVATE GitHub repository. One JSON file holds all data.
   Each record has updatedAt; deletions are kept as tombstones; two devices merge by "newest wins". */
const Sync = (() => {
  const STORES = ['exercises', 'programs', 'sessions', 'bodyweight', 'health'];
  const FILE = 'trainlog-data.json';
  let cfg = null, running = false, pending = false, timer = null;

  const api = () => (cfg && cfg.apiBase) || 'https://api.github.com';
  const gh = (path, opts = {}) => fetch(api() + path, {
    cache: 'no-store', ...opts,
    headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) },
  });
  function b64(str) {
    const bytes = new TextEncoder().encode(str); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const httpError = (res, what) => {
    const m = res.status === 401 ? 'GitHub rejected the token. It may be wrong or expired.'
      : res.status === 403 ? 'GitHub refused access (403). Check that the token has Contents: Read and write on this repository, or wait a minute if you hit a rate limit.'
      : res.status === 404 ? 'Repository not found, or the token has no access to it.'
      : `GitHub answered ${res.status} while ${what}.`;
    return new Error(m);
  };

  async function snapshot() {
    const out = {};
    for (const s of STORES) out[s] = await DB.all(s);
    out.tombstones = (await DB.getMeta('tombstones')) || {};
    return out;
  }
  function merge(local, remote) {
    const tomb = { ...((remote && remote.tombstones) || {}) };
    for (const [k, v] of Object.entries(local.tombstones || {})) tomb[k] = Math.max(tomb[k] || 0, v);
    const out = { tombstones: tomb };
    for (const s of STORES) {
      const map = new Map();
      for (const r of ((remote && remote[s]) || [])) map.set(r.id, r);
      for (const r of local[s]) { const o = map.get(r.id); if (!o || (r.updatedAt || 0) >= (o.updatedAt || 0)) map.set(r.id, r); }
      out[s] = [...map.values()].filter(r => { const t = tomb[s + ':' + r.id]; return !t || (r.updatedAt || 0) > t; });
    }
    const cutoff = Date.now() - 365 * 864e5;
    for (const k of Object.keys(tomb)) if (tomb[k] < cutoff) delete tomb[k];
    return out;
  }
  const sig = d => STORES.map(s => s + ':' + [...(d[s] || [])].map(r => r.id + '@' + (r.updatedAt || 0)).sort().join(',')).join('|') +
    '|T:' + Object.entries(d.tombstones || {}).sort().map(([k, v]) => k + '@' + v).join(',');

  async function applyLocal(local, merged) {
    let changed = false;
    for (const s of STORES) {
      const lm = new Map(local[s].map(r => [r.id, r])), mm = new Map(merged[s].map(r => [r.id, r]));
      const toPut = merged[s].filter(r => { const l = lm.get(r.id); return !l || (l.updatedAt || 0) !== (r.updatedAt || 0); });
      if (toPut.length) { await DB.putMany(s, toPut); changed = true; }
      for (const r of local[s]) if (!mm.has(r.id)) { await DB.del(s, r.id); changed = true; }
    }
    await DB.setMeta('tombstones', merged.tombstones);
    return changed;
  }

  async function fetchRemote() {
    const list = await gh(`/repos/${cfg.repo}/contents/`);
    if (list.status === 404) {
      const repo = await gh(`/repos/${cfg.repo}`); if (!repo.ok) throw httpError(repo, 'opening the repository');
      return { data: null, sha: null }; // repository exists but is empty
    }
    if (!list.ok) throw httpError(list, 'listing the repository');
    const entry = (await list.json()).find(e => e.name === FILE && e.type === 'file');
    if (!entry) return { data: null, sha: null };
    const raw = await gh(`/repos/${cfg.repo}/contents/${FILE}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
    if (!raw.ok) throw httpError(raw, 'reading the data file');
    return { data: JSON.parse(await raw.text()), sha: entry.sha };
  }
  async function push(data, sha) {
    const body = { message: 'TrainLog sync ' + new Date().toISOString(), content: b64(JSON.stringify({ app: 'trainlog', version: 2, syncedAt: Date.now(), ...data })) };
    if (sha) body.sha = sha;
    const res = await gh(`/repos/${cfg.repo}/contents/${FILE}`, { method: 'PUT', body: JSON.stringify(body) });
    if (res.status === 409 || res.status === 422) { const e = new Error('conflict'); e.conflict = true; throw e; }
    if (!res.ok) throw httpError(res, 'saving the data file');
  }
  async function once() {
    const remote = await fetchRemote();
    const local = await snapshot();
    const merged = merge(local, remote.data);
    const changed = await applyLocal(local, merged);
    if (!remote.data || sig(merged) !== sig(remote.data)) await push(merged, remote.sha);
    return changed;
  }
  // ---- Apple Health inbox: an iPhone Shortcut drops small files into health/ in the private data repo; every device reads new ones.
  const toInt = v => { const t = String(v ?? '').trim().replace(/\s/g, '').split(',')[0].replace(/\./g, ''); const n = parseInt(t, 10); return n > 0 ? n : undefined; };
  const toNum = v => { const n = parseFloat(String(v ?? '').trim().replace(',', '.')); return n > 0 ? Math.round(n * 100) / 100 : undefined; };
  function parseHealth(j, name) {
    const m = name.match(/(\d{4})-(\d{2})-(\d{2})[-_T]?(\d{2})?(\d{2})?(\d{2})?/); if (!m && !(j && j.date)) return null;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(j && j.date)) ? j.date : `${m[1]}-${m[2]}-${m[3]}`;
    const ts = m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 12), +(m[5] || 0), +(m[6] || 0)).getTime() : Date.now();
    const f = { steps: toInt(j.steps), kcal: toInt(j.kcal), exMin: toInt(j.exMin), restHr: toInt(j.restHr), kg: toNum(j.kg) };
    if (!Object.values(f).some(v => v !== undefined)) return null;
    return { date, ts, f };
  }
  async function ingestInbox() {
    const list = await gh(`/repos/${cfg.repo}/contents/health`);
    if (list.status === 404) return false;
    if (!list.ok) throw httpError(list, 'listing the health inbox');
    const entries = (await list.json()).filter(e => e.type === 'file' && /\.json$/i.test(e.name));
    const seen = new Set((await DB.getMeta('healthSeen')) || []);
    const fresh = entries.filter(e => !seen.has(e.name)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 40);
    if (!fresh.length) return false;
    const have = new Map((await DB.all('health')).map(r => [r.id, r])), bw = new Set((await DB.all('bodyweight')).map(r => r.id));
    const out = new Map(), newBw = [];
    for (const e of fresh) {
      const raw = await gh(`/repos/${cfg.repo}/contents/${e.path || 'health/' + e.name}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
      if (!raw.ok) throw httpError(raw, 'reading a health file');
      let j = null; try { j = JSON.parse(await raw.text()); } catch { }
      seen.add(e.name); const rec = j && parseHealth(j, e.name); if (!rec) continue;
      const id = 'hd_' + rec.date, old = out.get(id) || have.get(id);
      if (old && rec.ts < (old.updatedAt || 0)) continue;
      const next = { ...(old || {}), id, date: rec.date, updatedAt: rec.ts };
      for (const [k, v] of Object.entries(rec.f)) if (v !== undefined) next[k] = v;
      out.set(id, next);
      if (rec.f.kg && !bw.has('bw_' + rec.date)) { bw.add('bw_' + rec.date); newBw.push({ id: 'bw_' + rec.date, date: rec.date, kg: rec.f.kg, updatedAt: Date.now() }); }
    }
    if (out.size) await DB.putMany('health', [...out.values()]);
    if (newBw.length) await DB.putMany('bodyweight', newBw);
    await DB.setMeta('healthSeen', [...seen].slice(-4000));
    return out.size > 0;
  }
  const notify = () => { try { if (/^#\/settings/.test(location.hash)) route(); } catch { } };

  async function syncNow() {
    if (!cfg) return;
    if (!navigator.onLine) { cfg.error = 'You are offline. Sync will run when you are back online.'; return notify(); }
    if (running) { pending = true; return; }
    running = true; let changed = false; notify();
    try {
      for (let attempt = 0; ; attempt++) {
        try { try { if (await ingestInbox()) changed = true; cfg.healthError = null; } catch (he) { cfg.healthError = he.message || String(he); } changed = (await once()) || changed; break; } catch (e) { if (e.conflict && attempt < 3) continue; throw e; }
      }
      cfg.lastSync = Date.now(); cfg.error = null;
    } catch (e) { cfg.error = e.conflict ? 'Another device saved at the same moment. Try again.' : (e.message || String(e)); }
    finally {
      running = false; await DB.setMeta('sync', cfg);
      if (changed) { await load(); if (!/^#\/(workout|edit|program\/)/.test(location.hash)) route(); } else notify();
      if (pending) { pending = false; schedule(); }
    }
  }
  function schedule() { if (!cfg) return; clearTimeout(timer); timer = setTimeout(syncNow, 3000); }

  async function connect(repo, token, apiBase) {
    repo = (repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, ''); token = (token || '').trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Write the repository as owner/name, for example anna/trainlog-data.');
    if (!token) throw new Error('Paste the token first.');
    cfg = { repo, token, apiBase: apiBase || undefined, lastSync: null, error: null };
    const res = await gh(`/repos/${repo}`);
    if (!res.ok) { cfg = null; throw httpError(res, 'checking the repository'); }
    const info = await res.json();
    if (!info.private) { cfg = null; throw new Error('This repository is PUBLIC. Your training data would be visible to everyone. Create a private repository and use that one.'); }
    if (info.permissions && info.permissions.push === false) { cfg = null; throw new Error('The token can only read this repository. Give it Contents: Read and write.'); }
    await DB.setMeta('sync', cfg);
    await syncNow();
    if (cfg && cfg.error) { const m = cfg.error; throw new Error(m); }
  }
  async function disconnect() { cfg = null; clearTimeout(timer); await DB.delMeta('sync'); }
  async function init() { cfg = (await DB.getMeta('sync')) || null; }
  const status = () => ({ connected: !!cfg, repo: cfg && cfg.repo, lastSync: cfg && cfg.lastSync, error: cfg && cfg.error, running });
  function maybeSync() { if (cfg && !running && (!cfg.lastSync || Date.now() - cfg.lastSync > 60000)) syncNow(); }
  return { init, connect, disconnect, syncNow, schedule, status, maybeSync, merge, snapshot, healthError: () => cfg && cfg.healthError };
})();
