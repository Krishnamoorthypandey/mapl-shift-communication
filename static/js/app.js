/* =============================================================================
   MAPL - Digital Shift Communication                          static/js/app.js
   Copyright (c) 2026 MAPL. Internal use only.
   -----------------------------------------------------------------------------
   Single-page application (plain JavaScript, no external libraries, works
   offline). It draws every screen inside <main id="app"> and talks to the
   server only through the JSON API in server.py.

   SCREENS (hash routes)
     #/                 Home: KPIs for the current shift + workcenter search
     #/wc/<id|code>     Workcenter: write a communication, read & tick
     #/history?...      Search any past date / range, print, CSV
     #/status?date=     Daily compliance matrix (workcenter x shift)
     #/admin/<tab>      Admin (PIN login): workcenters, users, shifts,
                        QAMS doc control, audit trail, backup, security

   SECURITY NOTES
     - Every text coming from the server is passed through esc() before it is
       put into HTML -> stops script injection (XSS).
     - Every write request carries the X-Requested-With header that the server
       requires (CSRF protection).
     - The admin PIN is sent once; the server returns a session token kept in
       sessionStorage (cleared when the browser tab closes).

   CODE MAP
     1 helpers  2 API client  3 toast/modal  4 clock  5 boot/footer
     6 Employee-ID field  7 router  8 home  9 workcenter  10 history
     11 daily status  12 admin  14 intro screen  13 start
   ============================================================================= */
'use strict';

/* ---------- 1. SMALL HELPERS ---------- */
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
let BOOT = null;      // data from /api/bootstrap (workcenters, shifts, categories, QAMS doc)
let OFFSET = 0;       // milliseconds between server clock and this PC's clock
let CLK = null;       // last {now, shift_date, shift} received from the server
let TOKEN = sessionStorage.getItem('mapl_token') || '';   // admin session token

const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
/** Escape text for safe insertion into HTML (prevents XSS). */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
/** '2026-12-03' or '2026-12-03 06:15:00' -> '03-Dec-2026' */
const fd = iso => { if (!iso) return ''; const [y, m, d] = iso.slice(0, 10).split('-'); return `${d}-${MON[+m - 1]}-${y}`; };
/** '2026-12-03 06:15:00' -> '06:15' */
const ft = iso => iso ? iso.slice(11, 16) : '';
/** 'In Progress' -> 'in-progress' (used for CSS class names) */
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
/** '1' -> 'Shift 1 (06:00–14:00)' using the timings set in Admin */
const shiftLbl = code => { const s = (BOOT && BOOT.shifts.find(x => x.code === code)) || {}; return s.start ? `Shift ${code} (${s.start}–${s.end})` : `Shift ${code}`; };
/** Next QAMS revision number: '00' -> '01' */
const nextRev = r => isNaN(+r) ? r + '-1' : String(+r + 1).padStart(2, '0');

/* ---------- 2. API CLIENT ----------
   One function for every server call. Adds the CSRF header and the admin
   token, converts server errors into JavaScript errors with a .status. */
async function api(url, method = 'GET', body) {
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'MAPL-ShiftComm' };
  if (TOKEN) headers['X-Admin-Token'] = TOKEN;
  let r;
  try {
    r = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
  } catch (e) {
    const er = new Error('Cannot reach the MAPL server. Check the server PC is ON and the server window is running.');
    er.status = 0; throw er;
  }
  let j = {};
  try { j = await r.json(); } catch (e) { /* non-JSON response */ }
  if (!r.ok) {
    const er = new Error(j.error || ('Error ' + r.status)); er.status = r.status;
    if (r.status === 401 && url.startsWith('/api/admin')) { TOKEN = ''; sessionStorage.removeItem('mapl_token'); }
    throw er;
  }
  return j;
}

/* ---------- 3. TOAST MESSAGE + MODAL DIALOG ---------- */
let toastTimer = null;
/** Short message at the bottom-right. type: 'ok' | 'bad' | 'warn' */
function toast(msg, type = 'ok') {
  const t = $('#toast'); t.textContent = msg; t.className = 'show ' + (type === 'ok' ? '' : type);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = '', 4000);
}
/** Open a dialog. onOk(modalElement) runs on the OK button; returning false
    keeps the dialog open (e.g. validation failed). Esc / Cancel closes it. */
function modal(title, bodyHtml, okText, onOk) {
  const m = $('#modal');
  m.innerHTML = `<div class="mbg"><div class="mbox"><h3>${title}</h3><div class="mbody">${bodyHtml}</div>
    <div class="mfoot"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>${okText}</button></div></div></div>`;
  m.classList.add('show');
  const onKey = e => { if (e.key === 'Escape') close(); };
  const close = () => { m.classList.remove('show'); m.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  document.addEventListener('keydown', onKey);
  $('[data-x]', m).onclick = close;
  $('[data-ok]', m).onclick = async () => {
    const b = $('[data-ok]', m); b.disabled = true;           // stop double clicks
    try { if (await onOk(m) !== false) close(); }
    catch (e) { toast(e.message, 'bad'); }
    finally { if (b.isConnected) b.disabled = false; }
  };
  return m;
}

/* ---------- 4. CLOCK ----------
   The server clock is the master. We store the difference (OFFSET) and tick
   locally every second; every 30 s we re-sync and detect a shift change. */
function syncClock(c) { CLK = c; OFFSET = new Date(c.now.replace(' ', 'T')).getTime() - Date.now(); paintClock(); }
function nowServer() { return new Date(Date.now() + OFFSET); }
function paintClock() {
  const d = nowServer(), p = n => String(n).padStart(2, '0');
  const t = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  $('#clkTime').textContent = t;
  $('#clkDate').textContent = `${p(d.getDate())}-${MON[d.getMonth()]}-${d.getFullYear()}`;
  $$('.liveTime').forEach(e => e.textContent = t);                 // any "auto time" box on screen
  if (CLK) {
    $('#clkShift').textContent = shiftLbl(CLK.shift);
    $('#clkSd').textContent = 'Shift date ' + fd(CLK.shift_date);
    $$('.liveShift').forEach(e => e.textContent = shiftLbl(CLK.shift));
    $$('.liveSd').forEach(e => e.textContent = fd(CLK.shift_date));
  }
}
setInterval(paintClock, 1000);
setInterval(async () => {
  try {
    const c = await api('/api/clock');
    const changed = CLK && c.shift !== CLK.shift;
    syncClock(c);
    // new shift started: refresh home / workcenter screens so tiles reset
    if (changed) { const v = location.hash || '#/'; if (v === '#/' || v.startsWith('#/wc/')) render(); }
  } catch (e) { /* server briefly unreachable - try again in 30 s */ }
}, 30000);

/* ---------- 5. START-UP DATA + QAMS FOOTER ---------- */
function paintFooter() {
  const d = BOOT.doc;
  $('#fDoc').textContent = d.doc_no; $('#fRev').textContent = d.rev_no;
  $('#fRevD').textContent = fd(d.rev_date); $('#fTitle').textContent = d.title;
  $('#appTitle').textContent = BOOT.company;
}
async function loadBoot() { BOOT = await api('/api/bootstrap'); syncClock(BOOT.clock); paintFooter(); }

/* ---------- 6. EMPLOYEE-ID FIELD ----------
   Reusable widget: user types the ID -> after 350 ms we look it up ->
   name appears (bold). Unknown ID -> a small form to add the user once.
   Returns {get, focus}; get() gives the verified user or null. */
function empField(box, onChange = () => {}) {
  box.innerHTML = `<div class="emp"><input class="empid" placeholder="Type Employee ID" maxlength="20" autocomplete="off" spellcheck="false">
    <div class="empres muted">Type your ID – your name appears automatically</div>
    <div class="empnew hidden"><div class="warnline">This ID is not in the list – add yourself once:</div>
      <input class="nm" placeholder="Full name *" maxlength="60"><input class="dg" placeholder="Designation (e.g. Operator / Supervisor)" maxlength="40">
      <input class="dp" placeholder="Department / Workcenter" maxlength="40"><button class="btn primary sm reg" type="button">Add new user</button></div></div>`;
  let cur = null, timer = null, seq = 0;          // seq ignores out-of-order replies
  const inp = $('.empid', box), res = $('.empres', box), nw = $('.empnew', box);
  async function lookup() {
    const id = inp.value.trim().toUpperCase(); cur = null; onChange(null); nw.classList.add('hidden');
    if (!id) { res.textContent = 'Type your ID – your name appears automatically'; res.className = 'empres muted'; return; }
    const my = ++seq; res.textContent = 'Checking…'; res.className = 'empres muted';
    try {
      const u = await api('/api/users/' + encodeURIComponent(id)); if (my !== seq) return;
      if (!u.active) { res.textContent = 'This ID is deactivated – contact admin'; res.className = 'empres bad'; return; }
      cur = u; res.innerHTML = `Verified – <b>${esc(u.name)}</b>${u.designation ? ' · ' + esc(u.designation) : ''}`; res.className = 'empres good'; onChange(u);
    } catch (e) {
      if (my !== seq) return;
      if (e.status === 404) { res.textContent = ''; nw.classList.remove('hidden'); }   // unknown -> offer "add new user"
      else { res.textContent = e.message; res.className = 'empres bad'; }
    }
  }
  inp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(lookup, 350); });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); lookup(); } });
  $('.reg', box).onclick = async () => {
    const nm = $('.nm', box).value.trim(); if (nm.length < 2) { toast('Enter the full name', 'bad'); return; }
    try { await api('/api/users', 'POST', { emp_id: inp.value.trim(), name: nm, designation: $('.dg', box).value.trim(), dept: $('.dp', box).value.trim() }); toast('New user added '); await lookup(); }
    catch (e) { toast(e.message, 'bad'); }
  };
  return { get: () => cur, focus: () => inp.focus() };
}

