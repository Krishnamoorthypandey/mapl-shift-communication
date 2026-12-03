/* =============================================================================
   MAPL - Digital Shift Communication                         static/js/demo.js
   Copyright (c) 2026 MAPL. Internal use only.
   -----------------------------------------------------------------------------
   DEMO MODE - lets people try the dashboard without the plant server, e.g. from
   a GitHub Pages link or by opening static/index.html straight from the folder.

   - Switches on ONLY on *.github.io, on file:// or with "?demo" in the address.
     On the real plant server this file does nothing at all.
   - Answers the same /api/... requests as server.py, but inside the browser.
     Sample data is kept in this browser's localStorage, so every viewer has
     a private copy; "Reset demo" in the top strip restores the sample data.
   - Network allow-list, PIN lock-out, tamper check and backups exist only on
     the real server; the demo shows them as information.
   ============================================================================= */
(function () {
  'use strict';
  const ACTIVE = location.hostname.endsWith('github.io') || location.protocol === 'file:' || /[?&]demo\b/.test(location.search);
  if (!ACTIVE) return;

  const KEY = 'mapl_demo_v1';
  const DEMO_PIN = 'demo';
  let DB = null;

  /* ---------- date / time helpers (same rules as server.py) ---------- */
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const ts = (d = new Date()) => `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const mins = s => { const [h, m] = s.split(':'); return +h * 60 + +m; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

  /** [shift_date, shift_code] for a moment; a shift crossing midnight belongs to the day it started. */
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
  function recentSlots(n) {
    let dt = new Date(); const out = [];
    for (let i = 0; i < n; i++) { const [d, c] = slotOf(dt); out.push([d, c]); dt = new Date(slotStart(d, c).getTime() - 60000); }
    return out;
  }
  const clock = () => { const n = new Date(), [d, c] = slotOf(n); return { now: ts(n), shift_date: d, shift: c }; };

  /* ---------- storage ---------- */
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(DB)); } catch (e) { /* storage full / blocked */ } };
  function load() {
    try { DB = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { DB = null; }
    if (!DB || !DB.wcs) seed();
  }
  const nextId = k => (DB.seq[k] = (DB.seq[k] || 0) + 1);
  function audit(action, details, emp_id = '') { DB.audit.unshift({ id: nextId('audit'), ts: ts(), action, emp_id, details, ip: 'demo browser' }); DB.audit.length = Math.min(DB.audit.length, 500); }

  /* ---------- sample data (current and previous shift, so the screens look alive) ---------- */
  function seed() {
    const now = new Date();
    DB = {
      seq: {}, token: '', comms: [], acks: [], remarks: [], audit: [],
      settings: {
        shifts: [{ code: '1', start: '06:00', end: '14:00' }, { code: '2', start: '14:00', end: '22:00' }, { code: '3', start: '22:00', end: '06:00' }],
        categories: ['Safety (EHS)', 'Quality / Non-Conformance', 'FOD Prevention', 'Production Plan vs Actual', 'Machine / Maintenance',
          'Tooling / Fixtures / Gauges', 'Material / Kitting', 'Manpower / Skill', 'Customer / Programme Info', 'Documentation / FAI',
          'Handover - Pending Work', 'General'],
        doc_title: 'Shift Communication Register - All Shifts & Workcenters'
      },
      wcs: [['Routing Cell', 'Fabrication'], ['Laser Cutting Cell', 'Fabrication'], ['Press Brake Cell', 'Forming'], ['Hand Dressing Cell', 'Fabrication'],
        ['Manual Deburring & Trimming', 'Fabrication'], ['Heat Treatment Cell', 'Special Process'], ['Stretch Forming Center', 'Forming'],
        ['Machine Shop', 'Machining'], ['Assembly', 'Assembly'], ['Paint Booth', 'Special Process'], ['Flat Pattern Inspection', 'Quality'],
        ['Forming Inspection', 'Quality'], ['NDT Inspection', 'Quality'], ['Assembly Inspection', 'Quality'], ['Stores', 'Logistics'],
        ['RM Stores', 'Logistics - Raw Material']]
        .map(([name, area], i) => ({ id: i + 1, code: 'WC-' + pad(i + 1), name, area, active: 1, sort: i + 1, created_at: ts(now) })),
      users: [['E1001', 'Ravi Kumar', 'Shift Supervisor', 'Production'], ['E1002', 'Anil S', 'Operator', 'Forming'],
        ['E2050', 'Suresh Babu', 'Operator', 'Fabrication'], ['E3001', 'Priya N', 'Quality Inspector', 'Quality']]
        .map(([emp_id, name, designation, dept]) => ({ emp_id, name, designation, dept, active: 1, created_at: ts(now) })),
      revisions: [{ id: 1, doc_no: 'MAPL/QA/F/XXX', rev_no: '00', rev_date: ymd(now), description: 'Initial issue - Digital Shift Communication System (replaces paper format)',
        reason: 'New system', changed_by: '', approved_by: '', created_at: ts(now) }]
    };
    DB.seq.wc = DB.wcs.length;
    const [cur, prev] = recentSlots(2);
    const at = (slot, minutesIn) => { const t = new Date(Math.min(Date.now() - 60000, slotStart(slot[0], slot[1]).getTime() + minutesIn * 60000)); return ts(t); };
    const add = (slot, wcId, empId, category, priority, text, minutesIn, extra = {}) => {
      const wc = DB.wcs[wcId - 1], u = DB.users.find(x => x.emp_id === empId), id = nextId('comm');
      DB.comms.push(Object.assign({ id, shift_date: slot[0], shift: slot[1], wc_id: wc.id, wc_code: wc.code, wc_name: wc.name, category, priority, text,
        action_by: '', target_date: '', status: 'Open', emp_id: u.emp_id, emp_name: u.name, created_at: at(slot, minutesIn), void: 0, void_reason: '' }, extra));
      return id;
    };
    const tick = (id, empId, minutesIn, slot) => { const u = DB.users.find(x => x.emp_id === empId); DB.acks.push({ id: nextId('ack'), comm_id: id, emp_id: u.emp_id, emp_name: u.name, acked_at: at(slot, minutesIn) }); };
    let id = add(prev, 1, 'E1001', 'Production Plan vs Actual', 'Medium', 'Router R-1 completed 140 blanks against a plan of 150 - balance 10 carried to next shift.', 60);
    tick(id, 'E1002', 70, prev); tick(id, 'E2050', 75, prev);
    add(prev, 9, 'E1001', 'Material / Kitting', 'Medium', 'Fastener kit for assembly AS-114 short by 20 pcs - stores informed.', 90);
    id = add(cur, 3, 'E1001', 'Safety (EHS)', 'High', 'Press brake PB-2 light curtain faulty - machine locked out, maintenance informed. Use PB-1 only.', 20,
      { action_by: 'Maintenance', target_date: ymd(addDays(now, 1)) });
    tick(id, 'E1002', 25, cur);
    add(cur, 3, 'E1001', 'Handover - Pending Work', 'Medium', '12 brackets pending second bend - complete before forming inspection.', 30);
    add(cur, 6, 'E1001', 'Machine / Maintenance', 'Low', 'Furnace F-1 survey done, back in service.', 35);
    id = add(cur, 13, 'E3001', 'Quality / Non-Conformance', 'High', 'Penetrant line: replace developer before next batch - lot record updated.', 40);
    tick(id, 'E2050', 45, cur);
    audit('SYSTEM_INIT', 'Demo data loaded with the 16 MAPL workcenters');
    save();
  }

  /* ---------- logic shared by several routes ---------- */
  class ApiError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
  const clean = (v, n) => String(v ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, n);
  const normId = v => { v = String(v || '').trim().toUpperCase(); if (!/^[A-Z0-9][A-Z0-9._/-]{0,19}$/.test(v)) throw new ApiError(400, 'Invalid Employee ID (letters / numbers, max 20 characters)'); return v; };
  function needUser(id) {
    const u = DB.users.find(x => x.emp_id === normId(id));
    if (!u) throw new ApiError(400, 'Employee ID not registered - add the user first');
    if (!u.active) throw new ApiError(403, 'This Employee ID is deactivated - contact admin');
    return u;
  }
  const docInfo = () => { const r = DB.revisions[DB.revisions.length - 1]; return { doc_no: r.doc_no, rev_no: r.rev_no, rev_date: r.rev_date, title: DB.settings.doc_title }; };
  const attach = c => Object.assign({}, c, { acks: DB.acks.filter(a => a.comm_id === c.id), remarks: DB.remarks.filter(r => r.comm_id === c.id) });
  const wcList = activeOnly => DB.wcs.filter(w => !activeOnly || w.active).sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code))
    .map(({ id, code, name, area, active, sort }) => ({ id, code, name, area, active, sort }));

  function findComms(p) {
    let items = DB.comms; const out = {};
    if (p.get('recent')) {
      const slots = recentSlots(Math.min(9, Math.max(1, +p.get('recent') || 3)));
      out.slots = slots.map(([date, shift]) => ({ date, shift }));
      items = items.filter(c => slots.some(([d, s]) => c.shift_date === d && c.shift === s));
    } else {
      let d1 = p.get('date') || clock().shift_date, d2 = p.get('to') || d1;
      if (d2 < d1) [d1, d2] = [d2, d1];
      items = items.filter(c => c.shift_date >= d1 && c.shift_date <= d2);
    }
    const wc = p.get('wc'); if (wc && wc !== 'all') items = items.filter(c => String(c.wc_id) === wc);
    const sh = p.get('shift'); if (sh && sh !== 'all') items = items.filter(c => c.shift === sh);
    const q = (p.get('q') || '').toLowerCase();
    if (q) items = items.filter(c => [c.text, c.emp_name, c.emp_id, c.category, c.action_by].join(' ').toLowerCase().includes(q));
    const key = c => [c.shift_date, c.shift, c.wc_code, c.created_at, String(c.id).padStart(9, '0')];
    items = items.slice().sort((a, b) => { const x = key(a), y = key(b); for (let i = 0; i < x.length; i++) { if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; } return 0; });
    out.items = items.map(attach);
    return out;
  }

  function statusFor(d) {
    const m = {};
    DB.comms.filter(c => c.shift_date === d && !c.void).forEach(c => {
      const x = ((m[c.wc_id] = m[c.wc_id] || {})[c.shift] = m[c.wc_id][c.shift] || { points: 0, open: 0, high: 0, acks: 0, readers: [] });
      x.points++; if (c.status !== 'Closed') x.open++; if (c.priority === 'High' && c.status !== 'Closed') x.high++;
      DB.acks.filter(a => a.comm_id === c.id).forEach(a => { x.acks++; if (!x.readers.includes(a.emp_id)) x.readers.push(a.emp_id); });
    });
    Object.values(m).forEach(w => Object.values(w).forEach(x => { x.readers = x.readers.length; }));
    return { date: d, shifts: DB.settings.shifts, workcenters: wcList(false).filter(w => w.active || m[w.id]).map(w => Object.assign(w, { shifts: m[w.id] || {} })) };
  }

  function buildCsv(p) {
    const safe = v => { const s = v == null ? '' : String(v); const t = /^[=+\-@]/.test(s) ? "'" + s : s; return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const di = docInfo(), rows = [['MAPL', di.title], ['QAMS Doc No: ' + di.doc_no, 'Rev No: ' + di.rev_no, 'Rev Date: ' + di.rev_date, 'Generated: ' + ts()], [],
      ['Ref No', 'Shift Date', 'Shift', 'Workcenter Code', 'Workcenter', 'Category', 'Priority', 'Communication / Instruction', 'Action By', 'Target Date', 'Status',
        'Entered By - Emp ID', 'Entered By - Name', 'Entered At', 'Read & Understood By (Name / ID / time)', 'No. of Readers', 'Updates / Remarks', 'Void', 'Void Reason']];
    findComms(p).items.forEach(r => rows.push([r.id, r.shift_date, r.shift, r.wc_code, r.wc_name, r.category, r.priority, r.text, r.action_by, r.target_date, r.status,
      r.emp_id, r.emp_name, r.created_at, r.acks.map(a => `${a.emp_name} (${a.emp_id}) ${a.acked_at.slice(0, 16)}`).join('; '), r.acks.length,
      r.remarks.map(m => `${m.created_at.slice(0, 16)} ${m.emp_name} (${m.emp_id}): ${m.text}${m.new_status ? ' [status -> ' + m.new_status + ']' : ''}`).join(' | '),
      r.void ? 'VOID' : '', r.void_reason]));
    return '﻿' + rows.map(r => r.map(safe).join(',')).join('\r\n');
  }

  /* ---------- the demo "API": same paths and answers as server.py ---------- */
  const R = [];
  const route = (method, rx, fn, admin = false) => R.push({ method, rx, fn, admin });

  route('GET', /^\/api\/bootstrap$/, () => ({ company: 'MAPL', app_title: 'Digital Shift Communication', version: '1.1 demo', doc: docInfo(), clock: clock(),
    shifts: DB.settings.shifts, categories: DB.settings.categories, priorities: ['High', 'Medium', 'Low'], statuses: ['Open', 'In Progress', 'Closed'],
    workcenters: wcList(true), all_workcenters: wcList(false) }));
  route('GET', /^\/api\/clock$/, () => clock());
  route('GET', /^\/api\/users\/([^/]+)$/, (c, id) => {
    const u = DB.users.find(x => x.emp_id === normId(decodeURIComponent(id)));
    if (!u) throw new ApiError(404, 'Employee ID not found');
    return { emp_id: u.emp_id, name: u.name, designation: u.designation, dept: u.dept, active: u.active };
  });
  route('POST', /^\/api\/users$/, c => {
    const id = normId(c.body.emp_id), name = clean(c.body.name, 60);
    if (name.length < 2) throw new ApiError(400, "Enter the employee's full name");
    if (DB.users.some(u => u.emp_id === id)) throw new ApiError(409, 'This Employee ID already exists');
    const u = { emp_id: id, name, designation: clean(c.body.designation, 40), dept: clean(c.body.dept, 40), active: 1, created_at: ts() };
    DB.users.push(u); audit('USER_ADD', `${id} - ${name}`, id);
    return { emp_id: u.emp_id, name: u.name, designation: u.designation, dept: u.dept, active: 1 };
  });
  route('GET', /^\/api\/comms$/, c => findComms(c.params));
  route('POST', /^\/api\/comms$/, c => {
    const b = c.body, u = needUser(b.emp_id), wc = DB.wcs.find(w => w.id === +b.wc_id);
    if (!wc || !wc.active) throw new ApiError(400, 'Select a valid (active) workcenter');
    const text = String(b.text || '').trim();
    if (text.length < 3) throw new ApiError(400, 'Write the communication text');
    const n = new Date(), [d, s] = slotOf(n), id = nextId('comm');
    const rec = { id, shift_date: d, shift: s, wc_id: wc.id, wc_code: wc.code, wc_name: wc.name, category: clean(b.category, 60) || 'General',
      priority: ['High', 'Medium', 'Low'].includes(b.priority) ? b.priority : 'Medium', text: text.slice(0, 2000), action_by: clean(b.action_by, 100),
      target_date: clean(b.target_date, 10), status: 'Open', emp_id: u.emp_id, emp_name: u.name, created_at: ts(n), void: 0, void_reason: '' };
    DB.comms.push(rec); audit('COMM_ADD', `#${id} ${wc.code} ${d} shift ${s} [${rec.priority}] ${rec.category}`, u.emp_id);
    return attach(rec);
  });
  route('POST', /^\/api\/ack$/, c => {
    const u = needUser(c.body.emp_id), ids = Array.isArray(c.body.ids) ? c.body.ids : [];
    if (!ids.length) throw new ApiError(400, 'Nothing selected to acknowledge');
    let added = 0, already = 0; const t = ts(), done = [];
    ids.forEach(i => {
      const cm = DB.comms.find(x => x.id === +i); if (!cm || cm.void) return;
      if (DB.acks.some(a => a.comm_id === cm.id && a.emp_id === u.emp_id)) { already++; return; }
      DB.acks.push({ id: nextId('ack'), comm_id: cm.id, emp_id: u.emp_id, emp_name: u.name, acked_at: t }); added++; done.push(cm.id);
    });
    if (added) audit('READ_ACK', 'Read & understood #' + done.join(', #'), u.emp_id);
    return { added, already, name: u.name };
  });
  route('POST', /^\/api\/comms\/(\d+)\/remark$/, (c, id) => {
    const u = needUser(c.body.emp_id), cm = DB.comms.find(x => x.id === +id);
    if (!cm) throw new ApiError(404, 'Entry not found');
    if (cm.void) throw new ApiError(400, 'This entry is void');
    const text = clean(c.body.text, 1000); let st = c.body.status || '';
    if (st === cm.status) st = '';
    if (!text && !st) throw new ApiError(400, 'Write the update or change the status');
    DB.remarks.push({ id: nextId('rem'), comm_id: cm.id, emp_id: u.emp_id, emp_name: u.name, text, new_status: st, created_at: ts() });
    if (st) cm.status = st;
    audit('COMM_UPDATE', `#${cm.id} ${st ? 'status -> ' + st + '; ' : ''}${text.slice(0, 120)}`, u.emp_id);
    return { ok: true };
  });
  route('GET', /^\/api\/status$/, c => statusFor(c.params.get('date') || clock().shift_date));
  route('GET', /^\/api\/revisions$/, () => ({ current: docInfo(), history: DB.revisions.slice().reverse() }));

  // admin (demo PIN, see the top strip)
  route('POST', /^\/api\/admin\/login$/, c => {
    if (String(c.body.pin || '') !== DEMO_PIN) { audit('ADMIN_LOGIN_FAIL', 'Wrong admin PIN'); throw new ApiError(401, `Wrong admin PIN (demo PIN: ${DEMO_PIN})`); }
    DB.token = Math.random().toString(36).slice(2) + Date.now().toString(36); audit('ADMIN_LOGIN', 'Admin session started', 'ADMIN');
    return { token: DB.token, minutes: 30 };
  });
  route('POST', /^\/api\/admin\/logout$/, () => { DB.token = ''; audit('ADMIN_LOGOUT', 'Admin session ended', 'ADMIN'); return { ok: true }; }, true);
  route('POST', /^\/api\/admin\/comms\/(\d+)\/void$/, (c, id) => {
    const reason = clean(c.body.reason, 200), cm = DB.comms.find(x => x.id === +id);
    if (reason.length < 5) throw new ApiError(400, 'Give the reason for voiding (min 5 characters)');
    if (!cm) throw new ApiError(404, 'Entry not found');
    cm.void = 1; cm.void_reason = `${reason} (voided ${ts()})`; audit('COMM_VOID', `#${cm.id} - ${reason}`, 'ADMIN');
    return { ok: true };
  }, true);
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
    const b = c.body, code = clean(b.code ?? w.code, 20).toUpperCase();
    if (code !== w.code && DB.wcs.some(x => x.code === code)) throw new ApiError(409, 'This workcenter code already exists');
    Object.assign(w, { code, name: clean(b.name ?? w.name, 60), area: clean(b.area ?? w.area, 40), active: 'active' in b ? (b.active ? 1 : 0) : w.active,
      sort: Number.isFinite(+b.sort) && b.sort !== undefined ? +b.sort : w.sort });
    audit('WC_EDIT', `${w.code} updated`, 'ADMIN'); return { ok: true };
  }, true);
  route('DELETE', /^\/api\/admin\/workcenters\/(\d+)$/, (c, id) => {
    if (DB.comms.some(x => x.wc_id === +id)) throw new ApiError(409, "This workcenter has shift-communication records. They must be kept for audit - use 'Remove (deactivate)' instead.");
    DB.wcs = DB.wcs.filter(w => w.id !== +id); audit('WC_DELETE', `#${id}`, 'ADMIN'); return { ok: true };
  }, true);
  route('GET', /^\/api\/admin\/users$/, () => DB.users.slice().sort((a, b) => a.name.localeCompare(b.name)), true);
  route('POST', /^\/api\/admin\/users\/([^/]+)$/, (c, id) => {
    const u = DB.users.find(x => x.emp_id === normId(decodeURIComponent(id))); if (!u) throw new ApiError(404, 'User not found');
    const b = c.body; Object.assign(u, { name: clean(b.name ?? u.name, 60), designation: clean(b.designation ?? u.designation, 40), dept: clean(b.dept ?? u.dept, 40),
      active: 'active' in b ? (b.active ? 1 : 0) : u.active });
    audit('USER_EDIT', `${u.emp_id} updated`, 'ADMIN'); return { ok: true };
  }, true);
  route('POST', /^\/api\/admin\/settings$/, c => {
    const b = c.body;
    if (b.shifts) { DB.settings.shifts = b.shifts.map(s => ({ code: clean(s.code, 3), start: s.start, end: s.end })); audit('SETTINGS_SHIFTS', DB.settings.shifts.map(s => `${s.code} ${s.start}-${s.end}`).join('; '), 'ADMIN'); }
    if (b.categories) { const cats = [...new Set(b.categories.map(x => clean(x, 60)).filter(Boolean))]; if (!cats.length) throw new ApiError(400, 'At least one category is required'); DB.settings.categories = cats; audit('SETTINGS_CATEGORIES', cats.join('; '), 'ADMIN'); }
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

  /* ---------- intercept the dashboard's requests ---------- */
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
        if (r.admin && (!DB.token || headers['X-Admin-Token'] !== DB.token)) throw new ApiError(401, 'Admin login required (session expired or invalid)');
        const body = init.body ? JSON.parse(init.body) : {};
        const out = r.fn({ params: u.searchParams, body }, ...m.slice(1));
        save();
        return reply(out);
      } catch (e) {
        if (e instanceof ApiError) return reply({ error: e.message }, e.code);
        return reply({ error: 'Demo error: ' + e.message }, 500);
      }
    }
    return reply({ error: 'Not found' }, 404);
  };

  /* CSV download link (a normal link on the real server) -> file made in the browser */
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[href^="/api/export.csv"]');
    if (!a) return;
    e.preventDefault(); if (!DB) load();
    const p = new URL(a.getAttribute('href'), 'http://demo.local').searchParams;
    const blob = new Blob([buildCsv(p)], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob); link.download = `MAPL_Shift_Communication_${p.get('date') || 'export'}.csv`;
    document.body.appendChild(link); link.click(); link.remove();
  }, true);

  /* top strip: show that this is the demo, the demo PIN, and a reset link */
  document.addEventListener('DOMContentLoaded', () => {
    const t = document.querySelector('.topstrip span:last-child');
    if (t) t.innerHTML = `DEMO - sample data in this browser only &middot; Admin PIN: <b>${DEMO_PIN}</b> &middot; <a href="#" id="demoReset">Reset demo</a>`;
    const r = document.getElementById('demoReset');
    if (r) r.addEventListener('click', e => { e.preventDefault(); localStorage.removeItem(KEY); sessionStorage.removeItem('mapl_token'); location.hash = '#/'; location.reload(); });
  });
})();
