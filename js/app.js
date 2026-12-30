'use strict';
/* TrainLog: vanilla JS, no build step. Data lives in IndexedDB on this device.
   Entities: exercises {id,name,kind,muscle,...}, programs {id,name,workouts[{id,name,items[]}]},
   sessions {id,date,programName,workoutName,sets[{exerciseId,set,reps,weight,rir,time}],note,difficulty,durationMin}. */

const S = { exercises: new Map(), programs: [], sessions: [], bw: [], byEx: new Map(), active: null, lastExport: null, settings: { rest: 90, sound: true, vibrate: true, step: 2.5, bar: 20, plates: '25,20,15,10,5,2.5,1.25', theme: 'auto', accent: 'mint' }, edit: null };
const $ = s => document.querySelector(s);
const view = $('#view');

// ---------- helpers
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 24) : String(Date.now()) + Math.random().toString(16).slice(2, 10));
const parseNum = v => { const n = parseFloat(String(v).trim().replace(',', '.')); return Number.isFinite(n) ? n : null; };
const fmt = n => n == null ? '–' : (Math.round(n * 100) / 100).toString();
const fmtVol = n => Math.round(n).toLocaleString('en-GB');
const D = iso => new Date(iso);
const fmtDate = iso => D(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fmtShort = iso => D(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' });
const localIso = (d = new Date()) => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
const e1rm = (w, r) => (w > 0 && r > 0 && r <= 12) ? w * (1 + r / 30) : 0; // Epley estimate, app-calculated
const exName = id => S.exercises.get(id)?.name || 'Unknown exercise';
// warm-up sets: new sessions store st.warm; older (imported) ones are matched against the program: an exercise that sits in a Warm-up section of that workout.
const warmCache = new Map();
function warmIds(s) {
  const key = (s.programId || '') + '|' + (s.workoutId || ''); if (warmCache.has(key)) return warmCache.get(key);
  const ids = new Set(), w = S.programs.find(p => p.id === s.programId)?.workouts.find(x => x.id === s.workoutId);
  if (w) { const warm = w.items.filter(i => /warm/i.test(i.section || '')).map(i => i.exerciseId); for (const id of warm) if (!w.items.some(i => i.exerciseId === id && !/warm/i.test(i.section || ''))) ids.add(id); }
  warmCache.set(key, ids); return ids;
}
const isWarm = (s, st) => st.warm !== undefined ? !!st.warm : warmIds(s).has(st.exerciseId);
const workSets = s => S.settings.countWarm ? s.sets : s.sets.filter(st => !isWarm(s, st));
const volOf = sets => sets.reduce((a, s) => a + ((s.reps && s.weight) ? s.reps * s.weight : 0), 0);
const setText = (s, kind) => kind === 'time'
  ? `${s.time ?? '–'} s${s.weight ? ' × ' + fmt(s.weight) + ' kg' : ''}`
  : `${s.weight != null ? fmt(s.weight) : '–'} kg × ${s.reps ?? '–'}${s.rir != null ? ' <span class="muted">RIR ' + s.rir + '</span>' : ''}`;

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600);
}
function modal(html) { const m = $('#modal'); m.innerHTML = `<div class="sheet">${html}</div>`; m.hidden = false; }
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

// ---------- data
async function load() {
  const [ex, pr, se, bw] = await Promise.all([DB.all('exercises'), DB.all('programs'), DB.all('sessions'), DB.all('bodyweight')]);
  S.bw = bw.sort((a, b) => a.date.localeCompare(b.date));
  S.health = (await DB.all('health')).sort((a, b) => a.date.localeCompare(b.date));
  S.settings = { rest: 90, sound: true, vibrate: true, step: 2.5, theme: 'auto', accent: 'mint', countWarm: false, scheme: 'mint', bgStops: [], bgAng: 160, cAcc: null, cBar: null, cTab: null, bgDim: 35, glass: 0, glassBlur: 16, liveWp: false, ...((await DB.getMeta('settings')) || {}) };
  if (S.settings.cBg && !S.settings.bgStops?.length) S.settings.bgStops = [S.settings.cBg]; delete S.settings.cBg;
  S.bgimg = (await DB.getMeta('bgimage')) || null;
  S.exercises = new Map(ex.map(e => [e.id, e]));
  S.programs = pr.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  S.sessions = se.sort((a, b) => b.date.localeCompare(a.date));
  S.active = (await DB.getMeta('active')) || null;
  S.lastExport = (await DB.getMeta('lastExport')) || null;
  buildIndex();
}
function buildIndex() {
  S.byEx = new Map();
  for (const s of S.sessions) {
    const groups = new Map();
    for (const st of s.sets) { if (!groups.has(st.exerciseId)) groups.set(st.exerciseId, []); groups.get(st.exerciseId).push(st); }
    for (const [id, sets] of groups) {
      if (!S.byEx.has(id)) S.byEx.set(id, { sessions: [], topWeight: 0, bestE1rm: 0, totalSets: 0 });
      const r = S.byEx.get(id);
      r.sessions.push({ session: s, sets });
      r.totalSets += sets.length;
      for (const st of sets) {
        if (st.weight > 0 && st.weight >= r.topWeight) { r.topWeight = st.weight; r.topWeightDate = s.date; }
        const e = e1rm(st.weight, st.reps);
        if (e > 0 && e >= r.bestE1rm - 1e-9) { r.bestE1rm = Math.max(r.bestE1rm, e); r.bestE1rmDate = s.date; }
        if (st.time > (r.bestTime || 0)) r.bestTime = st.time;
      }
    }
  }
}
function sessionPRs(s) {
  const prs = [];
  const groups = new Map();
  for (const st of s.sets) { if (!groups.has(st.exerciseId)) groups.set(st.exerciseId, []); groups.get(st.exerciseId).push(st); }
  for (const [id, sets] of groups) {
    let pw = 0, pe = 0;
    for (const o of (S.byEx.get(id)?.sessions || [])) {
      if (o.session.date >= s.date) continue;
      for (const st of o.sets) { pw = Math.max(pw, st.weight || 0); pe = Math.max(pe, e1rm(st.weight, st.reps)); }
    }
    if (pw === 0) continue; // first time with this exercise: no earlier record to beat
    const w = Math.max(...sets.map(x => x.weight || 0)), e = Math.max(...sets.map(x => e1rm(x.weight, x.reps)));
    if (w > pw) prs.push({ id, type: 'Weight', value: w, prev: pw });
    if (e > pe + 0.05) prs.push({ id, type: 'Est. 1RM', value: e, prev: pe });
  }
  return prs;
}
const STORE_NAMES = ['exercises', 'programs', 'sessions', 'bodyweight'];
async function saveRec(store, rec) { rec.updatedAt = Date.now(); await DB.put(store, rec); Sync.schedule(); }
async function delRec(store, id) {
  await DB.del(store, id);
  const t = (await DB.getMeta('tombstones')) || {}; t[store + ':' + id] = Date.now(); await DB.setMeta('tombstones', t); Sync.schedule();
}
const saveActive = () => S.active ? DB.setMeta('active', S.active) : DB.delMeta('active');

// ---------- active workout

// ---------- sections and supersets
// Item fields: section ('Warm Up' | '' working | 'Support'), ssNext (true = superset with the next exercise).
// HubFit imports mark supersets by a section called "Superset"; that is still understood until the program is opened in the editor.
const secKind = x => /warm/i.test(x.section || '') ? 'warm' : /support/i.test(x.section || '') ? 'support' : 'work';
const isLegacySS = x => !!x.superset || /superset/i.test(x.section || '');
const secOrder = x => ({ warm: 0, work: 1, support: 2 })[secKind(x)];
function fixLinks(items) { items.forEach((x, i) => { if (x.ssNext && !(items[i + 1] && items[i + 1].section === x.section)) x.ssNext = false; }); }
function normProgram(p) {
  let changed = false;
  for (const w of p.workouts) {
    const it = w.items;
    for (let i = 0; i < it.length;) {
      if (!isLegacySS(it[i]) || it[i].ssNext) { i++; continue; }
      let e = i; while (e + 1 < it.length && isLegacySS(it[e + 1]) && it[e + 1].section === it[i].section) e++;
      for (let k = i; k <= e; k++) { if (k < e) it[k].ssNext = true; it[k].superset = null; if (/superset/i.test(it[k].section || '')) it[k].section = ''; }
      changed = true; i = e + 1;
    }
    for (const x of it) if (!/warm|support/i.test(x.section || '') && x.section) { x.section = ''; changed = true; }
    fixLinks(it);
  }
  return changed;
}
// group exercises for display: returns an array of null or {kind,n,pos,first,last,size,col}
function groupItems(items) {
  const grp = items.map(() => null); let gn = 0;
  const inChain = i => !!items[i].ssNext || (i > 0 && !!items[i - 1].ssNext);
  for (let i = 0; i < items.length;) {
    let kind = null, e = i;
    if (items[i].ssNext) { kind = 'ss'; while (items[e].ssNext && e + 1 < items.length) e++; }
    else if (!inChain(i) && isLegacySS(items[i])) { kind = 'ss'; while (e + 1 < items.length && isLegacySS(items[e + 1]) && items[e + 1].section === items[i].section) e++; if (e === i) kind = null; }
    else if (!inChain(i) && secKind(items[i]) !== 'work') { kind = secKind(items[i]); while (e + 1 < items.length && !inChain(e + 1) && secKind(items[e + 1]) === kind && !isLegacySS(items[e + 1])) e++; }
    if (!kind) { i++; continue; }
    if (kind === 'ss') gn++;
    for (let m = i; m <= e; m++) grp[m] = { kind, n: gn, pos: m - i, first: m === i, last: m === e, size: e - i + 1, col: kind === 'ss' ? String((gn - 1) % 4) : kind };
    i = e + 1;
  }
  return grp;
}

function newItem(exerciseId, plan = {}) {
  const ex = S.exercises.get(exerciseId); const kind = ex?.kind || 'reps';
  const last = S.byEx.get(exerciseId)?.sessions[0]?.sets || [];
  const n = plan.sets || last.length || 3;
  const sets = Array.from({ length: n }, (_, i) => {
    const l = last[i] || last[last.length - 1] || {};
    return { weight: l.weight ?? null, reps: kind === 'time' ? null : (l.reps ?? null), time: kind === 'time' ? (l.time ?? null) : null, rir: l.rir ?? null, done: false };
  });
  return { exerciseId, section: plan.section || '', superset: plan.superset || null, ssNext: !!plan.ssNext, plan: { sets: plan.sets || null, reps: plan.reps || '', rest: plan.rest || '', rir: plan.rir || '', note: plan.note || '' }, sets };
}
function startWorkout(programId, workoutId) {
  const p = S.programs.find(x => x.id === programId); const w = p?.workouts.find(x => x.id === workoutId);
  S.active = { id: uid(), startedAt: Date.now(), programId: p?.id || null, workoutId: w?.id || null, programName: p?.name || '', workoutName: w?.name || 'Workout',
    note: '', difficulty: null, items: (w?.items || []).map(it => newItem(it.exerciseId, it)) };
  saveActive(); location.hash = '#/workout';
}
async function finishWorkout() {
  const a = S.active; const sets = []; const counters = {};
  for (const it of a.items) for (const st of it.sets) {
    if (!st.done) continue;
    const kind = S.exercises.get(it.exerciseId)?.kind || 'reps';
    if (kind === 'time' ? st.time == null : st.reps == null) continue;
    counters[it.exerciseId] = (counters[it.exerciseId] || 0) + 1;
    sets.push({ warm: secKind(it) === 'warm', exerciseId: it.exerciseId, set: counters[it.exerciseId], reps: kind === 'time' ? null : st.reps, weight: st.weight, rir: st.rir, time: kind === 'time' ? st.time : null });
  }
  const session = { id: a.id, date: localIso(new Date(a.startedAt)), programId: a.programId, workoutId: a.workoutId, programName: a.programName, workoutName: a.workoutName,
    durationMin: Math.round((Date.now() - a.startedAt) / 6000) / 10, difficulty: a.difficulty, note: a.note.trim(), sets, source: 'app' };
  await saveRec('sessions', session);
  S.active = null; await saveActive(); stopRest();
  S.sessions.push(session); S.sessions.sort((x, y) => y.date.localeCompare(x.date)); buildIndex();
  closeModal(); location.hash = '#/'; setTimeout(() => showRecap(session), 60);
}

// ---------- views
const views = {};

// ---------- plate calculator
function plateCalc(target) {
  const bar = S.settings.bar ?? 20;
  const avail = String(S.settings.plates || '25,20,15,10,5,2.5,1.25').split(/[ ,;]+/).map(parseNum).filter(x => x > 0).sort((x, y) => y - x);
  if (!(target > 0)) return { html: '<p class="muted">Type a weight to see the plates.</p>' };
  if (target < bar) return { html: `<p class="muted">That is lighter than the ${fmt(bar)} kg bar.</p>` };
  let rest = Math.round((target - bar) / 2 * 1000) / 1000; const used = [];
  for (const p of avail) { while (rest + 1e-9 >= p) { used.push(p); rest = Math.round((rest - p) * 1000) / 1000; } }
  const got = bar + used.reduce((s, x) => s + x, 0) * 2, off = Math.round((target - got) * 100) / 100;
  const stack = used.length ? used.map(p => `<span class="plate" style="--h:${Math.min(64, 26 + p * 1.6)}px">${fmt(p)}</span>`).join('') : '<span class="muted">Just the bar</span>';
  return { html: `<div class="muted">Per side</div><div class="plates">${stack}</div>
    <p class="muted">Bar ${fmt(bar)} kg + 2 × ${fmt(used.reduce((s, x) => s + x, 0))} kg = <b>${fmt(got)} kg</b>${off > 0 ? ` <span class="tag warn">${fmt(off)} kg short with your plates</span>` : ''}</p>` };
}
function openPlates(w) {
  modal(`<div class="title">Plate calculator</div><label class="field"><span>Total weight (kg)</span><input type="text" inputmode="decimal" id="pc-w" value="${w ? fmt(w) : ''}"></label><div id="pc-out">${plateCalc(w).html}</div>
    <p class="muted">Bar and plates are set in Settings.</p><button class="btn" data-act="close">Close</button>`);
}

// ---------- calendar
function calendarCard() {
  const c = S.cal || (S.cal = { y: new Date().getFullYear(), m: new Date().getMonth(), sel: null });
  const days = new Map();
  for (const s of S.sessions) { const d = D(s.date); if (d.getFullYear() === c.y && d.getMonth() === c.m) { const k = d.getDate(); (days.get(k) || days.set(k, []).get(k)).push(s); } }
  const first = new Date(c.y, c.m, 1), lead = (first.getDay() + 6) % 7, n = new Date(c.y, c.m + 1, 0).getDate();
  const today = new Date(), isNow = today.getFullYear() === c.y && today.getMonth() === c.m;
  let cells = ''; for (let i = 0; i < lead; i++) cells += '<span></span>';
  for (let d = 1; d <= n; d++) {
    const has = days.has(d), cls = ['cal-d', has ? 'has' : '', isNow && today.getDate() === d ? 'today' : '', c.sel === d ? 'sel' : ''].join(' ');
    cells += has ? `<button class="${cls}" data-act="cal-day" data-d="${d}">${d}</button>` : `<span class="${cls}">${d}</span>`;
  }
  const label = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const count = [...days.values()].reduce((x, l) => x + l.length, 0);
  const sel = c.sel && days.get(c.sel) ? days.get(c.sel).map(sessionRow).join('') : '';
  return `<div class="card cal"><div class="row" style="align-items:center"><button class="btn small" data-act="cal-nav" data-n="-1" aria-label="Previous month">‹</button><div class="grow" style="text-align:center"><b>${label}</b><div class="muted">${count} session${count === 1 ? '' : 's'}</div></div><button class="btn small" data-act="cal-nav" data-n="1" aria-label="Next month">›</button></div>
    <div class="cal-grid">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => `<small>${x}</small>`).join('')}${cells}</div>${sel ? `<div class="cal-sel">${sel}</div>` : ''}</div>`;
}