/* ---------- 7. ROUTER ----------
   Reads location.hash, highlights the menu and draws the matching screen. */
async function render() {
  const h = location.hash.slice(1) || '/'; const [path, qs = ''] = h.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent); const view = parts[0] || 'home';
  $$('.nav a[data-v]').forEach(a => a.classList.toggle('on', a.dataset.v === view || (view === 'wc' && a.dataset.v === 'home')));
  document.body.classList.toggle('vs-on', view === 'home');          // home = full-height slider
  pageArt(view);
  if (view !== 'home' && VS) { VS.stop(); VS = null; }
  const app = $('#app'); app.innerHTML = '<div class="loading">Loading…</div>';
  try {
    if (view === 'home') await vHome(app, new URLSearchParams(qs));
    else if (view === 'wc') await vWC(app, parts[1]);
    else if (view === 'history') await vHistory(app, new URLSearchParams(qs));
    else if (view === 'status') await vStatus(app, new URLSearchParams(qs));
    else if (view === 'admin') await vAdmin(app, parts[1] || 'wc');
    else app.innerHTML = '<div class="card">Page not found. <a href="#/">Go to home</a></div>';
  } catch (e) { app.innerHTML = `<div class="card error">${esc(e.message)}</div>`; }
}

/* Work pages carry one of the craft drawings, faint and still, in the corner:
   workcenter = helicopter, history = transport, daily status = fighter, admin = UAV. */
const PAGE_ART = { wc: 'tplHeli', history: 'tplTransport', status: 'tplFighter', admin: 'tplUav' };
function pageArt(view) {
  $$('.pg-art').forEach(e => e.remove());
  const t = PAGE_ART[view]; if (!t || !document.getElementById(t)) return;
  const d = document.createElement('div'); d.className = 'pg-art'; d.setAttribute('aria-hidden', 'true');
  d.append($('#' + t).content.cloneNode(true)); document.body.append(d);
}

/* Section backgrounds: a zoom into the material, one level per section.
   layer(kind, light) returns the background markup for a section. */
const ZOOM = {
  surf:  ['01', 'Surface finish', 'Machined skin &middot; Ra 0.8 &micro;m &middot; 1&times;'],
  micro: ['02', 'Microstructure', 'Alloy grains &middot; 500&times;', '50 &micro;m'],
  xtal:  ['03', 'Crystal lattice', 'Face-centred cubic &middot; 10,000,000&times;'],
  cell:  ['04', 'Unit cell', 'FCC &middot; a = 4.05 &Aring;'],
  atom:  ['05', 'Atom', 'Aluminium &middot; Z = 13 &middot; shells 2-8-3']
};
const MOVING = { surf: ['', 'mv', ''], micro: ['mv', '', ''], xtal: ['mv', 'mv', ''], cell: ['', '', ''], atom: ['', '', ''] };
function layer(kind, light) {
  const z = ZOOM[kind], m = MOVING[kind];
  const extra = kind === 'cell' ? unitCell() : kind === 'atom' ? atomArt() : '';
  return `<div class="lat-box ${kind}${light ? ' l' : ''}"><div class="lyr"><i class="a ${m[0]}"></i><i class="b ${m[1]}"></i><i class="c ${m[2]}"></i>${extra}</div>
    <div class="zm"><b>Level ${z[0]}</b>${z[1]}<span>${z[2]}</span>${z[3] ? `<em>${z[3]}</em>` : ''}</div></div>`;
}
/** One face-centred cubic unit cell in 3D: 8 corner atoms, 6 face atoms (red), 12 edges. */
function unitCell() {
  const h = 'calc(var(--s) / 2)', n = 'calc(var(--s) / -2)', v = [n, h];
  let a = '', e = '';
  v.forEach(x => v.forEach(y => v.forEach(z => { a += `<i class="at" style="--x:${x};--y:${y};--z:${z}"></i>`; })));
  [['0px', '0px', h], ['0px', '0px', n], ['0px', h, '0px'], ['0px', n, '0px'], [h, '0px', '0px'], [n, '0px', '0px']]
    .forEach(([x, y, z]) => { a += `<i class="at f" style="--x:${x};--y:${y};--z:${z}"></i>`; });
  // each edge is drawn twice (crossed) so it never disappears when seen edge-on
  v.forEach(p => v.forEach(q => ['0deg', '90deg'].forEach(r => {
    e += `<i class="ed x" style="--y:${p};--z:${q};--r:${r}"></i><i class="ed y" style="--x:${p};--z:${q};--r:${r}"></i><i class="ed z" style="--x:${p};--y:${q};--r:${r}"></i>`;
  })));
  return `<div class="ucell"><div class="uc-rot">${e}${a}<span class="dim">a = 4.05 &Aring;</span></div></div>`;
}
/** Aluminium atom: nucleus and three tilted elliptical electron shells (2, 8, 3 electrons);
    each electron travels along its shell (SVG motion path), outer shells slower. */
function atomArt() {
  const shells = [[2, 80, 0, 3.5], [8, 150, 60, 7], [3, 225, -60, 11]];
  const nuc = [[0, 0], [11, 4], [-10, 6], [4, -11], [-6, -9], [12, -8], [-13, -4], [2, 12], [-3, 2]]
    .map(([x, y], i) => `<circle class="nu${i % 2 ? ' p' : ''}" cx="${300 + x}" cy="${300 + y}" r="9"/>`).join('');
  const orbs = shells.map(([cnt, r, tilt, dur]) => {
    const ry = (r * 0.36).toFixed(1);
    const path = `M${300 - r},300 A${r},${ry} 0 1,1 ${300 + r},300 A${r},${ry} 0 1,1 ${300 - r},300`;
    let els = '';
    for (let i = 0; i < cnt; i++) els += `<circle class="el" r="8"><animateMotion dur="${dur}s" begin="-${(i * dur / cnt).toFixed(2)}s" repeatCount="indefinite" path="${path}"/></circle>`;
    return `<g transform="rotate(${tilt} 300 300)"><path class="orbit" d="${path}"/>${els}</g>`;
  }).join('');
  return `<div class="atomv"><svg viewBox="0 0 600 600"><defs><radialGradient id="atGlow"><stop offset="0" stop-color="#DD052B" stop-opacity=".35"/><stop offset="1" stop-color="#DD052B" stop-opacity="0"/></radialGradient></defs>
    <circle class="glow" cx="300" cy="300" r="60"/>${orbs}${nuc}</svg></div>`;
}

/* ---------- 8. HOME: vertical slider ----------
   The home page is five full-height sections that slide up and down:
     1 Welcome   2 Open a workcenter   3 Today at a glance
     4 Search past records   5 How it works
   Sliding itself is done by the browser (CSS scroll-snap, see app.css
   section 13); vsInit() adds the side markers, keys and animations.
   The first home screen after start-up opens on "Welcome"; coming back
   from a workcenter opens on "Open a workcenter". #/?s=N opens section N. */
let VS = null;              // the slider on screen: {idx, go(i), wake(), stop()}
let HOME_SHOWN = false;     // has the home screen been shown since the page loaded?

