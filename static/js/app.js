/* =============================================================================
   MAPL - Digital Shift Communication                          static/js/app.js
   Copyright (c) 2026 MAPL. Internal use only.
   -----------------------------------------------------------------------------
   Single-page application (plain JavaScript, no external libraries, works
   offline). It draws every screen inside <main id="app"> and talks to the
   server only through the JSON API in server.py.

   SCREENS (hash routes)
     #/  and  #/wc/<id>   Shift Handover: select workcenter + employee, read the
                          previous shift communication (tick "Read & understood"),
                          write the communication for the next shift,
                          edit / delete own entries
     #/records?...        Records: search any date range, print, Excel download
     #/status?date=       Shift Status: workcenter x shift (written / read)
     #/admin/<tab>        Admin (PIN): workcenters, employees, shift timings,
                          document control, audit trail, backup, security

   SECURITY NOTES
     - Every text from the server goes through esc() before it is put into
       HTML -> stops script injection (XSS).
     - Every write request carries the X-Requested-With header that the server
       requires (CSRF protection).
     - The admin PIN is sent once; the server returns a session token kept in
       sessionStorage (cleared when the browser tab closes).
     - The Employee ID is kept only in memory and is cleared after 15 minutes
       without use, so the next person on a shared PC starts clean.
   ============================================================================= */
'use strict';

/* ---------- 1. SMALL HELPERS ---------- */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
let BOOT = null;      // /api/bootstrap: workcenters, shifts, QAMS doc
let OFFSET = 0;       // ms between server clock and this PC's clock
let CLK = null;       // last clock from the server
let TOKEN = sessionStorage.getItem('mapl_token') || '';   // admin session token
let ME = null;        // verified employee {emp_id, name, designation}
let USERS = [];       // active employees for the "choose your name" list

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** '2026-12-03' -> '03-Dec-2026' */
const fd = iso => { if (!iso) return ''; const [y, m, d] = iso.slice(0, 10).split('-'); return `${d}-${MON[+m - 1]}-${y}`; };
/** '2026-12-03 06:15:00' -> '06:15' */
const ft = iso => iso ? iso.slice(11, 16) : '';
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const shiftOf = code => (BOOT && BOOT.shifts.find(x => x.code === code)) || {};
/** '1' -> 'Shift 1 (06:00–14:00)' */
const shiftLbl = code => { const s = shiftOf(code); return s.start ? `Shift ${code} (${s.start}–${s.end})` : `Shift ${code}`; };
const slotLbl = (d, c) => `${shiftLbl(c)} · ${fd(d)}`;
const nextRev = r => isNaN(+r) ? r + '-1' : String(+r + 1).padStart(2, '0');
const wcName = w => w ? `${w.code} – ${w.name}` : '';

/* ---------- 2. API CLIENT ---------- */
async function api(url, method = 'GET', body) {
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'MAPL-ShiftComm' };
  if (TOKEN) headers['X-Admin-Token'] = TOKEN;
  let r;
  try {
    r = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
  } catch (e) {
    const er = new Error('Cannot reach the MAPL server. Check that the server PC is ON and the server window is running.');
    er.status = 0; throw er;
  }
  let j = {};
  try { j = await r.json(); } catch (e) { /* non-JSON response */ }
  if (!r.ok) {
    const er = new Error(j.error || ('Error ' + r.status)); er.status = r.status;
    if (r.status === 401 && url.startsWith('/api/admin')) setToken('');
    throw er;
  }
  return j;
}
function setToken(t) {
  TOKEN = t;
  if (t) sessionStorage.setItem('mapl_token', t); else sessionStorage.removeItem('mapl_token');
  paintAdminFlag();
}

/* ---------- 3. MESSAGE TOAST + DIALOGS (SAP Fiori style) ----------
   toast()        short message at the bottom centre, disappears by itself
   modal()        dialog: title bar, content, footer toolbar with the main
                  (blue) button and Cancel on the right
   msgBox()       small confirmation box with a status icon (e.g. warning)
   selectDialog() value-help popup: search field + list, tap a line to choose */
let toastTimer = null;
function toast(msg, type = 'ok') {
  const t = $('#toast'); t.textContent = msg; t.className = 'show ' + (type === 'ok' ? '' : type);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = '', 3500);
}
const ICON = {
  search: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="6.8" cy="6.8" r="4.8" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.4 10.4 14.5 14.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  help: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4 6h8M4 8.5h8M4 11h5" stroke="currentColor" stroke-width="1.4"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 23 21H1Z" fill="#e9730c"/><path d="M12 9v6M12 17.5v.5" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>',
  ok: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#256f3a"/><path d="m7 12.5 3.2 3.2L17 9" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#0a6ed1"/><path d="M12 10.5v6.5M12 7v.5" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>'
};
/** Generic dialog. buttons: [{text, type: 'emph'|'neg'|'', click(dialog) -> false keeps it open}] */
function dialog({ title, body, buttons = [], size = 'm', icon = '', state = '' }) {
  const m = $('#modal');
  m.innerHTML = `<div class="mbg"><div class="mbox ${size} ${state ? 'st-' + state : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <header class="mhead">${icon ? `<span class="mico">${ICON[icon]}</span>` : ''}<h3>${title}</h3></header>
    <div class="mbody">${body}</div>
    <footer class="mfoot">${buttons.map((b, i) => `<button class="btn ${b.type === 'emph' ? 'primary' : b.type === 'neg' ? 'negative' : b.type === 'left' ? 'trans left' : 'trans'}" data-b="${i}" type="button">${b.text}</button>`).join('')}</footer></div></div>`;
  const onKey = e => { if (e.key === 'Escape') close(); };
  const close = () => { m.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  document.addEventListener('keydown', onKey);
  $('.mbg', m).addEventListener('mousedown', e => { if (e.target.classList.contains('mbg')) close(); });
  buttons.forEach((b, i) => {
    const el = $(`[data-b="${i}"]`, m);
    el.onclick = async () => {
      if (!b.click) return close();
      el.disabled = true;
      try { if (await b.click(m) !== false) close(); }
      catch (e) { toast(e.message, 'bad'); }
      finally { if (el.isConnected) el.disabled = false; }
    };
  });
  const f = $('.mbody input:not([type=radio]):not([type=checkbox]), .mbody textarea', m); if (f) setTimeout(() => f.focus(), 30);
  m.close = close;
  return m;
}
/** Short form of dialog(): OK button + Cancel. */
function modal(title, bodyHtml, okText, onOk, okType = 'emph') {
  return dialog({ title, body: bodyHtml, buttons: [{ text: okText, type: okType, click: onOk }, { text: 'Cancel' }] });
}
/** Confirmation box with an icon (warn / info / ok). */
function msgBox(icon, title, bodyHtml, okText, onOk, okType = 'emph') {
  return dialog({ title, body: bodyHtml, icon, size: 's', state: icon, buttons: [{ text: okText, type: okType, click: onOk }, { text: 'Cancel' }] });
}
/** Value help: items [{key, title, desc}], onSelect(item). extra = optional footer button on the left. */
function selectDialog({ title, items, placeholder = 'Search', onSelect, extra, current }) {
  const m = dialog({ title, size: 'm', body: `<div class="sfield">${ICON.search}<input id="sdQ" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"></div>
      <ul class="slist" id="sdL" role="listbox"></ul>`,
    buttons: [...(extra ? [{ text: extra.text, type: 'left', click: extra.click }] : []), { text: 'Cancel' }] });
  const list = $('#sdL', m), q = $('#sdQ', m);
  const draw = () => {
    const k = q.value.trim().toLowerCase();
    const hits = items.filter(i => !k || (i.title + ' ' + i.desc + ' ' + i.key).toLowerCase().includes(k));
    list.innerHTML = hits.map(i => `<li role="option" tabindex="0" data-k="${esc(i.key)}" class="${String(i.key) === String(current) ? 'sel' : ''}"><b>${esc(i.title)}</b>${i.desc ? `<span>${esc(i.desc)}</span>` : ''}</li>`).join('')
      || `<li class="none">No match${extra ? ` – use "${esc(extra.text)}"` : ''}</li>`;
    $$('li[data-k]', list).forEach(li => {
      const pick = () => { const it = items.find(i => String(i.key) === li.dataset.k); m.close(); onSelect(it); };
      li.onclick = pick; li.onkeydown = e => { if (e.key === 'Enter') pick(); };
    });
  };
  q.oninput = draw;
  q.onkeydown = e => { if (e.key === 'Enter') { const first = $('li[data-k]', list); if (first) first.click(); } };
  draw();
  return m;
}

/* ---------- 4. CLOCK ----------
   The server clock is the master. We keep the difference and tick locally;
   every 30 s we re-sync and detect a shift change. */
function syncClock(c) { CLK = c; OFFSET = new Date(c.now.replace(' ', 'T')).getTime() - Date.now(); paintClock(); }
const nowServer = () => new Date(Date.now() + OFFSET);
function paintClock() {
  const d = nowServer();
  $('#clkTime').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  $('#clkDate').textContent = `${pad(d.getDate())}-${MON[d.getMonth()]}-${d.getFullYear()}`;
  if (CLK) $('#clkShift').textContent = shiftLbl(CLK.shift);
}
setInterval(paintClock, 1000);
setInterval(async () => {
  try {
    const c = await api('/api/clock');
    const changed = CLK && (c.shift !== CLK.shift || c.in_grace !== CLK.in_grace);
    syncClock(c);
    if (changed && BOARD.wc) loadBoard();          // new shift: refresh the handover screen
  } catch (e) { /* server briefly unreachable - next try in 30 s */ }
}, 30000);

/* ---------- 5. START-UP DATA, FOOTER, ADMIN FLAG ---------- */
function paintFooter() {
  const d = BOOT.doc;
  $('#fDoc').textContent = d.doc_no; $('#fRev').textContent = d.rev_no;
  $('#fRevD').textContent = fd(d.rev_date); $('#fTitle').textContent = d.title;
  $('#appTitle').textContent = `${BOOT.company} · Bengaluru`;
}
async function loadBoot() { BOOT = await api('/api/bootstrap'); syncClock(BOOT.clock); paintFooter(); }
async function loadUsers() { try { USERS = await api('/api/users'); } catch (e) { USERS = []; } }
function paintAdminFlag() {
  let f = $('#admFlag');
  if (!TOKEN) { if (f) f.remove(); return; }
  if (!f) { f = document.createElement('a'); f.id = 'admFlag'; f.href = '#/admin'; f.style.marginLeft = 'auto'; $('.ni').append(f); }
  f.textContent = 'Admin logged in';
}

/* ---------- 6. EMPLOYEE (shared by the handover screen) ----------
   Type the Employee ID (or scan it) or pick the name from the value-help
   popup. Kept in memory only; cleared after 15 minutes without a key press
   or click on this PC. */
let idleTimer = null;
function touch() {
  clearTimeout(idleTimer);
  if (ME) idleTimer = setTimeout(() => { ME = null; paintWho(); renderLists(); }, 15 * 60 * 1000);
}
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, touch, { passive: true }));

