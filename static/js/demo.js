/* =============================================================================
   MAPL - Digital Shift Communication                         static/js/demo.js
   Copyright (c) 2026 MAPL. Internal use only.
   -----------------------------------------------------------------------------
   DEMO MODE - lets people try the app without the plant server, e.g. from the
   GitHub Pages link or by opening static/index.html straight from the folder.

   - Switches on ONLY on *.github.io, on file:// or with "?demo" in the address.
     On the real plant server this file does nothing at all.
   - Answers the same /api/... requests as server.py, inside the browser.
     The demo starts with the 16 workcenters and no entries. Everything typed
     is kept in this browser's localStorage; "Clear demo" wipes it.
   - Network allow-list, PIN lock-out, tamper check and backups exist only on
     the real server; the demo shows them as information.
   ============================================================================= */
(function () {
  'use strict';
  const ACTIVE = location.hostname.endsWith('github.io') || location.protocol === 'file:' || /[?&]demo\b/.test(location.search);
  if (!ACTIVE) return;

  const KEY = 'mapl_demo_v3';
  try { ['mapl_demo_v1', 'mapl_demo_v2'].forEach(k => localStorage.removeItem(k)); } catch (e) { /* older demo copies */ }
  const DEMO_PIN = 'demo';
  let DB = null;

  /* ---------- date / time helpers (same rules as server.py) ---------- */
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const ts = (d = new Date()) => `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const mins = s => { const [h, m] = s.split(':'); return +h * 60 + +m; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

  /** [shift_date, shift_code]; a shift crossing midnight belongs to the day it started. */
  function slotOf(dt) {
    const m = dt.getHours() * 60 + dt.getMinutes(), shifts = DB.settings.shifts;
    for (const s of shifts) {
      const st = mins(s.start), en = mins(s.end);
      if (st < en) { if (m >= st && m < en) return [ymd(dt), s.code]; }
      else { if (m >= st) return [ymd(dt), s.code]; if (m < en) return [ymd(addDays(dt, -1)), s.code]; }
    }
    return [ymd(dt), shifts[0].code];
  }
  function slotStart(d, code) {
    const s = DB.settings.shifts.find(x => x.code === code) || DB.settings.shifts[0];
    const x = new Date(d + 'T00:00:00'); x.setMinutes(mins(s.start)); return x;
  }
  function clock() {
    const n = new Date(), [d, c] = slotOf(n), start = slotStart(d, c), [pd, pc] = slotOf(new Date(start.getTime() - 60000));
    const g = DB.settings.grace_minutes;
    return { now: ts(n), shift_date: d, shift: c, prev_date: pd, prev_shift: pc, in_grace: g > 0 && n - start < g * 60000 };
  }

  /* ---------- storage ---------- */
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(DB)); } catch (e) { /* storage full / blocked */ } };
  function load() {
    try { DB = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { DB = null; }
    if (!DB || !DB.wcs) seed();
  }
  const nextId = k => (DB.seq[k] = (DB.seq[k] || 0) + 1);
  function audit(action, details, emp_id = '') { DB.audit.unshift({ id: nextId('audit'), ts: ts(), action, emp_id, details, ip: 'demo browser' }); DB.audit.length = Math.min(DB.audit.length, 500); }

  /* ---------- starting data: workcenters and shift timings only ---------- */
  function seed() {
    const now = new Date();
    DB = {
      seq: {}, token: '', comms: [], acks: [], changes: [], audit: [],
      settings: {
        shifts: [{ code: '1', start: '06:00', end: '14:00' }, { code: '2', start: '14:00', end: '22:00' }, { code: '3', start: '22:00', end: '06:00' }],
        grace_minutes: 30, doc_title: 'Shift Communication Register - All Shifts & Workcenters'
      },
      wcs: [['Routing Cell', 'Fabrication'], ['Laser Cutting Cell', 'Fabrication'], ['Press Brake Cell', 'Forming'], ['Hand Dressing Cell', 'Fabrication'],
        ['Manual Deburring & Trimming', 'Fabrication'], ['Heat Treatment Cell', 'Special Process'], ['Stretch Forming Center', 'Forming'],
        ['Machine Shop', 'Machining'], ['Assembly', 'Assembly'], ['Paint Booth', 'Special Process'], ['Flat Pattern Inspection', 'Quality'],
        ['Forming Inspection', 'Quality'], ['NDT Inspection', 'Quality'], ['Assembly Inspection', 'Quality'], ['Stores', 'Logistics'],
        ['RM Stores', 'Logistics - Raw Material']]
        .map(([name, area], i) => ({ id: i + 1, code: 'WC-' + pad(i + 1), name, area, active: 1, sort: i + 1, created_at: ts(now) })),
      users: [],
      revisions: [{ id: 1, doc_no: 'MAPL/QA/F/XXX', rev_no: '00', rev_date: ymd(now), description: 'Initial issue - Digital Shift Communication System (replaces paper format)',
        reason: 'New system', changed_by: '', approved_by: '', created_at: ts(now) }]
    };
    DB.seq.wc = DB.wcs.length;
    audit('SYSTEM_INIT', 'Demo started with the 16 MAPL workcenters - no entries yet');
    save();
  }

  /* ---------- shared logic ---------- */
  class ApiError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
  const clean = (v, n) => String(v ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, n);
  const normId = v => { v = String(v || '').trim().toUpperCase(); if (!/^[A-Z0-9][A-Z0-9._/-]{0,19}$/.test(v)) throw new ApiError(400, 'Invalid Employee ID (letters / numbers, max 20 characters)'); return v; };
  function needUser(id) {
    const u = DB.users.find(x => x.emp_id === normId(id));
    if (!u) throw new ApiError(400, 'Employee ID not registered - add the employee first');
    if (!u.active) throw new ApiError(403, 'This Employee ID is deactivated - contact Admin');
    return u;
  }
  const isAdmin = c => !!DB.token && c.headers['X-Admin-Token'] === DB.token;
  const docInfo = () => { const r = DB.revisions[DB.revisions.length - 1]; return { doc_no: r.doc_no, rev_no: r.rev_no, rev_date: r.rev_date, title: DB.settings.doc_title }; };
  const live = c => !c.deleted;
  const attach = c => Object.assign({}, c, { acks: DB.acks.filter(a => a.comm_id === c.id) });
  const wcList = activeOnly => DB.wcs.filter(w => !activeOnly || w.active).sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code))
    .map(({ id, code, name, area, active, sort }) => ({ id, code, name, area, active, sort }));
  const getWc = (id, active = true) => { const w = DB.wcs.find(x => x.id === +id); if (!w || (active && !w.active)) throw new ApiError(400, 'Select a valid workcenter'); return w; };
  const getComm = id => { const c = DB.comms.find(x => x.id === +id); if (!c || c.deleted) throw new ApiError(404, 'Entry not found (it may have been deleted)'); return c; };
  const commText = v => { const t = String(v || '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim(); if (t.length < 3) throw new ApiError(400, 'Write the shift communication'); if (t.length > 2000) throw new ApiError(400, 'Text too long (max 2000 characters)'); return t; };
  function whoMayChange(c, cm) {
    if (isAdmin(c)) return ['ADMIN', 'Admin'];
    const u = needUser(c.body.emp_id);
    if (u.emp_id !== cm.emp_id) throw new ApiError(403, 'Only the person who wrote this entry (or Admin) can change it');
    if (DB.acks.some(a => a.comm_id === cm.id)) throw new ApiError(403, 'This entry is already read & understood by the next shift, so it cannot be changed. Write a new entry, or ask Admin.');
    return [u.emp_id, u.name];
  }
  const byTime = (a, b) => a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id - b.id;
  const slotItems = (wc, d, s) => DB.comms.filter(c => live(c) && c.wc_id === wc && c.shift_date === d && c.shift === s).sort(byTime).map(attach);

  function board(wcId) {
    const ck = clock(), prev = { date: ck.prev_date, shift: ck.prev_shift }, cur = { date: ck.shift_date, shift: ck.shift };
    const ps = slotStart(prev.date, prev.shift).getTime(), since = ymd(addDays(new Date(prev.date + 'T00:00:00'), -14));
    let best = null;
    DB.comms.filter(c => live(c) && c.wc_id === wcId && c.shift_date >= since).forEach(c => {
      const st = slotStart(c.shift_date, c.shift).getTime();
      if (st < ps && (!best || st > best[0])) best = [st, c.shift_date, c.shift];
    });
    return { clock: ck, prev_slot: prev, cur_slot: cur, previous: slotItems(wcId, prev.date, prev.shift), current: slotItems(wcId, cur.date, cur.shift),
      earlier: best ? { date: best[1], shift: best[2], items: slotItems(wcId, best[1], best[2]) } : null };
  }

  function filters(p, items) {
    const wc = p.get('wc'); if (wc && wc !== 'all') items = items.filter(c => String(c.wc_id) === wc);
    const sh = p.get('shift'); if (sh && sh !== 'all') items = items.filter(c => c.shift === sh);
    const q = (p.get('q') || '').toLowerCase();
    if (q) items = items.filter(c => [c.text, c.emp_name, c.emp_id, c.wc_name, c.wc_code].join(' ').toLowerCase().includes(q));
    return items;
  }
  function findComms(p) {
    let d1 = p.get('date') || clock().shift_date, d2 = p.get('to') || d1;
    if (d2 < d1) [d1, d2] = [d2, d1];
    const items = filters(p, DB.comms.filter(c => live(c) && c.shift_date >= d1 && c.shift_date <= d2))
      .sort((a, b) => (a.shift_date !== b.shift_date ? (a.shift_date < b.shift_date ? 1 : -1) : -byTime(a, b)));
    return { from: d1, to: d2, items: items.map(attach) };
  }
  function exportData(p) {
    let items = DB.comms.filter(live);
    if (p.get('date')) items = items.filter(c => c.shift_date >= p.get('date'));
    if (p.get('to')) items = items.filter(c => c.shift_date <= p.get('to'));
    items = filters(p, items).sort((a, b) => (a.shift_date < b.shift_date ? -1 : a.shift_date > b.shift_date ? 1 : byTime(a, b)));
    const changes = DB.changes.map(h => { const c = DB.comms.find(x => x.id === h.comm_id) || {}; return Object.assign({}, h, { shift_date: c.shift_date, shift: c.shift, wc_code: c.wc_code, wc_name: c.wc_name, wc_id: c.wc_id }); })
      .filter(h => (!p.get('wc') || p.get('wc') === 'all' || String(h.wc_id) === p.get('wc')) && (!p.get('date') || h.shift_date >= p.get('date')) && (!p.get('to') || h.shift_date <= p.get('to')));
    return { doc: docInfo(), company: 'MAPL', generated: ts(), shifts: DB.settings.shifts, items: items.map(attach), changes };
  }
  function statusFor(d) {
    const m = {};
    DB.comms.filter(c => live(c) && c.shift_date === d).forEach(c => {
      const x = ((m[c.wc_id] = m[c.wc_id] || {})[c.shift] = m[c.wc_id][c.shift] || { entries: 0, ids: [], names: [] });
      x.entries++;
      DB.acks.filter(a => a.comm_id === c.id).forEach(a => { if (!x.ids.includes(a.emp_id)) { x.ids.push(a.emp_id); x.names.push(a.emp_name); } });
    });
    Object.values(m).forEach(w => Object.values(w).forEach(x => { x.readers = x.ids.length; x.names = x.names.join(','); delete x.ids; }));
    return { date: d, clock: clock(), shifts: DB.settings.shifts, workcenters: wcList(false).filter(w => w.active || m[w.id]).map(w => Object.assign(w, { shifts: m[w.id] || {} })) };
  }
  const userOut = u => ({ emp_id: u.emp_id, name: u.name, designation: u.designation, dept: u.dept, active: u.active });

  /* ---------- the demo "API": same paths and answers as server.py ---------- */
  const R = [];
  const route = (method, rx, fn, admin = false) => R.push({ method, rx, fn, admin });

  route('GET', /^\/api\/bootstrap$/, () => ({ company: 'MAPL', app_title: 'Digital Shift Communication', version: '2.0 demo', doc: docInfo(), clock: clock(),
    shifts: DB.settings.shifts, grace_minutes: DB.settings.grace_minutes, workcenters: wcList(true), all_workcenters: wcList(false) }));
  route('GET', /^\/api\/clock$/, () => clock());
  route('GET', /^\/api\/users$/, () => DB.users.filter(u => u.active).sort((a, b) => a.name.localeCompare(b.name)).map(u => ({ emp_id: u.emp_id, name: u.name })));
  route('GET', /^\/api\/users\/([^/]+)$/, (c, id) => {
    const u = DB.users.find(x => x.emp_id === normId(decodeURIComponent(id)));
    if (!u) throw new ApiError(404, 'Employee ID not found');
    return userOut(u);
  });
  route('POST', /^\/api\/users$/, c => {
    const id = normId(c.body.emp_id), name = clean(c.body.name, 60);
    if (name.length < 2) throw new ApiError(400, "Enter the employee's full name");
    if (DB.users.some(u => u.emp_id === id)) throw new ApiError(409, 'This Employee ID already exists');
    const u = { emp_id: id, name, designation: clean(c.body.designation, 40), dept: clean(c.body.dept, 40), active: 1, created_at: ts() };
    DB.users.push(u); audit('USER_ADD', `${id} - ${name}`, id);
    return userOut(u);
  });
  route('GET', /^\/api\/board$/, c => board(getWc(c.params.get('wc'), false).id));
  route('GET', /^\/api\/comms$/, c => findComms(c.params));
  route('GET', /^\/api\/export$/, c => exportData(c.params));
  route('POST', /^\/api\/comms$/, c => {
    const b = c.body, u = needUser(b.emp_id), wc = getWc(b.wc_id), text = commText(b.text), ck = clock();
    const [d, s] = b.for_previous && ck.in_grace ? [ck.prev_date, ck.prev_shift] : [ck.shift_date, ck.shift];
    const id = nextId('comm');
    const rec = { id, shift_date: d, shift: s, wc_id: wc.id, wc_code: wc.code, wc_name: wc.name, text, emp_id: u.emp_id, emp_name: u.name,
      created_at: ts(), edited_at: '', edited_by: '', deleted: 0, deleted_at: '', deleted_by: '' };
    DB.comms.push(rec); audit('COMM_ADD', `#${id} ${wc.code} ${d} shift ${s}`, u.emp_id);
    return attach(rec);
  });
  route('POST', /^\/api\/comms\/(\d+)\/edit$/, (c, id) => {
    const cm = getComm(id), [by, name] = whoMayChange(c, cm), text = commText(c.body.text);
    if (text === cm.text) return { ok: true, changed: false };
    const t = ts();
    DB.changes.push({ id: nextId('chg'), comm_id: cm.id, action: 'EDIT', old_text: cm.text, new_text: text, emp_id: by, emp_name: name, changed_at: t });
    Object.assign(cm, { text, edited_at: t, edited_by: name });
    audit('COMM_EDIT', `#${cm.id} ${cm.wc_code} - old text kept in change log`, by);
    return { ok: true, changed: true };
  });
  route('DELETE', /^\/api\/comms\/(\d+)$/, (c, id) => {
    const cm = getComm(id), [by, name] = whoMayChange(c, cm), t = ts();
    DB.changes.push({ id: nextId('chg'), comm_id: cm.id, action: 'DELETE', old_text: cm.text, new_text: '', emp_id: by, emp_name: name, changed_at: t });
    Object.assign(cm, { deleted: 1, deleted_at: t, deleted_by: name });
    audit('COMM_DELETE', `#${cm.id} ${cm.wc_code} ${cm.shift_date} shift ${cm.shift}`, by);
    return { ok: true };
  });
  route('POST', /^\/api\/ack$/, c => {
    const u = needUser(c.body.emp_id), ids = Array.isArray(c.body.ids) ? c.body.ids : [];
    if (!ids.length) throw new ApiError(400, 'Select the entries you have read');
    let added = 0, already = 0; const t = ts(), done = [];
    ids.forEach(i => {
      const cm = DB.comms.find(x => x.id === +i); if (!cm || cm.deleted || cm.emp_id === u.emp_id) return;
      if (DB.acks.some(a => a.comm_id === cm.id && a.emp_id === u.emp_id)) { already++; return; }
      DB.acks.push({ id: nextId('ack'), comm_id: cm.id, emp_id: u.emp_id, emp_name: u.name, acked_at: t }); added++; done.push(cm.id);
    });
    if (added) audit('READ_ACK', 'Read & understood #' + done.join(', #'), u.emp_id);
    return { added, already, name: u.name };
  });
  route('GET', /^\/api\/status$/, c => statusFor(c.params.get('date') || clock().shift_date));
  route('GET', /^\/api\/revisions$/, () => ({ current: docInfo(), history: DB.revisions.slice().reverse() }));

  // admin (demo PIN shown in the demo bar)
  route('POST', /^\/api\/admin\/login$/, c => {
    if (String(c.body.pin || '') !== DEMO_PIN) { audit('ADMIN_LOGIN_FAIL', 'Wrong admin PIN'); throw new ApiError(401, `Wrong admin PIN (demo PIN: ${DEMO_PIN})`); }
    DB.token = Math.random().toString(36).slice(2) + Date.now().toString(36); audit('ADMIN_LOGIN', 'Admin session started', 'ADMIN');
    return { token: DB.token, minutes: 30 };
  });
  route('POST', /^\/api\/admin\/logout$/, () => { DB.token = ''; audit('ADMIN_LOGOUT', 'Admin session ended', 'ADMIN'); return { ok: true }; }, true);
  route('GET', /^\/api\/admin\/workcenters$/, () => wcList(false).map(w => Object.assign(w, { records: DB.comms.filter(c => c.wc_id === w.id).length })), true);
  route('POST', /^\/api\/admin\/workcenters$/, c => {
    const code = clean(c.body.code, 20).toUpperCase(), name = clean(c.body.name, 60);
    if (!code || !name) throw new ApiError(400, 'Code and name are required');
    if (DB.wcs.some(w => w.code === code)) throw new ApiError(409, 'This workcenter code already exists');
    const id = nextId('wc'); DB.wcs.push({ id, code, name, area: clean(c.body.area, 40), active: 1, sort: Math.max(0, ...DB.wcs.map(w => w.sort)) + 1, created_at: ts() });
    audit('WC_ADD', `${code} - ${name}`, 'ADMIN'); return { id };
  }, true);
  route('POST', /^\/api\/admin\/workcenters\/(\d+)$/, (c, id) => {
    const w = DB.wcs.find(x => x.id === +id); if (!w) throw new ApiError(404, 'Workcenter not found');
    const b = c.body, code = clean(b.code ?? w.code, 20).toUpperCase(), name = clean(b.name ?? w.name, 60);
    if (!code || !name) throw new ApiError(400, 'Code and name are required');
    if (code !== w.code && DB.wcs.some(x => x.code === code)) throw new ApiError(409, 'This workcenter code already exists');
    Object.assign(w, { code, name, area: clean(b.area ?? w.area, 40), active: 'active' in b ? (b.active ? 1 : 0) : w.active,
      sort: b.sort !== undefined && Number.isFinite(+b.sort) ? +b.sort : w.sort });
    audit('WC_EDIT', `${w.code} updated`, 'ADMIN'); return { ok: true };
  }, true);
  route('DELETE', /^\/api\/admin\/workcenters\/(\d+)$/, (c, id) => {
    if (DB.comms.some(x => x.wc_id === +id)) throw new ApiError(409, "This workcenter has shift-communication records. They must be kept for audit - use 'Remove' instead.");
    DB.wcs = DB.wcs.filter(w => w.id !== +id); audit('WC_DELETE', `#${id}`, 'ADMIN'); return { ok: true };
  }, true);
  route('GET', /^\/api\/admin\/users$/, () => DB.users.slice().sort((a, b) => a.name.localeCompare(b.name)), true);
  route('POST', /^\/api\/admin\/users\/([^/]+)$/, (c, id) => {
    const u = DB.users.find(x => x.emp_id === normId(decodeURIComponent(id))); if (!u) throw new ApiError(404, 'Employee not found');
    const b = c.body, name = clean(b.name ?? u.name, 60); if (name.length < 2) throw new ApiError(400, 'Name is required');
    Object.assign(u, { name, designation: clean(b.designation ?? u.designation, 40), dept: clean(b.dept ?? u.dept, 40), active: 'active' in b ? (b.active ? 1 : 0) : u.active });
    audit('USER_EDIT', `${u.emp_id} updated`, 'ADMIN'); return { ok: true };
  }, true);
  route('DELETE', /^\/api\/admin\/users\/([^/]+)$/, (c, id) => {
    const eid = normId(decodeURIComponent(id)), u = DB.users.find(x => x.emp_id === eid); if (!u) throw new ApiError(404, 'Employee not found');
    if (DB.comms.some(x => x.emp_id === eid) || DB.acks.some(a => a.emp_id === eid)) throw new ApiError(409, "This employee has entries or read ticks on record - use 'Deactivate' instead.");
    DB.users = DB.users.filter(x => x.emp_id !== eid); audit('USER_DELETE', `${eid} - ${u.name}`, 'ADMIN'); return { ok: true };
  }, true);
  route('POST', /^\/api\/admin\/settings$/, c => {
    const b = c.body;
    if (b.shifts) { DB.settings.shifts = b.shifts.map(s => ({ code: clean(s.code, 3), start: s.start, end: s.end })); audit('SETTINGS_SHIFTS', DB.settings.shifts.map(s => `${s.code} ${s.start}-${s.end}`).join('; '), 'ADMIN'); }
    if ('grace_minutes' in b) { const g = +b.grace_minutes; if (!(g >= 0 && g <= 120)) throw new ApiError(400, 'Late handover time must be 0 to 120 minutes'); DB.settings.grace_minutes = Math.round(g); audit('SETTINGS_GRACE', `Late handover window ${g} min`, 'ADMIN'); }
    if (b.doc_title) { DB.settings.doc_title = clean(b.doc_title, 120); audit('SETTINGS_DOC_TITLE', DB.settings.doc_title, 'ADMIN'); }
    return { ok: true };
  }, true);
  route('POST', /^\/api\/admin\/revisions$/, c => {
    const b = c.body, last = DB.revisions[DB.revisions.length - 1];
    const desc = clean(b.description, 500), reason = clean(b.reason, 200), by = clean(b.changed_by, 60), appr = clean(b.approved_by, 60);
    if (desc.length < 5 || !reason || !by || !appr) throw new ApiError(400, 'Fill description of change, reason / DCR No., changed by and approved by');
    const rev = isNaN(+last.rev_no) ? last.rev_no + '-1' : pad(+last.rev_no + 1);
    DB.revisions.push({ id: DB.revisions.length + 1, doc_no: clean(b.doc_no, 60) || last.doc_no, rev_no: rev, rev_date: ymd(new Date()), description: desc, reason, changed_by: by, approved_by: appr, created_at: ts() });
    audit('QAMS_REVISION', `Rev ${rev}: ${desc}`, by); return docInfo();
  }, true);
  route('POST', /^\/api\/admin\/docno$/, c => {
    const v = clean(c.body.doc_no, 60); if (v.length < 3) throw new ApiError(400, 'Enter the QAMS document number');
    DB.revisions[DB.revisions.length - 1].doc_no = v; audit('QAMS_DOCNO_CORRECTION', `-> ${v}`, 'ADMIN'); return docInfo();
  }, true);
  route('GET', /^\/api\/admin\/audit$/, () => DB.audit, true);
  const backupInfo = () => ({ time: ts(), files: [], error: null, every: 60, dir: 'Demo: not applicable (runs on the plant server)', db: 'Demo: this browser only' });
  route('GET', /^\/api\/admin\/backup$/, () => backupInfo(), true);
  route('POST', /^\/api\/admin\/backup$/, () => backupInfo(), true);
  route('GET', /^\/api\/admin\/security$/, () => ({ integrity: { status: 'ok', sealed_at: 'demo', changed: [], missing: [], added: [] }, default_pin: false,
    allowed_networks: ['Demo - on the plant server: plant network only'], https: false, rate_limit: 600, write_limit: 60, max_failed_logins: 5, lockout_minutes: 15,
    session_minutes: 30, locked_pcs: [], active_sessions: DB.token ? 1 : 0,
    log: ['DEMO MODE - the network allow-list, PIN lock-out, tamper check and backups run on the plant server.'] }), true);

  /* ---------- intercept the app's requests ---------- */
  const realFetch = window.fetch.bind(window);
  const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async function (input, init = {}) {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api/')) return realFetch(input, init);
    if (!DB) load();
    const u = new URL(url, 'http://demo.local'), method = (init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    for (const r of R) {
      if (r.method !== method) continue;
      const m = u.pathname.match(r.rx); if (!m) continue;
      try {
        const c = { params: u.searchParams, body: init.body ? JSON.parse(init.body) : {}, headers };
        if (r.admin && !isAdmin(c)) throw new ApiError(401, 'Admin login required (session expired or invalid)');
        const out = r.fn(c, ...m.slice(1));
        save();
        return reply(out);
      } catch (e) {
        if (e instanceof ApiError) return reply({ error: e.message }, e.code);
        return reply({ error: 'Demo error: ' + e.message }, 500);
      }
    }
    return reply({ error: 'Not found' }, 404);
  };

  /* demo notice with the demo PIN and a reset link */
  document.addEventListener('DOMContentLoaded', () => {
    const bar = document.getElementById('demoBar'); if (!bar) return;
    bar.innerHTML = `DEMO – entries are saved in this browser only · Admin PIN: <b>${DEMO_PIN}</b> · <a href="#" id="demoReset">Clear demo</a>`;
    bar.classList.remove('hidden');
    document.getElementById('demoReset').addEventListener('click', e => {
      e.preventDefault();
      if (!confirm('Clear all demo entries and start empty?')) return;
      localStorage.removeItem(KEY); localStorage.removeItem('mapl_wc'); sessionStorage.removeItem('mapl_token'); location.hash = '#/'; location.reload();
    });
  });
})();