async function vHome(app, qs) {
  syncClock(await api('/api/clock'));
  const st = await api('/api/status?date=' + CLK.shift_date), cur = CLK.shift;
  const wcs = st.workcenters.filter(w => w.active);
  // KPI totals for the CURRENT shift
  let notUpd = 0, pts = 0, reads = 0, high = 0;
  wcs.forEach(w => { const s = w.shifts[cur] || {}; if (!s.points) notUpd++; pts += s.points || 0; reads += s.acks || 0;
    Object.values(w.shifts).forEach(x => high += x.high || 0); });
  const kpi = (v, l, sub, c) => `<div class="kc ${c}"><div class="k-lbl">${l}</div><div class="k-val">${v}</div><div class="k-sub">${sub}</div></div>`;
  // one card per shift of today's shift date: how many workcenters handed over
  const curIdx = BOOT.shifts.findIndex(s => s.code === cur);
  const shiftCard = (s, i) => {
    let upd = 0, p = 0, r = 0;
    wcs.forEach(w => { const x = w.shifts[s.code] || {}; if (x.points) upd++; p += x.points || 0; r += x.acks || 0; });
    const state = i < curIdx ? 'Completed' : i === curIdx ? 'Running now' : 'Upcoming';
    const pc = wcs.length ? Math.round(upd * 100 / wcs.length) : 0;
    return `<div class="ts rv ${i === curIdx ? 'cur' : ''}" style="--i:${i + 1}">
      <div class="ts-h">Shift ${esc(s.code)}<span>${esc(s.start)}–${esc(s.end)}</span></div>
      <div class="ts-big">${upd}<small>/ ${wcs.length}</small></div><div class="ts-l">workcenters updated</div>
      <div class="ts-bar"><i style="--w:${pc}%"></i></div>
      <div class="ts-row"><span><b>${p}</b> points</span><span><b>${r}</b> read ticks</span><span class="ts-st">${state}</span></div></div>`;
  };
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const sd = new Date(CLK.shift_date + 'T00:00:00'), yd = new Date(sd); yd.setDate(sd.getDate() - 1);
  const wk = new Date(sd); wk.setDate(sd.getDate() - 6);

  app.innerHTML = `<div class="vs" id="vs">
  <section class="vs-sec s-dark s-welcome" data-name="Welcome">${layer('surf')}</section>

  <section class="vs-sec s-light s-open" data-name="Open workcenter">${layer('micro', true)}<div class="vs-in vs-art">
    <div><div class="rv" style="--i:0"><div class="vs-eye">02 &middot; Workcenter</div>
      <div class="vs-h">Open a <span>workcenter</span></div>
      <p class="vs-p">Search or select your workcenter to <b>write</b> the shift communication or <b>read &amp; tick</b> it. Date, time and shift are captured automatically.</p>
      <div class="b-now">Now: <b class="liveShift">${esc(shiftLbl(cur))}</b> &middot; shift date <b class="liveSd">${fd(CLK.shift_date)}</b></div></div>
    <section class="card picker rv" style="--i:1;margin-top:18px"><h3>Open a workcenter</h3>
      <div class="pk-row"><div class="pk-box"><input id="wcFind" placeholder="Type name or code, e.g. Press Brake or WC-03" autocomplete="off" spellcheck="false">
        <div class="pk-list hidden" id="wcList" role="listbox"></div></div>
        <button class="btn primary" id="wcOpen" type="button">Open</button></div>
      <div class="pk-foot"><span>${wcs.length - notUpd} of ${wcs.length} workcenters updated this shift</span>
        <a class="lnk" href="#/admin/wc">Add new workcenter</a></div>
    </section></div>
    <div class="art" data-tpl="tplHeli"></div>
    <div class="krow full rv" style="--i:2">${kpi(pts, 'Points – this shift', 'Communication entries', 'kr')}${kpi(reads, 'Read ticks – this shift', 'Read &amp; understood', 'kg')}${kpi(notUpd, 'Not updated', `of ${wcs.length} workcenters`, notUpd ? 'kr' : 'kg')}${kpi(high, 'Open high priority', 'Today, all shifts', high ? 'ka' : 'kb')}</div>
  </div></section>

  <section class="vs-sec s-black s-today" data-name="Today">${layer('xtal')}<div class="vs-in vs-art"><div>
    <div class="rv" style="--i:0"><div class="vs-eye">03 &middot; Today</div>
      <div class="vs-h">Today <span>at a glance</span></div>
      <p class="vs-p">Shift date <b>${fd(CLK.shift_date)}</b> &ndash; how many workcenters have handed over in each shift.</p></div>
    <div class="ts3">${BOOT.shifts.map(shiftCard).join('')}</div>
    <div class="vs-acts rv" style="--i:4"><a class="btn primary" href="#/status">Open daily status</a><a class="lnk" href="#/history">Search / History</a></div></div>
    <div class="art" data-tpl="tplFighter"></div>
  </div></section>

  <section class="vs-sec s-light s-find" data-name="Search records">${layer('cell', true)}<div class="vs-in vs-art"><div>
    <div class="rv" style="--i:0"><div class="vs-eye">04 &middot; Records</div>
      <div class="vs-h">Search <span>past records</span></div>
      <p class="vs-p">Any date, any workcenter, any shift. Every entry and every read tick is kept for audit, and can be printed or downloaded.</p></div>
    <form class="card find rv" id="vsFind" style="--i:1;margin-top:6px" autocomplete="off">
      <div><label for="fdD">Date</label><input type="date" id="fdD" value="${esc(CLK.shift_date)}"></div>
      <div><label for="fdS">Shift</label><select id="fdS"><option value="all">All shifts</option>${BOOT.shifts.map(s => `<option value="${esc(s.code)}">${esc(shiftLbl(s.code))}</option>`).join('')}</select></div>
      <div class="full"><label for="fdW">Workcenter</label><select id="fdW"><option value="all">All workcenters</option>${BOOT.all_workcenters.map(w => `<option value="${w.id}">${esc(w.code)} – ${esc(w.name)}${w.active ? '' : ' (removed)'}</option>`).join('')}</select></div>
      <div class="full"><label for="fdQ">Keyword (optional)</label><input id="fdQ" placeholder="text / name / ID / category"></div>
      <div class="full fd-b"><button class="btn primary" type="submit">Search</button>
        <span class="muted">Quick:</span><button class="btn sm" type="button" data-d="${ymd(sd)}">Today</button><button class="btn sm" type="button" data-d="${ymd(yd)}">Yesterday</button><button class="btn sm" type="button" data-d="${ymd(wk)}" data-t="${ymd(sd)}">Last 7 days</button></div>
    </form></div>
    <div class="art" data-tpl="tplTransport"></div>
  </div></section>

  <section class="vs-sec s-white s-how" data-name="How it works">${layer('atom', true)}<div class="vs-in vs-art"><div>
    <div class="rv" style="--i:0"><div class="vs-eye">05 &middot; How it works</div>
      <div class="vs-h">Four steps, <span>every shift</span></div></div>
    <ol class="steps">
      <li class="rv" style="--i:1"><b>01</b><h4>Select workcenter</h4><p>Search by name or code and open it.</p></li>
      <li class="rv" style="--i:2"><b>02</b><h4>Employee ID</h4><p>Type your ID &ndash; the name fills in. New person? Add the name once.</p></li>
      <li class="rv" style="--i:3"><b>03</b><h4>Write</h4><p>Write the communication. Date, time and shift come from the server clock.</p></li>
      <li class="rv" style="--i:4"><b>04</b><h4>Read &amp; tick</h4><p>The next shift ticks &ldquo;I have read &amp; understood&rdquo; with their ID.</p></li>
    </ol>
    <div class="how-l rv" style="--i:5"><a class="btn" href="guide.html" target="_blank" rel="noopener">User guide</a><a class="btn" href="#/admin">Admin</a><a class="btn primary" href="#/admin/doc">Revise / Doc Control</a></div>
    <p class="hf-note rv" style="--i:6">Entries are never edited or deleted. Corrections are added as remarks, every action is written to the audit trail and backups are taken automatically.</p></div>
    <div class="art" data-tpl="tplUav"></div>
  </div><button class="vs-top" type="button" data-go="0">Back to top</button></section>
</div>
<nav class="vs-dots" id="vsDots" aria-label="Home sections"></nav>`;

  // section 1: welcome content from the page template, with live numbers
  const wel = $('.s-welcome'); wel.append($('#tplWelcome').content.cloneNode(true));
  const cnt = $$('[data-count]', wel); cnt[0].dataset.count = cnt[0].textContent = wcs.length; cnt[1].dataset.count = cnt[1].textContent = BOOT.shifts.length;
  // sections 2-5: craft drawings from the page templates
  $$('.art[data-tpl]', app).forEach(a => a.append($('#' + a.dataset.tpl).content.cloneNode(true)));
  // section 2: workcenter search box
  wcPicker(wcs, cur);
  // section 4: search form -> history screen with the chosen filters
  const find = (d, t) => {
    const p = new URLSearchParams({ date: d || $('#fdD').value || CLK.shift_date, to: t || '', wc: $('#fdW').value, shift: $('#fdS').value, q: $('#fdQ').value.trim() });
    location.hash = '#/history?' + p.toString();
  };
  $('#vsFind').addEventListener('submit', e => { e.preventDefault(); find(); });
  $$('#vsFind [data-d]').forEach(b => b.onclick = () => find(b.dataset.d, b.dataset.t));
  // which section to open on
  const want = parseInt(qs.get('s'), 10);
  const start = want >= 1 ? want - 1 : VS ? VS.idx : HOME_SHOWN ? 1 : 0;
  HOME_SHOWN = true;
  if (VS) VS.stop();
  vsInit(start);
}

/* Slider behaviour: side markers, keys, "go to section", and the reveal
   animation (class "in") each time a section becomes the active one. */