function setMe(u) { ME = u; touch(); paintWho(); renderLists(); }
function paintWho(msg, cls) {
  const inp = $('#empIn'), w = $('#who'); if (!inp || !w) return;
  if (ME && document.activeElement !== inp) inp.value = `${ME.emp_id} – ${ME.name}`;
  if (!ME && !msg && document.activeElement !== inp) inp.value = '';
  if (msg) { w.innerHTML = msg; w.className = 'who ' + (cls || ''); return; }
  if (ME) { w.innerHTML = `<span class="good">✓ ${esc(ME.name)}</span>${ME.designation ? ' · ' + esc(ME.designation) : ''} <button class="lnk" id="empClr" type="button">Change</button>`; w.className = 'who'; $('#empClr').onclick = () => { ME = null; paintWho(); renderLists(); pickEmployee(); }; }
  else { w.textContent = 'Type your Employee ID or choose your name'; w.className = 'who muted'; }
}
/** Value-help popup to choose an employee (with "New employee"). then() runs after a choice. */
async function pickEmployee(then) {
  await loadUsers();
  selectDialog({ title: 'Select Employee', placeholder: 'Search by name or Employee ID', current: ME && ME.emp_id,
    items: USERS.map(u => ({ key: u.emp_id, title: u.name, desc: u.emp_id })),
    extra: { text: 'New Employee', click: () => { setTimeout(() => newEmployee('', then), 0); } },
    onSelect: async it => { try { const u = await api('/api/users/' + encodeURIComponent(it.key)); setMe(u); if (then) then(); } catch (e) { toast(e.message, 'bad'); } } });
}
/** "New Employee" popup (also opened when a typed ID is not registered). */
function newEmployee(id, then) {
  const m = dialog({ title: 'New Employee', size: 's', body: `<p class="muted" style="margin-top:0">Add yourself once. Next time just type your Employee ID.</p>
      <label for="neId">Employee ID *</label><input id="neId" maxlength="20" value="${esc(id)}" autocomplete="off">
      <label for="neName">Full name *</label><input id="neName" maxlength="60" autocomplete="off">
      <label for="neDes">Designation</label><input id="neDes" maxlength="40" placeholder="e.g. Operator, Supervisor" autocomplete="off">`,
    buttons: [{ text: 'Add', type: 'emph', click: async dm => {
      const u = await api('/api/users', 'POST', { emp_id: $('#neId', dm).value, name: $('#neName', dm).value, designation: $('#neDes', dm).value });
      await loadUsers(); setMe(u); toast('Employee added'); if (then) setTimeout(then, 0);
    } }, { text: 'Cancel' }] });
  if (id) setTimeout(() => $('#neName', m).focus(), 40);
}
/** Make sure an employee is chosen, then continue. */
function needMe(then) { if (ME) return then(); toast('Enter your Employee ID first', 'warn'); pickEmployee(then); }
function empBox() {
  const inp = $('#empIn'); let seq = 0;
  paintWho();
  async function lookup() {
    const raw = inp.value.trim();
    if (!raw) { if (ME) { ME = null; renderLists(); } paintWho(); return; }
    const m = raw.match(/^([A-Za-z0-9._/-]{1,20})(\s+[–-]\s+.*)?$/);
    if (!m) { paintWho('Type your Employee ID, or use the list button', 'bad'); return; }
    const id = m[1].toUpperCase(); if (ME && ME.emp_id === id) { paintWho(); return; }
    const my = ++seq; paintWho('Checking…', 'muted');
    try {
      const u = await api('/api/users/' + encodeURIComponent(id)); if (my !== seq) return;
      if (!u.active) { ME = null; renderLists(); paintWho('This Employee ID is deactivated – contact Admin', 'bad'); return; }
      setMe(u);
    } catch (e) {
      if (my !== seq) return;
      ME = null; renderLists();
      if (e.status === 404) { paintWho(`Employee ID <b>${esc(id)}</b> is not registered`, 'warn'); newEmployee(id); }
      else paintWho(esc(e.message), 'bad');
    }
  }
  inp.addEventListener('focus', () => { if (ME) inp.select(); });
  inp.addEventListener('change', lookup);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
  $('#empVH').onclick = () => pickEmployee();
}

/* ---------- 7. ROUTER ---------- */
async function render() {
  const h = location.hash.slice(1) || '/'; const [path, qs = ''] = h.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent); const view = parts[0] || 'home';
  $$('.nav a[data-v]').forEach(a => a.classList.toggle('on', a.dataset.v === view || (view === 'wc' && a.dataset.v === 'home')));
  BOARD.wc = null; $('#modal').innerHTML = '';
  const app = $('#app'); app.innerHTML = '<div class="loading">Loading…</div>';
  window.scrollTo(0, 0);
  try {
    if (view === 'home') {
      const last = localStorage.getItem('mapl_wc');
      if (!new URLSearchParams(qs).has('all') && last && BOOT.workcenters.some(w => String(w.id) === last)) { location.replace('#/wc/' + last); return; }
      await vHandover(app, null);
    }
    else if (view === 'wc') await vHandover(app, parts[1]);
    else if (view === 'records') await vRecords(app, new URLSearchParams(qs));
    else if (view === 'status') await vStatus(app, new URLSearchParams(qs));
    else if (view === 'admin') await vAdmin(app, parts[1] || 'wc');
    else app.innerHTML = '<div class="panel empty">Page not found. <a href="#/">Go to Shift Handover</a></div>';
  } catch (e) { app.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}