views.home = () => {
  const out = [];
  if (!S.lastExport || Date.now() - S.lastExport > 30 * 864e5)
    out.push(`<div class="banner">${S.lastExport ? 'Your last backup is over 30 days old.' : 'You have not made a backup yet.'} Open Settings and export one.</div>`);
  if (S.active) {
    const done = S.active.items.reduce((n, i) => n + i.sets.filter(s => s.done).length, 0);
    out.push(`<a class="card tap resume" href="#/workout" style="text-decoration:none;color:inherit"><div class="title">Workout in progress</div><div class="muted">${esc(S.active.workoutName)} · ${done} sets done. Tap to continue.</div></a>`);
  }
  if (!S.programs.length && !S.sessions.length) {
    out.push(`<div class="card"><div class="title">Welcome</div><p class="muted">Your data is empty. Go to Settings and import <b>trainlog-import.json</b> to load your history and programs, or start an empty workout.</p><a class="btn primary" href="#/settings" style="display:inline-block;text-decoration:none">Open Settings</a></div>`);
  }
  if (S.sessions.length) out.push(`<div class="h-side h-week">${weeklyCard(true)}</div>`);
  const last = S.sessions[0];
  let pid = S.ui?.programId || last?.programId; let prog = S.programs.find(p => p.id === pid) || S.programs[0];
  if (prog) {
    S.ui = { ...S.ui, programId: prog.id };
    const lastInProg = S.sessions.find(s => s.programId === prog.id);
    const idx = lastInProg ? prog.workouts.findIndex(w => w.id === lastInProg.workoutId) : -1;
    const next = prog.workouts.length ? (idx + 1) % prog.workouts.length : -1;
    out.push(`<section class="h-main"><h2 class="sub">Program</h2><select id="progpick" aria-label="Program">${S.programs.map(p => `<option value="${p.id}" ${p.id === prog.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`);
    out.push(`<div class="list">${prog.workouts.map((w, i) => {
      const ls = S.sessions.find(s => s.workoutId === w.id);
      return `<div class="card tap" data-act="start" data-p="${prog.id}" data-w="${w.id}"><div class="row"><div class="grow"><div class="title">${esc(w.name)} ${i === next ? '<span class="tag">Next up</span>' : ''}</div>
        <div class="muted">${w.items.length} exercises · ${ls ? 'last ' + fmtShort(ls.date) : 'not done yet'}</div></div><button class="btn small primary" tabindex="-1">Start</button></div>
        <ul class="wo-ex">${w.items.map(it => `<li>${esc(exName(it.exerciseId))}<span>${esc([it.sets, it.reps].filter(Boolean).join(' × '))}</span></li>`).join('')}</ul></div>`;
    }).join('')}</div>`);
  }
  if (!prog) out.push('<section class="h-main">');
  out.push(`<button class="btn block" data-act="start-empty">Start empty workout</button><a class="btn block" href="#/programs" style="display:block;text-align:center;text-decoration:none">Manage programs</a></section>`);
  if (S.sessions.length) {
    out.push(`<section class="h-side h-rec"><h2 class="sub">Recent</h2><div class="list">${S.sessions.slice(0, 4).map(sessionRow).join('')}</div></section>`);
  }
  return out.join('');
};
const sessionRow = s => `<a class="card tap" href="#/session/${s.id}" style="text-decoration:none;color:inherit"><div class="row"><div class="grow"><div class="title">${esc(s.workoutName)}</div>
  <div class="muted">${fmtDate(s.date)} · ${esc(s.programName)}</div></div><div class="muted mono" style="text-align:right">${workSets(s).length} sets<br>${fmtVol(volOf(workSets(s)))} kg${s.durationMin ? '<br>⏱ ' + hm(s.durationMin) : ''}</div></div></a>`;

views.history = () => {
  const q = (S.ui?.hq || '').toLowerCase();
  const list = S.sessions.filter(s => !q || (s.workoutName + ' ' + s.programName + ' ' + s.note).toLowerCase().includes(q));
  let html = calendarCard() + `<div class="hcol"><input type="search" id="hq" placeholder="Search workout, program or note" value="${esc(S.ui?.hq || '')}"><div class="muted">${list.length} of ${S.sessions.length} sessions</div>`;
  let month = '';
  for (const s of list) {
    const m = D(s.date).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    if (m !== month) { month = m; html += `<h2 class="sub">${m}</h2>`; }
    html += sessionRow(s);
  }
  return html + '</div>';
};

views.session = id => {
  const s = S.sessions.find(x => x.id === id); if (!s) return `<div class="card">Session not found.</div>`;
  const groups = new Map();
  for (const st of s.sets) { if (!groups.has(st.exerciseId)) groups.set(st.exerciseId, []); groups.get(st.exerciseId).push(st); }
  const prs = sessionPRs(s);
  let h = `<div class="card"><div class="title">${esc(s.workoutName)}</div><div class="muted">${fmtDate(s.date)}${s.programName ? ' · ' + esc(s.programName) : ''}</div>
   <div class="stat-row" style="margin-top:8px"><span class="stat"><b>${workSets(s).length}</b> sets</span><span class="stat"><b>${fmtVol(volOf(workSets(s)))}</b> kg volume</span>${s.sets.length > workSets(s).length ? `<span class="stat muted">+${s.sets.length - workSets(s).length} warm-up</span>` : ''}
   ${s.durationMin ? `<span class="stat"><b>${Math.round(s.durationMin)}</b> min</span>` : ''}${s.difficulty ? `<span class="stat">difficulty <b>${s.difficulty}</b>/5</span>` : ''}</div>
   ${s.note ? `<p style="white-space:pre-wrap;margin:10px 0 0">${esc(s.note)}</p>` : ''}</div>`;
  if (prs.length) h += `<div class="card"><div class="title">Records in this session</div>${prs.map(p => `<div>${esc(exName(p.id))}: <span class="tag">${p.type} ${fmt(p.value)} kg</span> <span class="muted">was ${fmt(p.prev)}</span></div>`).join('')}</div>`;
  for (const [eid, sets] of groups) {
    const kind = S.exercises.get(eid)?.kind;
    h += `<div class="card"><a href="#/exercise/${eid}" class="title" style="color:inherit">${esc(exName(eid))}</a><div class="setline">${sets.map(x => `<span>${setText(x, kind)}</span>`).join('')}</div></div>`;
  }
  h += `<button class="btn block" data-act="edit-session" data-id="${s.id}">Edit this session</button><button class="btn danger block" data-act="del-session" data-id="${s.id}">Delete this session</button>`;
  return h;
};

views.exercises = () => {
  const q = (S.ui?.eq || '').toLowerCase();
  const all = [...S.exercises.values()].filter(e => !q || e.name.toLowerCase().includes(q) || (e.muscle || '').toLowerCase().includes(q))
    .sort((a, b) => ((S.byEx.get(b.id)?.sessions[0]?.session.date || '').localeCompare(S.byEx.get(a.id)?.sessions[0]?.session.date || '')) || a.name.localeCompare(b.name));
  return `<div class="row" style="margin-bottom:10px"><button class="btn primary grow" data-act="ex-new">+ New exercise</button><button class="btn grow" data-act="ex-starter">Add common ones</button></div><input type="search" id="eq" placeholder="Search exercise or muscle" value="${esc(S.ui?.eq || '')}"><div class="list">${all.map(e => {
    const r = S.byEx.get(e.id);
    return `<a class="card tap" href="#/exercise/${e.id}" style="text-decoration:none;color:inherit"><div class="row"><div class="grow"><div class="title">${esc(e.name)}</div>
      <div class="muted">${esc(e.muscle || '')}${r ? ' · last ' + fmtShort(r.sessions[0].session.date) : ' · not logged'}</div></div>
      <div class="muted mono" style="text-align:right">${r ? 'top ' + fmt(r.topWeight) + ' kg<br>' + r.totalSets + ' sets' : ''}</div></div></a>`;
  }).join('')}</div>`;
};

views.exercise = id => {
  const e = S.exercises.get(id); if (!e) return `<div class="card">Exercise not found.</div>`;
  const r = S.byEx.get(id);
  let h = `<div class="card"><div class="row" style="align-items:flex-start"><div class="grow"><div class="title">${esc(e.name)}</div><div class="muted">${esc([e.muscle, e.equipment].filter(Boolean).join(' · '))}</div></div><button class="btn small" data-act="ex-edit" data-id="${e.id}">Edit</button></div><label class="field" style="margin-top:8px"><span>Muscle group (used in the weekly sets chart)</span>${muscleSelect(e.id, e.muscle)}</label>
    ${r ? `<div class="stat-row" style="margin-top:8px">${e.kind === 'time' ? `<span class="stat">best time <b>${fmt(r.bestTime || 0)}</b> s</span>` : `<span class="stat">top weight <b>${fmt(r.topWeight)}</b> kg</span><span class="stat">best est. 1RM <b>${fmt(Math.round(r.bestE1rm * 10) / 10)}</b> kg</span>`}<span class="stat"><b>${r.sessions.length}</b> sessions</span></div>` : '<p class="muted">Not logged yet.</p>'}
    ${e.notes ? `<details style="margin-top:10px"><summary>Instructions</summary><p style="white-space:pre-wrap">${esc(e.notes)}</p></details>` : ''}</div>`;
  if (r) {
    const kind = e.kind === 'time' ? 'time' : 'reps';
    const metrics = kind === 'time' ? [['time', 'Best time'], ['volume', 'Volume']] : [['weight', 'Top weight'], ['e1rm', 'Est. 1RM'], ['volume', 'Volume']];
    let m = S.ui?.metric; if (!metrics.some(x => x[0] === m)) m = metrics[0][0];
    const rg = S.ui?.range || 'all'; const days = RANGES[rg][1];
    const pts = exercisePoints(id, m).filter(p => !days || p.x >= Date.now() - days * 864e5);
    const unit = m === 'time' ? 's' : 'kg';
    h += `<div class="card"><div class="title" style="margin-bottom:8px">Progress</div>${btnGroup('metric', metrics, m)}<div style="height:8px"></div>${btnGroup('range', Object.entries(RANGES).map(([k, v]) => [k, v[0]]), rg)}<div style="margin-top:10px">${lineChart(pts, unit)}</div><div class="muted">${m === 'weight' ? 'Heaviest set per session.' : m === 'e1rm' ? 'Best estimated 1RM per session (Epley, calculated by the app).' : m === 'time' ? 'Longest set per session.' : 'Reps × weight summed over the session.'}</div></div>`;
  }
  if (r) h += `<div class="card"><div class="scroll-x"><table><thead><tr><th>Date</th><th>Sets</th></tr></thead><tbody>${r.sessions.map(o =>
    `<tr><td style="white-space:nowrap"><a href="#/session/${o.session.id}" style="color:inherit">${fmtShort(o.session.date)}</a></td><td>${o.sets.map(x => setText(x, e.kind)).join(' · ')}</td></tr>`).join('')}</tbody></table></div></div>`;
  return h;
};

views.workout = () => {
  const a = S.active; if (!a) { location.hash = '#/'; return ''; }
  const totalSets = a.items.reduce((n, i) => n + i.sets.length, 0), doneSets = a.items.reduce((n, i) => n + i.sets.filter(x => x.done).length, 0);
  let h = `<div class="card wk-head"><input type="text" class="wk-name" id="wname" value="${esc(a.workoutName)}" aria-label="Workout name">
    <div class="chips"><span class="chip"><small>Program</small> ${esc(a.programName || 'None')}</span><span class="chip"><small>Time</small> <span id="elapsed"></span></span></div>
    <div class="prog"><div class="prog-top"><span><b id="pdone">${doneSets}</b> of ${totalSets} sets done</span><span id="ppct">${totalSets ? Math.round(doneSets / totalSets * 100) : 0}%</span></div><div class="prog-bar"><i id="pbar" style="width:${totalSets ? doneSets / totalSets * 100 : 0}%"></i></div></div></div>`;
  const grp = groupItems(a.items);
  a.items.forEach((it, i) => {
    const g = grp[i];
    const ex = S.exercises.get(it.exerciseId); const kind = ex?.kind || 'reps';
    const last = S.byEx.get(it.exerciseId)?.sessions[0];
    const dash = v => String(v).replace(/(\d)\s*-\s*(\d)/, '$1–$2');
    const chips = [it.plan.sets ? ['Sets', it.plan.sets] : null, it.plan.reps ? [kind === 'time' ? 'Sec' : 'Reps', dash(it.plan.reps)] : null, it.plan.rir ? ['RIR', dash(it.plan.rir)] : null, it.plan.rest ? ['Rest', it.plan.rest + ' s'] : null].filter(Boolean);
    const lastSets = last ? last.sets.map(x => kind === 'time' ? `${x.time ?? '–'} s` : `${x.weight != null ? fmt(x.weight) : '–'}×${x.reps ?? '–'}`).join('  ·  ') : '';
    const sg = suggest(it.exerciseId, it.plan);
    if (g?.first) h += g.kind === 'ss' ? `<div class="ss-banner" data-g="${g.col}"><b>Superset ${g.n}</b><span>${g.size} exercises, back to back, then rest</span></div>`
      : `<div class="ss-banner" data-g="${g.col}"><b>${g.kind === 'warm' ? 'Warm-up' : 'Support'}</b><span>${g.size} exercise${g.size > 1 ? 's' : ''}${g.kind === 'warm' ? ', before the main work' : ', after the main work'}</span></div>`;
    h += `<div class="card${g ? ` ss ${g.first ? 'ss-first' : ''} ${g.last ? 'ss-last' : ''}` : ''}"${g ? ` data-g="${g.col}"` : ''}><div class="ex-head"><div class="grow">
      <div class="ex-title">${g?.kind === 'ss' ? `<span class="ss-badge">${g.n}${String.fromCharCode(65 + g.pos)}</span>` : ''}<a href="#/exercise/${it.exerciseId}" style="color:inherit;text-decoration:none">${esc(exName(it.exerciseId))}</a></div></div>
      <button class="ex-x sw" data-act="swap-ex" data-i="${i}" aria-label="Swap exercise" title="Swap exercise">⇄</button><button class="ex-x" data-act="rm-ex" data-i="${i}" aria-label="Remove exercise">✕</button></div>
      <div class="ex-body">
      ${chips.length ? `<div class="chips">${chips.map(([l, v]) => `<span class="chip"><small>${l}</small> ${esc(v)}</span>`).join('')}</div>` : ''}
      ${it.plan.note ? `<div class="coach">“${esc(it.plan.note)}”</div>` : ''}
      <button class="exnote ${ex?.myNote ? 'has' : ''}" data-act="ex-note" data-id="${it.exerciseId}">${ex?.myNote ? '📝 ' + esc(ex.myNote) : '+ My note (seat, grip, settings)'}</button>
      ${last ? `<div class="lastrow"><span class="lab">Last ${fmtShort(last.session.date)}</span><span class="v">${esc(lastSets)}</span></div>` : ''}
      ${sg ? `<div class="sugg"><span class="arrow">↗</span><span class="t">Try ${esc(sg.text)}</span><button class="btn small" data-act="use-sugg" data-i="${i}">Fill sets</button><span class="why">${esc(sg.why)}</span></div>` : ''}</div>
      <div class="sets"><div class="set head"><span></span><span>kg</span><span>${kind === 'time' ? 'sec' : 'reps'}</span><span>RIR</span><span></span></div>
      ${it.sets.map((st, j) => `<div class="set ${st.done ? 'done' : ''}"><span class="n">${j + 1}</span>
        ${wcell(`data-i="${i}" data-j="${j}" data-f="weight"`, st.weight, `data-act="step" data-i="${i}" data-j="${j}"`, 'Weight set ' + (j + 1))}
        <input inputmode="decimal" data-i="${i}" data-j="${j}" data-f="${kind === 'time' ? 'time' : 'reps'}" value="${(kind === 'time' ? st.time : st.reps) ?? ''}" aria-label="${kind === 'time' ? 'Seconds' : 'Reps'} set ${j + 1}">
        <input inputmode="decimal" data-i="${i}" data-j="${j}" data-f="rir" value="${st.rir ?? ''}" aria-label="RIR set ${j + 1}">
        <button class="check" data-act="toggle" data-i="${i}" data-j="${j}" aria-label="Mark set ${j + 1} done">✓</button></div>`).join('')}</div>
      <div class="set-actions"><button class="btn small" data-act="add-set" data-i="${i}">+ Set</button>${it.sets.length > 1 ? `<button class="btn small ghost" data-act="rm-set" data-i="${i}">− Set</button>` : ''}${kind !== 'time' ? `<button class="btn small ghost" data-act="plates" data-i="${i}">Plates</button>` : ''}</div></div>`;
  });
  h += `<button class="btn block" data-act="add-ex">+ Add exercise</button>
    <div class="card"><div class="title">How did it go?</div><div class="diff" style="margin:8px 0">${[1, 2, 3, 4, 5].map(n => `<button class="btn ${a.difficulty === n ? 'on' : ''}" data-act="diff" data-n="${n}">${n}</button>`).join('')}</div>
    <div class="muted" style="margin-bottom:6px">1 = easy, 5 = very hard</div><textarea id="wnote" placeholder="Notes for this workout">${esc(a.note)}</textarea></div>
    <div class="sticky-foot"><button class="btn primary block" data-act="finish">Finish workout</button><button class="btn danger block small" data-act="discard">Discard workout</button></div>`;
  return h;
};

views.settings = () => {
  const nSets = S.sessions.reduce((n, s) => n + s.sets.length, 0);
  return `<div class="card"><div class="title">Your data (stored on this device)</div><div class="stat-row" style="margin-top:6px"><span class="stat"><b>${S.sessions.length}</b> sessions</span><span class="stat"><b>${nSets}</b> sets</span><span class="stat"><b>${S.programs.length}</b> programs</span><span class="stat"><b>${S.exercises.size}</b> exercises</span><span class="stat"><b>${S.bw.length}</b> weight entries</span></div>
    <p class="muted">Last backup: ${S.lastExport ? new Date(S.lastExport).toLocaleString('en-GB') : 'never'}</p></div>
   ${appearanceCard()}
   ${syncCard()}
   ${healthSetupCard()}
   <div class="card"><div class="title">Backup</div><p class="muted">Saves everything to one JSON file. Keep copies somewhere safe. Use the same file to move data between phone and PC.</p><button class="btn primary block" data-act="export">Export backup</button></div>
   <div class="card"><div class="title">Import</div><p class="muted"><b>Add missing</b> keeps what you have and adds anything new from the file. <b>Replace all</b> erases this device first.</p>
    <div class="row"><button class="btn grow" data-act="import" data-mode="merge">Add missing</button><button class="btn danger grow" data-act="import" data-mode="replace">Replace all</button></div></div>
   <div class="card"><div class="title">Rest timer</div><p class="muted">Starts when you tick a set. Uses the rest time from the program, or the default below.</p>
    <label class="field"><span>Default rest (seconds)</span><input type="text" inputmode="numeric" id="set-rest" value="${S.settings.rest}"></label>
    <label class="field" style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="set-warm" ${S.settings.countWarm ? 'checked' : ''} style="width:auto"><span>Count warm-up sets in volume and set totals</span></label>
    <label class="field"><span>Bar weight (kg), used by the plate calculator</span><input type="text" inputmode="decimal" id="set-bar" value="${S.settings.bar ?? 20}"></label>
    <label class="field"><span>Plates you have (kg, per side, comma separated)</span><input type="text" id="set-plates" value="${esc(S.settings.plates || '25, 20, 15, 10, 5, 2.5, 1.25')}"></label>
    <label class="field"><span>Weight step for the + and − buttons (kg)</span><input type="text" inputmode="decimal" id="set-step" value="${S.settings.step}"></label>
    <label class="check-row"><input type="checkbox" id="set-sound" ${S.settings.sound ? 'checked' : ''}> Sound at the end</label>
    <label class="check-row"><input type="checkbox" id="set-vib" ${S.settings.vibrate ? 'checked' : ''}> Vibrate at the end (not on iPhone)</label></div>
   <div class="card"><div class="title">Storage</div><p class="muted" id="persist">Ask the browser not to delete this data when space runs low.</p><button class="btn block" data-act="persist">Protect my data</button></div>
   <div class="muted" style="text-align:center">Suggestions use double progression: reach the top of the rep range, then add weight. They are calculated by the app from your last session, not by a coach.<br><br>TrainLog v35 · weights in kg · est. 1RM uses the Epley formula (calculated by the app)</div>`;
};


// ---------- charts (hand-drawn SVG, no libraries)
function niceTicks(lo, hi, n = 4) {
  if (hi === lo) { hi = lo + 1; }
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, t = [];
  for (let v = a; v <= b + step * 1e-6; v += step) t.push(Math.round(v * 1e6) / 1e6);
  return t;
}
const W = 600, H = 230, PL = 46, PR = 14, PT = 14, PB = 28;
function chartFrame(ticks, y) {
  return ticks.map(t => `<line x1="${PL}" x2="${W - PR}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="var(--line)" stroke-width="1"/><text x="${PL - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--muted)">${fmt(t)}</text>`).join('');
}
function lineChart(points, unit) {
  if (!points.length) return '<div class="muted">No data in this period.</div>';
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const ticks = niceTicks(Math.min(...ys), Math.max(...ys)); const lo = ticks[0], hi = ticks[ticks.length - 1];
  const x = v => x1 === x0 ? (PL + W - PR) / 2 : PL + (v - x0) / (x1 - x0) * (W - PL - PR);
  const y = v => PT + (hi - v) / (hi - lo) * (H - PT - PB);
  let g = chartFrame(ticks, y);
  const nx = x1 === x0 ? 1 : 5;
  for (let i = 0; i < nx; i++) {
    const t = nx === 1 ? x0 : x0 + (x1 - x0) * i / (nx - 1);
    g += `<text x="${x(t).toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 && nx > 1 ? 'start' : i === nx - 1 && nx > 1 ? 'end' : 'middle'}" font-size="11" fill="var(--muted)">${new Date(t).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })}</text>`;
  }
  if (points.length > 1) g += `<polyline fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" points="${points.map(p => x(p.x).toFixed(1) + ',' + y(p.y).toFixed(1)).join(' ')}"/>`;
  points.forEach((p, i) => {
    const last = i === points.length - 1;
    g += `<circle cx="${x(p.x).toFixed(1)}" cy="${y(p.y).toFixed(1)}" r="${last ? 5 : 3}" fill="${last ? 'var(--accent)' : 'var(--surface)'}" stroke="var(--accent)" stroke-width="2"><title>${fmtShort(new Date(p.x).toISOString())}: ${fmt(Math.round(p.y * 10) / 10)} ${unit}</title></circle>`;
  });
  const lp = points[points.length - 1];
  g += `<text x="${Math.min(x(lp.x), W - PR - 2).toFixed(1)}" y="${(y(lp.y) - 10).toFixed(1)}" text-anchor="end" font-size="12" font-weight="700" fill="var(--fg)">${fmt(Math.round(lp.y * 10) / 10)}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Chart of ${unit} over time" style="width:100%;height:auto;display:block">${g}</svg>`;
}
function barChart(items, unit) {
  const ticks = niceTicks(0, Math.max(1, ...items.map(i => i.v))); const hi = ticks[ticks.length - 1];
  const y = v => PT + (hi - v) / hi * (H - PT - PB);
  const bw = (W - PL - PR) / items.length;
  let g = chartFrame(ticks, y);
  items.forEach((it, i) => {
    const bx = PL + i * bw + bw * 0.15, h = (H - PB) - y(it.v);
    g += `<rect x="${bx.toFixed(1)}" y="${y(it.v).toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="2" fill="var(--accent)"><title>${it.label}: ${fmtVol(it.v)} ${unit}</title></rect>`;
    if (i % Math.ceil(items.length / 6) === 0) g += `<text x="${(bx + bw * 0.35).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--muted)">${it.short}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart of ${unit}" style="width:100%;height:auto;display:block">${g}</svg>`;
}
const mondayOf = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
function exercisePoints(id, metric) {
  const e = S.exercises.get(id); const r = S.byEx.get(id); if (!r) return [];
  return r.sessions.map(o => {
    let y = 0;
    if (metric === 'weight') y = Math.max(0, ...o.sets.map(s => s.weight || 0));
    else if (metric === 'e1rm') y = Math.max(0, ...o.sets.map(s => e1rm(s.weight, s.reps)));
    else if (metric === 'volume') y = volOf(o.sets);
    else if (metric === 'time') y = Math.max(0, ...o.sets.map(s => s.time || 0));
    return { x: D(o.session.date).getTime(), y };
  }).filter(p => p.y > 0).sort((a, b) => a.x - b.x);
}
const RANGES = { all: ['All', 0], y1: ['1 year', 365], m6: ['6 months', 183], m3: ['3 months', 92] };
const btnGroup = (act, opts, cur) => `<div class="row" style="flex-wrap:wrap;gap:6px">${opts.map(([k, l]) => `<button class="btn small ${cur === k ? 'primary' : ''}" data-act="${act}" data-v="${k}">${l}</button>`).join('')}</div>`;


const todayStr = () => localIso().slice(0, 10);
function bodyweightCard() {
  const rg = S.ui?.bwRange || 'all'; const days = RANGES[rg][1];
  const pts = S.bw.map(b => ({ x: new Date(b.date + 'T12:00:00').getTime(), y: b.kg })).filter(p => !days || p.x >= Date.now() - days * 864e5);
  const latest = S.bw[S.bw.length - 1];
  const prev = S.bw.length > 1 ? S.bw[S.bw.length - 2] : null;
  const diff = latest && prev ? Math.round((latest.kg - prev.kg) * 10) / 10 : null;
  return `<div class="card"><div class="title">Bodyweight</div>
    <div class="muted">${latest ? `Latest: <b>${fmt(latest.kg)} kg</b> on ${fmtShort(latest.date + 'T12:00:00')}${diff != null ? ` (${diff > 0 ? '+' : ''}${diff} kg since the entry before)` : ''}` : 'No entries yet. Add your first below.'}</div>
    <div class="bwform"><label class="field"><span>Weight (kg)</span><input type="text" inputmode="decimal" id="bwkg" placeholder="e.g. 82.5"></label>
      <label class="field"><span>Date</span><input type="date" id="bwdate" value="${todayStr()}"></label><button class="btn primary" data-act="bw-add">Save</button></div>
    ${S.bw.length ? `${btnGroup('bw-range', Object.entries(RANGES).map(([k, v]) => [k, v[0]]), rg)}<div style="margin-top:10px">${lineChart(pts, 'kg')}</div>
    <details style="margin-top:8px"><summary>All entries (${S.bw.length})</summary><div class="scroll-x"><table><tbody>${[...S.bw].reverse().map(b => `<tr><td>${fmtShort(b.date + 'T12:00:00')}</td><td>${fmt(b.kg)} kg</td><td style="text-align:right"><button class="btn small ghost danger" data-act="bw-del" data-id="${b.id}" aria-label="Delete entry">Delete</button></td></tr>`).join('')}</tbody></table></div></details>` : ''}</div>`;
}

views.progress = () => {
  if (!S.sessions.length) return bodyweightCard() + `<div class="card muted">No training data yet. Import your history or log a workout to see charts here.</div>`;
  const weekly = weeklyCard(false);
  const now = new Date(); const mon = mondayOf(now); const weeks = [];
  for (let i = 25; i >= 0; i--) { const d = new Date(mon); d.setDate(d.getDate() - 7 * i); weeks.push({ d, v: 0, n: 0 }); }
  for (const s of S.sessions) {
    const w = weeks.find(w => { const e = new Date(w.d); e.setDate(e.getDate() + 7); const t = D(s.date); return t >= w.d && t < e; });
    if (w) { w.v += volOf(workSets(s)); w.n++; }
  }
  const items = weeks.map(w => ({ v: w.v, label: 'Week of ' + fmtShort(w.d.toISOString()), short: w.d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) }));
  const last4 = weeks.slice(-4), last12 = weeks.slice(-12);
  const sum = (a, k) => a.reduce((n, w) => n + w[k], 0);
  const recent = []; 
  for (const s of S.sessions) { for (const p of sessionPRs(s)) { recent.push({ s, p }); } if (recent.length >= 40) break; }
  const recentShow = recent.slice(0, 12);
  const best = [...S.byEx.entries()].filter(([id, r]) => r.bestE1rm > 0).sort((a, b) => b[1].bestE1rm - a[1].bestE1rm).slice(0, 12);
  return weekly + muscleMapCard() + recoveryCard() + loadCard() + recentSessionsCard() + healthCard() + coachCard() + bodyweightCard() + `<div class="card wide"><div class="title">Training volume per week</div><div class="muted" style="margin-bottom:6px">kg lifted (reps × weight), last 26 weeks</div>${barChart(items, 'kg')}
    <div class="stat-row" style="margin-top:8px"><span class="stat">last 4 weeks <b>${sum(last4, 'n')}</b> sessions</span><span class="stat"><b>${(sum(last12, 'n') / 12).toFixed(1)}</b> sessions per week (12 wk avg)</span></div></div>
   ${muscleCard()}
   <section class="dsec"><h2 class="sub">Best lifts (estimated 1RM)</h2><div class="card"><div class="scroll-x"><table><thead><tr><th>Exercise</th><th>Est. 1RM</th><th>Top weight</th><th>Set on</th></tr></thead><tbody>${best.map(([id, r]) => `<tr><td><a href="#/exercise/${id}" style="color:inherit">${esc(exName(id))}</a></td><td style="white-space:nowrap">${fmt(Math.round(r.bestE1rm * 10) / 10)} kg</td><td>${fmt(r.topWeight)} kg</td><td style="white-space:nowrap">${fmtShort(r.bestE1rmDate)}</td></tr>`).join('')}</tbody></table></div>
    <div class="muted" style="margin-top:8px">Est. 1RM is calculated by the app (Epley formula, sets of 1 to 12 reps). It is not HubFit's number.</div></div>
   </section><section class="dsec"><h2 class="sub">Latest records</h2><div class="list">${recentShow.length ? recentShow.map(({ s, p }) => `<a class="card tap" href="#/session/${s.id}" style="text-decoration:none;color:inherit"><div class="row"><div class="grow"><div class="title">${esc(exName(p.id))}</div><div class="muted">${fmtDate(s.date)}</div></div><div style="text-align:right"><span class="tag">${p.type} ${fmt(Math.round(p.value * 10) / 10)} kg</span><div class="muted">was ${fmt(Math.round(p.prev * 10) / 10)}</div></div></div></a>`).join('') : '<div class="card muted">No records found.</div>'}</div></section>`;
};


// ---------- programs: list and editor
const saveProgram = prog => saveRec('programs', prog);
let progTimer;
const saveProgramSoon = prog => { clearTimeout(progTimer); progTimer = setTimeout(() => saveProgram(prog), 300); };
const curProg = () => S.programs.find(p => p.id === S.editing);
const countEx = p => p.workouts.reduce((n, w) => n + w.items.length, 0);

views.programs = () => {
  let h = `<div class="muted">Programs are your training plans. Tap one to edit it. Existing workout history is never changed by edits.</div>`;
  h += `<button class="btn primary block" data-act="new-prog">+ New program</button>`;
  h += `<div class="list">${S.programs.map(p => {
    const last = S.sessions.find(x => x.programId === p.id);
    return `<div class="card"><a href="#/program/${p.id}" style="text-decoration:none;color:inherit;display:block"><div class="title">${esc(p.name)}</div>
      <div class="muted">${p.workouts.length} workouts · ${countEx(p)} exercises · ${last ? 'last used ' + fmtShort(last.date) : 'not used yet'}</div></a>
      <div class="row" style="margin-top:10px;flex-wrap:wrap"><button class="btn small" data-act="use-prog" data-id="${p.id}">Use for training</button><button class="btn small" data-act="dup-prog" data-id="${p.id}">Duplicate</button><a class="btn small" href="#/program/${p.id}" style="text-decoration:none">Edit</a></div></div>`;
  }).join('')}</div>`;
  return h;
};

views.program = id => {
  const p = S.programs.find(x => x.id === id); if (!p) return `<div class="card">Program not found.</div>`;
  S.editing = id;
  if (normProgram(p)) saveProgramSoon(p);
  let h = `<div class="card"><label class="muted" for="pname">Program name</label><input type="text" id="pname" value="${esc(p.name)}"></div>`;
  p.workouts.forEach((w, wi) => {
    h += `<div class="card"><div class="row"><div class="grow"><input type="text" data-wn="${wi}" value="${esc(w.name)}" aria-label="Workout name"></div>
      <button class="btn small ghost" data-act="mv-w" data-w="${wi}" data-d="-1" ${wi === 0 ? 'disabled' : ''} aria-label="Move workout up">↑</button>
      <button class="btn small ghost" data-act="mv-w" data-w="${wi}" data-d="1" ${wi === p.workouts.length - 1 ? 'disabled' : ''} aria-label="Move workout down">↓</button></div>`;
    const eg = groupItems(w.items);
    w.items.forEach((it, ii) => {
      const kind = S.exercises.get(it.exerciseId)?.kind, g = eg[ii], nx = w.items[ii + 1], pv = w.items[ii - 1];
      const sameNext = nx && nx.section === it.section, samePrev = pv && pv.section === it.section;
      if (!pv || pv.section !== it.section) { const lab = { warm: 'Warm-up', work: 'Working exercises', support: 'Support' }[secKind(it)]; h += `<div class="pe-sec" data-g="${secKind(it) === 'work' ? 'x' : secKind(it)}">${lab}</div>`; }
      h += `<div class="pe-item${g?.kind === 'ss' ? ' pe-ss' : ''}"${g?.kind === 'ss' ? ` data-g="${g.col}"` : ''}><div class="row"><div class="grow title">${g?.kind === 'ss' ? `<span class="ss-badge">${g.n}${String.fromCharCode(65 + g.pos)}</span>` : ''}${esc(exName(it.exerciseId))}</div>
        <button class="btn small ghost" data-act="mv-pex" data-w="${wi}" data-i="${ii}" data-d="-1" ${!samePrev ? 'disabled' : ''} aria-label="Move up">↑</button>
        <button class="btn small ghost" data-act="mv-pex" data-w="${wi}" data-i="${ii}" data-d="1" ${!sameNext ? 'disabled' : ''} aria-label="Move down">↓</button>
        <button class="btn small ghost" data-act="rm-pex" data-w="${wi}" data-i="${ii}" aria-label="Remove exercise">✕</button></div>
        <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:6px">
        ${[['sets', 'Sets', 'numeric'], ['reps', kind === 'time' ? 'Seconds' : 'Reps', 'text'], ['rir', 'RIR', 'text'], ['rest', 'Rest s', 'numeric']].map(([f, l, m]) =>
          `<label class="muted" style="font-size:.72rem">${l}<input type="text" inputmode="${m}" data-pw="${wi}" data-pi="${ii}" data-pf="${f}" value="${esc(it[f] ?? '')}" style="text-align:center;padding:8px 4px"></label>`).join('')}</div>
        <input type="text" data-pw="${wi}" data-pi="${ii}" data-pf="note" placeholder="Note (optional)" value="${esc(it.note || '')}" style="margin-top:6px">
        <div class="row" style="margin-top:8px;flex-wrap:wrap"><label class="muted" style="font-size:.78rem;display:flex;align-items:center;gap:6px">Type <select data-pw="${wi}" data-pi="${ii}" data-psec="1" style="width:auto;padding:6px 8px"><option value="Warm Up" ${secKind(it) === 'warm' ? 'selected' : ''}>Warm-up</option><option value="" ${secKind(it) === 'work' ? 'selected' : ''}>Working</option><option value="Support" ${secKind(it) === 'support' ? 'selected' : ''}>Support</option></select></label>
        ${sameNext ? `<button class="btn small ${it.ssNext ? 'primary' : 'ghost'}" data-act="link-pex" data-w="${wi}" data-i="${ii}">${it.ssNext ? 'Superset with next ✓' : 'Superset with next'}</button>` : ''}</div></div>`;
    });
    h += `<div class="row" style="margin-top:12px;flex-wrap:wrap"><button class="btn small" data-act="add-pex" data-w="${wi}" data-sec="Warm Up">+ Warm-up</button><button class="btn small" data-act="add-pex" data-w="${wi}" data-sec="">+ Exercise</button><button class="btn small" data-act="add-pex" data-w="${wi}" data-sec="Support">+ Support</button><button class="btn small danger ghost" data-act="del-w" data-w="${wi}">Delete workout</button></div></div>`;
  });
  h += `<button class="btn block" data-act="add-w">+ Add workout</button>
    <div class="row" style="flex-wrap:wrap"><button class="btn primary grow" data-act="use-prog" data-id="${p.id}">Use for training</button><button class="btn grow" data-act="dup-prog" data-id="${p.id}">Duplicate</button></div>
    <button class="btn danger block" data-act="del-prog" data-id="${p.id}">Delete program</button>`;
  return h;
};



// ---------- PR celebration
function checkLivePR(itemIdx, setIdx) {
  const it = S.active.items[itemIdx], st = it.sets[setIdx], ex = S.exercises.get(it.exerciseId);
  if (!st || ex?.kind === 'time' || !(st.weight > 0) || !(st.reps > 0)) return null;
  let pw = 0, pe = 0;
  for (const o of (S.byEx.get(it.exerciseId)?.sessions || [])) for (const x of o.sets) { pw = Math.max(pw, x.weight || 0); pe = Math.max(pe, e1rm(x.weight, x.reps)); }
  if (pw === 0) return null; // first time with this exercise: nothing to beat
  S.active.items.forEach((o, oi) => { if (o.exerciseId !== it.exerciseId) return; o.sets.forEach((x, xj) => { if (x.done && !(oi === itemIdx && xj === setIdx)) { pw = Math.max(pw, x.weight || 0); pe = Math.max(pe, e1rm(x.weight, x.reps)); } }); });
  if (st.weight > pw) return { name: ex?.name || 'Exercise', text: `${fmt(st.weight)} kg × ${st.reps}`, sub: `Heaviest ever, was ${fmt(pw)} kg` };
  if (e1rm(st.weight, st.reps) > pe + 0.05) return { name: ex?.name || 'Exercise', text: `${fmt(st.weight)} kg × ${st.reps}`, sub: `New best estimated 1RM, ${fmt(e1rm(st.weight, st.reps))} kg` };
  return null;
}
function celebrate(pr) {
  const old = document.getElementById('prpop'); if (old) old.remove();
  const pop = document.createElement('div'); pop.id = 'prpop'; pop.className = 'pr-pop';
  pop.innerHTML = `<div class="pr-t">🏆 New PR!</div><div class="pr-n">${esc(pr.name)}</div><div class="pr-v">${esc(pr.text)}</div><div class="pr-s">${esc(pr.sub)}</div>`;
  document.body.appendChild(pop); setTimeout(() => pop.remove(), 3600);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const box = document.createElement('div'); box.className = 'confetti'; const cols = ['#ff8a3d', '#22c997', '#4c8dff', '#9b72ff', '#ff4d7d', '#ffd43b'];
    for (let k = 0; k < 36; k++) { const s = document.createElement('i'); const ang = Math.random() * Math.PI - Math.PI, d = 90 + Math.random() * 190;
      s.style.cssText = `--x:${Math.cos(ang) * d}px;--y:${Math.sin(ang) * d - 40}px;--r:${Math.random() * 720 - 360}deg;background:${cols[k % cols.length]};animation-delay:${Math.random() * 120}ms`; box.appendChild(s); }
    document.body.appendChild(box); setTimeout(() => box.remove(), 2000);
  }
  try { if (S.settings.vibrate && navigator.vibrate) navigator.vibrate([60, 40, 60, 40, 140]); } catch { }
  try { if (S.settings.sound && audioCtx) [523, 659, 784, 1046].forEach((f, k) => { const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.type = 'triangle'; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
    const t = audioCtx.currentTime + k * 0.11; g.gain.setValueAtTime(0.18, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25); o.start(t); o.stop(t + 0.27); }); } catch { }
}

// ---------- weekly summary
const hm = min => { const m = Math.round(min || 0); return m >= 60 ? Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min' : m + ' min'; };
function weekStats(mon) {
  const end = new Date(mon); end.setDate(end.getDate() + 7);
  const ss = S.sessions.filter(s => { const t = D(s.date); return t >= mon && t < end; });
  const mu = new Map(); let sets = 0, vol = 0, mins = 0, prs = [];
  for (const s of ss) {
    const ws = workSets(s); sets += ws.length; vol += volOf(ws); mins += s.durationMin || 0;
    for (const st of ws) if (st.reps > 0 || st.time > 0) { const m = S.exercises.get(st.exerciseId)?.muscle || 'No muscle set'; mu.set(m, (mu.get(m) || 0) + 1); }
    for (const p of sessionPRs(s)) prs.push(p);
  }
  return { n: ss.length, sets, vol, mins, prs, muscles: [...mu.entries()].sort((x, y) => y[1] - x[1]) };
}
const delta = (cur, prev) => !prev ? '' : (() => { const d = Math.round((cur - prev) / prev * 100); return `<span class="dl ${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}%</span>`; })();
function weeklyCard(compact) {
  const off = S.wkOff || 0, mon = mondayOf(new Date()); mon.setDate(mon.getDate() - 7 * (compact ? 0 : -off));
  const prevMon = new Date(mon); prevMon.setDate(prevMon.getDate() - 7);
  const w = weekStats(mon), p = weekStats(prevMon), end = new Date(mon); end.setDate(end.getDate() + 6);
  const label = off === 0 || compact ? 'This week' : off === -1 ? 'Last week' : `${mon.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} to ${end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  const stat = (v, l, d) => `<div class="ws"><b>${v}</b><span>${l}</span>${d || ''}</div>`;
  if (compact) return `<a class="card tap" href="#/progress" style="text-decoration:none;color:inherit"><div class="title">This week</div><div class="wgrid">${stat(w.n, w.n === 1 ? 'session' : 'sessions', delta(w.n, p.n))}${stat(fmtVol(w.vol), 'kg volume', delta(w.vol, p.vol))}${stat(w.prs.length, w.prs.length === 1 ? 'PR' : 'PRs')}</div></a>`;
  const maxM = Math.max(1, ...w.muscles.map(x => x[1]));
  return `<div class="card"><div class="row" style="align-items:center"><button class="btn small" data-act="wk-nav" data-n="-1" aria-label="Previous week">‹</button><div class="grow" style="text-align:center"><div class="title" style="margin:0">${label}</div><div class="muted">vs the week before</div></div><button class="btn small" data-act="wk-nav" data-n="1" aria-label="Next week" ${off >= 0 ? 'disabled' : ''}>›</button></div>
    ${w.n ? `<div class="wgrid" style="margin-top:12px">${stat(w.n, w.n === 1 ? 'session' : 'sessions', delta(w.n, p.n))}${stat(hm(w.mins), 'training time', delta(w.mins, p.mins))}${stat(w.sets, 'working sets', delta(w.sets, p.sets))}${stat(fmtVol(w.vol), 'kg volume', delta(w.vol, p.vol))}</div>
    ${w.prs.length ? `<div style="margin-top:12px"><b>🏆 ${w.prs.length} personal record${w.prs.length === 1 ? '' : 's'}</b><ul class="wprs">${w.prs.slice(0, 6).map(r => `<li>${esc(exName(r.id))}: ${fmt(r.value)}${r.type === 'Weight' ? ' kg' : ' kg est. 1RM'}</li>`).join('')}</ul></div>` : ''}
    ${w.muscles.length ? `<div style="margin-top:12px"><b>Sets per muscle</b><div class="bars">${w.muscles.slice(0, 8).map(([m, n]) => `<div class="bar-row"><span>${esc(m)}</span><div class="bar-track"><div class="bar-fill" style="width:${(n / maxM * 100).toFixed(0)}%"></div></div><span class="mono">${n}</span></div>`).join('')}</div></div>` : ''}`
    : `<p class="muted" style="margin:12px 0 0">No workouts logged this week.</p>`}</div>`;
}

// ---------- coach summary (text to paste into a Claude chat)
function coachText(weeks) {
  const now = new Date(), since = new Date(now.getTime() - weeks * 7 * 864e5), d10 = s => s.date.slice(0, 10);
  const ss = S.sessions.filter(s => D(s.date) >= since).sort((x, y) => x.date.localeCompare(y.date));
  const L = [];
  L.push('# My training log (exported from my own app, TrainLog)');
  L.push(`Please act as my strength coach. Period: last ${weeks} weeks (${localIso(since).slice(0, 10)} to ${localIso(now).slice(0, 10)}). Weights in kg. RIR = reps in reserve. Warm-up sets are left out of set and volume totals. "Est. 1RM" is an Epley estimate calculated by the app.`);
  L.push('Look for: plateaus, weekly sets per muscle that look too high or too low, signs of fatigue or too much volume, and suggest concrete changes for my next 4 weeks.', '');
  L.push('## What I want help with', '(write your question here)', '');
  if (!ss.length) { L.push('No sessions were logged in this period.'); return L.join('\n'); }
  const mins = ss.reduce((n, s) => n + (s.durationMin || 0), 0), progs = [...new Set(ss.map(s => s.programName).filter(Boolean))];
  L.push('## Overview', `- ${ss.length} sessions (${(ss.length / weeks).toFixed(1)} per week), average ${Math.round(mins / ss.length)} min each`, `- Program(s): ${progs.join(', ') || 'n/a'}`);
  const bw = S.bw.filter(b => D(b.date + 'T12:00:00') >= since);
  if (bw.length) L.push(`- Bodyweight: ${fmt(bw[0].kg)} kg (${bw[0].date}) to ${fmt(bw[bw.length - 1].kg)} kg (${bw[bw.length - 1].date}), ${bw.length} entries`);
  L.push('', '## Per week', 'Week starting | sessions | working sets | volume kg');
  const mon = mondayOf(now);
  for (let i = weeks - 1; i >= 0; i--) { const m = new Date(mon); m.setDate(m.getDate() - 7 * i); const w = weekStats(m); L.push(`${localIso(m).slice(0, 10)} | ${w.n} | ${w.sets} | ${fmtVol(w.vol)}`); }
  const hh = (S.health || []).filter(h => D(h.date + 'T12:00:00') >= since);
  if (hh.length) { const av = k => { const v = hh.map(x => x[k]).filter(x => x > 0); return v.length ? Math.round(v.reduce((p, q) => p + q, 0) / v.length) : 0; }; const hr = hh.filter(x => x.restHr);
    L.push('', '## Daily activity (Apple Health)', `- Average steps per day: ${fmtVol(av('steps'))} (${hh.length} days with data)`); if (av('kcal')) L.push(`- Average active energy: ${av('kcal')} kcal/day`); if (av('exMin')) L.push(`- Average exercise: ${av('exMin')} min/day`);
    if (hr.length) L.push(`- Resting heart rate: ${hr[0].restHr} bpm (${hr[0].date}) to ${hr[hr.length - 1].restHr} bpm (${hr[hr.length - 1].date})`); }
  const mu = new Map();
  for (const s of ss) for (const st of workSets(s)) if (st.reps > 0 || st.time > 0) { const m = S.exercises.get(st.exerciseId)?.muscle || 'No muscle set'; mu.set(m, (mu.get(m) || 0) + 1); }
  L.push('', '## Working sets per muscle (average per week over the period)');
  for (const [m, n] of [...mu.entries()].sort((x, y) => y[1] - x[1])) L.push(`- ${m}: ${(n / weeks).toFixed(1)}`);
  L.push('(Only the main muscle of each exercise is counted.)');
  const ex = new Map();
  for (const s of ss) {
    const per = new Map();
    for (const st of workSets(s)) { if (!per.has(st.exerciseId)) per.set(st.exerciseId, []); per.get(st.exerciseId).push(st); }
    for (const [id, sets] of per) {
      const e = ex.get(id) || { id, n: 0, sets: 0, tops: [], best1: 0, bestT: 0 }; e.n++; e.sets += sets.length;
      const reps = sets.filter(x => x.reps > 0 && x.weight >= 0);
      if (reps.length) { const top = reps.reduce((b, x) => (x.weight > b.weight || (x.weight === b.weight && x.reps > b.reps)) ? x : b); e.tops.push({ d: d10(s), top }); for (const x of reps) e.best1 = Math.max(e.best1, e2(x)); }
      else for (const x of sets) if (x.time > 0) e.bestT = Math.max(e.bestT, x.time);
      ex.set(id, e);
    }
  }
  function e2(x) { return e1rm(x.weight, x.reps); }
  const fs = x => `${x.weight > 0 ? fmt(x.weight) : 'BW'}x${x.reps}${x.rir != null && x.rir !== '' ? ' @RIR' + x.rir : ''}`;
  L.push('', '## Exercises (most sets first; top set per session = heaviest working set)');
  for (const e of [...ex.values()].sort((x, y) => y.sets - x.sets).slice(0, 14)) {
    const info = S.exercises.get(e.id), name = info?.name || 'Exercise';
    if (!e.tops.length) { L.push(`- ${name}${info?.muscle ? ' (' + info.muscle + ')' : ''}: ${e.n} sessions, ${e.sets} sets${e.bestT ? ', best time ' + e.bestT + ' s' : ''}`); continue; }
    const f = e.tops[0], l = e.tops[e.tops.length - 1];
    L.push(`- ${name}${info?.muscle ? ' (' + info.muscle + ')' : ''}: ${e.n} sessions, ${e.sets} sets. Top set ${f.d}: ${fs(f.top)} -> ${l.d}: ${fs(l.top)}${e.best1 > 0 ? `. Best est. 1RM ${fmt(Math.round(e.best1 * 10) / 10)} kg` : ' (bodyweight)'}. Last sessions: ${e.tops.slice(-3).map(t => `${t.d} ${fs(t.top)}`).join('; ')}`);
  }
  const prs = []; for (const s of ss) for (const p of sessionPRs(s)) prs.push(`${d10(s)} ${exName(p.id)}: ${p.type === 'Weight' ? fmt(p.value) + ' kg (was ' + fmt(p.prev) + ')' : fmt(Math.round(p.value * 10) / 10) + ' kg est. 1RM (was ' + fmt(Math.round(p.prev * 10) / 10) + ')'}`);
  if (prs.length) { L.push('', `## Personal records in this period (${prs.length})`); prs.slice(-15).forEach(x => L.push('- ' + x)); }
  L.push('', '## My last 2 sessions in full');
  for (const s of ss.slice(-2).reverse()) {
    L.push(`### ${d10(s)} ${s.workoutName}${s.durationMin ? ', ' + Math.round(s.durationMin) + ' min' : ''}${s.difficulty ? ', difficulty ' + s.difficulty + '/5' : ''}`);
    const g = new Map(); for (const st of workSets(s)) { if (!g.has(st.exerciseId)) g.set(st.exerciseId, []); g.get(st.exerciseId).push(st); }
    for (const [id, sets] of g) L.push(`- ${exName(id)}: ${sets.map(x => x.time > 0 && !(x.reps > 0) ? x.time + 's' : fs(x)).join(', ')}`);
    if (s.note) L.push(`Note: ${s.note}`);
  }
  return L.join('\n');
}
function coachCard() {
  const w = S.ui?.coachW || 8, txt = coachText(w);
  return `<div class="card"><div class="title">Ask my coach</div><p class="muted">Makes a text summary of your training that you paste into a Claude chat to get advice. Nothing is sent anywhere until you paste it yourself.</p>
    ${btnGroup('coachw', [[4, '4 weeks'], [8, '8 weeks'], [12, '12 weeks']], w).replace(/data-v="(\d+)"/g, 'data-v="$1"')}
    <button class="btn primary" style="width:100%;margin-top:10px" data-act="coach-open">Open in Claude with my summary</button>
    <div class="row" style="margin-top:8px"><button class="btn grow" data-act="coach-copy">Copy only</button><button class="btn grow" data-act="coach-dl">Save as .txt</button></div>
    <p class="muted" style="margin:8px 0 0;font-size:.82rem">Opens a new Claude chat with the text already filled in. Add your question and press send. The text is also copied, so you can paste it if the chat opens empty.</p>
    <details style="margin-top:10px"><summary>Preview (${txt.length.toLocaleString('en-GB')} characters)</summary><pre class="coachpre" id="coach-pre">${esc(txt)}</pre></details></div>`;
}

// ---------- muscle map (front and back figures, tap a muscle for details)
const MM_ALIAS = { 'Upper Back': 'Middle Back', 'Obliques': 'Core' };
const MM_F = {  // left half of the front view, mirrored automatically
  Traps: 'M92 42 L92 55 Q76 56 62 61 Q74 49 92 42Z',
  Shoulders: 'M58 60 Q44 62 42 78 Q42 90 50 97 Q56 80 61 66Z',
  Chest: 'M97 63 Q78 58 62 67 Q60 85 72 95 Q88 97 98 91Z',
  Biceps: 'M50 100 Q42 102 40 119 Q40 127 46 130 Q52 116 55 102Z',
  Forearms: 'M44 136 Q36 142 30 170 Q28 188 30 196 Q38 188 42 169 Q46 152 49 138Z',
  Abdominals: 'M85 101 h12 a3 3 0 0 1 3 3 v8 a3 3 0 0 1 -3 3 h-12 a3 3 0 0 1 -3 -3 v-8 a3 3 0 0 1 3 -3Z M85 119 h12 a3 3 0 0 1 3 3 v8 a3 3 0 0 1 -3 3 h-12 a3 3 0 0 1 -3 -3 v-8 a3 3 0 0 1 3 -3Z M85 137 h12 a3 3 0 0 1 3 3 v11 a3 3 0 0 1 -3 3 h-12 a3 3 0 0 1 -3 -3 v-11 a3 3 0 0 1 3 -3Z',
  Core: 'M71 100 Q64 122 68 152 Q77 142 80 130 Q80 114 79 101Z',
  Quadriceps: 'M96 206 Q80 202 66 216 Q60 252 66 286 Q80 292 90 284 Q98 252 96 206Z',
  Calves: 'M68 298 Q62 322 66 352 Q70 366 75 372 Q83 352 83 324 Q83 302 78 296Z'
};
const MM_B = {
  Traps: 'M100 43 Q84 48 62 62 Q76 78 100 104Z',
  Shoulders: 'M58 60 Q44 62 42 78 Q42 90 50 97 Q56 80 61 66Z',
  Lats: 'M97 104 Q82 84 63 90 Q61 112 73 140 Q87 136 97 122Z',
  'Middle Back': 'M98 76 Q85 74 76 84 Q84 98 98 100Z',
  'Lower Back': 'M98 126 Q87 128 81 140 Q83 154 98 156Z',
  Triceps: 'M50 100 Q42 102 40 119 Q40 127 46 130 Q52 116 55 102Z',
  Forearms: 'M44 136 Q36 142 30 170 Q28 188 30 196 Q38 188 42 169 Q46 152 49 138Z',
  Glutes: 'M98 160 Q80 156 64 170 Q60 192 72 206 Q90 206 98 198Z',
  Hamstrings: 'M96 212 Q80 208 66 220 Q60 254 68 286 Q82 292 92 284 Q98 252 96 212Z',
  Calves: 'M68 298 Q60 324 66 354 Q72 364 78 356 Q86 332 84 302 Q76 294 68 298Z'
};
const MM_BODY = 'M92 40 L92 53 Q70 56 58 62 Q44 68 40 84 L34 128 Q30 134 26 182 Q22 196 20 214 L33 216 Q36 198 38 192 Q46 156 49 140 L52 104 Q56 94 58 90 Q66 120 68 152 Q60 170 60 192 Q56 232 64 292 Q60 332 66 356 Q68 380 70 392 Q60 396 60 406 L84 406 Q86 392 85 360 Q86 332 87 296 Q92 250 95 232 Q98 214 100 204 L100 40Z';
function mmData() {
  const now = Date.now(), mon = mondayOf(new Date()).getTime(), out = new Map();
  const get = m => { if (!out.has(m)) out.set(m, { d7: 0, d28: 0, wk: Array(8).fill(0), last: 0, lastSets: 0, ses: new Map(), ex: new Map() }); return out.get(m); };
  for (const sess of S.sessions) {
    const t = D(sess.date).getTime(); if (now - t > 56 * 864e5) break;
    const wi = Math.max(0, Math.round((mon - mondayOf(new Date(t)).getTime()) / (7 * 864e5)));
    for (const st of workSets(sess)) {
      if (!(st.reps > 0 || st.time > 0)) continue;
      const ex = S.exercises.get(st.exerciseId); if (!ex) continue;
      const credits = [[ex.muscle, 1], ...(Array.isArray(ex.secondary) ? ex.secondary : []).map(m => [m, .5])];
      for (const [raw, c] of credits) {
        const m = MM_ALIAS[raw] || raw; if (!m || !(m in MM_F || m in MM_B)) continue;
        const r = get(m);
        if (now - t <= 7 * 864e5) r.d7 += c;
        if (now - t <= 28 * 864e5) { r.d28 += c; if (c === 1) r.ex.set(st.exerciseId, (r.ex.get(st.exerciseId) || 0) + 1); }
        if (wi < 8) r.wk[wi] += c;
        r.ses.set(sess.id, (r.ses.get(sess.id) || 0) + c); if (t >= r.last) { r.last = t; r.lastId = sess.id; }
      }
    }
  }
  for (const r of out.values()) r.lastSets = r.ses.get(r.lastId) || 0;
  return out;
}
function mmRecovery(r) {
  if (!r || !r.last) return null;
  const h = (Date.now() - r.last) / 36e5, need = 48 + Math.min(48, Math.max(0, r.lastSets - 4) * 6);
  return Math.min(100, Math.round(h / need * 100));
}
const mmRing = (pct, size = 56, label = '') => { const r = 22, c = 2 * Math.PI * r;
  return `<svg viewBox="0 0 56 56" width="${size}" height="${size}" role="img" aria-label="${label} ${pct ?? 'no data'}%"><circle cx="28" cy="28" r="${r}" fill="none" stroke="var(--line)" stroke-width="5"/>${pct == null ? '' : `<circle cx="28" cy="28" r="${r}" fill="none" stroke="var(--accent)" stroke-width="5" stroke-linecap="round" stroke-dasharray="${(c * pct / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 28 28)"/>`}<text x="28" y="32" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor">${pct == null ? '–' : pct}</text></svg>`; };
function muscleMapCard() {
  const data = mmData(), per = S.ui?.mmPer ? (S.ui.mmPer === 28 ? 28 : 7) : ([...data.values()].some(r => r.d7 > 0) ? 7 : 28), key = per === 7 ? 'd7' : 'd28';
  if (!data.size) return `<div class="card"><div class="title">Muscle map</div><p class="muted">Log some workouts with muscle groups set and your body map shows up here.</p></div>`;
  const val = m => data.get(m)?.[key] || 0, max = Math.max(1, ...[...data.keys()].map(val));
  const ranked = [...data.keys()].sort((a, b) => val(b) - val(a)), sel = S.ui?.mmSel && data.has(S.ui.mmSel) ? S.ui.mmSel : ranked[0];
  const reg = (m, d) => { const v = val(m), n = v / max, on = m === sel;
    const f = v > 0 ? `fill="var(--accent)" fill-opacity="${(0.2 + 0.8 * n).toFixed(2)}"` : `fill="var(--line)" fill-opacity=".35"`;
    const one = tr => `<path d="${d}" ${f} ${on ? 'stroke="var(--on-bg, #fff)" stroke-width="1.6"' : 'stroke="rgba(255,255,255,.18)" stroke-width=".6"'}${tr ? ` transform="${tr}"` : ''}/>`;
    return `<g data-act="mm-pick" data-v="${m}" role="button" aria-label="${m}, ${v} sets"><title>${m}: ${+v.toFixed(1)} sets</title>${one('')}${one('translate(200 0) scale(-1 1)')}</g>`; };
  const fig = (regs, label) => `<svg viewBox="0 0 200 410" class="mmfig" role="group" aria-label="${label}"><g fill="var(--line)" fill-opacity=".5"><ellipse cx="100" cy="24" rx="13" ry="16"/><path d="${MM_BODY}"/><path d="${MM_BODY}" transform="translate(200 0) scale(-1 1)"/></g>${Object.entries(regs).map(([m, d]) => reg(m, d)).join('')}<text x="100" y="408" text-anchor="middle" font-size="10" fill="currentColor" opacity=".6">${label}</text></svg>`;
  const r = data.get(sel), pct = mmRecovery(r), top = [...r.ex.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const days = r.last ? Math.floor((Date.now() - r.last) / 864e5) : null, wmax = Math.max(1, ...r.wk);
  const wk = [...r.wk].reverse();
  const headline = val(ranked[0]) > 0 ? `${esc(ranked[0])} worked hardest ${per === 7 ? 'in the last 7 days' : 'in the last 28 days'}.` : `No sets in the last ${per} days.`;
  return `<div class="card mm"><div class="title">Muscle map</div><div class="mm-head">${headline}</div>
    <div class="row" style="margin:8px 0 4px">${btnGroup('mm-per', [[7, '7 days'], [28, '28 days']], per)}</div>
    <div class="mm-figs">${fig(MM_F, 'Front')}${fig(MM_B, 'Back')}</div>
    <div class="mm-legend"><span>Less work</span><i></i><span>More work</span></div>
    <div class="mm-detail"><div class="row" style="align-items:center;gap:14px">${mmRing(pct, 64, 'Recovered')}<div class="grow"><div class="title" style="font-size:1.05rem">${esc(sel)}</div><div class="muted">${pct == null ? 'Not trained in the last 8 weeks.' : `Recovered about ${pct}% · last trained ${days === 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'}`}</div></div></div>
      <div class="wgrid" style="margin-top:10px"><div class="ws"><b>${+r.d7.toFixed(1)}</b><span>sets, 7 days</span></div><div class="ws"><b>${+r.d28.toFixed(1)}</b><span>sets, 28 days</span></div><div class="ws"><b>${+(r.d28 / 4).toFixed(1)}</b><span>per week (avg)</span></div></div>
      <svg viewBox="0 0 160 46" preserveAspectRatio="none" class="mmbars" role="img" aria-label="Sets per week, last 8 weeks">${wk.map((v, i) => `<rect x="${i * 20 + 3}" y="${(40 - v / wmax * 38).toFixed(1)}" width="14" height="${(Math.max(v ? 2 : 0, v / wmax * 38)).toFixed(1)}" rx="3" fill="var(--accent)" fill-opacity="${i === 7 ? 1 : .55}"/>`).join('')}<line x1="0" x2="160" y1="41" y2="41" stroke="var(--line)"/></svg>
      <div class="muted" style="font-size:.78rem;margin-top:-2px">Sets per week, last 8 weeks (this week on the right)</div>
      ${top.length ? `<div class="chips" style="margin-top:8px">${top.map(([id, n]) => `<span class="chip"><b>${n}</b> ${esc(exName(id))}</span>`).join('')}</div>` : ''}</div>
    <p class="muted" style="margin:10px 0 0;font-size:.78rem">Counts working sets (warm-ups left out). Helper muscles count as half a set. Recovery is a rough estimate from time since you last trained and how hard that session was. It is not a medical measure.</p></div>`;
}
function loadCard() {
  const days = 120, now = new Date(); now.setHours(0, 0, 0, 0); const vol = Array(days).fill(0);
  for (const sess of S.sessions) { const t = new Date(D(sess.date)); t.setHours(0, 0, 0, 0); const i = days - 1 - Math.round((now - t) / 864e5); if (i >= 0 && i < days) vol[i] += volOf(workSets(sess)); }
  if (vol.filter(Boolean).length < 4) return '';
  let fit = 0, fat = 0; const F = [], T = [];
  for (const v of vol) { fit += (v - fit) / 28; fat += (v - fat) / 7; F.push(fit); T.push(fat); }
  const n = 90, f = F.slice(-n), t = T.slice(-n), mx = Math.max(1, ...f, ...t);
  const pts = a => a.map((v, i) => `${(i / (n - 1) * 300).toFixed(1)},${(104 - v / mx * 98).toFixed(1)}`).join(' ');
  const r = fit > 0 ? fat / fit : 0, word = r > 1.35 ? 'Fatigue is high compared to your fitness. A lighter day or rest would fit.' : r < .75 ? 'You are fresh. Fatigue is low compared to your fitness.' : 'Fatigue and fitness are in balance.';
  return `<div class="card wide"><div class="title">Fitness and fatigue</div><div class="mm-head">${word}</div>
    <svg viewBox="0 0 300 110" preserveAspectRatio="none" class="loadsvg" role="img" aria-label="Fitness and fatigue, last 90 days"><line x1="0" x2="300" y1="105" y2="105" stroke="var(--line)"/><polyline points="${pts(f)}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linejoin="round"/><polyline points="${pts(t)}" fill="none" stroke="var(--fg, #222)" stroke-opacity=".7" stroke-width="1.6" stroke-dasharray="4 3" stroke-linejoin="round"/></svg>
    <div class="mm-legend" style="margin-top:6px"><span style="color:var(--accent)">● Fitness (28-day average load)</span><span style="margin-left:auto">○ Fatigue (7-day average load)</span></div>
    <p class="muted" style="margin:6px 0 0;font-size:.78rem">Calculated by TrainLog from your daily training volume (reps × weight). It is an estimate, not a medical measure.</p></div>`;
}
function recentSessionsCard() {
  const rows = S.sessions.slice(0, 10); if (!rows.length) return '';
  return `<div class="card"><div class="title">Recent sessions</div><div class="rs">${rows.map(x => { const w = workSets(x); return `<a class="rs-row" href="#/session/${x.id}"><span class="grow"><b>${esc(x.workoutName || 'Workout')}</b><small>${fmtShort(x.date)}</small></span><span>${w.length} sets</span><span>${x.durationMin ? hm(x.durationMin) : ''}</span></a>`; }).join('')}</div></div>`;
}
function recoveryCard() {
  const data = mmData(), rows = [...data.entries()].filter(([, r]) => r.last && Date.now() - r.last <= 28 * 864e5).map(([m, r]) => [m, mmRecovery(r)]).sort((a, b) => a[1] - b[1]);
  if (!rows.length) return '';
  return `<div class="card"><div class="title">Recovered right now</div><div class="muted" style="margin-bottom:8px">Estimate. Lowest first.</div><div class="rings">${rows.map(([m, p]) => `<button class="ringbtn" data-act="mm-pick" data-v="${m}">${mmRing(p, 56, m)}<span>${esc(m)}</span></button>`).join('')}</div></div>`;
}

// ---------- workout recap
function showRecap(s) {
  const ws = workSets(s), vol = volOf(ws), prs = sessionPRs(s);
  const prev = S.sessions.find(x => x.id !== s.id && x.date < s.date && (s.workoutId ? x.workoutId === s.workoutId : x.workoutName === s.workoutName));
  const pv = prev ? volOf(workSets(prev)) : 0, exCount = new Set(ws.map(x => x.exerciseId)).size;
  const dl = (c, p) => p ? ` ${delta(c, p)}` : '';
  modal(`<div class="recap"><div class="title" style="font-size:1.2rem">Workout complete 🎉</div><div class="muted">${esc(s.workoutName)}</div>
    <div class="wgrid" style="margin-top:12px"><div class="ws"><b>${hm(s.durationMin)}</b><span>duration</span>${prev?.durationMin ? delta(s.durationMin, prev.durationMin) : ''}</div><div class="ws"><b>${fmtVol(vol)}</b><span>kg volume</span>${dl(vol, pv)}</div><div class="ws"><b>${ws.length}</b><span>working sets</span></div><div class="ws"><b>${exCount}</b><span>exercises</span></div></div>
    ${prs.length ? `<div style="margin-top:12px"><b>🏆 ${prs.length} new personal record${prs.length === 1 ? '' : 's'}</b><ul class="wprs">${prs.map(r => `<li>${esc(exName(r.id))}: ${fmt(r.value)}${r.type === 'Weight' ? ' kg' : ' kg est. 1RM'} <span class="muted">(was ${fmt(r.prev)})</span></li>`).join('')}</ul></div>` : ''}
    ${prev ? `<p class="muted" style="margin:12px 0 0">Compared with ${fmtDate(prev.date)}, the last time you did this workout.</p>` : `<p class="muted" style="margin:12px 0 0">First time logged for this workout, so there is nothing to compare with yet.</p>`}
    <div class="row" style="margin-top:14px"><button class="btn primary grow" data-act="recap-done">Done</button><button class="btn grow" data-act="recap-view" data-id="${s.id}">View session</button></div></div>`);
  if (prs.length) celebrate({ name: `${prs.length} new PR${prs.length === 1 ? '' : 's'}!`, text: exName(prs[0].id), sub: 'Great session' });
}

// ---------- rest timer and screen wake lock
let audioCtx = null, restTimer = null, wakeLock = null;
function unlockAudio() { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch { } }
function beep() {
  if (S.settings.sound && audioCtx) {
    [0, 0.25, 0.5].forEach(t => { const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(audioCtx.destination);
      const now = audioCtx.currentTime + t; g.gain.setValueAtTime(0.2, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.18); o.start(now); o.stop(now + 0.2); });
  }
  if (S.settings.vibrate && navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 200]);
}
const mmss = sec => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
function startRest(sec) {
  if (!sec || sec <= 0) return;
  S.rest = { end: Date.now() + sec * 1000, fired: false };
  const el = $('#rest'); el.hidden = false; el.className = 'restbar';
  el.innerHTML = `<span class="muted" style="color:inherit;opacity:.85">Rest</span><span class="t" id="restt"></span><button class="btn" data-act="rest-add" data-s="-15">−15</button><button class="btn" data-act="rest-add" data-s="15">+15</button><button class="btn" data-act="rest-skip">Skip</button>`;
  clearInterval(restTimer); restTimer = setInterval(tickRest, 250); tickRest();
}
function tickRest() {
  const r = S.rest; const el = $('#rest'); if (!r) return stopRest();
  const left = Math.ceil((r.end - Date.now()) / 1000);
  if (left > 0) { const t = $('#restt'); if (t) t.textContent = mmss(left); return; }
  if (!r.fired) { r.fired = true; beep(); el.classList.add('over'); const t = $('#restt'); if (t) t.textContent = 'Go!'; r.hideAt = Date.now() + 6000; }
  if (Date.now() > r.hideAt) stopRest();
}
function stopRest() { clearInterval(restTimer); S.rest = null; const el = $('#rest'); el.hidden = true; el.innerHTML = ''; }
async function updateWakeLock(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { updateWakeLock(location.hash === '#/workout' && !!S.active); if (S.rest) tickRest(); } });


// ---------- weight steps, progression suggestion, muscle stats
const MUSCLES = ['Chest', 'Lats', 'Middle Back', 'Lower Back', 'Traps', 'Shoulders', 'Biceps', 'Triceps', 'Forearms', 'Abdominals', 'Core', 'Quadriceps', 'Hamstrings', 'Glutes', 'Calves'];
const stepW = (w, d) => Math.max(0, Math.round(((w || 0) + d * (S.settings.step || 2.5)) * 100) / 100);
const wcell = (inputAttrs, value, stepAttrs, label) => `<div class="wcell"><input inputmode="decimal" ${inputAttrs} value="${value ?? ''}" aria-label="${label}"><div class="stp"><button type="button" ${stepAttrs} data-d="1" aria-label="Increase weight">+</button><button type="button" ${stepAttrs} data-d="-1" aria-label="Decrease weight">−</button></div></div>`;

// Double progression: reach the top of the rep range, then add weight and start again from the bottom.
function suggest(exId, plan) {
  const ex = S.exercises.get(exId); if (!ex || ex.kind === 'time' || !plan) return null;
  const m = String(plan.reps || '').match(/^(\d+)(?:\s*-\s*(\d+))?$/); if (!m) return null;
  const lo = +m[1], hi = +(m[2] || m[1]);
  const last = S.byEx.get(exId)?.sessions[0]; if (!last) return null;
  const work = last.sets.filter(x => x.reps > 0); if (!work.length) return null;
  const top = work.reduce((a, b) => ((b.weight || 0) > (a.weight || 0) || ((b.weight || 0) === (a.weight || 0) && b.reps > a.reps)) ? b : a);
  const w = top.weight || 0, range = lo === hi ? `${hi} reps` : `${lo}-${hi} reps`;
  const was = `Top set last time: ${w ? fmt(w) + ' kg × ' : ''}${top.reps}`;
  if (top.reps >= hi) return w > 0
    ? { weight: stepW(w, 1), reps: lo, text: `${fmt(stepW(w, 1))} kg × ${lo}`, why: `${was}, the top of ${range}. Add weight.` }
    : { weight: null, reps: top.reps + 1, text: `${top.reps + 1} reps`, why: `${was}. Add a rep.` };
  if (top.reps >= lo) return { weight: w || null, reps: top.reps + 1, text: `${w ? fmt(w) + ' kg × ' : ''}${top.reps + 1}`, why: `${was}, inside ${range}. Add a rep.` };
  return { weight: w || null, reps: lo, text: `${w ? fmt(w) + ' kg × ' : ''}${lo}`, why: `${was}, below ${range}. Build up to ${lo} reps first.` };
}

function muscleStats() {
  const now = new Date(), mon = mondayOf(now), since = now.getTime() - 28 * 864e5, m = new Map();
  for (const s of S.sessions) {
    const t = D(s.date); if (t.getTime() < since) break;
    for (const st of workSets(s)) {
      if (!(st.reps > 0 || st.time > 0)) continue;
      const mu = S.exercises.get(st.exerciseId)?.muscle || '';
      const r = m.get(mu) || { four: 0, week: 0 }; r.four++; if (t >= mon) r.week++; m.set(mu, r);
    }
  }
  return [...m.entries()].map(([mu, r]) => ({ muscle: mu, avg: r.four / 4, week: r.week })).sort((a, b) => b.avg - a.avg);
}
const muscleSelect = (id, cur) => `<select data-exmuscle="${id}" aria-label="Muscle group"><option value="">Choose muscle</option>${[...new Set([...MUSCLES, cur].filter(Boolean))].map(x => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
function muscleCard() {
  const rows = muscleStats(); if (!rows.length) return '';
  const max = Math.max(1, ...rows.map(r => r.avg));
  const unassigned = [...S.exercises.values()].filter(e => !e.muscle && S.byEx.has(e.id)).sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="card"><div class="title">Sets per muscle each week</div><div class="muted">Average of the last 4 weeks, with this week so far. Warm-up sets are left out (you can change that in Settings). Only the main muscle of each exercise is counted.</div>
    <div class="bars">${rows.map(r => `<div class="bar-row"><span>${esc(r.muscle || 'No muscle set')}</span><div class="bar-track"><div class="bar-fill" style="width:${(r.avg / max * 100).toFixed(0)}%"></div></div><span class="mono">${r.avg.toFixed(1)} · now ${r.week}</span></div>`).join('')}</div>
    ${unassigned.length ? `<details style="margin-top:12px"><summary>Choose a muscle for ${unassigned.length} exercises</summary><div class="list" style="margin-top:8px">${unassigned.map(e => `<label class="field"><span>${esc(e.name)}</span>${muscleSelect(e.id, '')}</label>`).join('')}</div></details>` : ''}</div>`;
}


// ---------- edit a saved session
function makeEdit(s) {
  const groups = []; const idx = new Map();
  for (const st of s.sets) {
    if (!idx.has(st.exerciseId)) { idx.set(st.exerciseId, groups.length); groups.push({ exerciseId: st.exerciseId, sets: [] }); }
    groups[idx.get(st.exerciseId)].sets.push({ weight: st.weight, reps: st.reps, time: st.time, rir: st.rir });
  }
  return { id: s.id, date: s.date, workoutName: s.workoutName, note: s.note || '', difficulty: s.difficulty, durationMin: s.durationMin, groups };
}
views.edit = id => {
  if (!S.edit || S.edit.id !== id) { const s = S.sessions.find(x => x.id === id); if (!s) return `<div class="card">Session not found.</div>`; S.edit = makeEdit(s); }
  const e = S.edit;
  let h = `<div class="card"><label class="field"><span>Workout name</span><input type="text" data-e="workoutName" value="${esc(e.workoutName)}"></label>
    <label class="field" style="margin-top:8px"><span>Date and time</span><input type="datetime-local" data-e="date" value="${esc(e.date.slice(0, 16))}"></label>
    <label class="field" style="margin-top:8px"><span>Duration (minutes, optional)</span><input type="text" inputmode="decimal" data-e="durationMin" value="${e.durationMin ?? ''}"></label>
    <div class="muted" style="margin:8px 0 4px">Difficulty (1 = easy, 5 = very hard)</div><div class="diff">${[1, 2, 3, 4, 5].map(n => `<button class="btn ${e.difficulty === n ? 'on' : ''}" data-act="ediff" data-n="${n}">${n}</button>`).join('')}</div>
    <label class="field" style="margin-top:8px"><span>Notes</span><textarea data-e="note">${esc(e.note)}</textarea></label></div>`;
  e.groups.forEach((g, gi) => {
    const kind = S.exercises.get(g.exerciseId)?.kind || 'reps';
    h += `<div class="card"><div class="ex-head"><div class="grow title">${esc(exName(g.exerciseId))}</div><button class="btn small ghost" data-act="edel-ex" data-g="${gi}" aria-label="Remove exercise">✕</button></div>
      <div class="sets"><div class="set head edit"><span></span><span>kg</span><span>${kind === 'time' ? 'sec' : 'reps'}</span><span>RIR</span><span></span></div>
      ${g.sets.map((st, si) => `<div class="set edit"><span class="n">${si + 1}</span>
        ${wcell(`data-eg="${gi}" data-es="${si}" data-ef="weight"`, st.weight, `data-act="estep" data-g="${gi}" data-s="${si}"`, 'Weight set ' + (si + 1))}
        <input inputmode="decimal" data-eg="${gi}" data-es="${si}" data-ef="${kind === 'time' ? 'time' : 'reps'}" value="${(kind === 'time' ? st.time : st.reps) ?? ''}" aria-label="${kind === 'time' ? 'Seconds' : 'Reps'} set ${si + 1}">
        <input inputmode="decimal" data-eg="${gi}" data-es="${si}" data-ef="rir" value="${st.rir ?? ''}" aria-label="RIR set ${si + 1}">
        <button class="check" data-act="edel-set" data-g="${gi}" data-s="${si}" aria-label="Remove set ${si + 1}">✕</button></div>`).join('')}</div>
      <div class="row" style="margin-top:8px"><button class="btn small" data-act="eadd-set" data-g="${gi}">+ Set</button></div></div>`;
  });
  h += `<button class="btn block" data-act="eadd-ex">+ Add exercise</button><button class="btn primary block" data-act="esave">Save changes</button><button class="btn block" data-act="ecancel">Cancel</button>`;
  return h;
};
async function saveEdit() {
  const e = S.edit; const s = S.sessions.find(x => x.id === e.id); const sets = []; const counters = {};
  for (const g of e.groups) {
    const kind = S.exercises.get(g.exerciseId)?.kind || 'reps';
    for (const st of g.sets) {
      if (kind === 'time' ? st.time == null : st.reps == null) continue;
      counters[g.exerciseId] = (counters[g.exerciseId] || 0) + 1;
      sets.push({ exerciseId: g.exerciseId, set: counters[g.exerciseId], reps: kind === 'time' ? null : st.reps, weight: st.weight, rir: st.rir, time: kind === 'time' ? st.time : null });
    }
  }
  if (!sets.length) return toast('Keep at least one set with reps');
  const date = e.date.length === 16 ? e.date + ':00' : e.date;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(date)) return toast('Pick a valid date and time');
  const out = { ...s, date, workoutName: e.workoutName.trim() || s.workoutName, note: e.note.trim(), difficulty: e.difficulty, durationMin: e.durationMin, sets, edited: true };
  await saveRec('sessions', out);
  S.sessions = S.sessions.map(x => x.id === out.id ? out : x).sort((a, b) => b.date.localeCompare(a.date)); buildIndex();
  S.edit = null; toast('Changes saved'); location.hash = '#/session/' + out.id;
}


function syncCard() {
  const st = Sync.status();
  if (st.connected) {
    return `<div class="card"><div class="title">Sync between devices</div>
      <p class="muted">Connected to <b>${esc(st.repo)}</b>.<br>${st.running ? 'Syncing now...' : st.lastSync ? 'Last sync: ' + new Date(st.lastSync).toLocaleString('en-GB') : 'Not synced yet.'}</p>
      ${st.error ? `<div class="banner" style="margin-bottom:10px">${esc(st.error)}</div>` : ''}
      <div class="row" style="flex-wrap:wrap"><button class="btn primary grow" data-act="sync-now">Sync now</button><button class="btn danger grow" data-act="sync-off">Disconnect this device</button></div>
      <p class="muted" style="margin-bottom:0">Sync runs when you open the app and a few seconds after you save something. Disconnecting removes the token from this device only.</p></div>`;
  }
  return `<div class="card"><div class="title">Sync between devices</div>
    <p class="muted">Keeps your phone and PC in step through a <b>private</b> GitHub repository that only you can open. Set it up once on each device.</p>
    <label class="field"><span>Private repository (owner/name)</span><input type="text" id="sync-repo" placeholder="your-name/trainlog-data" autocapitalize="none" autocomplete="off" spellcheck="false"></label>
    <label class="field" style="margin-top:8px"><span>Access token</span><input type="password" id="sync-token" autocomplete="off" placeholder="github_pat_..."></label>
    <button class="btn primary block" style="margin-top:10px" data-act="sync-connect">Connect and sync</button></div>`;
}


// ---------- appearance (device setting, not synced)
const SCHEMES = [
  { id: 'mint', name: 'Mint', accent: 'mint', p: ['#f0faf6', '#087f5b', '#ffffff', '#22c997'] },
  { id: 'ocean', name: 'Ocean', accent: 'ocean', p: ['#f2f6fd', '#1a4fbd', '#ffffff', '#4c8dff'] },
  { id: 'sunset', name: 'Sunset', accent: 'sunset', p: ['#fff7f0', '#c4470a', '#ffffff', '#ff8a3d'] },
  { id: 'violet', name: 'Violet', accent: 'violet', p: ['#f6f3ff', '#5b2fc9', '#ffffff', '#9b72ff'] },
  { id: 'rose', name: 'Rose', accent: 'rose', p: ['#fff5f7', '#bf123f', '#ffffff', '#ff4d7d'] },
  { id: 'aurora', name: 'Aurora', accent: 'mint', theme: 'dark', bg: ['#0f766e', '#4338ca', '#7e22ce'], ang: 160, bar: '#0b1026', tab: '#0b1026', acc: '#2dd4bf' },
  { id: 'neon', name: 'Neon night', accent: 'rose', theme: 'dark', bg: ['#1e1b4b', '#581c87', '#be185d'], ang: 150, bar: '#111827', tab: '#111827', acc: '#f472b6' },
  { id: 'forest', name: 'Forest', accent: 'mint', theme: 'dark', bg: ['#14532d', '#166534', '#365314'], ang: 160, bar: '#052e16', tab: '#052e16', acc: '#86efac' },
  { id: 'sunrise', name: 'Sunrise', accent: 'sunset', theme: 'light', bg: ['#fde68a', '#fdba74', '#f9a8d4'], ang: 160, bar: '#ea580c', tab: '#fff7ed', acc: '#ea580c' },
  { id: 'lagoon', name: 'Lagoon', accent: 'ocean', theme: 'light', bg: ['#a5f3fc', '#bfdbfe', '#ddd6fe'], ang: 150, bar: '#0e7490', tab: '#ecfeff', acc: '#0e7490' },
  { id: 'candy', name: 'Candy', accent: 'rose', theme: 'light', bg: ['#fbcfe8', '#fde68a', '#a5f3fc'], ang: 135, bar: '#db2777', tab: '#fdf2f8', acc: '#db2777' },
];
for (const s of SCHEMES) if (!s.p) s.p = [`linear-gradient(${s.ang}deg,${s.bg.join(',')})`, s.bar, s.tab, s.acc];
const ACCENTS = [['mint', 'Mint', '#22c997'], ['ocean', 'Ocean', '#4c8dff'], ['sunset', 'Sunset', '#ff8a3d'], ['violet', 'Violet', '#9b72ff'], ['rose', 'Rose', '#ff4d7d']];
function applyTheme() {
  const t = S.settings.theme || 'auto', a = S.settings.accent || 'mint', r = document.documentElement;
  if (t === 'auto') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', t);
  r.setAttribute('data-accent', a);
  const cs = { theme: t, accent: a, bgs: S.settings.bgStops, ang: S.settings.bgAng, bar: S.settings.cBar, tab: S.settings.cTab, acc: S.settings.cAcc };
  try { localStorage.setItem('trainlog-theme', JSON.stringify(cs)); } catch { }
  try { window.tlColors?.(cs); } catch { }
  applyBgImage(); applyGlass();
  const hero = getComputedStyle(r).getPropertyValue('--hero1').trim(), m = document.querySelector('meta[name=theme-color]');
  if (m && hero) m.setAttribute('content', hero);
}
const WP = 'http://127.0.0.1:47615';
async function pollWallpaper(force) {
  if (!S.settings.liveWp) return;
  try {
    const r = await fetch(WP + '/desktop', { cache: 'no-store', headers: { 'X-App': '1', 'X-Have': force ? '' : (S.wpSig || '') } });
    if (r.status === 200) {
      const blob = await r.blob(), old = S.livewp;
      S.livewp = URL.createObjectURL(blob); S.wpSig = r.headers.get('X-Sig') || ''; if (old) URL.revokeObjectURL(old);
      applyBgImage();
    } else if (r.status !== 204) throw new Error('no wallpaper');
    S.wpStatus = 'ok';
  } catch (e) { S.wpStatus = e.message === 'no wallpaper' ? 'nopic' : (await wpBlocked()) ? 'blocked' : 'off'; }
  const el = document.getElementById('wp-status'); if (el) el.textContent = wpStatusText();
}
// Chrome and Edge ask for permission before a website may talk to a program on the same computer
async function wpBlocked() {
  for (const name of ['loopback-network', 'local-network-access']) { try { if ((await navigator.permissions.query({ name })).state === 'denied') return true; } catch (e) { /* name not known in this browser */ } }
  return false;
}
const wpStatusText = () => !S.settings.liveWp ? 'Off' : S.wpStatus === 'ok' ? 'Connected. Following your PC wallpaper.' : S.wpStatus === 'off' ? 'No contact with the helper. Start it on this computer, and choose Allow if the browser asks about local network or apps on this device.' : S.wpStatus === 'blocked' ? 'Your browser blocks it. Click the icon left of the web address, allow local network or apps on this device, then reload.' : S.wpStatus === 'nopic' ? 'The helper is running but found no wallpaper picture.' : 'Connecting…';
setInterval(() => { if (document.visibilityState === 'visible') pollWallpaper(); }, 20000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pollWallpaper(); });
window.addEventListener('focus', () => pollWallpaper());
function applyGlass() {
  const r = document.documentElement, g = Math.max(0, Math.min(100, +S.settings.glass || 0));
  const k = Math.max(0, g / 50 - 1), a = g <= 50 ? 1 - .55 * g / 50 : .45 - .30 * k, blur = 20 * (1 - k);
  r.classList.toggle('glass', g > 0);
  const st = r.style; st.setProperty('--gp', (a * 100).toFixed(1) + '%'); st.setProperty('--gb', blur.toFixed(1) + 'px'); st.setProperty('--gk', k.toFixed(3));
  st.setProperty('--gbar', (Math.max(a, .35) * 100).toFixed(1) + '%'); st.setProperty('--gbb', Math.max(blur, 8).toFixed(1) + 'px'); st.setProperty('--gs', (Math.max(a, .78) * 100).toFixed(1) + '%'); st.setProperty('--gbs', Math.max(blur, 12).toFixed(1) + 'px');
}
function applyBgImage() {
  const el = document.getElementById('bgimg'); if (!el) return;
  const cs = { bgs: S.settings.bgStops, ang: S.settings.bgAng }, fill = window.tlFill ? window.tlFill(cs) : '', layers = [];
  const img = (S.settings.liveWp && S.livewp) || S.bgimg;
  if (img) {
    const bg = (getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#ffffff'), n = parseInt(bg.slice(1), 16) || 0xffffff;
    const al = Math.max(0, Math.min(90, S.settings.bgDim ?? 35)) / 100, col = `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${al})`;
    layers.push(`linear-gradient(${col},${col})`, `url("${img}")`);
  }
  if (fill) layers.push(fill);
  el.style.backgroundImage = layers.join(',');
  el.style.backgroundSize = img ? 'auto, cover' + (fill ? ', auto' : '') : 'auto';
}
let setSaveT; const saveSettingsSoon = () => { clearTimeout(setSaveT); setSaveT = setTimeout(() => DB.setMeta('settings', S.settings), 250); };
function shrinkImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { const k = Math.min(1, 1400 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.8)); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); }; img.src = url;
  });
}
document.addEventListener('input', e => {
  const t = e.target, map = { 'cc-bar': 'cBar', 'cc-tab': 'cTab', 'cc-acc': 'cAcc' };
  if (map[t.id]) { S.settings = { ...S.settings, [map[t.id]]: t.value, scheme: 'custom' }; applyTheme(); saveSettingsSoon(); }
  else if (t.dataset.stop !== undefined) { const st = [...S.settings.bgStops]; st[+t.dataset.stop] = t.value; S.settings = { ...S.settings, bgStops: st, scheme: 'custom' }; applyTheme(); const sp = $('#cc-strip'); if (sp) sp.style.background = window.tlFill({ bgs: st, ang: S.settings.bgAng }); saveSettingsSoon(); }
  else if (t.id === 'cc-ang') { S.settings = { ...S.settings, bgAng: +t.value, scheme: 'custom' }; applyTheme(); const sp = $('#cc-strip'), o = $('#cc-ang-v'); if (sp) sp.style.background = window.tlFill({ bgs: S.settings.bgStops, ang: +t.value }); if (o) o.textContent = t.value + '°'; saveSettingsSoon(); }
  else if (t.id === 'cc-glass') { S.settings = { ...S.settings, glass: +t.value }; applyGlass(); const o = $('#cc-glass-v'); if (o) o.textContent = t.value + '%'; saveSettingsSoon(); }
  else if (t.id === 'cc-dim') { S.settings = { ...S.settings, bgDim: +t.value }; applyBgImage(); const o = $('#cc-dim-v'); if (o) o.textContent = t.value + '%'; saveSettingsSoon(); }
});
document.addEventListener('change', async e => {
  if (e.target.id !== 'cc-img') return; const f = e.target.files?.[0]; if (!f) return;
  try { S.bgimg = await shrinkImage(f); await DB.setMeta('bgimage', S.bgimg); applyTheme(); routeKeep(); toast('Background image set'); }
  catch { toast('Could not read that image'); }
});
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme());
function appearanceCard() {
  const t = S.settings.theme || 'auto', cs = getComputedStyle(document.documentElement), cur = S.settings.scheme || S.settings.accent || 'mint';
  const hex = (k, v) => { const x = v || cs.getPropertyValue(k).trim(); return /^#[0-9a-f]{6}$/i.test(x) ? x : '#808080'; };
  const stops = S.settings.bgStops || [], ang = S.settings.bgAng ?? 160;
  const row = (id, label, key, tok) => `<div class="cc-row"><span>${label}</span><input type="color" id="${id}" value="${hex(tok, S.settings[key])}" aria-label="${label}"><button class="btn small ghost" data-act="cc-reset" data-k="${key}" ${S.settings[key] ? '' : 'disabled'}>Reset</button></div>`;
  return `<div class="card appc"><div class="title">Appearance</div><div class="ap2"><div><p class="muted" style="margin-bottom:8px">Mode</p>${btnGroup('theme', [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], t)}
    <p class="muted" style="margin:14px 0 0">Colour schemes. Each one sets the background, bars and buttons together.</p>
    <div class="schemes">${SCHEMES.map(s => `<button class="scheme ${cur === s.id ? 'on' : ''}" data-act="scheme" data-v="${s.id}" style="--bgp:${s.p[0]};--barp:${s.p[1]};--tabp:${s.p[2]};--accp:${s.p[3]}" aria-label="${s.name}"><span class="sc-prev"><i></i><b></b><i></i></span><small>${s.name}</small></button>`).join('')}</div>
    </div><div><p class="muted ap-cus"><b>Customise</b></p>
    ${row('cc-acc', 'Buttons and highlights', 'cAcc', '--accent')}
    <div class="cc-row"><span>Background colours</span>${stops.length ? '<button class="btn small ghost" data-act="bg-clear">Reset</button>' : ''}</div>
    <div class="cc-stops">${stops.length ? stops.map((c, i) => `<span class="stop"><input type="color" data-stop="${i}" value="${c}" aria-label="Background colour ${i + 1}">${stops.length > 1 ? `<button data-act="bg-rm" data-i="${i}" aria-label="Remove colour">×</button>` : ''}</span>`).join('') : `<span class="muted" style="font-size:.88rem">Using the scheme's background.</span>`}${stops.length < 4 ? '<button class="btn small" data-act="bg-add">+ Add colour</button>' : ''}</div>
    ${stops.length > 1 ? `<div class="cc-strip" id="cc-strip" style="background:${window.tlFill({ bgs: stops, ang })}"></div><div class="cc-row"><span>Blend direction</span><input type="range" id="cc-ang" min="0" max="360" step="5" value="${ang}"><b id="cc-ang-v">${ang}°</b></div>` : ''}
    ${row('cc-bar', 'Top bar', 'cBar', '--hero1')}${row('cc-tab', 'Bottom bar', 'cTab', '--surface')}
    <div class="cc-row"><span>Background image</span><label class="btn small">${S.bgimg ? 'Change' : 'Choose'}<input type="file" id="cc-img" accept="image/*" hidden></label><button class="btn small ghost" data-act="cc-img-rm" ${S.bgimg ? '' : 'disabled'}>Remove</button></div>
    ${S.bgimg ? `<div class="cc-row"><span>Fade over image</span><input type="range" id="cc-dim" min="0" max="90" step="5" value="${S.settings.bgDim ?? 35}"><b id="cc-dim-v">${S.settings.bgDim ?? 35}%</b></div>` : ''}
    <div class="cc-row"><span>Live PC wallpaper</span><button class="btn small ${S.settings.liveWp ? 'primary' : ''}" data-act="live-wp">${S.settings.liveWp ? 'On' : 'Off'}</button></div>
    <p class="muted" style="margin:2px 0 8px;font-size:.82rem"><span id="wp-status">${wpStatusText()}</span> Windows PC only. Needs the small helper <code class="cp">tools/wallpaper_server.py</code> running (double-click <code class="cp">start_wallpaper_helper.bat</code>). It follows the wallpaper when it changes, and nothing leaves your computer.</p>
    <div class="cc-row"><span>Glass transparency</span><input type="range" id="cc-glass" min="0" max="100" step="5" value="${S.settings.glass || 0}"><b id="cc-glass-v">${S.settings.glass || 0}%</b></div>
    <p class="muted" style="margin:6px 0 0;font-size:.82rem">0 = solid, 50 = frosted glass, 100 = clear glass (no blur). Looks best with a background image.</p>
    <p class="muted" style="margin:10px 0 0;font-size:.82rem">Colours and image are saved on this device only. The image is not part of the backup or sync.</p>
    <button class="btn small ghost" style="margin-top:8px" data-act="cc-reset" data-k="all">Reset to Mint</button></div></div></div>`;
}

// ---------- routing and render
const routeKeep = () => { const y = window.scrollY; route(); window.scrollTo(0, y); };
// Wide screens: pack the cards of Progress and Settings without holes (grid of 2px rows, each card spans its own height)
const BOARD_ROW = 2, BOARD_GAP = 18, boardMq = window.matchMedia('(min-width: 1000px)');
function sizeCard(el) { const n = Math.ceil((el.getBoundingClientRect().height + BOARD_GAP) / BOARD_ROW); if (el._span !== n) { el._span = n; el.style.gridRowEnd = 'span ' + n; } }
const boardRO = 'ResizeObserver' in window ? new ResizeObserver(es => { for (const e of es) if (e.target.parentElement === view && view.classList.contains('board')) sizeCard(e.target); }) : null;
function layoutBoard() {
  if (boardRO) boardRO.disconnect();
  const on = !!boardRO && boardMq.matches && ['progress', 'settings'].includes(view.dataset.route);
  view.classList.toggle('board', on);
  for (const el of view.children) { if (on) { sizeCard(el); boardRO.observe(el); } else { el.style.gridRowEnd = ''; el._span = 0; } }
}
boardMq.addEventListener?.('change', layoutBoard);
function route() {
  if (S.pendingReload && !S.active) { location.reload(); return; }
  const [, name = '', arg] = (location.hash || '#/').slice(1).split('/');
  const tab = ['', 'workout', 'programs', 'program'].includes(name) ? 'home' : ['session', 'edit'].includes(name) ? 'history' : name === 'exercise' ? 'exercises' : name;
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  const titles = { '': 'Train', workout: 'Workout', history: 'History', session: 'Session', edit: 'Edit session', exercises: 'Exercises', exercise: 'Exercise', progress: 'Progress', programs: 'Programs', program: 'Edit program', settings: 'Settings' };
  $('#title').textContent = titles[name] || 'TrainLog';
  $('#topaction').innerHTML = (name === 'session' || name === 'exercise' || name === 'program') ? `<button class="btn" data-act="back">Back</button>` : name === 'programs' ? `<button class="btn" data-act="new-prog">+ New</button>` : (name === 'workout' && S.active) ? `<span class="clock" id="clock" title="Total workout time">0:00</span>` : '';
  const key = name || 'home';
  const same = route.last === location.hash, y = window.scrollY;
  route.last = location.hash;
  view.dataset.route = key; document.body.dataset.route = key;
  view.innerHTML = (views[key] || views.home)(arg);
  layoutBoard();
  window.scrollTo(0, same ? y : 0);
  if (name === 'workout') tickElapsed();
  updateWakeLock(name === 'workout' && !!S.active);
}
function updateProgress() {
  const a = S.active; if (!a || !$('#pbar')) return;
  const total = a.items.reduce((n, i) => n + i.sets.length, 0), done = a.items.reduce((n, i) => n + i.sets.filter(x => x.done).length, 0);
  $('#pdone').textContent = done; $('#ppct').textContent = (total ? Math.round(done / total * 100) : 0) + '%'; $('#pbar').style.width = (total ? done / total * 100 : 0) + '%';
}
function tickElapsed() {
  clearInterval(tickElapsed.t);
  const f = () => {
    if (!S.active) return clearInterval(tickElapsed.t);
    const s = Math.max(0, Math.floor((Date.now() - S.active.startedAt) / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
    const txt = (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
    const el = $('#elapsed'), ck = $('#clock'); if (el) el.textContent = txt; if (ck) ck.textContent = txt;
  };
  f(); tickElapsed.t = setInterval(f, 1000);
}
window.addEventListener('hashchange', route);

document.addEventListener('input', e => { if (e.target.id === 'pc-w') $('#pc-out').innerHTML = plateCalc(parseNum(e.target.value)).html; });
// ---------- events
view.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'hq') { S.ui = { ...S.ui, hq: t.value }; rerenderKeepFocus('hq'); return; }
  if (t.id === 'eq') { S.ui = { ...S.ui, eq: t.value }; rerenderKeepFocus('eq'); return; }
  if (t.dataset.e || t.dataset.ef) {
    const ed = S.edit; if (!ed) return;
    if (t.dataset.e) { const k = t.dataset.e; ed[k] = k === 'durationMin' ? parseNum(t.value) : t.value; }
    else ed.groups[+t.dataset.eg].sets[+t.dataset.es][t.dataset.ef] = parseNum(t.value);
    return;
  }
  if (t.id === 'pname' || t.dataset.wn !== undefined || t.dataset.pf) {
    const pr = curProg(); if (!pr) return;
    if (t.id === 'pname') pr.name = t.value;
    else if (t.dataset.wn !== undefined) pr.workouts[+t.dataset.wn].name = t.value;
    else { const it = pr.workouts[+t.dataset.pw].items[+t.dataset.pi]; const f = t.dataset.pf; it[f] = f === 'sets' ? (parseInt(t.value, 10) || null) : t.value; }
    saveProgramSoon(pr); return;
  }
  if (!S.active) return;
  if (t.id === 'wname') S.active.workoutName = t.value;
  else if (t.id === 'wnote') S.active.note = t.value;
  else if (t.dataset.f) {
    const v = parseNum(t.value); const st = S.active.items[+t.dataset.i].sets[+t.dataset.j];
    st[t.dataset.f] = v;
  } else return;
  saveActive();
});
function rerenderKeepFocus(id) {
  const cur = $('#' + id); const pos = cur.selectionStart; route(); const n = $('#' + id); n.focus(); try { n.setSelectionRange(pos, pos); } catch { }
}
view.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.psec !== undefined) {
    const pr = curProg(); if (!pr) return; const its = pr.workouts[+t.dataset.pw].items, idx = +t.dataset.pi, it = its[idx];
    if (it.ssNext && its[idx + 1]) { /* leaving the group */ } if (its[idx - 1]?.ssNext) its[idx - 1].ssNext = false;
    it.ssNext = false; it.section = t.value; its.splice(idx, 1);
    const ord = secOrder(it); let at = its.length; while (at > 0 && secOrder(its[at - 1]) > ord) at--; its.splice(at, 0, it); fixLinks(its);
    saveProgram(pr).then(routeKeep); return;
  }
  if (t.id === 'progpick') { S.ui = { ...S.ui, programId: t.value }; route(); }
  else if (t.dataset.exmuscle) {
    const ex = S.exercises.get(t.dataset.exmuscle); if (!ex) return; ex.muscle = t.value; saveRec('exercises', ex); toast('Saved'); routeKeep();
  }
  else if (['set-rest', 'set-sound', 'set-vib', 'set-step', 'set-bar', 'set-plates', 'set-warm'].includes(t.id)) {
    const r = parseInt($('#set-rest').value, 10), st = parseNum($('#set-step').value);
    S.settings = { ...S.settings, rest: r > 0 && r < 1800 ? r : 90, step: st > 0 && st <= 25 ? st : 2.5, sound: $('#set-sound').checked, vibrate: $('#set-vib').checked, countWarm: $('#set-warm').checked, bar: (parseNum($('#set-bar').value) >= 0 && parseNum($('#set-bar').value) <= 60) ? parseNum($('#set-bar').value) : 20, plates: ($('#set-plates').value.split(/[ ,;]+/).map(parseNum).filter(x => x > 0).join(', ')) || '25, 20, 15, 10, 5, 2.5, 1.25' };
    if (t.id === 'set-sound' && t.checked) unlockAudio();
    DB.setMeta('settings', S.settings); toast('Saved');
  }
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, i = +b.dataset.i, j = +b.dataset.j;
  if (act === 'back') history.length > 1 ? history.back() : (location.hash = '#/');
  else if (act === 'start') { if (S.active && !confirm2('Replace')) return; startWorkout(b.dataset.p, b.dataset.w); }
  else if (act === 'start-empty') { startWorkout(null, null); }
  else if (act === 'toggle') {
    const it = S.active.items[i], st = it.sets[j]; st.done = !st.done; saveActive();
    b.closest('.set').classList.toggle('done', st.done); updateProgress();
    if (st.done) { unlockAudio(); startRest(parseInt(it.plan.rest, 10) || S.settings.rest); const pr = checkLivePR(i, j); if (pr) celebrate(pr); }
  }
  else if (act === 'add-set') { const it = S.active.items[i]; const l = it.sets[it.sets.length - 1] || {}; it.sets.push({ weight: l.weight ?? null, reps: l.reps ?? null, time: l.time ?? null, rir: l.rir ?? null, done: false }); saveActive(); route(); }
  else if (act === 'rm-set') { S.active.items[i].sets.pop(); saveActive(); route(); }
  else if (act === 'swap-ex') {
    if (S.active.items[i].sets.some(s => s.done)) { toast('Untick the finished sets first'); return; }
    pickExercise(id => { const old = S.active.items[i]; S.active.items[i] = { ...newItem(id, { ...old.plan, section: old.section, superset: old.superset, ssNext: old.ssNext }), plan: old.plan }; saveActive(); closeModal(); route(); toast('Swapped for this workout only'); });
  }
  else if (act === 'plates') { const it = S.active.items[i]; const w = it.sets.map(s => s.weight).filter(x => x > 0).pop(); openPlates(w); }
  else if (act === 'cal-nav') { const c = S.cal; const d = new Date(c.y, c.m + (+b.dataset.n), 1); S.cal = { y: d.getFullYear(), m: d.getMonth(), sel: null }; routeKeep(); }
  else if (act === 'cal-day') { S.cal.sel = S.cal.sel === +b.dataset.d ? null : +b.dataset.d; routeKeep(); }
  else if (act === 'rm-ex') { const its = S.active.items; if (its[i - 1]?.ssNext && !its[i].ssNext) its[i - 1].ssNext = false; its.splice(i, 1); saveActive(); route(); }
  else if (act === 'diff') { S.active.difficulty = S.active.difficulty === +b.dataset.n ? null : +b.dataset.n; saveActive(); route(); }
  else if (act === 'add-ex') pickExercise(id => { S.active.items.push(newItem(id)); saveActive(); closeModal(); route(); });
  else if (act === 'finish') confirmFinish();
  else if (act === 'finish-go') finishWorkout();
  else if (act === 'discard') modal(`<div class="title">Discard this workout?</div><p class="muted">Everything you entered in it will be lost.</p><button class="btn danger" data-act="discard-go">Discard</button><button class="btn" data-act="close">Keep it</button>`);
  else if (act === 'discard-go') { S.active = null; await saveActive(); stopRest(); closeModal(); location.hash = '#/'; }
  else if (act === 'rest-skip') stopRest();
  else if (act === 'rest-add') { if (S.rest) { S.rest.end += +b.dataset.s * 1000; S.rest.fired = false; $('#rest').className = 'restbar'; tickRest(); } }
  else if (act === 'close') closeModal();
  else if (act === 'recap-done') closeModal();
  else if (act === 'copy-text') { const t = b.dataset.t === 'json' ? HEALTH_JSON : (Sync.status().connected ? `https://api.github.com/repos/${Sync.status().repo}/contents/health/[Stamp].json` : 'https://api.github.com/repos/OWNER/REPO/contents/health/[Stamp].json'); try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Could not copy. Select the text and copy it by hand.'); } }
  else if (act === 'ex-new') openExForm(null, id => { closeModal(); location.hash = '#/exercise/' + id; });
  else if (act === 'ex-starter') openStarter();
  else if (act === 'ex-edit') openExForm(S.exercises.get(b.dataset.id), () => { closeModal(); route(); });
  else if (act === 'ex-save') {
    const name = ($('#exf-name').value || '').trim(); if (!name) { toast('Give the exercise a name'); return; }
    const dup = [...S.exercises.values()].find(x => x.id !== S.exForm.id && x.name.trim().toLowerCase() === name.toLowerCase());
    if (dup) { toast('You already have an exercise with that name'); return; }
    const old = S.exForm.id ? S.exercises.get(S.exForm.id) : null;
    const ex = { ...(old || { id: 'c_' + uid(), secondary: [] }), name, kind: $('#exf-kind').value, muscle: $('#exf-muscle').value, equipment: $('#exf-eq').value.trim(), notes: $('#exf-notes').value.trim() };
    await saveRec('exercises', ex); S.exercises.set(ex.id, ex); buildIndex(); const cb = S.exForm.cb; S.exForm = null; toast('Saved'); cb && cb(ex.id);
  }
  else if (act === 'ex-del') {
    const id = S.exForm?.id; if (!id || S.byEx.has(id)) return;
    if (!confirm('Delete this exercise?')) return;
    await delRec('exercises', id); S.exercises.delete(id); S.exForm = null; closeModal(); location.hash = '#/exercises'; toast('Deleted');
  }
  else if (act === 'starter-add') {
    const ids = [...document.querySelectorAll('.stx:checked')].map(x => +x.value); if (!ids.length) { toast('Tick at least one'); return; }
    for (const k of ids) { const s = STARTER[k]; const ex = { id: 'c_' + uid(), name: s[0], kind: s[3] || 'reps', muscle: s[1], secondary: [], equipment: s[2], notes: '' }; await saveRec('exercises', ex); S.exercises.set(ex.id, ex); }
    buildIndex(); closeModal(); route(); toast(`Added ${ids.length} exercise${ids.length === 1 ? '' : 's'}`);
  }
  else if (act === 'mm-per') { S.ui = { ...S.ui, mmPer: +b.dataset.v }; routeKeep(); }
  else if (act === 'mm-pick') { S.ui = { ...S.ui, mmSel: b.dataset.v }; routeKeep(); }
  else if (act === 'coachw') { S.ui = { ...S.ui, coachW: +b.dataset.v }; routeKeep(); }
  else if (act === 'heat') { S.ui = { ...S.ui, heat: b.dataset.v }; routeKeep(); }
  else if (act === 'coach-open') {
    const txt = coachText(S.ui?.coachW || 8), enc = encodeURIComponent(txt), big = enc.length > 12000;
    try { navigator.clipboard.writeText(txt).catch(() => { }); } catch { }
    const q = big ? encodeURIComponent('My training summary from TrainLog is on my clipboard. I will paste it below:\n\n') : enc;
    window.open('https://claude.ai/new?q=' + q, '_blank', 'noopener');
    toast(big ? 'Summary copied. Paste it into the new Claude chat.' : 'Opening Claude. If the chat is empty, paste (the summary is copied).');
  }
  else if (act === 'coach-copy') {
    const txt = coachText(S.ui?.coachW || 8); let ok = false;
    try { await navigator.clipboard.writeText(txt); ok = true; } catch { }
    if (!ok) { const pre = $('#coach-pre'); const ta = document.createElement('textarea'); ta.value = txt; ta.style.cssText = 'position:fixed;opacity:0;top:0'; document.body.appendChild(ta); ta.select(); try { ok = document.execCommand('copy'); } catch { } ta.remove(); }
    toast(ok ? 'Copied. Paste it into a Claude chat.' : 'Could not copy. Open the preview and copy it by hand, or save as .txt.');
  }
  else if (act === 'coach-dl') {
    const blob = new Blob([coachText(S.ui?.coachW || 8)], { type: 'text/plain' }), el = document.createElement('a'); el.href = URL.createObjectURL(blob); el.download = `trainlog-coach-summary-${localIso().slice(0, 10)}.txt`;
    document.body.appendChild(el); el.click(); el.remove(); setTimeout(() => URL.revokeObjectURL(el.href), 5000);
  }
  else if (act === 'recap-view') { closeModal(); location.hash = '#/session/' + b.dataset.id; }
  else if (act === 'wk-nav') { S.wkOff = Math.min(0, (S.wkOff || 0) + (+b.dataset.n)); routeKeep(); }
  else if (act === 'ex-note') { const ex = S.exercises.get(b.dataset.id); if (!ex) return; modal(`<div class="title">${esc(ex.name)}</div><label class="field"><span>My note (saved with the exercise, shown while you train)</span><textarea id="exnote-t" rows="3" style="width:100%">${esc(ex.myNote || '')}</textarea></label><div class="row"><button class="btn primary grow" data-act="ex-note-save" data-id="${ex.id}">Save</button><button class="btn" data-act="close">Cancel</button></div>`); setTimeout(() => $('#exnote-t')?.focus(), 50); }
  else if (act === 'ex-note-save') { const ex = S.exercises.get(b.dataset.id); if (!ex) return; ex.myNote = $('#exnote-t').value.trim(); await saveRec('exercises', ex); closeModal(); route(); }
  else if (act === 'pick') S.pickCb(b.dataset.id);
  else if (act === 'create-ex') createExercise();
  else if (act === 'del-session') modal(`<div class="title">Delete this session?</div><p class="muted">This cannot be undone. Export a backup first if unsure.</p><button class="btn danger" data-act="del-go" data-id="${b.dataset.id}">Delete</button><button class="btn" data-act="close">Cancel</button>`);
  else if (act === 'del-go') { await delRec('sessions', b.dataset.id); S.sessions = S.sessions.filter(s => s.id !== b.dataset.id); buildIndex(); closeModal(); toast('Deleted'); location.hash = '#/history'; }
  else if (act === 'metric' || act === 'range') { const y = window.scrollY; S.ui = { ...S.ui, [act]: b.dataset.v }; route(); window.scrollTo(0, y); }
  else if (act === 'new-prog') {
    const pr = { id: uid(), name: 'New program', createdAt: new Date().toISOString(), workouts: [{ id: uid(), name: 'Workout 1', items: [] }] };
    await saveProgram(pr); S.programs.unshift(pr); S.ui = { ...S.ui, programId: pr.id }; location.hash = '#/program/' + pr.id;
  }
  else if (act === 'dup-prog') {
    const src = S.programs.find(x => x.id === b.dataset.id); const pr = JSON.parse(JSON.stringify(src));
    pr.id = uid(); pr.name = src.name.trim() + ' (copy)'; pr.createdAt = new Date().toISOString(); pr.workouts.forEach(w => w.id = uid());
    await saveProgram(pr); S.programs.unshift(pr); toast('Copy created'); location.hash = '#/program/' + pr.id;
  }
  else if (act === 'use-prog') { S.ui = { ...S.ui, programId: b.dataset.id }; location.hash = '#/'; toast('Program selected'); }
  else if (act === 'del-prog') modal(`<div class="title">Delete this program?</div><p class="muted">Your workout history stays. Only the plan is removed.</p><button class="btn danger" data-act="del-prog-go" data-id="${b.dataset.id}">Delete program</button><button class="btn" data-act="close">Cancel</button>`);
  else if (act === 'del-prog-go') { await delRec('programs', b.dataset.id); S.programs = S.programs.filter(x => x.id !== b.dataset.id); if (S.ui?.programId === b.dataset.id) S.ui = { ...S.ui, programId: null }; closeModal(); toast('Program deleted'); location.hash = '#/programs'; }
  else if (act === 'add-w') { const pr = curProg(); pr.workouts.push({ id: uid(), name: 'Workout ' + (pr.workouts.length + 1), items: [] }); await saveProgram(pr); routeKeep(); }
  else if (act === 'mv-w') { const pr = curProg(), wi = +b.dataset.w, d = +b.dataset.d; [pr.workouts[wi], pr.workouts[wi + d]] = [pr.workouts[wi + d], pr.workouts[wi]]; await saveProgram(pr); routeKeep(); }
  else if (act === 'del-w') modal(`<div class="title">Delete this workout?</div><p class="muted">It is removed from the program. History stays.</p><button class="btn danger" data-act="del-w-go" data-w="${b.dataset.w}">Delete workout</button><button class="btn" data-act="close">Cancel</button>`);
  else if (act === 'del-w-go') { const pr = curProg(); pr.workouts.splice(+b.dataset.w, 1); await saveProgram(pr); closeModal(); routeKeep(); }
  else if (act === 'add-pex') { const wi = +b.dataset.w, sec = b.dataset.sec || ''; pickExercise(async id => { const pr = curProg(); const its = pr.workouts[wi].items; const ord = secOrder({ section: sec }); let at = its.length; while (at > 0 && secOrder(its[at - 1]) > ord) at--; its.splice(at, 0, { exerciseId: id, section: sec, superset: null, ssNext: false, sets: 3, reps: S.exercises.get(id)?.kind === 'time' ? '30' : '8-12', rest: '90', rir: '1-2', note: '' }); fixLinks(its); await saveProgram(pr); closeModal(); routeKeep(); }); }
  else if (act === 'rm-pex') { const pr = curProg(); const its = pr.workouts[+b.dataset.w].items; if (its[i - 1]?.ssNext && !its[i].ssNext) its[i - 1].ssNext = false; its.splice(i, 1); fixLinks(its); await saveProgram(pr); routeKeep(); }
  else if (act === 'mv-pex') { const pr = curProg(), it = pr.workouts[+b.dataset.w].items, d = +b.dataset.d; [it[i], it[i + d]] = [it[i + d], it[i]]; fixLinks(it); await saveProgram(pr); routeKeep(); }
  else if (act === 'link-pex') { const pr = curProg(), it = pr.workouts[+b.dataset.w].items[i]; it.ssNext = !it.ssNext; await saveProgram(pr); routeKeep(); }
  else if (act === 'bw-add') {
    const kg = parseNum($('#bwkg').value), date = $('#bwdate').value;
    if (kg == null || kg < 20 || kg > 400) return toast('Enter a weight between 20 and 400 kg');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return toast('Pick a date');
    const rec = { id: 'bw_' + date, date, kg: Math.round(kg * 10) / 10 };
    await saveRec('bodyweight', rec); S.bw = S.bw.filter(x => x.id !== rec.id).concat(rec).sort((a, b) => a.date.localeCompare(b.date)); toast('Saved'); routeKeep();
  }
  else if (act === 'bw-del') { await delRec('bodyweight', b.dataset.id); S.bw = S.bw.filter(x => x.id !== b.dataset.id); routeKeep(); }
  else if (act === 'bw-range') { S.ui = { ...S.ui, bwRange: b.dataset.v }; routeKeep(); }
  else if (act === 'step') { const st = S.active.items[i].sets[j]; st.weight = stepW(st.weight, +b.dataset.d); saveActive(); b.closest('.wcell').querySelector('input').value = st.weight; }
  else if (act === 'use-sugg') {
    const it = S.active.items[i], sg = suggest(it.exerciseId, it.plan); if (!sg) return;
    it.sets.forEach(x => { if (!x.done) { if (sg.weight != null) x.weight = sg.weight; x.reps = sg.reps; } }); saveActive(); routeKeep();
  }
  else if (act === 'edit-session') { S.edit = makeEdit(S.sessions.find(x => x.id === b.dataset.id)); location.hash = '#/edit/' + b.dataset.id; }
  else if (act === 'estep') { const st = S.edit.groups[+b.dataset.g].sets[+b.dataset.s]; st.weight = stepW(st.weight, +b.dataset.d); b.closest('.wcell').querySelector('input').value = st.weight; }
  else if (act === 'eadd-set') { const g = S.edit.groups[+b.dataset.g]; const l = g.sets[g.sets.length - 1] || {}; g.sets.push({ weight: l.weight ?? null, reps: l.reps ?? null, time: l.time ?? null, rir: l.rir ?? null }); routeKeep(); }
  else if (act === 'edel-set') { S.edit.groups[+b.dataset.g].sets.splice(+b.dataset.s, 1); routeKeep(); }
  else if (act === 'edel-ex') { S.edit.groups.splice(+b.dataset.g, 1); routeKeep(); }
  else if (act === 'eadd-ex') pickExercise(id => { S.edit.groups.push({ exerciseId: id, sets: [{ weight: null, reps: null, time: null, rir: null }] }); closeModal(); routeKeep(); });
  else if (act === 'ediff') { S.edit.difficulty = S.edit.difficulty === +b.dataset.n ? null : +b.dataset.n; routeKeep(); }
  else if (act === 'esave') saveEdit();
  else if (act === 'ecancel') { const id = S.edit?.id; S.edit = null; location.hash = id ? '#/session/' + id : '#/history'; }
  else if (act === 'sync-connect') {
    const repo = $('#sync-repo').value, token = $('#sync-token').value;
    toast('Connecting...');
    try { await Sync.connect(repo, token, S.ui?.syncApi); toast('Connected and synced'); }
    catch (err) { modal(`<div class="title">Could not connect</div><p class="muted">${esc(err.message)}</p><button class="btn" data-act="close">OK</button>`); }
    route();
  }
  else if (act === 'sync-now') { toast('Syncing...'); await Sync.syncNow(); const e = Sync.status().error; toast(e ? 'Sync failed, see Settings' : 'Synced'); route(); }
  else if (act === 'sync-off') modal(`<div class="title">Disconnect this device?</div><p class="muted">Your data stays on this device. It just stops syncing, and the token is removed from here.</p><button class="btn danger" data-act="sync-off-go">Disconnect</button><button class="btn" data-act="close">Cancel</button>`);
  else if (act === 'sync-off-go') { await Sync.disconnect(); closeModal(); toast('Disconnected'); route(); }
  else if (act === 'theme' || act === 'accent') { S.settings = { ...S.settings, [act === 'theme' ? 'theme' : 'accent']: b.dataset.v }; DB.setMeta('settings', S.settings); applyTheme(); routeKeep(); }
  else if (act === 'scheme') {
    const sc = SCHEMES.find(x => x.id === b.dataset.v); if (!sc) return;
    S.settings = { ...S.settings, scheme: sc.id, accent: sc.accent, bgStops: sc.bg ? [...sc.bg] : [], bgAng: sc.ang || 160, cBar: sc.bar || null, cTab: sc.tab || null, cAcc: sc.acc || null, ...(sc.theme ? { theme: sc.theme } : {}) };
    await DB.setMeta('settings', S.settings); applyTheme(); routeKeep();
  }
  else if (act === 'bg-add') { let st = [...(S.settings.bgStops || [])]; if (!st.length) { const c = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); st = [/^#[0-9a-f]{6}$/i.test(c) ? c : '#ffffff']; } st.push(['#6366f1', '#ec4899', '#f59e0b', '#10b981'][st.length - 1] || '#6366f1'); S.settings = { ...S.settings, bgStops: st, scheme: 'custom' }; await DB.setMeta('settings', S.settings); applyTheme(); routeKeep(); }
  else if (act === 'bg-rm') { const st = [...S.settings.bgStops]; st.splice(i, 1); S.settings = { ...S.settings, bgStops: st, scheme: 'custom' }; await DB.setMeta('settings', S.settings); applyTheme(); routeKeep(); }
  else if (act === 'bg-clear') { S.settings = { ...S.settings, bgStops: [], scheme: 'custom' }; await DB.setMeta('settings', S.settings); applyTheme(); routeKeep(); }
  else if (act === 'cc-reset') { const k = b.dataset.k; S.settings = { ...S.settings, ...(k === 'all' ? { scheme: 'mint', accent: 'mint', bgStops: [], bgAng: 160, cAcc: null, cBar: null, cTab: null, bgDim: 35, glass: 0, glassBlur: 16 } : { [k]: null, scheme: 'custom' }) }; if (k === 'all') { S.bgimg = null; await DB.delMeta('bgimage'); } await DB.setMeta('settings', S.settings); applyTheme(); routeKeep(); }
  else if (act === 'live-wp') { S.settings = { ...S.settings, liveWp: !S.settings.liveWp }; if (!S.settings.liveWp) { if (S.livewp) URL.revokeObjectURL(S.livewp); S.livewp = null; S.wpSig = null; } S.wpStatus = null; await DB.setMeta('settings', S.settings); applyBgImage(); routeKeep(); pollWallpaper(true); }
  else if (act === 'cc-img-rm') { S.bgimg = null; await DB.delMeta('bgimage'); applyTheme(); routeKeep(); }
  else if (act === 'export') exportData();
  else if (act === 'import') importData(b.dataset.mode);
  else if (act === 'persist') { const ok = navigator.storage?.persist ? await navigator.storage.persist() : false; $('#persist').textContent = ok ? 'Done. The browser will keep your data.' : 'The browser did not grant this. Installing the app to your home screen usually helps.'; }
});
function confirm2() { return window.confirm('A workout is already in progress. Start a new one and discard it?'); }
function confirmFinish() {
  const a = S.active; const tot = a.items.reduce((n, i) => n + i.sets.length, 0); const done = a.items.reduce((n, i) => n + i.sets.filter(s => s.done).length, 0);
  if (!done) return toast('Tick off at least one set first');
  modal(`<div class="title">Finish workout?</div><p class="muted">${done} of ${tot} sets are ticked. Sets that are not ticked will not be saved.</p><button class="btn primary" data-act="finish-go">Save workout</button><button class="btn" data-act="close">Keep training</button>`);
}
function pickExercise(onPick) {
  S.pickCb = onPick;
  const render = q => {
    const list = [...S.exercises.values()].filter(e => !q || e.name.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => (S.byEx.get(b.id)?.totalSets || 0) - (S.byEx.get(a.id)?.totalSets || 0)).slice(0, 40);
    $('#pklist').innerHTML = list.map(e => `<div class="card tap" data-act="pick" data-id="${e.id}"><div class="title">${esc(e.name)}</div><div class="muted">${esc(e.muscle || '')}</div></div>`).join('')
      + (q.trim() ? `<div class="card tap" data-act="create-ex" data-name="${esc(q.trim())}"><div class="title">Create "${esc(q.trim())}"</div><div class="muted">New exercise</div></div>` : '');
  };
  modal(`<input type="search" id="pkq" placeholder="Search exercises" autofocus><div class="list" id="pklist"></div><button class="btn" data-act="close">Cancel</button>`);
  render(''); $('#pkq').addEventListener('input', e => render(e.target.value)); $('#pkq').focus();
}
async function createExercise() {
  const name = ($('#pkq').value || '').trim(); if (!name) return;
  const cb = S.pickCb; openExForm({ name }, id => cb(id));
}

// ---------- exercise library: add, edit, delete, starter list
const STARTER = [
  ['Barbell Bench Press', 'Chest', 'Barbell'], ['Incline Dumbbell Press', 'Chest', 'Dumbbell'], ['Dumbbell Fly', 'Chest', 'Dumbbell'], ['Push-up', 'Chest', 'Bodyweight'], ['Chest Dip', 'Chest', 'Bodyweight'], ['Pec Deck', 'Chest', 'Machine'],
  ['Pull-up', 'Lats', 'Bodyweight'], ['Chin-up', 'Lats', 'Bodyweight'], ['Lat Pulldown', 'Lats', 'Cable'], ['Straight Arm Pulldown', 'Lats', 'Cable'],
  ['Barbell Row', 'Middle Back', 'Barbell'], ['Seated Cable Row', 'Middle Back', 'Cable'], ['T-Bar Row', 'Middle Back', 'Barbell'], ['Chest Supported Row', 'Middle Back', 'Machine'], ['Face Pull', 'Shoulders', 'Cable'],
  ['Barbell Shrug', 'Traps', 'Barbell'], ['Dumbbell Shrug', 'Traps', 'Dumbbell'], ['Back Extension', 'Lower Back', 'Bodyweight'], ['Good Morning', 'Lower Back', 'Barbell'],
  ['Overhead Press', 'Shoulders', 'Barbell'], ['Dumbbell Shoulder Press', 'Shoulders', 'Dumbbell'], ['Lateral Raise', 'Shoulders', 'Dumbbell'], ['Cable Lateral Raise', 'Shoulders', 'Cable'], ['Rear Delt Fly', 'Shoulders', 'Dumbbell'], ['Arnold Press', 'Shoulders', 'Dumbbell'],
  ['Barbell Curl', 'Biceps', 'Barbell'], ['Dumbbell Curl', 'Biceps', 'Dumbbell'], ['Hammer Curl', 'Biceps', 'Dumbbell'], ['Preacher Curl', 'Biceps', 'Barbell'], ['Incline Dumbbell Curl', 'Biceps', 'Dumbbell'],
  ['Triceps Pushdown', 'Triceps', 'Cable'], ['Skull Crusher', 'Triceps', 'Barbell'], ['Overhead Triceps Extension', 'Triceps', 'Dumbbell'], ['Close Grip Bench Press', 'Triceps', 'Barbell'], ['Bench Dip', 'Triceps', 'Bodyweight'],
  ['Wrist Curl', 'Forearms', 'Dumbbell'], ['Reverse Curl', 'Forearms', 'Barbell'], ['Farmer\'s Walk', 'Forearms', 'Dumbbell'],
  ['Crunch', 'Abdominals', 'Bodyweight'], ['Hanging Leg Raise', 'Abdominals', 'Bodyweight'], ['Cable Crunch', 'Abdominals', 'Cable'], ['Ab Wheel Rollout', 'Abdominals', 'Other'], ['Russian Twist', 'Core', 'Bodyweight'],
  ['Plank', 'Core', 'Bodyweight', 'time'], ['Side Plank', 'Core', 'Bodyweight', 'time'], ['Dead Hang', 'Forearms', 'Bodyweight', 'time'], ['Wall Sit', 'Quadriceps', 'Bodyweight', 'time'],
  ['Back Squat', 'Quadriceps', 'Barbell'], ['Front Squat', 'Quadriceps', 'Barbell'], ['Leg Press', 'Quadriceps', 'Machine'], ['Leg Extension', 'Quadriceps', 'Machine'], ['Bulgarian Split Squat', 'Quadriceps', 'Dumbbell'], ['Walking Lunge', 'Quadriceps', 'Dumbbell'], ['Hack Squat', 'Quadriceps', 'Machine'], ['Goblet Squat', 'Quadriceps', 'Dumbbell'],
  ['Romanian Deadlift', 'Hamstrings', 'Barbell'], ['Lying Leg Curl', 'Hamstrings', 'Machine'], ['Seated Leg Curl', 'Hamstrings', 'Machine'], ['Stiff Leg Deadlift', 'Hamstrings', 'Barbell'], ['Deadlift', 'Hamstrings', 'Barbell'], ['Nordic Curl', 'Hamstrings', 'Bodyweight'],
  ['Hip Thrust', 'Glutes', 'Barbell'], ['Glute Bridge', 'Glutes', 'Bodyweight'], ['Cable Kickback', 'Glutes', 'Cable'], ['Step-up', 'Glutes', 'Dumbbell'],
  ['Standing Calf Raise', 'Calves', 'Machine'], ['Seated Calf Raise', 'Calves', 'Machine'], ['Donkey Calf Raise', 'Calves', 'Machine'],
];
function openExForm(ex, cb) {
  S.exForm = { id: ex?.id || null, cb };
  const inUse = ex?.id && (S.byEx.has(ex.id) || S.programs.some(p => p.workouts.some(w => w.items.some(i => i.exerciseId === ex.id))));
  modal(`<div class="title">${ex?.id ? 'Edit exercise' : 'New exercise'}</div>
    <label class="field"><span>Name</span><input type="text" id="exf-name" value="${esc(ex?.name || '')}" placeholder="e.g. Incline Cable Fly"></label>
    <label class="field"><span>Type</span><select id="exf-kind"><option value="reps" ${ex?.kind !== 'time' ? 'selected' : ''}>Weight and reps</option><option value="time" ${ex?.kind === 'time' ? 'selected' : ''}>Time (plank, hang)</option></select></label>
    <label class="field"><span>Main muscle</span><select id="exf-muscle"><option value="">Choose muscle</option>${[...new Set([...MUSCLES, ex?.muscle].filter(Boolean))].map(m => `<option ${m === ex?.muscle ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
    <label class="field"><span>Equipment (optional)</span><input type="text" id="exf-eq" value="${esc(ex?.equipment || '')}" placeholder="Barbell, Dumbbell, Cable, Machine..."></label>
    <label class="field"><span>Instructions (optional)</span><textarea id="exf-notes" rows="3" style="width:100%">${esc(ex?.notes || '')}</textarea></label>
    <div class="row"><button class="btn primary grow" data-act="ex-save">Save</button><button class="btn" data-act="close">Cancel</button></div>
    ${ex?.id ? (inUse ? '<p class="muted" style="margin:10px 0 0;font-size:.82rem">This exercise is used in your history or programs, so it cannot be deleted. You can still rename it.</p>' : '<button class="btn ghost" style="margin-top:10px;color:var(--danger)" data-act="ex-del">Delete this exercise</button>') : ''}`);
  setTimeout(() => $('#exf-name')?.focus(), 50);
}
function openStarter() {
  const have = new Set([...S.exercises.values()].map(e => e.name.trim().toLowerCase()));
  const groups = new Map(); for (const s of STARTER) { if (have.has(s[0].toLowerCase())) continue; if (!groups.has(s[1])) groups.set(s[1], []); groups.get(s[1]).push(s); }
  if (!groups.size) { toast('You already have all of the common exercises'); return; }
  modal(`<div class="title">Common exercises</div><p class="muted" style="margin:0 0 8px">Tick the ones you want to add. Muscle and equipment are filled in. Exercises you already have are hidden.</p>
    <div style="max-height:52vh;overflow:auto">${[...groups.entries()].map(([m, l]) => `<div class="pe-sec">${esc(m)}</div>${l.map(s => `<label class="field" style="display:flex;gap:10px;align-items:center;margin:4px 0"><input type="checkbox" class="stx" value="${STARTER.indexOf(s)}" style="width:auto"><span>${esc(s[0])} <span class="muted">${esc(s[2])}${s[3] ? ' · time' : ''}</span></span></label>`).join('')}`).join('')}</div>
    <div class="row" style="margin-top:10px"><button class="btn primary grow" data-act="starter-add">Add selected</button><button class="btn" data-act="close">Cancel</button></div>`);
}

// ---------- Apple Health (data arrives through an iPhone Shortcut and the private repo)
const healthLast = n => (S.health || []).slice(-n);
function healthCard() {
  const hs = S.health || []; if (!hs.length) return '';
  const byDate = new Map(hs.map(h => [h.date, h])), days = [];
  for (let i = 29; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push(localIso(d).slice(0, 10)); }
  const items = days.map(dt => ({ v: byDate.get(dt)?.steps || 0, label: fmtShort(dt + 'T12:00:00'), short: new Date(dt + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) }));
  const avg = (arr, k) => { const v = arr.map(x => x[k]).filter(x => x > 0); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : 0; };
  const l7 = hs.filter(h => h.date >= days[23]), l30 = hs.filter(h => h.date >= days[0]), lastHr = [...hs].reverse().find(h => h.restHr), latest = hs[hs.length - 1];
  const st = (v, l) => `<div class="ws"><b>${v}</b><span>${l}</span></div>`;
  return `<div class="card"><div class="title">Activity (Apple Health)</div><div class="muted" style="margin-bottom:6px">Steps per day, last 30 days. Latest data: ${fmtShort(latest.date + 'T12:00:00')}</div>${barChart(items, 'steps')}
    <div class="wgrid">${latest.steps ? st(fmtVol(latest.steps), 'steps, latest day') : ''}${avg(l7, 'steps') ? st(fmtVol(avg(l7, 'steps')), 'avg steps, 7 days') : ''}${avg(l30, 'steps') ? st(fmtVol(avg(l30, 'steps')), 'avg steps, 30 days') : ''}${avg(l30, 'kcal') ? st(fmtVol(avg(l30, 'kcal')), 'avg active kcal') : ''}${avg(l30, 'exMin') ? st(avg(l30, 'exMin') + ' min', 'avg exercise') : ''}${lastHr ? st(lastHr.restHr + ' bpm', 'resting heart rate') : ''}</div></div>`;
}
const HEALTH_JSON = '{"date":"[Day]","steps":"[Steps]","kcal":"[Kcal]","exMin":"[ExMin]","kg":"[Kg]","restHr":"[RestHr]"}';
function healthSetupCard() {
  const st = Sync.status(), hs = S.health || [], last = hs[hs.length - 1];
  const url = st.connected ? `https://api.github.com/repos/${st.repo}/contents/health/[Stamp].json` : 'https://api.github.com/repos/OWNER/REPO/contents/health/[Stamp].json';
  const err = Sync.healthError?.();
  return `<div class="card"><div class="title">Apple Health (iPhone Shortcut)</div>
    <p class="muted">An iPhone Shortcut sends your steps, active energy, exercise minutes, weight and resting heart rate to your private repository once a day. TrainLog picks them up when it syncs. ${st.connected ? '' : '<b>Connect sync first (card above), the shortcut uses the same private repository.</b>'}</p>
    <p class="muted">${hs.length ? `Received so far: <b>${hs.length}</b> days, latest <b>${esc(last.date)}</b>${last.steps ? ', ' + fmtVol(last.steps) + ' steps' : ''}.` : 'Nothing received yet.'}</p>
    ${err ? `<div class="banner" style="margin-bottom:10px">${esc(err)}</div>` : ''}
    <div class="row" style="flex-wrap:wrap"><button class="btn grow" data-act="sync-now" ${st.connected ? '' : 'disabled'}>Check for new data</button></div>
    <details style="margin-top:10px"><summary>How to set it up (about 10 minutes)</summary>
    <ol class="steps" style="padding-left:18px;margin:8px 0">
      <li>Open the <b>Shortcuts</b> app on your iPhone, tap <b>+</b> and name it <b>Send to TrainLog</b>.</li>
      <li>Add <b>Find Health Samples</b>: Type <b>Steps</b>, filter <b>Start Date is Today</b>. Then add <b>Calculate Statistics</b> set to <b>Sum</b>. Tap and hold its result, rename it to <b>Steps</b>. Start with steps only, you can add more later.</li>
      <li>Optional, same way: <b>Active Energy</b> (Sum, name <b>Kcal</b>), <b>Exercise Minutes</b> (Sum, name <b>ExMin</b>), <b>Weight</b> and <b>Resting Heart Rate</b> (sort by Start Date, latest first, limit 1, then Calculate Statistics Average, names <b>Kg</b> and <b>RestHr</b>).</li>
      <li>Add <b>Format Date</b> on Current Date, custom format <code>yyyy-MM-dd</code>, rename the result <b>Day</b>. Add another with <code>yyyy-MM-dd-HHmmss</code>, rename it <b>Stamp</b>.</li>
      <li>Add a <b>Text</b> action with the line below. Replace each <code>[Name]</code> with the variable of that name (tap the word, choose Variables), keep the quotes, and delete the lines you don't use.<br><code class="cp">${esc(HEALTH_JSON)}</code> <button class="btn small" data-act="copy-text" data-t="json">Copy</button></li>
      <li>Add <b>Base64 Encode</b> (Encode) on that Text, with <b>Line Breaks: None</b>.</li>
      <li>Add <b>Get Contents of URL</b>. URL: <code class="cp">${esc(url)}</code> <button class="btn small" data-act="copy-text" data-t="url">Copy</button> (insert <b>Stamp</b> where it says [Stamp]). Tap <b>Show More</b>: Method <b>PUT</b>. Headers: <code>Authorization</code> = <code>Bearer YOUR_TOKEN</code>, <code>Accept</code> = <code>application/vnd.github+json</code>. Request Body <b>JSON</b> with two Text fields: <code>message</code> = <code>health</code> and <code>content</code> = the Base64 result.</li>
      <li>Run it once (allow access to Health when asked). Then open TrainLog, tap <b>Check for new data</b> above. The latest day should appear here and on the Progress tab.</li>
      <li>Make it automatic: Shortcuts, <b>Automation</b>, <b>+</b>, <b>Time of Day</b> (for example 22:00, daily), action <b>Run Shortcut</b> = Send to TrainLog, and choose <b>Run Immediately</b>.</li>
    </ol>
    <p class="muted" style="font-size:.84rem">YOUR_TOKEN is the same GitHub token you use for sync. It will sit inside the shortcut, so never share the shortcut. Run it once a day, not every hour. Wording in the Shortcuts app can differ a little between iOS versions.</p></details></div>`;
}

// ---------- backup
async function exportData() {
  const data = { app: 'trainlog', version: 1, exportedAt: new Date().toISOString(), exercises: [...S.exercises.values()], programs: S.programs, sessions: S.sessions, bodyweight: S.bw, health: S.health || [] };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `trainlog-backup-${localIso().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  S.lastExport = Date.now(); await DB.setMeta('lastExport', S.lastExport); toast('Backup file created'); route();
}
function importData(mode) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.app !== 'trainlog' || !Array.isArray(d.sessions) || !Array.isArray(d.exercises)) throw new Error('This is not a TrainLog file. Use the file made by convert_backup.py or an app export.');
      const now = Date.now();
      if (mode === 'replace') {
        const tomb = (await DB.getMeta('tombstones')) || {};
        const incoming = { exercises: d.exercises, programs: d.programs || [], sessions: d.sessions, bodyweight: d.bodyweight || [] };
        for (const s of STORE_NAMES) { const keep = new Set(incoming[s].map(x => x.id)); for (const r of await DB.all(s)) if (!keep.has(r.id)) tomb[s + ':' + r.id] = now; }
        await DB.setMeta('tombstones', tomb);
        for (const s of STORE_NAMES) await DB.clear(s);
      }
      const have = {};
      for (const s of ['exercises', 'programs', 'sessions', 'bodyweight']) have[s] = new Set(mode === 'replace' ? [] : (await DB.all(s)).map(x => x.id));
      const add = (store, arr) => arr.filter(x => !have[store].has(x.id));
      const ne = add('exercises', d.exercises), np = add('programs', d.programs || []), ns = add('sessions', d.sessions);
      const nb = add('bodyweight', d.bodyweight || []);
      [ne, np, ns, nb].forEach(a => a.forEach(r => { r.updatedAt = now + 1; }));
      await DB.putMany('exercises', ne); await DB.putMany('programs', np); await DB.putMany('sessions', ns); await DB.putMany('bodyweight', nb);
      if (Array.isArray(d.health)) { const hv = new Set(mode === 'replace' ? [] : (await DB.all('health')).map(x => x.id)); const nh = d.health.filter(x => x.id && !hv.has(x.id)); nh.forEach(r => { r.updatedAt = now + 1; }); await DB.putMany('health', nh); }
      await load(); route(); Sync.schedule();
      toast(`Imported ${ns.length} sessions, ${np.length} programs, ${ne.length} exercises${nb.length ? ', ' + nb.length + ' weight entries' : ''}`);
    } catch (err) { modal(`<div class="title">Import failed</div><p class="muted">${esc(err.message)}</p><button class="btn" data-act="close">OK</button>`); }
  };
  inp.click();
}

// ---------- start
(async function init() {
  try { await load(); } catch (e) { view.innerHTML = `<div class="card">Could not open local storage: ${esc(e.message)}. Private browsing may block it.</div>`; return; }
  await Sync.init();
  applyTheme(); pollWallpaper(true);
  if (!location.hash) location.hash = '#/';
  route();
  Sync.syncNow();
  window.addEventListener('online', () => Sync.syncNow());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Sync.maybeSync(); });
  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!had) return; if (S.active) { S.pendingReload = true; toast('Update ready. It applies when you finish this workout.'); } else location.reload(); });
    navigator.serviceWorker.register('sw.js').then(reg => document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => { }); })).catch(() => { });
  }
})();