function vsInit(start) {
  const box = $('#vs'), secs = $$('.vs-sec', box), dots = $('#vsDots');
  dots.innerHTML = secs.map((s, i) => `<a href="#" data-go="${i}" aria-label="${esc(s.dataset.name)}"><span>${String(i + 1).padStart(2, '0')} ${esc(s.dataset.name)}</span><i></i></a>`).join('');
  const S = { idx: start };
  S.go = (i, smooth = true) => { i = Math.max(0, Math.min(secs.length - 1, i)); box.scrollTo({ top: secs[i].offsetTop, behavior: smooth ? 'smooth' : 'auto' }); };
  const mark = i => {
    S.idx = i;
    $$('a', dots).forEach((a, k) => a.classList.toggle('on', k === i));
    dots.classList.toggle('dk', /s-dark|s-black/.test(secs[i].className));    // light markers on dark sections
  };
  const wake = sec => {
    if (!sec || document.body.classList.contains('sting-on') || sec.classList.contains('in')) return;
    sec.classList.add('in');
    if (sec.classList.contains('s-welcome')) countUp(sec);
  };
  S.wake = () => wake(secs[S.idx]);
  // active section = the one crossing the middle line of the slider
  const ioMid = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { mark(secs.indexOf(e.target)); wake(e.target); } }),
    { root: box, rootMargin: '-49% 0px -49% 0px', threshold: 0 });
  // a section that has left the screen completely replays its animation next time
  const ioOut = new IntersectionObserver(es => es.forEach(e => {
    const svgs = $$('.atomv svg', e.target);                       // the atom's electrons run only while it is on screen
    if (!e.isIntersecting) { e.target.classList.remove('in'); svgs.forEach(v => v.pauseAnimations && v.pauseAnimations()); }
    else svgs.forEach(v => v.unpauseAnimations && v.unpauseAnimations());
  }), { root: box, threshold: 0 });
  secs.forEach(s => { ioMid.observe(s); ioOut.observe(s); });
  S.stop = () => { ioMid.disconnect(); ioOut.disconnect(); };
  // mouse wheel / touchpad: one notch or one flick = one section (touch screens slide natively)
  let lock = 0, last = 0, flick = false, acc = 0;
  box.addEventListener('wheel', e => {
    if (e.ctrlKey || e.target.closest('.pk-list')) return;            // pinch-zoom, or scrolling the search list
    const sec = secs[S.idx], inSec = box.scrollTop - sec.offsetTop, room = sec.offsetHeight - box.clientHeight;
    if (room > 4 && ((e.deltaY > 0 && inSec < room - 2) || (e.deltaY < 0 && inSec > 2))) return;   // tall section: scroll inside it first
    e.preventDefault();
    const now = performance.now(), gap = now - last; last = now;
    if (now < lock) return;                    // still sliding
    if (flick && gap < 150) return;            // same touchpad flick still coasting
    flick = false; acc += e.deltaY;
    if (Math.abs(acc) < 30) return;
    S.go(S.idx + (acc > 0 ? 1 : -1)); acc = 0; lock = now + 800; flick = true;
  }, { passive: false });
  // anything with data-go="N" (buttons, markers) slides to section N
  [box, dots].forEach(el => el.addEventListener('click', e => {
    const g = e.target.closest('[data-go]'); if (!g) return;
    e.preventDefault(); S.go(+g.dataset.go);
  }));
  VS = S;
  mark(start); box.scrollTop = secs[start].offsetTop;    // open on the chosen section without animation
}

/** Count the welcome numbers up from 0. */
function countUp(root) {
  $$('[data-count]', root).forEach(b => {
    const n = +b.dataset.count, t0 = performance.now();
    const step = t => { const k = Math.min(1, (t - t0 - 500) / 1100); b.textContent = Math.round(n * (1 - Math.pow(1 - Math.max(0, k), 3))); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}

/* Keys on the home slider: arrows / Page Up / Page Down / Space / Home / End. */
document.addEventListener('keydown', e => {
  if (!VS || !document.body.classList.contains('vs-on') || document.body.classList.contains('intro-on') || $('#modal .mbg')) return;
  if (e.target.closest('input, select, textarea, [contenteditable]')) return;
  const k = e.key, i = VS.idx;
  const to = (k === 'ArrowDown' || k === 'PageDown' || (k === ' ' && !e.target.closest('button, a'))) ? i + 1
    : (k === 'ArrowUp' || k === 'PageUp') ? i - 1 : k === 'Home' ? 0 : k === 'End' ? 99 : null;
  if (to === null) return;
  e.preventDefault(); VS.go(to);
});

/* The slider fills the space between the header and the QAMS footer; their
   heights change with screen size, so keep two CSS variables up to date. */
function measureBars() {
  const r = document.documentElement.style;
  r.setProperty('--hh', $('header.top').offsetHeight + 'px');
  r.setProperty('--fh', $('footer.qams').offsetHeight + 'px');
}

function wcPicker(wcs, cur) {
  const inp = $('#wcFind'), list = $('#wcList');
  const items = wcs.map(w => ({ w, k: `${w.code} ${w.name} ${w.area || ''}`.toLowerCase(), ok: (w.shifts[cur] || {}).points > 0 }));
  let shown = [], hi = -1;
  const open = id => { location.hash = '#/wc/' + id; };
  const mark = () => $$('.pk-item', list).forEach((el, n) => el.classList.toggle('on', n === hi));
  const draw = () => {
    const q = inp.value.trim().toLowerCase();
    shown = items.filter(i => !q || i.k.includes(q)); hi = shown.length ? 0 : -1;
    list.innerHTML = shown.length
      ? shown.map(i => `<div class="pk-item" role="option" data-id="${i.w.id}"><span class="pk-name"><b>${esc(i.w.code)}</b>${esc(i.w.name)}</span><span class="pk-st ${i.ok ? 'ok' : 'no'}">${i.ok ? 'Updated' : 'Not updated'}</span></div>`).join('')
      : '<div class="pk-empty">No workcenter found. An admin can add it with "Add new workcenter".</div>';
    list.classList.remove('hidden'); mark();
  };
  inp.addEventListener('focus', draw);
  inp.addEventListener('input', draw);
  inp.addEventListener('keydown', e => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && shown.length) {
      e.preventDefault(); hi = (hi + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length; mark();
      $$('.pk-item', list)[hi].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && hi >= 0) { e.preventDefault(); open(shown[hi].w.id); }
    else if (e.key === 'Escape') list.classList.add('hidden');
  });
  // pointerdown (not click) so the choice registers before the box loses focus
  list.addEventListener('pointerdown', e => { const it = e.target.closest('.pk-item'); if (it) { e.preventDefault(); open(it.dataset.id); } });
  inp.addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 150));
  $('#wcOpen').onclick = () => {
    if (inp.value.trim() && hi >= 0) open(shown[hi].w.id);
    else { toast('Type or choose a workcenter from the list', 'warn'); inp.focus(); }
  };
}

/* ---------- 9. WORKCENTER SCREEN ----------
   Left: new communication form (Emp ID -> name auto, date/time/shift auto).
   Right: last 3 shifts with "I have read & understood" tick under each point. */
async function vWC(app, key) {
  const wc = BOOT.all_workcenters.find(w => String(w.id) === String(key) || w.code.toUpperCase() === String(key || '').toUpperCase());
  if (!wc) throw new Error('Workcenter not found: ' + key);
  if (!wc.active) throw new Error(`Workcenter ${wc.code} has been removed (deactivated). Ask admin to restore it.`);
  syncClock(await api('/api/clock'));
  let pri = 'Medium', FEED = [];
  app.innerHTML = `<div class="crumb noprint"><a href="#/">← All workcenters</a></div>
  <div class="wchead"><div><div class="wccode">${esc(wc.code)}</div><h2>${esc(wc.name)}</h2><div class="muted">Write the shift communication or confirm you have read it</div></div>
    <div class="autobox"><div><label>Date (auto)</label><b class="liveSd">${fd(CLK.shift_date)}</b></div><div><label>Time (auto)</label><b class="liveTime"></b></div><div><label>Shift (auto)</label><b class="liveShift">${esc(shiftLbl(CLK.shift))}</b></div></div></div>
  <div class="cols">
    <section class="card form"><h3>New Shift Communication</h3>
      <div class="step"><span class="n">1</span>Your Employee ID</div><div id="empBox"></div>
      <div class="step"><span class="n">2</span>Communication</div>
      <label>Category</label><select id="fCat">${BOOT.categories.map(c => `<option>${esc(c)}</option>`).join('')}</select>
      <label>Priority</label><div class="seg" id="fPri">${BOOT.priorities.map(p => `<button type="button" data-v="${p}" class="${p === pri ? 'on' : ''}">${p}</button>`).join('')}</div>
      <label>Communication / Instruction *</label><textarea id="fText" rows="5" maxlength="2000" placeholder="e.g. Coolant leak at M/C 5 – area barricaded, maintenance informed. Use safety shoes."></textarea><div class="cnt" id="fCnt">0 / 2000</div>
      <div class="row2"><div><label>Action by (person / dept)</label><input id="fAct" maxlength="100"></div><div><label>Target date</label><input type="date" id="fTgt"></div></div>
      <button class="btn primary big" id="fSave" disabled>Save Communication</button>
      <p class="hint">Date, time and shift are taken automatically from the server clock. Saved entries cannot be edited or deleted (audit rule) – use “Add update” to correct or close a point.</p>
    </section>
    <section><div class="feedhead"><h3>Communication – last 3 shifts</h3><button class="btn" id="ackAll">I have read ALL points shown</button></div><div id="feed"><div class="loading">Loading…</div></div></section>
  </div>`;
  const emp = empField($('#empBox'), () => updSave());
  // Save button is enabled only with a verified employee AND some text
  const updSave = () => { $('#fSave').disabled = !(emp.get() && $('#fText').value.trim().length >= 3); };
  $('#fText').oninput = () => { $('#fCnt').textContent = $('#fText').value.length + ' / 2000'; updSave(); };
  $$('#fPri button').forEach(b => b.onclick = () => { pri = b.dataset.v; $$('#fPri button').forEach(x => x.classList.toggle('on', x === b)); });
  $('#fSave').onclick = async () => {
    const u = emp.get(); if (!u) return toast('Enter a valid Employee ID first', 'bad');
    const text = $('#fText').value.trim(); if (text.length < 3) return toast('Write the communication', 'bad');
    $('#fSave').disabled = true;
    try {
      const c = await api('/api/comms', 'POST', { wc_id: wc.id, emp_id: u.emp_id, category: $('#fCat').value, priority: pri, text, action_by: $('#fAct').value.trim(), target_date: $('#fTgt').value });
      toast(`Saved – Ref #${c.id} · ${shiftLbl(c.shift)} · ${fd(c.shift_date)} ${ft(c.created_at)}`);
      $('#fText').value = ''; $('#fAct').value = ''; $('#fTgt').value = ''; $('#fCnt').textContent = '0 / 2000';
      await loadFeed();
    } catch (e) { toast(e.message, 'bad'); } finally { updSave(); }
  };
  /** Draw the last 3 shifts (newest first) with their points and readers. */
  async function loadFeed() {
    const r = await api(`/api/comms?wc=${wc.id}&recent=3`); FEED = r.items.filter(c => !c.void);
    const lbls = ['CURRENT SHIFT', 'PREVIOUS SHIFT – handover', 'EARLIER SHIFT'];
    $('#feed').innerHTML = r.slots.map((s, i) => {
      const its = r.items.filter(c => c.shift_date === s.date && c.shift === s.shift).reverse();
      return `<div class="slot s${i}"><div class="slothead"><b>${lbls[i] || ''}</b> · ${esc(shiftLbl(s.shift))} · ${fd(s.date)}<span class="muted">${its.length} point(s)</span></div>${its.length ? its.map(commCard).join('') : '<div class="empty">No communication written in this shift.</div>'}</div>`;
    }).join('');
    // the tick box opens the Emp-ID dialog instead of ticking directly
    $$('#feed .ackchk').forEach(ch => ch.onclick = e => { e.preventDefault(); ackModal([+ch.closest('.cc').dataset.id], loadFeed); });
    $$('#feed .upd').forEach(b => b.onclick = () => updModal(+b.closest('.cc').dataset.id, loadFeed));
  }
  $('#ackAll').onclick = () => { const ids = FEED.map(c => c.id); if (!ids.length) return toast('There are no points to acknowledge', 'warn'); ackModal(ids, loadFeed); };
  await loadFeed(); emp.focus();
}
/** One communication point: plain-text meta line (category | priority | status),
    text, who wrote it, a plain "Read by" sentence and an "Add update" text link. */