/* ---------- 8. SHIFT HANDOVER ----------
   1 workcenter + employee (value-help popups)
   2 previous shift communication with "Read & understood" tick boxes (left)
   3 entries written this shift + "Write communication" popup (right) */
const BOARD = { wc: null, data: null, timer: null };

function pickWorkcenter() {
  selectDialog({ title: 'Select Workcenter', placeholder: 'Search by name or code', current: BOARD.wc && BOARD.wc.id,
    items: BOOT.workcenters.map(w => ({ key: w.id, title: w.name, desc: w.code + (w.area ? ' · ' + w.area : '') })),
    onSelect: it => { localStorage.setItem('mapl_wc', String(it.key)); location.hash = '#/wc/' + it.key; } });
}

async function vHandover(app, key) {
  const wc = key ? (BOOT.all_workcenters.find(w => String(w.id) === String(key) || w.code.toLowerCase() === String(key).toLowerCase())) : null;
  if (key && !wc) { app.innerHTML = `<div class="error">Workcenter "${esc(key)}" not found. <a href="#/?all">Select a workcenter</a></div>`; return; }
  app.innerHTML = `
    <div class="panel noprint"><div class="idbar">
      <div><label for="wcIn">Workcenter</label>
        <div class="vh"><input id="wcIn" readonly placeholder="Select your workcenter" value="${wc ? esc(wcName(wc)) + (wc.active ? '' : ' (removed)') : ''}"><button class="vhb" id="wcVH" type="button" title="Select workcenter" aria-label="Select workcenter">${ICON.help}</button></div>
        <div class="who muted">${wc ? 'Remembered on this PC' : 'Tap to choose from the list'}</div></div>
      <div><label for="empIn">Employee</label>
        <div class="vh"><input id="empIn" placeholder="Type Employee ID" autocomplete="off" spellcheck="false" maxlength="60"><button class="vhb" id="empVH" type="button" title="Choose your name" aria-label="Choose your name">${ICON.help}</button></div>
        <div class="who" id="who"></div></div>
    </div></div>
    <div id="boardBox"></div>`;
  $('#wcIn').onclick = pickWorkcenter; $('#wcVH').onclick = pickWorkcenter;
  empBox();
  if (!wc) { wcPicker($('#boardBox')); if (!new URLSearchParams(location.hash.split('?')[1] || '').has('all')) pickWorkcenter(); return; }
  localStorage.setItem('mapl_wc', String(wc.id));
  BOARD.wc = wc;
  $('#boardBox').innerHTML = `<div class="board"><div class="panel" id="pPrev"><div class="loading">Loading…</div></div><div class="panel" id="pCur"></div></div>`;
  loadUsers();
  await loadBoard();
}

async function loadBoard() {
  if (!BOARD.wc) return;
  const wcId = BOARD.wc.id;
  try {
    const d = await api('/api/board?wc=' + wcId);
    if (!BOARD.wc || BOARD.wc.id !== wcId) return;      // user moved on meanwhile
    BOARD.data = d; syncClock(d.clock);
    renderLists();
  } catch (e) { const p = $('#pPrev'); if (p) p.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  clearTimeout(BOARD.timer);
  BOARD.timer = setTimeout(() => { if (BOARD.wc && BOARD.wc.id === wcId && !$('#modal').innerHTML) loadBoard(); }, 60000);   // auto refresh
}

/** Can the person on screen (or Admin) edit / delete this entry? */
const canChange = e => !!TOKEN || (ME && ME.emp_id === e.emp_id && !e.acks.length);

function entryHtml(e, opts) {
  const mine = ME && ME.emp_id === e.emp_id;
  const myAck = ME && e.acks.find(a => a.emp_id === ME.emp_id);
  let chk = '';
  if (opts.tick) {
    if (mine) chk = '<input type="checkbox" disabled title="Written by you">';
    else if (myAck) chk = '<input type="checkbox" checked disabled title="Already confirmed">';
    else chk = `<input type="checkbox" class="ack" value="${e.id}" aria-label="Read and understood">`;
  }
  const reads = e.acks.length
    ? `<span class="good">Read &amp; understood:</span> ${e.acks.map(a => `${esc(a.emp_name)} (${esc(a.emp_id)}, ${ft(a.acked_at)})`).join(', ')}`
    : `<span class="tag wait" style="margin-left:0">Not read yet</span>`;
  return `<div class="entry ${mine ? 'mine' : ''} ${myAck ? 'done' : ''}" data-id="${e.id}">
    ${opts.tick ? `<label class="chk">${chk}</label>` : ''}
    <div class="body">
      <div class="txt">${esc(e.text)}</div>
      <div class="meta">Written by <b>${esc(e.emp_name)}</b> (${esc(e.emp_id)}) · ${ft(e.created_at)}, ${fd(e.created_at)}${mine ? '<span class="tag ok">You</span>' : ''}${e.edited_at ? `<span class="tag edt">Edited ${ft(e.edited_at)}</span>` : ''}${myAck ? `<span class="tag ok">Read by you ${ft(myAck.acked_at)}</span>` : ''}</div>
      <div class="reads">${reads}</div>
      ${canChange(e) ? `<div class="acts noprint"><button class="btn sm ed" type="button">Edit</button><button class="btn sm danger del" type="button">Delete</button></div>` : ''}
    </div></div>`;
}

function renderLists() {
  const d = BOARD.data, pp = $('#pPrev'), pc = $('#pCur');
  if (!d || !pp || !pc) return;
  const checked = new Set($$('.ack:checked', pp).map(c => c.value));
  const prev = d.previous, ear = d.earlier;
  const ackable = [...prev, ...(ear ? ear.items : [])].filter(e => !(ME && (ME.emp_id === e.emp_id || e.acks.some(a => a.emp_id === ME.emp_id))));
  pp.innerHTML = `
    <div class="ph"><div><h3>Previous shift communication</h3><span class="sub">${esc(slotLbl(d.prev_slot.date, d.prev_slot.shift))}</span></div>
      ${prev.length || ear ? `<span class="tbar noprint"><label class="selall"><input type="checkbox" id="ackAll" ${ackable.length ? '' : 'disabled'}> Select all</label>
      <button class="btn primary" id="ackGo" type="button" ${ackable.length ? '' : 'disabled'}>Confirm Read &amp; Understood</button></span>` : ''}</div>
    ${prev.length ? prev.map(e => entryHtml(e, { tick: true })).join('') : '<div class="empty">No communication was written in the previous shift.</div>'}
    ${ear ? `<details class="earlier" ${prev.length ? '' : 'open'}><summary>Earlier communication – ${esc(slotLbl(ear.date, ear.shift))}</summary>${ear.items.map(e => entryHtml(e, { tick: true })).join('')}</details>` : ''}`;
  $$('.ack', pp).forEach(c => { if (checked.has(c.value)) c.checked = true; });
  const all = $('#ackAll', pp);
  if (all) all.onchange = () => $$('.ack', pp).forEach(c => { c.checked = all.checked; });
  const go = $('#ackGo', pp); if (go) go.onclick = () => needMe(confirmRead);

  pc.innerHTML = `<div class="ph"><div><h3>Written this shift</h3><span class="sub">${esc(slotLbl(d.cur_slot.date, d.cur_slot.shift))}</span></div>
      ${d.current.length ? '<span class="tbar noprint"><button class="btn primary" id="writeBtn" type="button">+ Write Communication</button></span>' : ''}</div>
    ${d.current.length ? d.current.map(e => entryHtml(e, { tick: false })).join('') : `<div class="empty">Nothing written yet in this shift.<div style="margin-top:12px" class="noprint"><button class="btn primary big" id="writeBtn" type="button">+ Write Communication</button></div></div>`}`;
  $('#writeBtn', pc).onclick = () => needMe(writeEntry);
  const all3 = [...prev, ...(ear ? ear.items : []), ...d.current];
  $$('.entry', $('#boardBox')).forEach(el => {
    const e = all3.find(x => String(x.id) === el.dataset.id); if (!e) return;
    const ed = $('button.ed', el), dl = $('button.del', el);
    if (ed) ed.onclick = () => editEntry(e, loadBoard);
    if (dl) dl.onclick = () => deleteEntry(e, loadBoard);
  });
}

/** "New Shift Communication" popup. */
function writeEntry() {
  const c = BOARD.data.clock, wc = BOARD.wc;
  const grace = c.in_grace ? `<label>Shift *</label><div class="seg" role="radiogroup">
      <label><input type="radio" name="gr" value="prev"><span>${esc(shiftLbl(c.prev_shift))} – just ended</span></label>
      <label><input type="radio" name="gr" value="cur"><span>${esc(shiftLbl(c.shift))} – current</span></label></div>
      <p class="hint" style="margin-top:4px">Shift ${esc(c.prev_shift)} has just ended – select the shift this communication is from.</p>`
    : `<label>Shift</label><div class="ro">${esc(slotLbl(c.shift_date, c.shift))} <span class="muted">(automatic)</span></div>`;
  const m = dialog({ title: 'New Shift Communication', size: 'l', body: `
      <div class="fgrid"><div><label>Workcenter</label><div class="ro">${esc(wcName(wc))}</div></div>
        <div><label>Written by</label><div class="ro">${esc(ME.name)} (${esc(ME.emp_id)})</div></div></div>
      ${grace}
      <label for="txt">Shift communication *</label>
      <textarea id="txt" maxlength="2000" rows="8" placeholder="Handover points for the next shift: job status, pending work, machine and tooling condition, quality and safety points, instructions."></textarea>
      <div class="count"><span id="cnt">0</span> / 2000</div>`,
    buttons: [{ text: 'Save', type: 'emph', click: async dm => {
      const text = $('#txt', dm).value.trim(), gr = $('input[name=gr]:checked', dm);
      if (c.in_grace && !gr) { toast('Select the shift this communication is from', 'bad'); return false; }
      if (text.length < 3) { toast('Write the shift communication', 'bad'); $('#txt', dm).focus(); return false; }
      const r = await api('/api/comms', 'POST', { emp_id: ME.emp_id, wc_id: wc.id, text, for_previous: !!(gr && gr.value === 'prev') });
      toast(`Saved – ${shiftLbl(r.shift)}, ${fd(r.shift_date)}`); loadBoard();
    } }, { text: 'Cancel' }] });
  $('#txt', m).oninput = e => { $('#cnt', m).textContent = e.target.value.length; };
}

async function confirmRead() {
  const ids = $$('#pPrev .ack:checked').map(c => +c.value);
  if (!ids.length) { toast('Tick the entries you have read', 'bad'); return; }
  msgBox('info', 'Confirm Read & Understood', `<p style="margin:0">${esc(ME.name)} (${esc(ME.emp_id)}) confirms having read and understood <b>${ids.length === 1 ? 'the selected entry' : 'the ' + ids.length + ' selected entries'}</b>.</p>`,
    'Confirm', async () => {
      await api('/api/ack', 'POST', { emp_id: ME.emp_id, ids });
      toast('Read & understood recorded'); await loadBoard();
    });
}

function editEntry(e, after) {
  const m = modal('Edit Shift Communication', `<div class="fgrid"><div><label>Workcenter</label><div class="ro">${esc(e.wc_code)} – ${esc(e.wc_name)}</div></div>
      <div><label>Shift</label><div class="ro">${esc(slotLbl(e.shift_date, e.shift))}</div></div></div>
    <label for="eT">Shift communication *</label><textarea id="eT" maxlength="2000" rows="8">${esc(e.text)}</textarea>
    <p class="hint">The old text is kept in the change log.</p>`, 'Save', async () => {
      await api(`/api/comms/${e.id}/edit`, 'POST', { emp_id: ME ? ME.emp_id : '', text: $('#eT', m).value });
      toast('Entry updated'); await after();
    });
  m.querySelector('.mbox').classList.replace('m', 'l');
}
function deleteEntry(e, after) {
  msgBox('warn', 'Delete Entry', `<div class="quote">${esc(e.text)}</div>
    <p class="hint" style="margin-top:8px">Written by ${esc(e.emp_name)} (${esc(e.emp_id)}) · ${ft(e.created_at)}, ${fd(e.created_at)}.<br>The entry is removed from all screens; a copy is kept in the change log.</p>`,
  'Delete', async () => {
    await api(`/api/comms/${e.id}`, 'DELETE', { emp_id: ME ? ME.emp_id : '' });
    toast('Entry deleted'); await after();
  }, 'neg');
}

/** Home without a workcenter: plain list to pick from. */
function wcPicker(box) {
  box.innerHTML = `<div class="panel"><div class="ph"><h3>Select your workcenter</h3></div>
    <div class="wclist">${BOOT.workcenters.map(w => `<a href="#/wc/${w.id}"><span><span class="c">${esc(w.code)}</span>${esc(w.name)}</span></a>`).join('')}</div></div>`;
}

/* ---------- 9. RECORDS (search, print, Excel) ---------- */
async function vRecords(app, qs) {
  if (!CLK) syncClock(await api('/api/clock'));
  const today = CLK.shift_date, wk = ymd(new Date(new Date(today + 'T00:00:00').getTime() - 6 * 864e5));
  const p = { date: qs.get('date') || wk, to: qs.get('to') || today, wc: qs.get('wc') || 'all', shift: qs.get('shift') || 'all', q: qs.get('q') || '' };
  app.innerHTML = `<div class="pagehead"><div><h2>Records</h2><p>Search shift communication by date, workcenter, shift or word. Download to Excel or print.</p></div>
      <div class="frow noprint"><button class="btn primary" id="xAll" type="button">Download all records (Excel)</button></div></div>
    <div class="panel noprint"><div class="pb"><div class="frow">
      <div><label for="fD">From date</label><input type="date" id="fD" value="${esc(p.date)}"></div>
      <div><label for="fT">To date</label><input type="date" id="fT" value="${esc(p.to)}"></div>
      <div><label for="fW">Workcenter</label><select id="fW"><option value="all">All workcenters</option>${BOOT.all_workcenters.map(w => `<option value="${w.id}" ${String(w.id) === p.wc ? 'selected' : ''}>${esc(wcName(w))}${w.active ? '' : ' (removed)'}</option>`).join('')}</select></div>
      <div style="flex:0 1 150px"><label for="fS">Shift</label><select id="fS"><option value="all">All shifts</option>${BOOT.shifts.map(s => `<option value="${esc(s.code)}" ${s.code === p.shift ? 'selected' : ''}>Shift ${esc(s.code)}</option>`).join('')}</select></div>
      <div><label for="fQ">Word / name / Emp ID</label><input id="fQ" value="${esc(p.q)}" maxlength="60"></div>
      <button class="btn primary" id="fGo" type="button">Search</button></div></div></div>
    <div id="res"><div class="loading">Loading…</div></div>`;
  const go = () => { const x = new URLSearchParams({ date: $('#fD').value, to: $('#fT').value, wc: $('#fW').value, shift: $('#fS').value, q: $('#fQ').value.trim() }); location.hash = '#/records?' + x; };
  $('#fGo').onclick = go; $('#fQ').onkeydown = e => { if (e.key === 'Enter') go(); };
  $('#xAll').onclick = () => exportExcel({}, 'All records');
  let data;
  try { data = await api('/api/comms?' + new URLSearchParams(p)); }
  catch (e) { $('#res').innerHTML = `<div class="error">${esc(e.message)}</div>`; return; }
  const items = data.items;
  const wcF = BOOT.all_workcenters.find(w => String(w.id) === p.wc);
  const sel = `${fd(data.from)} to ${fd(data.to)}${wcF ? ' · ' + wcName(wcF) : ''}${p.shift !== 'all' ? ' · Shift ' + p.shift : ''}${p.q ? ' · "' + p.q + '"' : ''}`;
  $('#res').innerHTML = `<div class="panel"><div class="ph"><h3>Search results</h3><span class="sub">${esc(sel)}</span>
      <span class="noprint" style="display:flex;gap:8px"><button class="btn sm" id="xSel" type="button">Download Excel</button><button class="btn sm" id="pr" type="button">Print</button></span></div>
    <div class="tblwrap"><table class="tbl"><thead><tr><th>Date</th><th>Shift</th><th>Workcenter</th><th>Shift communication</th><th>Written by</th><th>Read &amp; understood by</th>${TOKEN ? '<th class="noprint"></th>' : ''}</tr></thead><tbody>
    ${items.map(e => `<tr data-id="${e.id}"><td class="nw">${fd(e.shift_date)}</td><td class="nw">Shift ${esc(e.shift)}</td><td>${esc(e.wc_code)} – ${esc(e.wc_name)}</td>
      <td class="txt">${esc(e.text)}${e.edited_at ? ` <span class="tag edt">Edited</span>` : ''}</td>
      <td class="nw">${esc(e.emp_name)}<br><span class="muted small">${esc(e.emp_id)} · ${ft(e.created_at)}</span></td>
      <td>${e.acks.length ? e.acks.map(a => `${esc(a.emp_name)} <span class="muted small">(${ft(a.acked_at)})</span>`).join('<br>') : '<span class="warn">Not read</span>'}</td>
      ${TOKEN ? '<td class="acts noprint"><button class="btn sm ed" type="button">Edit</button> <button class="btn sm danger del" type="button">Delete</button></td>' : ''}</tr>`).join('')
    || `<tr><td colspan="7" class="empty">No shift communication found for this selection.</td></tr>`}</tbody></table></div></div>
    <p class="hint noprint">${TOKEN ? 'Admin is logged in: any entry can be edited or deleted here.' : 'Writers can edit or delete their own entry on the Shift Handover screen until it is read. Admin can change any entry here after login.'}</p>`;
  $('#xSel').onclick = () => exportExcel(p, sel);
  $('#pr').onclick = () => window.print();
  if (TOKEN) $$('tr[data-id]').forEach(tr => {
    const e = items.find(x => String(x.id) === tr.dataset.id);
    $('.ed', tr).onclick = () => editEntry(e, render);
    $('.del', tr).onclick = () => deleteEntry(e, render);
  });
}

/** Fetch the records and save them as an Excel workbook (2 sheets). */
async function exportExcel(p, selection) {
  toast('Preparing Excel file…', 'warn');
  try {
    const q = {}; ['date', 'to', 'wc', 'shift', 'q'].forEach(k => { if (p[k] && p[k] !== 'all') q[k] = p[k]; });
    const d = await api('/api/export?' + new URLSearchParams(q));
    const doc = d.doc, gen = `${fd(d.generated)} ${ft(d.generated)}`;
    const title = [`${d.company} – ${doc.title}`, `QAMS Doc No: ${doc.doc_no}    Rev No: ${doc.rev_no}    Rev Date: ${fd(doc.rev_date)}`,
      `Selection: ${selection}    Generated: ${gen}`];
    const sh = c => { const s = d.shifts.find(x => x.code === c); return s ? `${s.start}–${s.end}` : ''; };
    const rows = d.items.map(e => [e.id, fd(e.shift_date), 'Shift ' + e.shift, sh(e.shift), e.wc_code, e.wc_name, e.text, e.emp_id, e.emp_name,
      `${fd(e.created_at)} ${ft(e.created_at)}`, e.edited_at ? `${fd(e.edited_at)} ${ft(e.edited_at)}` : '',
      e.acks.map(a => `${a.emp_name} (${a.emp_id}) ${fd(a.acked_at)} ${ft(a.acked_at)}`).join('\n'), e.acks.length]);
    const chg = d.changes.map(c => [c.comm_id, fd(c.shift_date), 'Shift ' + c.shift, `${c.wc_code} – ${c.wc_name}`, c.action === 'DELETE' ? 'Deleted' : 'Edited',
      c.old_text, c.new_text, c.emp_id, c.emp_name, `${fd(c.changed_at)} ${ft(c.changed_at)}`]);
    const stamp = d.generated.replace(/[-: ]/g, '').slice(0, 12);
    const tag = q.date || q.to ? `${q.date || 'start'}_to_${q.to || 'today'}` : 'All';
    XLSX.download(`MAPL_Shift_Communication_${tag}_${stamp}.xlsx`, [
      { name: 'Shift Communication', title, rows, empty: 'No shift communication for this selection',
        head: ['Ref No', 'Shift Date', 'Shift', 'Shift Timing', 'Workcenter Code', 'Workcenter', 'Shift Communication', 'Written By - Emp ID',
          'Written By - Name', 'Written At', 'Edited At', 'Read & Understood By', 'No. of Readers'],
        widths: [8, 13, 9, 13, 14, 26, 70, 14, 22, 17, 17, 40, 10] },
      { name: 'Change Log', title: [title[0], 'Change log: entries edited or deleted (text before and after)', title[2]], rows: chg, empty: 'No edits or deletions',
        head: ['Ref No', 'Shift Date', 'Shift', 'Workcenter', 'Action', 'Text Before', 'Text After', 'Changed By - Emp ID', 'Changed By - Name', 'Changed At'],
        widths: [8, 13, 9, 30, 10, 55, 55, 16, 22, 17] }]);
    toast('Excel file downloaded');
  } catch (e) { toast(e.message, 'bad'); }
}

/* ---------- 10. SHIFT STATUS (workcenter x shift) ---------- */
async function vStatus(app, qs) {
  if (!CLK) syncClock(await api('/api/clock'));
  const d = qs.get('date') || CLK.shift_date; const st = await api('/api/status?date=' + encodeURIComponent(d));
  const curIdx = st.shifts.findIndex(s => s.code === CLK.shift);
  const rows = st.workcenters.map(w => `<tr><td><b>${esc(w.code)}</b> – ${esc(w.name)}${w.active ? '' : ' <span class="muted small">(removed)</span>'}</td>${st.shifts.map((s, i) => {
    const x = w.shifts[s.code] || {};
    const state = d < CLK.shift_date ? 'past' : d > CLK.shift_date ? 'future' : i < curIdx ? 'past' : i === curIdx ? 'now' : 'future';
    const link = `#/records?date=${d}&to=${d}&wc=${w.id}&shift=${encodeURIComponent(s.code)}`;
    if (x.entries) {
      return `<td><a class="cell ${x.readers ? 'ok' : 'wait'}" href="${link}">Written (${x.entries})<small>${x.readers ? 'Read by: ' + esc(x.names) : 'Not read yet'}</small></a></td>`;
    }
    if (state === 'future') return '<td><span class="cell na">–</span></td>';
    if (state === 'now') return '<td><span class="cell na">Not written yet</span></td>';
    return '<td><span class="cell bad">Not written</span></td>';
  }).join('')}</tr>`).join('');
  app.innerHTML = `<div class="pagehead"><div><h2>Shift Status</h2><p>Has each workcenter written its shift communication, and has the next shift read it?</p></div>
      <div class="frow noprint"><div><input type="date" id="sD" value="${esc(d)}" aria-label="Date"></div><button class="btn primary" id="sGo" type="button">Show</button><button class="btn" id="sPr" type="button">Print</button></div></div>
    <div class="panel"><div class="ph"><h3>${fd(d)}</h3></div>
    <div class="tblwrap"><table class="tbl mx"><thead><tr><th>Workcenter</th>${st.shifts.map(s => `<th>${esc(shiftLbl(s.code))}</th>`).join('')}</tr></thead><tbody>${rows || '<tr><td>No workcenters</td></tr>'}</tbody></table></div></div>`;
  $('#sGo').onclick = () => { location.hash = '#/status?date=' + $('#sD').value; };
  $('#sPr').onclick = () => window.print();
}

/* ---------- 11. ADMIN ---------- */
async function vAdmin(app, tab) {
  if (!TOKEN) {
    app.innerHTML = `<div class="panel narrow"><div class="ph"><h3>Admin login</h3></div><div class="pb">
      <p class="muted" style="margin-top:0">Workcenters, employees, shift timings, document control, audit trail, backup and security. Admin can also edit or delete any entry.</p>
      <label for="pin">Admin PIN</label><input type="password" id="pin" autocomplete="off">
      <div style="margin-top:12px"><button class="btn primary" id="pinGo" type="button">Login</button></div>
      <p class="hint">After repeated wrong PINs this PC is locked for some minutes. The PIN is changed on the server PC with <code>python server.py --set-pin</code>.</p></div></div>`;
    const go = async () => {
      try { const r = await api('/api/admin/login', 'POST', { pin: $('#pin').value }); setToken(r.token); render(); }
      catch (e) { toast(e.message, 'bad'); $('#pin').value = ''; }
    };
    $('#pinGo').onclick = go; $('#pin').onkeydown = e => { if (e.key === 'Enter') go(); }; $('#pin').focus(); return;
  }
  const tabs = [['wc', 'Workcenters'], ['users', 'Employees'], ['shifts', 'Shift Timings'], ['doc', 'Document Control'], ['audit', 'Audit Trail'], ['backup', 'Backup'], ['security', 'Security']];
  app.innerHTML = `<div class="pagehead"><div><h2>Admin</h2></div><button class="btn sm" id="logout" type="button">Logout</button></div>
    <div class="tabs">${tabs.map(([k, l]) => `<a href="#/admin/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</div><div id="ad"><div class="loading">Loading…</div></div>`;
  $('#logout').onclick = async () => { try { await api('/api/admin/logout', 'POST', {}); } catch (e) { /* already ended */ } setToken(''); location.hash = '#/'; };
  const fn = { wc: aWC, users: aUsers, shifts: aShifts, doc: aDoc, audit: aAudit, backup: aBackup, security: aSecurity }[tab] || aWC;
  try { await fn($('#ad')); }
  catch (e) { if (e.status === 401) { render(); return; } throw e; }
}

/** Workcenters: add, edit, remove (hide), restore, delete if no records. */
async function aWC(box) {
  const rows = await api('/api/admin/workcenters');
  box.innerHTML = `<div class="panel"><div class="ph"><h3>Add workcenter</h3></div><div class="pb"><div class="frow">
      <div><input id="nCode" placeholder="Code, e.g. WC-17" maxlength="20" aria-label="Code"></div><div><input id="nName" placeholder="Name, e.g. Autoclave" maxlength="60" aria-label="Name"></div>
      <div><input id="nArea" placeholder="Area (optional)" maxlength="40" aria-label="Area"></div><button class="btn primary" id="nAdd" type="button">Add</button></div>
      <p class="hint">Adding or removing workcenters changes the controlled format – record a revision in <a href="#/admin/doc">Document Control</a>.</p></div></div>
    <div class="panel"><div class="ph"><h3>Workcenters (${rows.length})</h3></div><div class="tblwrap"><table class="tbl"><thead><tr><th>Order</th><th>Code</th><th>Name</th><th>Area</th><th>Entries</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(w => `<tr class="${w.active ? '' : 'inactive'}" data-id="${w.id}"><td>${w.sort}</td><td><b>${esc(w.code)}</b></td><td>${esc(w.name)}</td><td>${esc(w.area)}</td><td>${w.records}</td>
      <td>${w.active ? '<span class="good">Active</span>' : '<span class="bad">Removed</span>'}</td>
      <td class="acts"><button class="btn sm ed" type="button">Edit</button> <button class="btn sm tg" type="button">${w.active ? 'Remove' : 'Restore'}</button> ${w.records ? '' : '<button class="btn sm danger del" type="button">Delete</button>'}</td></tr>`).join('')}</tbody></table></div>
    <div class="pf small muted"><b>Remove</b> hides the workcenter from the screens but keeps its records. <b>Delete</b> is possible only when it has no entries.</div></div>`;
  const reload = async () => { await loadBoot(); await aWC(box); };
  $('#nAdd').onclick = async () => { try { await api('/api/admin/workcenters', 'POST', { code: $('#nCode').value, name: $('#nName').value, area: $('#nArea').value }); toast('Workcenter added'); await reload(); } catch (e) { toast(e.message, 'bad'); } };
  $$('tr[data-id]', box).forEach(tr => {
    const w = rows.find(r => String(r.id) === tr.dataset.id);
    $('.ed', tr).onclick = () => { const m = modal('Edit workcenter', `<label>Code</label><input id="eC" value="${esc(w.code)}" maxlength="20"><label>Name</label><input id="eN" value="${esc(w.name)}" maxlength="60"><label>Area</label><input id="eA" value="${esc(w.area)}" maxlength="40"><label>Display order</label><input id="eS" type="number" value="${w.sort}">`, 'Save',
      async () => { await api('/api/admin/workcenters/' + w.id, 'POST', { code: $('#eC', m).value, name: $('#eN', m).value, area: $('#eA', m).value, sort: +$('#eS', m).value }); toast('Saved'); await reload(); }); };
    $('.tg', tr).onclick = async () => {
      if (w.active && !confirm(`Remove ${w.code} from the screens? Its records stay saved and it can be restored later.`)) return;
      try { await api('/api/admin/workcenters/' + w.id, 'POST', { active: !w.active }); toast(w.active ? 'Removed' : 'Restored'); await reload(); } catch (e) { toast(e.message, 'bad'); }
    };
    const del = $('.del', tr);
    if (del) del.onclick = async () => { if (!confirm(`Delete ${w.code} permanently?`)) return; try { await api('/api/admin/workcenters/' + w.id, 'DELETE'); toast('Deleted'); await reload(); } catch (e) { toast(e.message, 'bad'); } };
  });
}

/** Employees: add, edit, deactivate / activate, delete if no records. */
async function aUsers(box) {
  const rows = await api('/api/admin/users');
  box.innerHTML = `<div class="panel"><div class="ph"><h3>Add employee</h3></div><div class="pb"><div class="frow">
      <div><input id="uI" placeholder="Employee ID" maxlength="20" aria-label="Employee ID"></div><div><input id="uN" placeholder="Full name" maxlength="60" aria-label="Full name"></div>
      <div><input id="uD" placeholder="Designation" maxlength="40" aria-label="Designation"></div><div><input id="uP" placeholder="Department" maxlength="40" aria-label="Department"></div>
      <button class="btn primary" id="uAdd" type="button">Add</button></div>
      <p class="hint">Employees can also add themselves on the Shift Handover screen. For a person who has left, use <b>Deactivate</b> – old records keep the name.</p></div></div>
    <div class="panel"><div class="ph"><h3>Employees (${rows.length})</h3><input id="uF" placeholder="Filter by ID or name" style="max-width:260px" aria-label="Filter"></div>
    <div class="tblwrap"><table class="tbl"><thead><tr><th>Emp ID</th><th>Name</th><th>Designation</th><th>Department</th><th>Added</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(u => `<tr class="${u.active ? '' : 'inactive'}" data-id="${esc(u.emp_id)}" data-k="${esc((u.emp_id + ' ' + u.name).toLowerCase())}"><td><b>${esc(u.emp_id)}</b></td><td>${esc(u.name)}</td><td>${esc(u.designation)}</td><td>${esc(u.dept)}</td><td class="nw">${fd(u.created_at)}</td>
      <td>${u.active ? '<span class="good">Active</span>' : '<span class="bad">Inactive</span>'}</td><td class="acts"><button class="btn sm ed" type="button">Edit</button> <button class="btn sm tg" type="button">${u.active ? 'Deactivate' : 'Activate'}</button> <button class="btn sm danger del" type="button">Delete</button></td></tr>`).join('')
    || '<tr><td colspan="7" class="empty">No employees yet.</td></tr>'}</tbody></table></div>
    <div class="pf small muted"><b>Delete</b> works only for an employee with no entries and no read ticks (for example, added by mistake).</div></div>`;
  const reload = async () => { await loadUsers(); await aUsers(box); };
  $('#uF').oninput = e => { const k = e.target.value.toLowerCase(); $$('tr[data-k]', box).forEach(t => t.classList.toggle('hidden', !t.dataset.k.includes(k))); };
  $('#uAdd').onclick = async () => { try { await api('/api/users', 'POST', { emp_id: $('#uI').value, name: $('#uN').value, designation: $('#uD').value, dept: $('#uP').value }); toast('Employee added'); await reload(); } catch (e) { toast(e.message, 'bad'); } };
  $$('tr[data-id]', box).forEach(tr => {
    const u = rows.find(r => r.emp_id === tr.dataset.id);
    $('.ed', tr).onclick = () => { const m = modal(`Edit employee ${esc(u.emp_id)}`, `<label>Name</label><input id="eN" value="${esc(u.name)}" maxlength="60"><label>Designation</label><input id="eD" value="${esc(u.designation)}" maxlength="40"><label>Department</label><input id="eP" value="${esc(u.dept)}" maxlength="40"><p class="hint">Past records keep the name as it was when they were written.</p>`, 'Save',
      async () => { await api('/api/admin/users/' + encodeURIComponent(u.emp_id), 'POST', { name: $('#eN', m).value, designation: $('#eD', m).value, dept: $('#eP', m).value }); toast('Saved'); await reload(); }); };
    $('.tg', tr).onclick = async () => { try { await api('/api/admin/users/' + encodeURIComponent(u.emp_id), 'POST', { active: !u.active }); toast(u.active ? 'Deactivated' : 'Activated'); await reload(); } catch (e) { toast(e.message, 'bad'); } };
    $('.del', tr).onclick = async () => { if (!confirm(`Delete employee ${u.emp_id} – ${u.name}?`)) return; try { await api('/api/admin/users/' + encodeURIComponent(u.emp_id), 'DELETE'); toast('Employee deleted'); await reload(); } catch (e) { toast(e.message, 'bad'); } };
  });
}

/** Shift timings + late handover window. */
async function aShifts(box) {
  box.innerHTML = `<div class="cols2"><div class="panel"><div class="ph"><h3>Shift timings</h3></div><div class="pb"><table class="tbl"><thead><tr><th>Shift</th><th>Start</th><th>End</th></tr></thead><tbody>
      ${BOOT.shifts.map(s => `<tr><td><b>Shift ${esc(s.code)}</b></td><td><input type="time" class="sS" value="${s.start}"></td><td><input type="time" class="sE" value="${s.end}"></td></tr>`).join('')}</tbody></table>
      <p class="hint">The shift that crosses midnight (Shift 3, 22:00–06:00) is recorded under the date on which it <b>started</b>. Changing timings is a format change – record a revision.</p>
      <button class="btn primary" id="sSave" type="button">Save timings</button></div></div>
    <div class="panel"><div class="ph"><h3>Late handover</h3></div><div class="pb">
      <label for="gM">Minutes after shift start in which the previous shift can still write its handover</label>
      <div class="frow"><div style="flex:0 1 140px"><input type="number" id="gM" min="0" max="120" value="${esc(BOOT.grace_minutes)}"></div><button class="btn primary" id="gSave" type="button">Save</button></div>
      <p class="hint">Example with 30: at 14:10 the screen asks whether the entry is from Shift 1 (just ended) or Shift 2. Set 0 to switch this off.</p></div></div></div>`;
  $('#sSave').onclick = async () => { const sh = BOOT.shifts.map((s, i) => ({ code: s.code, start: $$('.sS')[i].value, end: $$('.sE')[i].value }));
    try { await api('/api/admin/settings', 'POST', { shifts: sh }); await loadBoot(); toast('Shift timings saved'); } catch (e) { toast(e.message, 'bad'); } };
  $('#gSave').onclick = async () => { try { await api('/api/admin/settings', 'POST', { grace_minutes: +$('#gM').value }); await loadBoot(); toast('Saved'); } catch (e) { toast(e.message, 'bad'); } };
}

/** QAMS document control: current Doc No / Rev, new revision, history. */
async function aDoc(box) {
  const r = await api('/api/revisions'), c = r.current;
  box.innerHTML = `<div class="panel"><div class="ph"><h3>Current document control</h3></div><div class="pb dgrid"><div><label>QAMS Doc No</label><b>${esc(c.doc_no)}</b></div><div><label>Rev No</label><b>${esc(c.rev_no)}</b></div><div><label>Rev Date</label><b>${fd(c.rev_date)}</b></div><div><label>Title</label><b>${esc(c.title)}</b></div></div></div>
    <div class="cols2"><div class="panel"><div class="ph"><h3>Issue new revision</h3></div><div class="pb">
      <label for="rD">QAMS Doc No (change only if QA allots a new number)</label><input id="rD" value="${esc(c.doc_no)}" maxlength="60">
      <label for="rDesc" style="margin-top:10px">Description of change *</label><textarea id="rDesc" rows="3" maxlength="500" style="min-height:80px" placeholder="e.g. Added workcenter WC-17 Autoclave"></textarea>
      <label for="rR" style="margin-top:10px">Reason / DCR No. *</label><input id="rR" maxlength="200"><label for="rB" style="margin-top:10px">Changed by *</label><input id="rB" maxlength="60"><label for="rA" style="margin-top:10px">Approved by (QA) *</label><input id="rA" maxlength="60">
      <div style="margin-top:12px"><button class="btn primary" id="rGo" type="button">Issue Rev ${esc(nextRev(c.rev_no))}</button></div>
      <p class="hint">The new Rev No and date appear at once in the footer of every screen and printout.</p></div></div>
    <div class="panel"><div class="ph"><h3>When is a revision required?</h3></div><div class="pb"><ul class="ul"><li><b>Revise</b> when workcenters are added or removed, shift timings or the screen format change, or the software is updated.</li><li><b>No revision</b> for daily entries, read ticks, edits of entries, or adding / deactivating employees.</li></ul>
      <label for="dN" style="margin-top:12px">Correct the Doc No of the current revision (first setup or typing error)</label><div class="frow"><div><input id="dN" value="${esc(c.doc_no)}" maxlength="60"></div><button class="btn" id="dGo" type="button">Correct</button></div>
      <label for="dT" style="margin-top:12px">Document title</label><div class="frow"><div><input id="dT" value="${esc(c.title)}" maxlength="120"></div><button class="btn" id="dTGo" type="button">Save</button></div></div></div></div>
    <div class="panel"><div class="ph"><h3>Revision history</h3></div><div class="tblwrap"><table class="tbl"><thead><tr><th>Rev</th><th>Rev Date</th><th>Doc No</th><th>Description of change</th><th>Reason / DCR</th><th>Changed by</th><th>Approved by</th></tr></thead><tbody>
      ${r.history.map(h => `<tr><td><b>${esc(h.rev_no)}</b></td><td class="nw">${fd(h.rev_date)}</td><td>${esc(h.doc_no)}</td><td>${esc(h.description)}</td><td>${esc(h.reason)}</td><td>${esc(h.changed_by)}</td><td>${esc(h.approved_by)}</td></tr>`).join('')}</tbody></table></div></div>`;
  const after = async msg => { await loadBoot(); toast(msg); await aDoc(box); };
  $('#rGo').onclick = async () => { try { const d = await api('/api/admin/revisions', 'POST', { doc_no: $('#rD').value, description: $('#rDesc').value, reason: $('#rR').value, changed_by: $('#rB').value, approved_by: $('#rA').value }); await after(`Rev ${d.rev_no} issued`); } catch (e) { toast(e.message, 'bad'); } };
  $('#dGo').onclick = async () => { try { await api('/api/admin/docno', 'POST', { doc_no: $('#dN').value }); await after('Doc No corrected'); } catch (e) { toast(e.message, 'bad'); } };
  $('#dTGo').onclick = async () => { try { await api('/api/admin/settings', 'POST', { doc_title: $('#dT').value }); await after('Title saved'); } catch (e) { toast(e.message, 'bad'); } };
}

/** Audit trail (read-only). */
async function aAudit(box) {
  const rows = await api('/api/admin/audit');
  box.innerHTML = `<div class="panel"><div class="ph"><h3>Audit trail (latest 500 events)</h3><button class="btn sm noprint" id="aPr" type="button">Print</button></div>
    <div class="pb small muted" style="padding-bottom:0">Every entry, edit, delete, read tick, employee / workcenter change, revision, login and backup is logged with date, time, employee and PC address. This log cannot be changed from the screen. The text before an edit or delete is in the Excel download (sheet "Change Log").</div>
    <div class="tblwrap"><table class="tbl"><thead><tr><th>Date &amp; time</th><th>Action</th><th>Emp ID</th><th>Details</th><th>PC (IP)</th></tr></thead><tbody>
    ${rows.map(a => `<tr><td class="nw">${fd(a.ts)} ${esc(a.ts.slice(11))}</td><td><b>${esc(a.action)}</b></td><td>${esc(a.emp_id)}</td><td>${esc(a.details)}</td><td>${esc(a.ip)}</td></tr>`).join('')}</tbody></table></div></div>`;
  $('#aPr').onclick = () => window.print();
}

/** Backup status + manual backup. */
async function aBackup(box) {
  const b = await api('/api/admin/backup');
  box.innerHTML = `<div class="panel"><div class="ph"><h3>Automatic backup</h3></div><div class="pb">
    <p style="margin-top:0">Database: <code>${esc(b.db)}</code><br>Backup folder: <code>${esc(b.dir)}</code></p>
    <p>Runs every <b>${esc(b.every)}</b> minutes, at server start and at server stop.</p>
    <p>Last backup: <b>${esc(b.time || 'not yet')}</b> ${b.error ? `<br><span class="bad">${esc(b.error)}</span>` : '<span class="good">OK</span>'}</p>
    <button class="btn primary" id="bGo" type="button">Backup now</button>
    <h3 style="margin-top:18px;font-size:17px">Saved in the backup folder</h3><ul class="ul">
      <li><code>database_backups/mapl_shiftcomm_YYYY-MM-DD.db</code> – full copy of the database, one file per day.</li>
      <li><code>daily_records/YYYY/MM/YYYY-MM-DD_MAPL_Shift_Communication.csv</code> – readable record of each day (opens in Excel).</li></ul>
    <p class="hint">To keep records on the company file server, set <code>"backup_dir"</code> in <code>config.json</code> (e.g. <code>//MAPL-FS01/Quality/ShiftComm_Audit</code>) and restart the server.</p>
    ${b.files && b.files.length ? `<details><summary><b>Files written in the last run (${b.files.length})</b></summary><pre>${esc(b.files.join('\n'))}</pre></details>` : ''}</div></div>`;
  $('#bGo').onclick = async () => { try { const r = await api('/api/admin/backup', 'POST', {}); toast(r.error ? 'Backup finished with warnings' : 'Backup done', r.error ? 'warn' : 'ok'); aBackup(box); } catch (e) { toast(e.message, 'bad'); } };
}

/** Security: tamper check, protections in force, security log. */
async function aSecurity(box) {
  const s = await api('/api/admin/security'), ig = s.integrity;
  const igBox = ig.status === 'ok' ? `<div class="okbox">Program files match the sealed version (sealed ${esc(ig.sealed_at || '')}).</div>`
    : ig.status === 'not_sealed' ? `<div class="alert">Files are not sealed yet. On the server PC run <code>python server.py --seal</code> after the approved installation.</div>`
    : `<div class="alert">TAMPER ALERT – program files differ from the sealed version.<br>Changed: ${esc(ig.changed.join(', ') || '–')}<br>Missing: ${esc(ig.missing.join(', ') || '–')}<br>Added: ${esc(ig.added.join(', ') || '–')}<br>If this change was not approved, restore the files from the official release. If it was approved, re-seal on the server PC.</div>`;
  box.innerHTML = `<div class="panel"><div class="ph"><h3>File integrity (tamper check)</h3></div><div class="pb">${igBox}
      ${s.default_pin ? '<div class="alert">The default admin PIN is still in use. On the server PC run <code>python server.py --set-pin</code>.</div>' : '<div class="okbox">Admin PIN has been changed from the default and is stored only as a hash.</div>'}</div></div>
    <div class="cols2"><div class="panel"><div class="ph"><h3>Protections in force</h3></div><table class="tbl"><tbody>
      <tr><td>Allowed networks</td><td><b>${esc(s.allowed_networks.join(', '))}</b></td></tr>
      <tr><td>Encrypted connection (HTTPS)</td><td><b>${s.https ? 'ON' : 'OFF (LAN only – enable with IT certificate)'}</b></td></tr>
      <tr><td>Request limit per PC</td><td><b>${esc(s.rate_limit)} / min (changes: ${esc(s.write_limit)} / min)</b></td></tr>
      <tr><td>Wrong-PIN lock-out</td><td><b>${esc(s.max_failed_logins)} attempts → ${esc(s.lockout_minutes)} min lock</b></td></tr>
      <tr><td>Admin auto-logout</td><td><b>${esc(s.session_minutes)} min idle</b></td></tr>
      <tr><td>Active admin sessions</td><td><b>${esc(s.active_sessions)}</b></td></tr>
      <tr><td>Locked PCs now</td><td><b>${s.locked_pcs.length ? esc(s.locked_pcs.map(l => l.ip + ' (' + l.minutes_left + ' min)').join(', ')) : 'none'}</b></td></tr>
      </tbody></table><div class="pf small muted">These settings are changed in config.json on the server PC (see SECURITY.md).</div></div>
    <div class="panel"><div class="ph"><h3>Security log (latest 100)</h3></div><div class="pb"><pre>${esc(s.log.join('\n') || 'No security events.')}</pre></div></div></div>`;
}

/* ---------- 12. OPENING SCREEN ----------
   Logo reveal, once per browser session when the app is opened on the
   Shift Handover screen. Workcenter bookmarks (#/wc/...) skip it, so
   machine terminals open directly. Tap, Enter, Space or Esc skips it. */
function initIntro() {
  const el = $('#intro'); if (!el) return;
  const onHome = !location.hash || /^#\/?(\?|$)/.test(location.hash);
  if (sessionStorage.getItem('mapl_intro_seen') || !onHome || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.remove(); return; }
  sessionStorage.setItem('mapl_intro_seen', '1');
  el.classList.remove('hidden'); document.body.classList.add('intro-on');
  const st = $('#inSting'); let tA = 0, tB = 0;
  const end = () => { clearTimeout(tA); clearTimeout(tB); el.remove(); document.body.classList.remove('intro-on'); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') { e.preventDefault(); end(); } };
  tA = setTimeout(() => st.classList.add('done'), 2950);   // the red wipe covers the screen now
  tB = setTimeout(end, 3600);                               // wipes have left the screen
  st.addEventListener('click', end); document.addEventListener('keydown', onKey);
}

/* ---------- 13. START ---------- */
$('#logo').addEventListener('error', e => { e.target.style.display = 'none'; });   // hide if logo.png is missing
initIntro();
(async () => {
  try { await loadBoot(); }
  catch (e) { $('#app').innerHTML = `<div class="error">${esc(e.message)}</div>`; return; }
  paintAdminFlag();
  window.addEventListener('hashchange', render);
  render();
})();