function commCard(c) {
  return `<article class="cc p-${slug(c.priority)} ${c.void ? 'void' : ''}" data-id="${c.id}">
    <div class="cctop"><span class="chip">${esc(c.category)}</span><span class="sep"></span><span class="pri">${esc(c.priority)} priority</span><span class="sep"></span><span class="st st-${slug(c.status)}">${esc(c.status)}</span><span class="muted ref">Ref #${c.id} · ${ft(c.created_at)}</span></div>
    <div class="cctext">${esc(c.text)}</div>
    ${(c.action_by || c.target_date) ? `<div class="ccmeta">Action by: <b>${esc(c.action_by || '—')}</b>${c.target_date ? ' · Target ' + fd(c.target_date) : ''}</div>` : ''}
    <div class="ccby">Written by <b>${esc(c.emp_name)}</b> (${esc(c.emp_id)})</div>
    ${c.void ? `<div class="voidmsg">VOID – ${esc(c.void_reason)}</div>` : ''}
    ${c.remarks.length ? `<div class="rems">${c.remarks.map(m => `<div>↳ ${fd(m.created_at)} ${ft(m.created_at)} · <b>${esc(m.emp_name)}</b>: ${esc(m.text)} ${m.new_status ? `<i>(status → ${esc(m.new_status)})</i>` : ''}</div>`).join('')}</div>` : ''}
    ${c.void ? '' : `<div class="ack"><label class="ackbox"><input type="checkbox" class="ackchk"> I have read &amp; understood</label>
      <div class="readers">${c.acks.length ? 'Read by: ' + c.acks.map(a => `<b>${esc(a.emp_name)}</b> (${esc(a.emp_id)}, ${ft(a.acked_at)})`).join(', ') : '<span class="bad">Not read by anyone yet</span>'}</div></div>
      <div class="ccact"><button class="lnk upd" type="button">Add update / Close point</button></div>`}
  </article>`;
}
/** "Read & understood" dialog: reader proves identity with their Emp ID. */
function ackModal(ids, after) {
  let ef;
  const m = modal('Read &amp; Understood', `<p>You confirm that you have <b>read and understood ${ids.length} communication point(s)</b>.</p><div id="mEmp"></div>`, 'Confirm – I have read', async () => {
    const u = ef.get(); if (!u) { toast('Enter your registered Employee ID', 'bad'); return false; }
    const r = await api('/api/ack', 'POST', { emp_id: u.emp_id, ids });
    toast(r.added ? `Thank you ${r.name} – ${r.added} point(s) acknowledged` : `${r.name}, you had already acknowledged ${ids.length > 1 ? 'these points' : 'this point'}`, r.added ? 'ok' : 'warn');
    if (after) await after();
  });
  ef = empField($('#mEmp', m)); ef.focus();
}
/** Append-only update / status change (original text is never modified). */
function updModal(id, after) {
  let ef;
  const m = modal(`Add update to Ref #${id}`, `<div id="mEmp"></div><label>Update / correction / closure remark</label><textarea id="mTxt" rows="3" maxlength="1000"></textarea>
    <label>Change status</label><select id="mSt"><option value="">— no change —</option>${BOOT.statuses.map(s => `<option>${s}</option>`).join('')}</select>
    <p class="hint">The original entry is never changed – your update is added below it with your name and time (audit trail).</p>`, 'Save update', async () => {
    const u = ef.get(); if (!u) { toast('Enter your registered Employee ID', 'bad'); return false; }
    await api(`/api/comms/${id}/remark`, 'POST', { emp_id: u.emp_id, text: $('#mTxt', m).value.trim(), status: $('#mSt', m).value });
    toast('Update saved '); if (after) await after();
  });
  ef = empField($('#mEmp', m)); ef.focus();
}

/* ---------- 10. SEARCH / HISTORY ----------
   Filters are kept in the URL (#/history?date=..&wc=..) so a search can be
   bookmarked or shared. Results are grouped by date -> shift -> workcenter. */
async function vHistory(app, qs) {
  if (!CLK) syncClock(await api('/api/clock'));
  const f = { date: qs.get('date') || CLK.shift_date, to: qs.get('to') || '', wc: qs.get('wc') || 'all', shift: qs.get('shift') || 'all', q: qs.get('q') || '' };
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const sd = new Date(CLK.shift_date + 'T00:00:00'), yd = new Date(sd); yd.setDate(sd.getDate() - 1); const wk = new Date(sd); wk.setDate(sd.getDate() - 6);
  const wcName = id => { const w = BOOT.all_workcenters.find(x => String(x.id) === String(id)); return w ? `${w.code} – ${w.name}` : 'All workcenters'; };
  app.innerHTML = `<h2 class="noprint">Search Past <span>Shift Communication</span></h2>
    <div class="card filters noprint">
      <div><label>Date (from)</label><input type="date" id="hD" value="${esc(f.date)}"></div>
      <div><label>To date (optional)</label><input type="date" id="hT" value="${esc(f.to)}"></div>
      <div><label>Workcenter</label><select id="hW"><option value="all">All workcenters</option>${BOOT.all_workcenters.map(w => `<option value="${w.id}" ${String(w.id) === f.wc ? 'selected' : ''}>${esc(w.code)} – ${esc(w.name)}${w.active ? '' : ' (removed)'}</option>`).join('')}</select></div>
      <div><label>Shift</label><select id="hS"><option value="all">All shifts</option>${BOOT.shifts.map(s => `<option value="${s.code}" ${s.code === f.shift ? 'selected' : ''}>${esc(shiftLbl(s.code))}</option>`).join('')}</select></div>
      <div><label>Keyword</label><input id="hQ" value="${esc(f.q)}" placeholder="text / name / ID / category"></div>
      <div class="quick"><span class="muted">Quick:</span><button class="btn sm" data-d="${ymd(sd)}">Today</button><button class="btn sm" data-d="${ymd(yd)}">Yesterday</button><button class="btn sm" data-d="${ymd(wk)}" data-t="${ymd(sd)}">Last 7 days</button></div>
      <div class="fbtns"><button class="btn primary" id="hGo">Search</button><button class="btn" id="hPrint">Print / Save as PDF</button><a class="btn" id="hCsv">Download Excel (CSV)</a></div>
    </div>
    <div class="print-only"><h2>Shift Communication Record – ${fd(f.date)}${f.to && f.to !== f.date ? ' to ' + fd(f.to) : ''} · ${esc(f.shift === 'all' ? 'All shifts' : shiftLbl(f.shift))} · ${esc(wcName(f.wc))}</h2><p>${esc(BOOT.company)} · Printed ${esc(nowServer().toLocaleString())}</p></div>
    <div id="hRes"><div class="loading">Searching…</div></div>`;
  const go = (d, t) => {
    const p = new URLSearchParams({ date: d || $('#hD').value, to: (d ? t || '' : $('#hT').value), wc: $('#hW').value, shift: $('#hS').value, q: $('#hQ').value.trim() });
    const nh = '#/history?' + p.toString(); if (location.hash === nh) render(); else location.hash = nh;
  };
  $('#hGo').onclick = () => go(); $('#hQ').onkeydown = e => { if (e.key === 'Enter') go(); };
  $$('.quick [data-d]').forEach(b => b.onclick = () => go(b.dataset.d, b.dataset.t));
  $('#hPrint').onclick = () => window.print();
  const p = new URLSearchParams(f); $('#hCsv').href = '/api/export.csv?' + p.toString();
  const r = await api('/api/comms?' + p.toString()); const items = r.items;
  if (!items.length) { $('#hRes').innerHTML = `<div class="card">No shift communication found for this selection.</div>`; return; }
  // group rows: date | shift | workcenter (server already returns them sorted)
  const groups = [], gi = {};
  items.forEach(c => { const k = c.shift_date + '|' + c.shift + '|' + c.wc_code; if (!(k in gi)) { gi[k] = groups.length; groups.push({ c, rows: [] }); } groups[gi[k]].rows.push(c); });
  const ackN = items.reduce((a, c) => a + c.acks.length, 0), vN = items.filter(c => c.void).length;
  $('#hRes').innerHTML = `<p class="sumline">${items.length} point(s) · ${groups.length} shift/workcenter record(s) · ${ackN} read tick(s)${vN ? ' · ' + vN + ' void' : ''}</p>` +
    groups.map(g => `<div class="grp"><div class="grph">${fd(g.c.shift_date)} · ${esc(shiftLbl(g.c.shift))} · <b>${esc(g.c.wc_code)} – ${esc(g.c.wc_name)}</b> · ${g.rows.length} point(s)</div><div class="tblwrap"><table class="tbl">
      <thead><tr><th>Ref</th><th>Time</th><th>Category</th><th>Priority</th><th>Communication</th><th>Action / Target</th><th>Status</th><th>Written by</th><th>Read &amp; understood by</th></tr></thead><tbody>
      ${g.rows.map(c => `<tr class="${c.void ? 'void' : ''}"><td><b>#${c.id}</b>${TOKEN && !c.void ? `<br><button class="btn sm danger noprint vd" data-id="${c.id}">Void</button>` : ''}</td><td>${ft(c.created_at)}</td><td>${esc(c.category)}</td><td><span class="pri p-${slug(c.priority)}">${esc(c.priority)}</span></td>
        <td class="ctext">${esc(c.text)}${c.remarks.map(m => `<div class="muted">↳ ${fd(m.created_at)} ${ft(m.created_at)} ${esc(m.emp_name)}: ${esc(m.text)}${m.new_status ? ' (status → ' + esc(m.new_status) + ')' : ''}</div>`).join('')}${c.void ? `<div class="bad"><b>VOID – ${esc(c.void_reason)}</b></div>` : ''}</td>
        <td>${esc(c.action_by || '—')}${c.target_date ? '<br><small>' + fd(c.target_date) + '</small>' : ''}</td><td><span class="st st-${slug(c.status)}">${esc(c.status)}</span></td>
        <td><b>${esc(c.emp_name)}</b><br><small>${esc(c.emp_id)}</small></td>
        <td>${c.acks.length ? c.acks.map(a => `<b>${esc(a.emp_name)}</b> <small>${esc(a.emp_id)} · ${a.acked_at.slice(0, 10) === c.shift_date ? ft(a.acked_at) : fd(a.acked_at) + ' ' + ft(a.acked_at)}</small>`).join('<br>') : '<b class="bad">Not read</b>'}</td></tr>`).join('')}
      </tbody></table></div></div>`).join('');
  // admin only: void a wrong entry (it stays visible, struck through)
  $$('.vd').forEach(b => b.onclick = () => {
    const id = b.dataset.id;
    const m = modal(`Void entry #${id}`, `<p>Voiding keeps the entry visible (struck through) with your reason – nothing is deleted.</p><label>Reason *</label><textarea id="vR" rows="3" maxlength="200"></textarea>`, 'Void entry',
      async () => { await api(`/api/admin/comms/${id}/void`, 'POST', { reason: $('#vR', m).value.trim() }); toast('Entry voided'); render(); });
  });
}

/* ---------- 11. DAILY STATUS (compliance matrix) ---------- */
async function vStatus(app, qs) {
  if (!CLK) syncClock(await api('/api/clock'));
  const d = qs.get('date') || CLK.shift_date; const st = await api('/api/status?date=' + d);
  const curIdx = BOOT.shifts.findIndex(s => s.code === CLK.shift);
  let done = 0, due = 0;      // updated vs. expected workcenter-shifts (future shifts not counted)
  const rows = st.workcenters.map(w => `<tr><td><b>${esc(w.code)}</b> – ${esc(w.name)}${w.active ? '' : ' <small>(removed)</small>'}</td>${st.shifts.map((s, i) => {
    const x = w.shifts[s.code] || {};
    const upcoming = d > CLK.shift_date || (d === CLK.shift_date && i > curIdx);
    if (x.points) { done++; due++; return `<td><a class="cell ok" href="#/history?date=${d}&wc=${w.id}&shift=${s.code}">Updated · ${x.points} point(s)<small>${x.readers || 0} reader(s) · ${x.acks || 0} tick(s)${x.open ? ' · ' + x.open + ' open' : ''}</small></a></td>`; }
    if (upcoming) return `<td><span class="cell na">Upcoming</span></td>`;
    due++; return `<td><span class="cell bad">Not updated</span></td>`;
  }).join('')}</tr>`).join('');
  app.innerHTML = `<div class="hero"><div><h2>Daily <span>Compliance Status</span></h2><p class="muted">Has every workcenter written its shift communication, and has it been read?</p></div>
    <div class="frow noprint" style="max-width:440px"><input type="date" id="sD" value="${esc(d)}"><button class="btn primary" id="sGo">Show</button><button class="btn" id="sPrint">Print</button></div></div>
    <p class="sumline">${fd(d)} · ${done} of ${due} workcenter-shifts updated ${due && done === due ? '<span class="pill g">100% complete</span>' : due ? `<span class="pill r">${due - done} pending</span>` : ''}</p>
    <div class="card tblwrap"><table class="tbl mx"><thead><tr><th>Workcenter</th>${st.shifts.map(s => `<th>${esc(shiftLbl(s.code))}</th>`).join('')}</tr></thead><tbody>${rows || '<tr><td colspan="9">No workcenters</td></tr>'}</tbody></table></div>`;
  $('#sGo').onclick = () => { location.hash = '#/status?date=' + $('#sD').value; };
  $('#sPrint').onclick = () => window.print();
}

/* ---------- 12. ADMIN ----------
   PIN login -> session token. Tabs are separate functions (aWC, aUsers ...).
   Every admin change is written to the audit trail by the server. */
async function vAdmin(app, tab) {
  if (!TOKEN) {
    app.innerHTML = `<div class="card narrow"><h3>Admin Login</h3><p class="muted">Workcenters, users, shift timings, QAMS document control, audit trail, backup and security.</p>
      <label>Admin PIN</label><input type="password" id="pin" autocomplete="off"><button class="btn primary big" id="pinGo">Login</button>
      <p class="hint">After repeated wrong PINs this PC is locked for some minutes. The PIN is changed on the server PC with <code>python server.py --set-pin</code>.</p></div>`;
    const go = async () => {
      try { const r = await api('/api/admin/login', 'POST', { pin: $('#pin').value }); TOKEN = r.token; sessionStorage.setItem('mapl_token', TOKEN); render(); }
      catch (e) { toast(e.message, 'bad'); $('#pin').value = ''; }
    };
    $('#pinGo').onclick = go; $('#pin').onkeydown = e => { if (e.key === 'Enter') go(); }; $('#pin').focus(); return;
  }
  const tabs = [['wc', 'Workcenters'], ['users', 'Users'], ['shifts', 'Shifts & Categories'], ['doc', 'QAMS Doc Control'], ['audit', 'Audit Trail'], ['backup', 'Backup'], ['security', 'Security']];
  app.innerHTML = `<div class="adminhead"><h2>Admin <span>Panel</span></h2><button class="btn sm" id="logout">Logout</button></div>
    <div class="tabs">${tabs.map(([k, l]) => `<a href="#/admin/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</div><div id="ad"><div class="loading">Loading…</div></div>`;
  $('#logout').onclick = async () => { try { await api('/api/admin/logout', 'POST', {}); } catch (e) { } TOKEN = ''; sessionStorage.removeItem('mapl_token'); location.hash = '#/'; };
  const fn = { wc: aWC, users: aUsers, shifts: aShifts, doc: aDoc, audit: aAudit, backup: aBackup, security: aSecurity }[tab] || aWC;
  try { await fn($('#ad')); }
  catch (e) { if (e.status === 401) { render(); return; } throw e; }    // session expired -> back to login
}

/** Workcenters: add, edit, remove (deactivate), restore, delete-if-empty. */
async function aWC(box) {
  const rows = await api('/api/admin/workcenters');
  box.innerHTML = `<div class="card"><h3>Add Workcenter / Machine</h3><div class="frow"><input id="nCode" placeholder="Code e.g. WC-12 or M-105" maxlength="20"><input id="nName" placeholder="Name e.g. DMU 5-Axis #3" maxlength="60"><input id="nArea" placeholder="Area / bay (optional)" maxlength="40"><button class="btn primary" id="nAdd">Add</button></div>
      <p class="hint">Appears on the home screen immediately. Adding or removing workcenters changes the controlled format → record a revision in <a href="#/admin/doc">QAMS Doc Control</a>.</p></div>
    <div class="card tblwrap"><h3>Workcenters (${rows.length})</h3><table class="tbl"><thead><tr><th>Order</th><th>Code</th><th>Name</th><th>Area</th><th>Records</th><th>Status</th><th>Actions</th></tr></thead><tbody>
    ${rows.map(w => `<tr class="${w.active ? '' : 'inactive'}" data-id="${w.id}"><td>${w.sort}</td><td><b>${esc(w.code)}</b></td><td>${esc(w.name)}</td><td>${esc(w.area)}</td><td>${w.records}</td>
      <td>${w.active ? '<span class="pill g">Active</span>' : '<span class="pill r">Removed</span>'}</td>
      <td class="acts"><button class="btn sm ed">Edit</button> <button class="btn sm tg">${w.active ? 'Remove' : 'Restore'}</button> ${w.records ? '' : '<button class="btn sm danger del">Delete</button>'}</td></tr>`).join('')}</tbody></table>
    <p class="hint"><b>Remove</b> hides the workcenter from screens but keeps all its records. <b>Delete</b> is only possible when it has no records.</p></div>`;
  const reload = async () => { await loadBoot(); await aWC(box); };
  $('#nAdd').onclick = async () => { try { await api('/api/admin/workcenters', 'POST', { code: $('#nCode').value, name: $('#nName').value, area: $('#nArea').value }); toast('Workcenter added '); await reload(); } catch (e) { toast(e.message, 'bad'); } };
  $$('tr[data-id]', box).forEach(tr => {
    const w = rows.find(r => String(r.id) === tr.dataset.id);
    $('.ed', tr).onclick = () => { const m = modal('Edit workcenter', `<label>Code</label><input id="eC" value="${esc(w.code)}" maxlength="20"><label>Name</label><input id="eN" value="${esc(w.name)}" maxlength="60"><label>Area / bay</label><input id="eA" value="${esc(w.area)}" maxlength="40"><label>Display order</label><input id="eS" type="number" value="${w.sort}">`, 'Save',
      async () => { await api('/api/admin/workcenters/' + w.id, 'POST', { code: $('#eC', m).value, name: $('#eN', m).value, area: $('#eA', m).value, sort: +$('#eS', m).value }); toast('Saved '); await reload(); }); };
    $('.tg', tr).onclick = async () => {
      if (w.active && !confirm(`Remove ${w.code} from all screens? Its records stay saved and it can be restored later.`)) return;
      try { await api('/api/admin/workcenters/' + w.id, 'POST', { active: !w.active }); toast(w.active ? 'Removed' : 'Restored '); await reload(); } catch (e) { toast(e.message, 'bad'); }
    };
    const del = $('.del', tr);
    if (del) del.onclick = async () => { if (!confirm(`Delete ${w.code} permanently?`)) return; try { await api('/api/admin/workcenters/' + w.id, 'DELETE'); toast('Deleted'); await reload(); } catch (e) { toast(e.message, 'bad'); } };
  });
}

/** Users: add, edit, activate / deactivate (never delete - records keep names). */
async function aUsers(box) {
  const rows = await api('/api/admin/users');
  box.innerHTML = `<div class="card"><h3>Add User</h3><div class="frow"><input id="uI" placeholder="Employee ID" maxlength="20"><input id="uN" placeholder="Full name" maxlength="60"><input id="uD" placeholder="Designation" maxlength="40"><input id="uP" placeholder="Department / workcenter" maxlength="40"><button class="btn primary" id="uAdd">Add</button></div>
      <p class="hint">Users can also add themselves on the entry screen when their ID is not found. Never delete a person who left – <b>Deactivate</b> (old records keep their name).</p></div>
    <div class="card tblwrap"><div class="cardhead"><h3>Users (${rows.length})</h3><input id="uF" placeholder="filter by ID / name"></div><table class="tbl"><thead><tr><th>Emp ID</th><th>Name</th><th>Designation</th><th>Department</th><th>Added</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map(u => `<tr class="${u.active ? '' : 'inactive'}" data-id="${esc(u.emp_id)}" data-k="${esc((u.emp_id + ' ' + u.name).toLowerCase())}"><td><b>${esc(u.emp_id)}</b></td><td>${esc(u.name)}</td><td>${esc(u.designation)}</td><td>${esc(u.dept)}</td><td>${fd(u.created_at)}</td>
      <td>${u.active ? '<span class="pill g">Active</span>' : '<span class="pill r">Inactive</span>'}</td><td class="acts"><button class="btn sm ed">Edit</button> <button class="btn sm tg">${u.active ? 'Deactivate' : 'Activate'}</button></td></tr>`).join('')}</tbody></table></div>`;
  $('#uF').oninput = e => { const k = e.target.value.toLowerCase(); $$('tr[data-k]', box).forEach(t => t.classList.toggle('hidden', !t.dataset.k.includes(k))); };
  $('#uAdd').onclick = async () => { try { await api('/api/users', 'POST', { emp_id: $('#uI').value, name: $('#uN').value, designation: $('#uD').value, dept: $('#uP').value }); toast('User added '); aUsers(box); } catch (e) { toast(e.message, 'bad'); } };
  $$('tr[data-id]', box).forEach(tr => {
    const u = rows.find(r => r.emp_id === tr.dataset.id);
    $('.ed', tr).onclick = () => { const m = modal(`Edit user ${esc(u.emp_id)}`, `<label>Name</label><input id="eN" value="${esc(u.name)}" maxlength="60"><label>Designation</label><input id="eD" value="${esc(u.designation)}" maxlength="40"><label>Department</label><input id="eP" value="${esc(u.dept)}" maxlength="40"><p class="hint">Past records keep the name as it was when they were written.</p>`, 'Save',
      async () => { await api('/api/admin/users/' + encodeURIComponent(u.emp_id), 'POST', { name: $('#eN', m).value, designation: $('#eD', m).value, dept: $('#eP', m).value }); toast('Saved '); aUsers(box); }); };
    $('.tg', tr).onclick = async () => { try { await api('/api/admin/users/' + encodeURIComponent(u.emp_id), 'POST', { active: !u.active }); toast('Updated '); aUsers(box); } catch (e) { toast(e.message, 'bad'); } };
  });
}

/** Shift timings and categories. */
async function aShifts(box) {
  box.innerHTML = `<div class="cols2"><div class="card"><h3>Shift Timings</h3><table class="tbl"><thead><tr><th>Shift</th><th>Start</th><th>End</th></tr></thead><tbody>
      ${BOOT.shifts.map(s => `<tr><td><b>${esc(s.code)}</b></td><td><input type="time" class="sS" value="${s.start}"></td><td><input type="time" class="sE" value="${s.end}"></td></tr>`).join('')}</tbody></table>
      <p class="hint">The shift crossing midnight (e.g. Shift 3, 22:00–06:00) is recorded under the date on which it <b>started</b>. Changing timings is a format change → record a QAMS revision.</p><button class="btn primary" id="sSave">Save timings</button></div>
    <div class="card"><h3>Categories (one per line)</h3><textarea id="cats" rows="14">${esc(BOOT.categories.join('\n'))}</textarea><button class="btn primary" id="cSave" style="margin-top:10px">Save categories</button></div></div>`;
  $('#sSave').onclick = async () => { const sh = BOOT.shifts.map((s, i) => ({ code: s.code, start: $$('.sS')[i].value, end: $$('.sE')[i].value }));
    try { await api('/api/admin/settings', 'POST', { shifts: sh }); await loadBoot(); toast('Shift timings saved '); } catch (e) { toast(e.message, 'bad'); } };
  $('#cSave').onclick = async () => { try { await api('/api/admin/settings', 'POST', { categories: $('#cats').value.split('\n') }); await loadBoot(); toast('Categories saved '); } catch (e) { toast(e.message, 'bad'); } };
}

/** QAMS document control: current Doc No / Rev, new revision, history. */
async function aDoc(box) {
  const r = await api('/api/revisions'), c = r.current;
  box.innerHTML = `<div class="card"><h3>Current QAMS Document Control</h3><div class="dgrid"><div><label>QAMS Doc No</label><b>${esc(c.doc_no)}</b></div><div><label>Rev No</label><b>${esc(c.rev_no)}</b></div><div><label>Rev Date</label><b>${fd(c.rev_date)}</b></div><div><label>Title</label><b>${esc(c.title)}</b></div></div></div>
    <div class="cols2"><div class="card"><h3>Create New Revision</h3>
      <label>QAMS Doc No (change only if QA allots a new number)</label><input id="rD" value="${esc(c.doc_no)}" maxlength="60">
      <label>Description of change *</label><textarea id="rDesc" rows="3" maxlength="500" placeholder="e.g. Added workcenter WC-12 Autoclave; added category 'Calibration'"></textarea>
      <label>Reason / DCR No. *</label><input id="rR" maxlength="200"><label>Changed by (name / ID) *</label><input id="rB" maxlength="60"><label>Approved by (QA) *</label><input id="rA" maxlength="60">
      <button class="btn primary big" id="rGo">Issue Rev ${esc(nextRev(c.rev_no))}</button><p class="hint">The new Rev No and date appear at once in the footer of every screen and every printout. Old revisions stay in the history.</p></div>
    <div class="card"><h3>When is a revision required?</h3><ul class="ul"><li><b>Revise</b> when: workcenters added/removed, categories or shift timings changed, screen fields / format / title changed, software updated.</li><li><b>No revision</b> for: daily entries, read ticks, adding or deactivating users.</li></ul>
      <h3>First-time setup or typo in Doc No</h3><p class="hint">Enter the number allotted by QA document control. This corrects the current revision without creating a new one (still recorded in the audit trail).</p><div class="frow"><input id="dN" value="${esc(c.doc_no)}" maxlength="60"><button class="btn" id="dGo">Correct Doc No</button></div>
      <h3 style="margin-top:16px">Document title</h3><div class="frow"><input id="dT" value="${esc(c.title)}" maxlength="120"><button class="btn" id="dTGo">Save title</button></div></div></div>
    <div class="card tblwrap"><h3>Revision History</h3><table class="tbl"><thead><tr><th>Rev</th><th>Rev Date</th><th>Doc No</th><th>Description of change</th><th>Reason / DCR</th><th>Changed by</th><th>Approved by</th></tr></thead><tbody>
      ${r.history.map(h => `<tr><td><b>${esc(h.rev_no)}</b></td><td>${fd(h.rev_date)}</td><td>${esc(h.doc_no)}</td><td>${esc(h.description)}</td><td>${esc(h.reason)}</td><td>${esc(h.changed_by)}</td><td>${esc(h.approved_by)}</td></tr>`).join('')}</tbody></table></div>`;
  const after = async msg => { await loadBoot(); toast(msg); await aDoc(box); };
  $('#rGo').onclick = async () => { try { const d = await api('/api/admin/revisions', 'POST', { doc_no: $('#rD').value, description: $('#rDesc').value, reason: $('#rR').value, changed_by: $('#rB').value, approved_by: $('#rA').value }); await after(`Rev ${d.rev_no} issued `); } catch (e) { toast(e.message, 'bad'); } };
  $('#dGo').onclick = async () => { try { await api('/api/admin/docno', 'POST', { doc_no: $('#dN').value }); await after('Doc No updated '); } catch (e) { toast(e.message, 'bad'); } };
  $('#dTGo').onclick = async () => { try { await api('/api/admin/settings', 'POST', { doc_title: $('#dT').value }); await after('Title saved '); } catch (e) { toast(e.message, 'bad'); } };
}

/** Audit trail (read-only). */
async function aAudit(box) {
  const rows = await api('/api/admin/audit');
  box.innerHTML = `<div class="card tblwrap"><div class="cardhead"><h3>Audit Trail (latest 500 events)</h3><button class="btn sm noprint" id="aPrint">Print</button></div><p class="hint">Every entry, read tick, update, user / workcenter change, revision, login and backup is logged automatically with date, time, employee and PC address. This log cannot be edited from the screen.</p>
    <table class="tbl"><thead><tr><th>Date &amp; time</th><th>Action</th><th>Emp ID</th><th>Details</th><th>PC (IP)</th></tr></thead><tbody>
    ${rows.map(a => `<tr><td>${fd(a.ts)} ${esc(a.ts.slice(11))}</td><td><b>${esc(a.action)}</b></td><td>${esc(a.emp_id)}</td><td>${esc(a.details)}</td><td>${esc(a.ip)}</td></tr>`).join('')}</tbody></table></div>`;
  $('#aPrint').onclick = () => window.print();
}

/** Backup status + manual backup. */
async function aBackup(box) {
  const b = await api('/api/admin/backup');
  box.innerHTML = `<div class="card"><h3>Automatic Backup &amp; Audit Records</h3>
    <p>Main database: <code>${esc(b.db)}</code></p><p>Backup folder: <code>${esc(b.dir)}</code></p>
    <p>Runs automatically every <b>${esc(b.every)}</b> minutes, at server start and at server stop.</p>
    <p>Last backup: <b>${esc(b.time || 'not yet')}</b> ${b.error ? `<br><span class="bad"><b>${esc(b.error)}</b></span>` : '<span class="pill g">OK</span>'}</p>
    <button class="btn primary" id="bGo">Backup now</button>
    <h3 style="margin-top:18px">What is saved in the backup folder</h3><ul class="ul">
      <li><code>database_backups/mapl_shiftcomm_YYYY-MM-DD.db</code> – full copy of the database, one file per day.</li>
      <li><code>daily_records/YYYY/MM/YYYY-MM-DD_MAPL_Shift_Communication.csv</code> – readable record of each day (opens in Excel): who wrote and who read every point.</li></ul>
    <p class="hint">To keep records on the company file server, set <code>"backup_dir"</code> in <code>config.json</code> to the shared folder (e.g. <code>//MAPL-FS01/Quality/ShiftComm_Audit</code>) and restart the server.</p>
    ${b.files && b.files.length ? `<details><summary><b>Files written in the last run (${b.files.length})</b></summary><pre>${esc(b.files.join('\n'))}</pre></details>` : ''}</div>`;
  $('#bGo').onclick = async () => { try { const r = await api('/api/admin/backup', 'POST', {}); toast(r.error ? 'Backup finished with warnings' : 'Backup done ', r.error ? 'warn' : 'ok'); aBackup(box); } catch (e) { toast(e.message, 'bad'); } };
}

/** Security dashboard: tamper check, protections in force, security log. */
async function aSecurity(box) {
  const s = await api('/api/admin/security'), ig = s.integrity;
  const igBox = ig.status === 'ok' ? `<div class="okbox">Program files match the sealed version (sealed ${esc(ig.sealed_at || '')}).</div>`
    : ig.status === 'not_sealed' ? `<div class="alert">Files are not sealed yet. On the server PC run <code>python server.py --seal</code> after the approved installation.</div>`
    : `<div class="alert">TAMPER ALERT – program files differ from the sealed version.<br>Changed: ${esc(ig.changed.join(', ') || '–')}<br>Missing: ${esc(ig.missing.join(', ') || '–')}<br>Added: ${esc(ig.added.join(', ') || '–')}<br>If this change was not approved, restore the files from the official GitHub release. If it was approved, re-seal on the server PC.</div>`;
  box.innerHTML = `<div class="card"><h3>File Integrity (tamper check)</h3>${igBox}
      ${s.default_pin ? '<div class="alert">The factory default admin PIN is still in use. On the server PC run <code>python server.py --set-pin</code>.</div>' : '<div class="okbox">Admin PIN has been changed from the default and is stored only as a hash.</div>'}</div>
    <div class="cols2"><div class="card"><h3>Protections in force</h3><table class="tbl"><tbody>
      <tr><td>Allowed networks</td><td><b>${esc(s.allowed_networks.join(', '))}</b></td></tr>
      <tr><td>Encrypted connection (HTTPS)</td><td><b>${s.https ? 'ON' : 'OFF (LAN only – enable with IT certificate)'}</b></td></tr>
      <tr><td>Request limit per PC</td><td><b>${esc(s.rate_limit)} / min (changes: ${esc(s.write_limit)} / min)</b></td></tr>
      <tr><td>Wrong-PIN lock-out</td><td><b>${esc(s.max_failed_logins)} attempts → ${esc(s.lockout_minutes)} min lock</b></td></tr>
      <tr><td>Admin auto-logout</td><td><b>${esc(s.session_minutes)} min idle</b></td></tr>
      <tr><td>Active admin sessions</td><td><b>${esc(s.active_sessions)}</b></td></tr>
      <tr><td>Locked PCs now</td><td><b>${s.locked_pcs.length ? esc(s.locked_pcs.map(l => l.ip + ' (' + l.minutes_left + ' min)').join(', ')) : 'none'}</b></td></tr>
      </tbody></table><p class="hint">These settings are changed in <code>config.json</code> on the server PC (see SECURITY.md).</p></div>
    <div class="card"><h3>Security log (latest 100)</h3><pre>${esc(s.log.join('\n') || 'No security events.')}</pre></div></div>`;
}

/* ---------- 14. INTRO / WELCOME SCREEN ----------
   Shown once per browser session when the app opens on the home screen.
   Workcenter bookmarks (#/wc/...) skip it, so machine terminals open directly.
   One click on "Enter dashboard" (or Enter / Space) fades it out. */
function initIntro() {
  const el = $('#intro'); if (!el) return;
  const onHome = !location.hash || /^#\/?(\?|$)/.test(location.hash);
  if (sessionStorage.getItem('mapl_intro_seen') || !onHome || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.remove(); return; }
  sessionStorage.setItem('mapl_intro_seen', '1');
  el.classList.remove('hidden'); document.body.classList.add('intro-on', 'sting-on');
  const st = $('#inSting'); let tA = 0, tB = 0, shown = false;
  // the first section starts its animation when the red wipe uncovers it
  const reveal = () => { if (shown) return; shown = true; document.body.classList.remove('sting-on'); if (VS) VS.wake(); };
  const end = () => {
    clearTimeout(tA); clearTimeout(tB); reveal(); el.remove();
    document.body.classList.remove('intro-on'); document.removeEventListener('keydown', onKey);
  };
  const onKey = e => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') { e.preventDefault(); end(); } };
  tA = setTimeout(() => { st.classList.add('done'); reveal(); }, 2950);   // the red wipe covers the screen now
  tB = setTimeout(end, 3600);                                             // wipes have left the screen
  st.addEventListener('click', end); document.addEventListener('keydown', onKey);
}

/* ---------- 13. START ---------- */
$('#logo').addEventListener('error', e => { e.target.style.display = 'none'; });   // hide if logo.png is missing
measureBars();
if (window.ResizeObserver) { const ro = new ResizeObserver(measureBars); ro.observe($('header.top')); ro.observe($('footer.qams')); }
window.addEventListener('resize', measureBars);
// "Workcenters" in the menu / the logo: on the home screen, just slide to that section
$('.nav a[data-v="home"]').addEventListener('click', e => { if (VS && document.body.classList.contains('vs-on')) { e.preventDefault(); VS.go(1); } });
$('.brand').addEventListener('click', e => { if (VS && document.body.classList.contains('vs-on')) { e.preventDefault(); VS.go(0); } });
initIntro();                                                                        // logo reveal first
(async () => {
  try { await loadBoot(); }
  catch (e) { $('#app').innerHTML = `<div class="card error">${esc(e.message)}</div>`; return; }
  window.addEventListener('hashchange', render);
  render();
})();
