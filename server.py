#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
===============================================================================
 MAPL - Digital Shift Communication System                       server.py
===============================================================================
 MAPL - internal shop-floor application.
 Copyright (c) 2026 MAPL. Internal use only.

 WHAT THIS FILE DOES
   One small, self-contained web server that:
     1. serves the dashboard (static/index.html + css + js) to browsers on the
        plant network,
     2. offers a JSON API (/api/...) that the dashboard calls,
     3. stores every record in a local SQLite database (data/mapl_shiftcomm.db),
     4. writes automatic backups plus one readable CSV file per day for audits,
     5. defends itself - see the "SECURITY LAYER" section:
          - network allow-list (only plant LAN addresses may connect)
          - rate limiting (stops flooding / scripted abuse)
          - admin PIN stored only as a salted PBKDF2 hash
          - brute-force lock-out after repeated wrong PINs
          - short-lived admin session tokens bound to the PC's IP address
          - CSRF protection (custom header + Origin check on every write)
          - strict browser security headers (CSP, no framing, no sniffing)
          - input sanitising, request size and time limits
          - file-integrity ("tamper") check of the program files
          - optional HTTPS with a certificate issued by IT

 WHY ONLY THE PYTHON STANDARD LIBRARY
   Plant PCs normally have no internet and software installs are restricted.
   Using only built-in modules means: install Python -> copy folder -> run.

 COMMAND LINE
   python server.py                start the server (opens a browser)
   python server.py --no-browser   start without opening a browser
   python server.py --set-pin      set / change the admin PIN (stored hashed)
   python server.py --seal         record SHA-256 fingerprints of the program
                                   files after an approved change (tamper check)

 FILE MAP (sections in this file, in order)
   1. Imports and paths          6. Validation helpers
   2. Configuration              7. SECURITY LAYER
   3. Constants and defaults     8. Business logic (records, CSV)
   4. Database layer             9. Automatic backup
   5. Shift logic               10. API routes
                                11. HTTP request handler
                                12. Command line and start-up
===============================================================================
"""

# =============================================================================
# 1. IMPORTS AND PATHS
# =============================================================================
import argparse
import csv
import getpass
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import sqlite3
import ssl
import sys
import threading
import time
import traceback
from collections import defaultdict, deque
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote

APP_VERSION = "2.0"

BASE = os.path.dirname(os.path.abspath(__file__))       # folder that holds this file
STATIC = os.path.join(BASE, "static")                    # web files served to browsers
DATA_DIR = os.path.join(BASE, "data")                     # live database + security log
DB_PATH = os.path.join(DATA_DIR, "mapl_shiftcomm.db")
SECURITY_LOG = os.path.join(DATA_DIR, "security.log")
CFG_PATH = os.path.join(BASE, "config.json")             # site settings (NOT in Git)
CFG_EXAMPLE = os.path.join(BASE, "config.example.json")  # template (in Git)
INTEGRITY_FILE = os.path.join(BASE, "integrity.json")    # sealed file fingerprints

# =============================================================================
# 2. CONFIGURATION
#    config.json is created from config.example.json on the first start.
#    It is excluded from Git because it holds the hashed admin PIN and the
#    plant-specific network and folder settings.
# =============================================================================
DEFAULT_CFG = {
    "port": 8080,
    "admin_pin": "",                 # plain PIN - converted to a hash on start, then blanked
    "admin_pin_hash": "",            # pbkdf2_sha256$iterations$salt$hash
    "backup_dir": "audit_records",
    "backup_every_minutes": 60,
    "company_name": "MAPL",
    "app_title": "Digital Shift Communication",
    # Only these networks may open the system. Default = private LAN ranges.
    "allowed_networks": ["127.0.0.0/8", "::1/128", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
    "rate_limit_per_minute": 600,    # all requests from one PC per minute
    "write_limit_per_minute": 60,    # saves / ticks / changes from one PC per minute
    "max_failed_logins": 5,          # wrong admin PINs before the PC is locked out
    "lockout_minutes": 15,
    "admin_session_minutes": 30,     # admin is logged out after this idle time
    "https_certfile": "",            # optional: certificate file from IT (enables HTTPS)
    "https_keyfile": "",
}
DEFAULT_PIN = "MAPL@123"            # first-start PIN - the console warns until it is changed


def load_config():
    """Read config.json (creating it from the example on first start) and fill
    in any missing keys with safe defaults, so older config files keep working."""
    if not os.path.exists(CFG_PATH):
        if os.path.exists(CFG_EXAMPLE):
            shutil.copyfile(CFG_EXAMPLE, CFG_PATH)
        else:
            with open(CFG_PATH, "w", encoding="utf-8") as f:
                json.dump(dict(DEFAULT_CFG, admin_pin=DEFAULT_PIN), f, indent=2)
    with open(CFG_PATH, encoding="utf-8-sig") as f:
        user = json.load(f)
    cfg = dict(DEFAULT_CFG)
    cfg.update(user)
    return cfg


def save_config(cfg):
    """Write the configuration back (used only when the PIN hash changes).
    Written to a temp file first so a power cut cannot leave a half file."""
    tmp = CFG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2, ensure_ascii=False)
    os.replace(tmp, CFG_PATH)


CFG = load_config()
_bd = os.path.expandvars(str(CFG["backup_dir"]))
BACKUP_DIR = _bd if os.path.isabs(_bd) else os.path.join(BASE, _bd)

# =============================================================================
# 3. CONSTANTS AND DEFAULTS (first-start content; all editable in Admin)
# =============================================================================
DEFAULT_SHIFTS = [
    {"code": "1", "start": "06:00", "end": "14:00"},
    {"code": "2", "start": "14:00", "end": "22:00"},
    {"code": "3", "start": "22:00", "end": "06:00"},   # Shift 3 crosses midnight
]
DEFAULT_GRACE_MINUTES = 30   # first minutes of a shift in which a late handover can still be
                             # recorded against the shift that has just ended
DEFAULT_WORKCENTERS = [   # MAPL workcenters (code, name, area) - editable in Admin > Workcenters
    ("WC-01", "Routing Cell", "Fabrication"),
    ("WC-02", "Laser Cutting Cell", "Fabrication"),
    ("WC-03", "Press Brake Cell", "Forming"),
    ("WC-04", "Hand Dressing Cell", "Fabrication"),
    ("WC-05", "Manual Deburring & Trimming", "Fabrication"),
    ("WC-06", "Heat Treatment Cell", "Special Process"),
    ("WC-07", "Stretch Forming Center", "Forming"),
    ("WC-08", "Machine Shop", "Machining"),
    ("WC-09", "Assembly", "Assembly"),
    ("WC-10", "Paint Booth", "Special Process"),
    ("WC-11", "Flat Pattern Inspection", "Quality"),
    ("WC-12", "Forming Inspection", "Quality"),
    ("WC-13", "NDT Inspection", "Quality"),
    ("WC-14", "Assembly Inspection", "Quality"),
    ("WC-15", "Stores", "Logistics"),
    ("WC-16", "RM Stores", "Logistics - Raw Material"),
]

# =============================================================================
# 4. DATABASE LAYER
#    SQLite file in data/. One shared connection guarded by a re-entrant lock:
#    simple, and more than fast enough for a plant (hundreds of users).
#    Audit rule: an entry can be edited or deleted (by the writer until it is
#    read, or by Admin), but the old text is always kept in comm_changes and a
#    deleted entry is only hidden (deleted=1), never removed from the file.
# =============================================================================
SCHEMA = """
CREATE TABLE IF NOT EXISTS workcenters(
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  area TEXT DEFAULT '', active INTEGER DEFAULT 1, sort INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS users(
  emp_id TEXT PRIMARY KEY, name TEXT NOT NULL, designation TEXT DEFAULT '', dept TEXT DEFAULT '',
  active INTEGER DEFAULT 1, created_at TEXT, created_ip TEXT);
-- wc_code / wc_name / emp_name are SNAPSHOTS taken at save time, so a later
-- rename never changes what an old record says (audit integrity).
CREATE TABLE IF NOT EXISTS comms(
  id INTEGER PRIMARY KEY AUTOINCREMENT, shift_date TEXT NOT NULL, shift TEXT NOT NULL,
  wc_id INTEGER NOT NULL, wc_code TEXT, wc_name TEXT, category TEXT, priority TEXT,
  text TEXT NOT NULL, action_by TEXT DEFAULT '', target_date TEXT DEFAULT '', status TEXT DEFAULT 'Open',
  emp_id TEXT NOT NULL, emp_name TEXT NOT NULL, created_at TEXT NOT NULL, created_ip TEXT,
  void INTEGER DEFAULT 0, void_reason TEXT DEFAULT '',
  edited_at TEXT DEFAULT '', edited_by TEXT DEFAULT '',
  deleted INTEGER DEFAULT 0, deleted_at TEXT DEFAULT '', deleted_by TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS ix_comms_slot ON comms(shift_date, shift, wc_id);
-- One row per reader per point. UNIQUE stops the same person ticking twice.
CREATE TABLE IF NOT EXISTS acks(
  id INTEGER PRIMARY KEY AUTOINCREMENT, comm_id INTEGER NOT NULL, emp_id TEXT NOT NULL,
  emp_name TEXT NOT NULL, acked_at TEXT NOT NULL, ip TEXT, UNIQUE(comm_id, emp_id));
-- Change log: one row per edit or delete, with the text before and after.
CREATE TABLE IF NOT EXISTS comm_changes(
  id INTEGER PRIMARY KEY AUTOINCREMENT, comm_id INTEGER NOT NULL, action TEXT NOT NULL,
  old_text TEXT, new_text TEXT, emp_id TEXT, emp_name TEXT, changed_at TEXT, ip TEXT);
-- remarks: used by version 1.x only (kept so old databases still open)
CREATE TABLE IF NOT EXISTS remarks(
  id INTEGER PRIMARY KEY AUTOINCREMENT, comm_id INTEGER NOT NULL, emp_id TEXT, emp_name TEXT,
  text TEXT, new_status TEXT, created_at TEXT, ip TEXT);
CREATE TABLE IF NOT EXISTS revisions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, doc_no TEXT, rev_no TEXT, rev_date TEXT, description TEXT,
  reason TEXT, changed_by TEXT, approved_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, action TEXT, emp_id TEXT, details TEXT, ip TEXT);
"""

LOCK = threading.RLock()          # serialises all database access
DIRTY_DATES = set()               # shift dates changed since the last CSV export
os.makedirs(DATA_DIR, exist_ok=True)
DB = sqlite3.connect(DB_PATH, check_same_thread=False)
DB.row_factory = sqlite3.Row      # rows behave like dicts


class ApiError(Exception):
    """Raised by any route to return a clean JSON error with an HTTP status."""

    def __init__(self, code, msg):
        super().__init__(msg)
        self.code, self.msg = code, msg


def now():
    return datetime.now()          # server PC clock = the single source of time


def ts(dt=None):
    return (dt or now()).strftime("%Y-%m-%d %H:%M:%S")


def q(sql, args=(), one=False):
    """SELECT helper: returns a list of dicts (or one dict / None with one=True).
    Always uses ? placeholders - never string formatting - so SQL injection
    is impossible."""
    with LOCK:
        rows = [dict(r) for r in DB.execute(sql, args).fetchall()]
    if one:
        return rows[0] if rows else None
    return rows


def x(sql, args=()):
    """INSERT/UPDATE/DELETE helper: executes, commits, returns the new row id."""
    with LOCK:
        cur = DB.execute(sql, args)
        DB.commit()
        return cur.lastrowid


def get_setting(key, default=None):
    r = q("SELECT value FROM settings WHERE key=?", (key,), one=True)
    return json.loads(r["value"]) if r else default


def set_setting(key, value):
    x("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)", (key, json.dumps(value)))


def audit(action, details="", emp_id="", ip=""):
    """Append one line to the permanent audit trail (shown in Admin > Audit)."""
    x("INSERT INTO audit(ts,action,emp_id,details,ip) VALUES(?,?,?,?,?)",
      (ts(), action, emp_id, details[:500], ip))


def init_db():
    """Create tables (if missing) and load first-start content exactly once."""
    with LOCK:
        DB.executescript(SCHEMA)
        DB.execute("PRAGMA journal_mode=WAL")   # safer writes, readers never block
        # Databases made by version 1.x: add the edit / delete columns.
        have = {r[1] for r in DB.execute("PRAGMA table_info(comms)").fetchall()}
        for col, ddl in (("edited_at", "TEXT DEFAULT ''"), ("edited_by", "TEXT DEFAULT ''"),
                         ("deleted", "INTEGER DEFAULT 0"), ("deleted_at", "TEXT DEFAULT ''"),
                         ("deleted_by", "TEXT DEFAULT ''")):
            if col not in have:
                DB.execute("ALTER TABLE comms ADD COLUMN %s %s" % (col, ddl))
        DB.commit()
    if get_setting("seeded") is None:
        for i, (c, n, a) in enumerate(DEFAULT_WORKCENTERS):
            x("INSERT OR IGNORE INTO workcenters(code,name,area,active,sort,created_at) VALUES(?,?,?,1,?,?)",
              (c, n, a, i + 1, ts()))
        set_setting("shifts", DEFAULT_SHIFTS)
        set_setting("grace_minutes", DEFAULT_GRACE_MINUTES)
        set_setting("doc_title", "Shift Communication Register - All Shifts & Workcenters")
        if not q("SELECT 1 FROM revisions LIMIT 1"):
            x("INSERT INTO revisions(doc_no,rev_no,rev_date,description,reason,changed_by,approved_by,created_at)"
              " VALUES(?,?,?,?,?,?,?,?)",
              ("MAPL/QA/F/XXX", "00", now().strftime("%Y-%m-%d"),
               "Initial issue - Digital Shift Communication System (replaces paper format)",
               "New system", "", "", ts()))
        set_setting("seeded", True)
        audit("SYSTEM_INIT", "Database created with the 16 MAPL workcenters")


# =============================================================================
# 5. SHIFT LOGIC
#    Date, time and shift are always decided by the SERVER clock, never by the
#    browser, so nobody can back-date an entry from their own PC.
#    A shift that crosses midnight (Shift 3, 22:00-06:00) belongs to the date on
#    which it STARTED: an entry at 02:00 on 3-Dec is "Shift 3 of 2-Dec".
# =============================================================================
def get_shifts():
    return get_setting("shifts", DEFAULT_SHIFTS)


def _mins(hhmm):
    """'14:30' -> 870 (minutes after midnight)."""
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def slot_of(dt):
    """Return (shift_date, shift_code) for a moment in time."""
    m = dt.hour * 60 + dt.minute
    shifts = get_shifts()
    for s in shifts:
        st, en = _mins(s["start"]), _mins(s["end"])
        if st < en:                                  # normal shift inside one day
            if st <= m < en:
                return dt.date(), s["code"]
        else:                                        # shift crosses midnight
            if m >= st:
                return dt.date(), s["code"]          # before midnight -> today
            if m < en:
                return dt.date() - timedelta(days=1), s["code"]   # after midnight -> yesterday
    return dt.date(), shifts[0]["code"]              # gap in timings: fall back to first shift


def slot_start(d, code):
    """Start datetime of shift `code` on shift-date `d`."""
    s = next((s for s in get_shifts() if s["code"] == code), get_shifts()[0])
    return datetime(d.year, d.month, d.day) + timedelta(minutes=_mins(s["start"]))


def recent_slots(n=3):
    """Current shift plus the n-1 shifts before it, newest first.
    Walks back one minute before each shift's start to find the previous one."""
    dt, out = now(), []
    for _ in range(n):
        d, c = slot_of(dt)
        out.append((d.isoformat(), c))
        dt = slot_start(d, c) - timedelta(minutes=1)
    return out


def grace_minutes():
    try:
        return max(0, min(int(get_setting("grace_minutes", DEFAULT_GRACE_MINUTES)), 120))
    except (TypeError, ValueError):
        return DEFAULT_GRACE_MINUTES


def clock():
    """Server time + current shift, sent to browsers so every screen agrees.
    in_grace is True during the first minutes of a shift: a person from the
    shift that has just ended may still record the handover for that shift."""
    n = now()
    d, c = slot_of(n)
    start = slot_start(d, c)
    pd, pc = slot_of(start - timedelta(minutes=1))
    in_grace = grace_minutes() > 0 and n - start < timedelta(minutes=grace_minutes())
    return {"now": ts(n), "shift_date": d.isoformat(), "shift": c,
            "prev_date": pd.isoformat(), "prev_shift": pc, "in_grace": in_grace}


# =============================================================================
# 6. VALIDATION HELPERS  (every value from a browser passes through these)
# =============================================================================
ID_RX = re.compile(r"^[A-Z0-9][A-Z0-9._/-]{0,19}$")     # employee ID format
DATE_RX = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RX = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
CTRL_RX = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")  # invisible control characters


def clean(v, n):
    """Trim, remove control characters and cap the length of a text field."""
    return CTRL_RX.sub("", str(v if v is not None else "")).strip()[:n]


def norm_id(v):
    """Upper-case and validate an Employee ID."""
    v = str(v or "").strip().upper()
    if not ID_RX.match(v):
        raise ApiError(400, "Invalid Employee ID (letters / numbers, max 20 characters)")
    return v


def get_user(emp_id):
    return q("SELECT * FROM users WHERE emp_id=?", (emp_id,), one=True)


def need_user(emp_id):
    """Return the user or stop the request: only registered, active IDs may write."""
    u = get_user(norm_id(emp_id))
    if not u:
        raise ApiError(400, "Employee ID not registered - add the user first")
    if not u["active"]:
        raise ApiError(403, "This Employee ID is deactivated - contact admin")
    return u


def pdate(v, field="date"):
    """Parse 'YYYY-MM-DD' strictly (rejects 2026-02-30 etc.)."""
    v = str(v or "").strip()
    if not DATE_RX.match(v):
        raise ApiError(400, "Invalid %s (use YYYY-MM-DD)" % field)
    try:
        return datetime.strptime(v, "%Y-%m-%d").date()
    except ValueError:
        raise ApiError(400, "Invalid %s" % field)


# =============================================================================
# 7. SECURITY LAYER
#    Defence in depth for a LAN application. It does NOT replace the company
#    antivirus / firewall - it adds protection inside the application itself.
# =============================================================================
_sec_lock = threading.Lock()


def security_log(event, ip="", detail=""):
    """Append one line to data/security.log (also printed to the console).
    Kept separate from the audit trail so that a flood of blocked requests
    cannot fill the main database."""
    line = "%s  %-22s  %-15s  %s" % (ts(), event, ip, detail[:300])
    print("[SECURITY]", line)
    with _sec_lock:
        try:
            with open(SECURITY_LOG, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except OSError:
            pass


# ---- 7a. Admin PIN hashing --------------------------------------------------
#      The PIN is never stored in plain text. PBKDF2-HMAC-SHA256 with a random
#      salt and 200 000 iterations makes guessing from a stolen config slow.
PBKDF2_ITERATIONS = 200_000


def hash_pin(pin, salt=None, iterations=PBKDF2_ITERATIONS):
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), bytes.fromhex(salt), iterations)
    return "pbkdf2_sha256$%d$%s$%s" % (iterations, salt, dk.hex())


def verify_pin(pin, stored):
    """Constant-time comparison (hmac.compare_digest) so response timing
    reveals nothing about how close a guess was."""
    try:
        algo, it, salt, digest = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        test = hash_pin(pin, salt, int(it)).split("$")[3]
        return hmac.compare_digest(test, digest)
    except (ValueError, AttributeError):
        return False


def ensure_pin_hashed():
    """On start: if config.json still has a plain-text PIN, hash it and blank
    the plain value. Returns True when the factory default PIN is in use."""
    if not CFG.get("admin_pin_hash"):
        pin = str(CFG.get("admin_pin") or DEFAULT_PIN)
        CFG["admin_pin_hash"] = hash_pin(pin)
        CFG["admin_pin"] = ""
        save_config(CFG)
        print("  Admin PIN converted to a secure hash in config.json.")
    elif CFG.get("admin_pin"):
        CFG["admin_pin"] = ""        # never keep a plain copy next to the hash
        save_config(CFG)
    return verify_pin(DEFAULT_PIN, CFG["admin_pin_hash"])


# ---- 7b. Network allow-list (application-level firewall) -------------------
def _parse_networks(items):
    nets = []
    for n in items or []:
        try:
            nets.append(ipaddress.ip_network(str(n), strict=False))
        except ValueError:
            print("  WARNING: ignoring invalid network in allowed_networks:", n)
    return nets


ALLOWED_NETS = _parse_networks(CFG.get("allowed_networks"))


def ip_allowed(ip):
    """True when the client address is inside one of the allowed networks."""
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    if getattr(addr, "ipv4_mapped", None):
        addr = addr.ipv4_mapped
    return any(addr in net for net in ALLOWED_NETS)


# ---- 7c. Rate limiter --------------------------------------------------------
class RateLimiter:
    """Sliding one-minute window per client IP. A normal user makes a few
    requests a minute; a script hammering the server is stopped with HTTP 429."""

    def __init__(self, per_minute):
        self.limit = max(1, int(per_minute))
        self.hits = defaultdict(deque)
        self.lock = threading.Lock()

    def allow(self, key):
        t = time.monotonic()
        with self.lock:
            dq = self.hits[key]
            while dq and t - dq[0] > 60:      # forget hits older than 60 s
                dq.popleft()
            if len(dq) >= self.limit:
                return False
            dq.append(t)
            return True


READ_LIMIT = RateLimiter(CFG.get("rate_limit_per_minute", 600))
WRITE_LIMIT = RateLimiter(CFG.get("write_limit_per_minute", 60))


# ---- 7d. Brute-force lock-out for the admin PIN ------------------------------
class LoginGuard:
    """Counts wrong PINs per IP inside the lock-out window. After
    max_failed_logins the PC is locked for lockout_minutes."""

    def __init__(self, max_fails, minutes):
        self.max_fails, self.window = max(1, int(max_fails)), max(1, int(minutes)) * 60
        self.fails = defaultdict(list)
        self.locked_until = {}
        self.lock = threading.Lock()

    def seconds_locked(self, ip):
        with self.lock:
            left = self.locked_until.get(ip, 0) - time.time()
            if left <= 0:
                self.locked_until.pop(ip, None)
                return 0
            return int(left)

    def failed(self, ip):
        """Record a wrong PIN; returns True if this attempt triggered a lock."""
        t = time.time()
        with self.lock:
            self.fails[ip] = [f for f in self.fails[ip] if t - f < self.window] + [t]
            if len(self.fails[ip]) >= self.max_fails:
                self.locked_until[ip] = t + self.window
                self.fails[ip] = []
                return True
            return False

    def succeeded(self, ip):
        with self.lock:
            self.fails.pop(ip, None)

    def snapshot(self):
        t = time.time()
        with self.lock:
            return [{"ip": ip, "minutes_left": int((u - t) / 60) + 1}
                    for ip, u in self.locked_until.items() if u > t]


GUARD = LoginGuard(CFG.get("max_failed_logins", 5), CFG.get("lockout_minutes", 15))


# ---- 7e. Admin sessions -------------------------------------------------------
#      After a correct PIN the browser gets a random 256-bit token. The token
#      only works from the same IP address and expires after idle time.
SESSIONS = {}
_session_lock = threading.Lock()


def new_session(ip):
    token = secrets.token_urlsafe(32)
    with _session_lock:
        SESSIONS[token] = {"ip": ip, "expires": time.time() + int(CFG.get("admin_session_minutes", 30)) * 60}
    return token


def check_session(token, ip):
    """Valid token from the same IP -> extend its idle timer and accept."""
    if not token:
        return False
    with _session_lock:
        s = SESSIONS.get(token)
        if not s or s["expires"] < time.time() or s["ip"] != ip:
            SESSIONS.pop(token, None)
            return False
        s["expires"] = time.time() + int(CFG.get("admin_session_minutes", 30)) * 60
        return True


def end_session(token):
    with _session_lock:
        SESSIONS.pop(token, None)


# ---- 7f. File integrity ("tamper") check -----------------------------------
#      `python server.py --seal` stores a SHA-256 fingerprint of every program
#      file in integrity.json. At start and every backup cycle the files are
#      re-checked; any change, missing or unexpected file raises an alert in the
#      console, security.log, the audit trail and Admin > Security.
#      Line endings are normalised so Git's CRLF/LF conversion is not an alert.
TEXT_EXT = {".py", ".html", ".css", ".js", ".json", ".bat", ".sh", ".txt", ".md"}
INTEGRITY = {"status": "not_checked", "changed": [], "missing": [], "added": [], "sealed_at": None}


def _protected_files():
    """Program files that must not change without an approved revision."""
    files = ["server.py", "START_SERVER.bat", "start_server.sh"]
    for root, _dirs, names in os.walk(STATIC):
        for n in names:
            files.append(os.path.relpath(os.path.join(root, n), BASE).replace(os.sep, "/"))
    return sorted(f for f in files if os.path.isfile(os.path.join(BASE, f)))


def _digest(rel):
    with open(os.path.join(BASE, rel), "rb") as f:
        data = f.read()
    if os.path.splitext(rel)[1].lower() in TEXT_EXT:
        data = data.replace(b"\r\n", b"\n")
    return hashlib.sha256(data).hexdigest()


def seal_files():
    """Write integrity.json - run after every approved software change."""
    fp = {rel: _digest(rel) for rel in _protected_files()}
    with open(INTEGRITY_FILE, "w", encoding="utf-8") as f:
        json.dump({"app_version": APP_VERSION, "sealed_at": ts(), "files": fp}, f, indent=2)
    return len(fp)


def verify_integrity(report=True):
    """Compare current files with integrity.json and update INTEGRITY."""
    previous = INTEGRITY["status"]
    if not os.path.exists(INTEGRITY_FILE):
        INTEGRITY.update(status="not_sealed", changed=[], missing=[], added=[], sealed_at=None)
    else:
        try:
            with open(INTEGRITY_FILE, encoding="utf-8") as f:
                sealed = json.load(f)
            expected = sealed.get("files", {})
            current = {rel: _digest(rel) for rel in _protected_files()}
            changed = sorted(r for r in expected if r in current and current[r] != expected[r])
            missing = sorted(r for r in expected if r not in current)
            added = sorted(r for r in current if r not in expected)
            status = "ok" if not (changed or missing or added) else "ALERT"
            INTEGRITY.update(status=status, changed=changed, missing=missing, added=added,
                             sealed_at=sealed.get("sealed_at"))
        except (OSError, ValueError) as e:
            INTEGRITY.update(status="ALERT", changed=["integrity.json unreadable: %s" % e], missing=[], added=[])
    if report and INTEGRITY["status"] == "ALERT" and previous != "ALERT":
        detail = "changed=%s missing=%s added=%s" % (INTEGRITY["changed"], INTEGRITY["missing"], INTEGRITY["added"])
        security_log("INTEGRITY_ALERT", "", detail)
        audit("INTEGRITY_ALERT", detail)
    return INTEGRITY


# ---- 7g. HTTP security headers -------------------------------------------------
#      CSP: the page may only load scripts / styles / images / fonts from this
#      server; no inline scripts; it cannot be shown inside another site's frame.
SECURITY_HEADERS = {
    "Content-Security-Policy": ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                                "img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; "
                                "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
}
CSRF_HEADER = ("X-Requested-With", "MAPL-ShiftComm")   # sent by app.js on every write
MAX_BODY = 64 * 1024        # largest accepted request body (64 KB)
MAX_URL = 2048              # longest accepted URL
STATIC_EXT = {".html", ".css", ".js", ".png", ".svg", ".ico", ".woff2", ".woff", ".txt"}


# =============================================================================
# 8. BUSINESS LOGIC - records, search, CSV export
# =============================================================================
def wc_list(active_only=False):
    return q("SELECT id,code,name,area,active,sort FROM workcenters"
             + (" WHERE active=1" if active_only else "") + " ORDER BY sort, code")


def doc_info():
    """Current QAMS document control data = the latest revision row."""
    r = q("SELECT * FROM revisions ORDER BY id DESC LIMIT 1", one=True) or {}
    return {"doc_no": r.get("doc_no", ""), "rev_no": r.get("rev_no", ""),
            "rev_date": r.get("rev_date", ""), "title": get_setting("doc_title", "")}


LIVE = "deleted=0 AND void=0"     # entries that are shown (not deleted; void = old v1.x delete)


def attach(rows):
    """Add the list of readers (acks) to each record. One query for the whole
    list instead of one per row, in chunks of 500 ids (SQLite parameter limit)."""
    if not rows:
        return rows
    ids = [r["id"] for r in rows]
    acks = {}
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        ph = ",".join("?" * len(chunk))
        for a in q("SELECT comm_id,emp_id,emp_name,acked_at FROM acks WHERE comm_id IN (%s) ORDER BY acked_at, id" % ph, chunk):
            acks.setdefault(a["comm_id"], []).append(a)
    for r in rows:
        r["acks"] = acks.get(r["id"], [])
    return rows


def slot_items(wc_id, d, c):
    return attach(q("SELECT * FROM comms WHERE wc_id=? AND shift_date=? AND shift=? AND " + LIVE
                    + " ORDER BY created_at, id", (wc_id, d, c)))


def board(wc_id):
    """Everything the handover screen of one workcenter needs:
       previous - entries of the shift before the current one (to be read)
       current  - entries written in the current shift (handover to the next)
       earlier  - the last shift before 'previous' that has entries (14 days)"""
    ck = clock()
    prev = {"date": ck["prev_date"], "shift": ck["prev_shift"]}
    cur = {"date": ck["shift_date"], "shift": ck["shift"]}
    prev_start = slot_start(pdate(prev["date"]), prev["shift"])
    since = (pdate(prev["date"]) - timedelta(days=14)).isoformat()
    best = None
    for r in q("SELECT DISTINCT shift_date, shift FROM comms WHERE wc_id=? AND shift_date>=? AND " + LIVE,
               (wc_id, since)):
        st = slot_start(pdate(r["shift_date"]), r["shift"])
        if st < prev_start and (best is None or st > best[0]):
            best = (st, r["shift_date"], r["shift"])
    earlier = None
    if best:
        earlier = {"date": best[1], "shift": best[2], "items": slot_items(wc_id, best[1], best[2])}
    return {"clock": ck, "prev_slot": prev, "cur_slot": cur,
            "previous": slot_items(wc_id, prev["date"], prev["shift"]),
            "current": slot_items(wc_id, cur["date"], cur["shift"]), "earlier": earlier}


def _filters(p, where, args):
    """Workcenter / shift / keyword filters shared by search and export."""
    wc = p.get("wc", "all")
    if wc not in ("", "all"):
        try:
            args.append(int(wc))
        except ValueError:
            raise ApiError(400, "Invalid workcenter")
        where.append("wc_id=?")
    sh = clean(p.get("shift", "all"), 3)
    if sh not in ("", "all"):
        where.append("shift=?")
        args.append(sh)
    kw = clean(p.get("q"), 60)
    if kw:
        where.append("(text LIKE ? OR emp_name LIKE ? OR emp_id LIKE ? OR wc_name LIKE ? OR wc_code LIKE ?)")
        args += ["%" + kw + "%"] * 5


def find_comms(p):
    """Search records by date / date range (max 366 days on screen) plus filters."""
    where, args, out = [LIVE], [], {}
    d1 = pdate(p.get("date") or clock()["shift_date"], "from date")
    d2 = pdate(p.get("to"), "to date") if p.get("to") else d1
    if d2 < d1:
        d1, d2 = d2, d1
    if (d2 - d1).days > 366:
        raise ApiError(400, "Date range too long - maximum 1 year per search. Use 'Download all (Excel)' for more.")
    where.append("shift_date BETWEEN ? AND ?")
    args += [d1.isoformat(), d2.isoformat()]
    out["from"], out["to"] = d1.isoformat(), d2.isoformat()
    _filters(p, where, args)
    rows = q("SELECT * FROM comms WHERE " + " AND ".join(where)
             + " ORDER BY shift_date DESC, created_at DESC, id DESC", args)
    out["items"] = attach(rows)
    return out


def export_data(p):
    """All records for the Excel download. Dates are optional (no limit):
    without dates every record in the database is included."""
    where, args = [LIVE], []
    if p.get("date"):
        where.append("shift_date>=?")
        args.append(pdate(p["date"], "from date").isoformat())
    if p.get("to"):
        where.append("shift_date<=?")
        args.append(pdate(p["to"], "to date").isoformat())
    _filters(p, where, args)
    rows = attach(q("SELECT * FROM comms WHERE " + " AND ".join(where)
                    + " ORDER BY shift_date, created_at, id LIMIT 200000", args))
    # change log for the same workcenter / dates (also covers deleted entries)
    cw, ca = [], []
    for k, col, op in (("wc", "c.wc_id", "="), ("date", "c.shift_date", ">="), ("to", "c.shift_date", "<=")):
        v = p.get(k)
        if v and v != "all":
            cw.append("%s%s?" % (col, op))
            ca.append(int(v) if k == "wc" else pdate(v).isoformat())
    changes = q("SELECT h.*, c.shift_date, c.shift, c.wc_code, c.wc_name FROM comm_changes h"
                " JOIN comms c ON c.id=h.comm_id" + (" WHERE " + " AND ".join(cw) if cw else "")
                + " ORDER BY h.id", ca)
    return {"doc": doc_info(), "company": CFG["company_name"], "generated": ts(),
            "shifts": get_shifts(), "items": rows, "changes": changes}


def _csv_safe(v):
    """Stop 'CSV injection': a cell starting with = + - @ could run as a
    formula when opened in Excel, so it is prefixed with an apostrophe."""
    s = "" if v is None else str(v)
    return "'" + s if s[:1] in ("=", "+", "-", "@") else s


CSV_HEAD = ["Ref No", "Shift Date", "Shift", "Workcenter Code", "Workcenter", "Shift Communication",
            "Written By - Emp ID", "Written By - Name", "Written At", "Edited At",
            "Read & Understood By (Name / ID / time)", "No. of Readers"]


def build_csv(p):
    """CSV text (with Excel-friendly UTF-8 BOM) of one day, with the QAMS
    document number and revision at the top for audit traceability.
    Used for the automatic daily record files in the backup folder."""
    data = find_comms(p)
    di = doc_info()
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow([CFG["company_name"], di["title"]])
    w.writerow(["QAMS Doc No: " + di["doc_no"], "Rev No: " + di["rev_no"], "Rev Date: " + di["rev_date"],
                "Generated: " + ts()])
    w.writerow([])
    w.writerow(CSV_HEAD)
    for r in sorted(data["items"], key=lambda r: (r["shift_date"], r["shift"], r["wc_code"] or "", r["created_at"])):
        readers = "; ".join("%s (%s) %s" % (a["emp_name"], a["emp_id"], a["acked_at"][:16]) for a in r["acks"])
        w.writerow([_csv_safe(v) for v in [
            r["id"], r["shift_date"], r["shift"], r["wc_code"], r["wc_name"], r["text"], r["emp_id"],
            r["emp_name"], r["created_at"], r["edited_at"], readers, len(r["acks"])]])
    if not data["items"]:
        w.writerow(["No shift communication recorded for this date"])
    return "\ufeff" + out.getvalue()


# =============================================================================
# 9. AUTOMATIC BACKUP
#    Every backup_every_minutes (and at start / stop):
#      <backup_dir>/database_backups/mapl_shiftcomm_YYYY-MM-DD.db  full copy
#      <backup_dir>/daily_records/YYYY/MM/YYYY-MM-DD_...csv          readable day file
#    Only today's, yesterday's and any changed dates are re-exported.
# =============================================================================
LAST_BACKUP = {"time": None, "files": [], "error": None}


def do_backup():
    dates = set()
    errors, files = [], []
    try:
        n = now()
        dbdir = os.path.join(BACKUP_DIR, "database_backups")
        os.makedirs(dbdir, exist_ok=True)
        dest = os.path.join(dbdir, "mapl_shiftcomm_%s.db" % n.strftime("%Y-%m-%d"))
        tmp = dest + ".tmp"
        if os.path.exists(tmp):
            os.remove(tmp)
        bk = sqlite3.connect(tmp)
        with LOCK:
            DB.backup(bk)            # SQLite online backup = consistent copy while running
        bk.close()
        os.replace(tmp, dest)        # atomic rename: a backup file is never half-written
        files.append(dest)
        with LOCK:
            dates = set(DIRTY_DATES)
            DIRTY_DATES.clear()
        sd = slot_of(n)[0]
        dates |= {sd.isoformat(), (sd - timedelta(days=1)).isoformat()}
        for d in sorted(dates):
            try:
                folder = os.path.join(BACKUP_DIR, "daily_records", d[:4], d[5:7])
                os.makedirs(folder, exist_ok=True)
                path = os.path.join(folder, "%s_MAPL_Shift_Communication.csv" % d)
                with open(path, "w", encoding="utf-8", newline="") as f:
                    f.write(build_csv({"date": d}))
                files.append(path)
            except Exception as e:   # e.g. the CSV is open in Excel - retried next run
                with LOCK:
                    DIRTY_DATES.add(d)
                errors.append("%s: %s" % (d, e))
    except Exception as e:
        with LOCK:
            DIRTY_DATES.update(dates)
        errors.append(str(e))
    LAST_BACKUP.update(time=ts(), files=files, error=("; ".join(errors) if errors else None))
    if errors:
        print("[BACKUP WARNING]", LAST_BACKUP["error"])
    return LAST_BACKUP


def background_loop():
    """Runs forever in a daemon thread: backup + integrity check each cycle."""
    while True:
        do_backup()
        verify_integrity()
        time.sleep(max(5, int(CFG.get("backup_every_minutes", 60))) * 60)


# =============================================================================
# 10. API ROUTES
#     @route(method, regex, admin=False) registers a function. The handler in
#     section 11 runs the security checks first, then calls the function with
#     ctx = {"params": query-string, "body": JSON body, "ip": client IP}.
#     admin=True routes need a valid admin session token.
# =============================================================================
ROUTES = []


def route(method, pattern, admin=False):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), admin, fn))
        return fn
    return deco


# ---- public: start-up data, clock, users -----------------------------------
@route("GET", "/api/bootstrap")
def r_boot(ctx):
    """Everything the dashboard needs when it first loads."""
    return {"company": CFG["company_name"], "app_title": CFG["app_title"], "version": APP_VERSION,
            "doc": doc_info(), "clock": clock(), "shifts": get_shifts(), "grace_minutes": grace_minutes(),
            "workcenters": wc_list(True), "all_workcenters": wc_list(False)}


@route("GET", "/api/clock")
def r_clock(ctx):
    return clock()


@route("GET", "/api/users")
def r_user_list(ctx):
    """Active employees (ID + name) for the 'choose your name' list."""
    return q("SELECT emp_id, name FROM users WHERE active=1 ORDER BY name")


@route("GET", "/api/users/([^/]+)")
def r_user(ctx, emp_id):
    """Look up an Employee ID -> name (auto-fill on every screen)."""
    u = get_user(norm_id(emp_id))
    if not u:
        raise ApiError(404, "Employee ID not found")
    return {k: u[k] for k in ("emp_id", "name", "designation", "dept", "active")}


@route("POST", "/api/users")
def r_user_add(ctx):
    """Add a new employee (from the handover screen or from Admin)."""
    b = ctx["body"]
    emp_id = norm_id(b.get("emp_id"))
    name = clean(b.get("name"), 60)
    if len(name) < 2:
        raise ApiError(400, "Enter the employee's full name")
    with LOCK:
        if get_user(emp_id):
            raise ApiError(409, "This Employee ID already exists")
        x("INSERT INTO users(emp_id,name,designation,dept,active,created_at,created_ip) VALUES(?,?,?,?,1,?,?)",
          (emp_id, name, clean(b.get("designation"), 40), clean(b.get("dept"), 40), ts(), ctx["ip"]))
    audit("USER_ADD", "%s - %s" % (emp_id, name), emp_id, ctx["ip"])
    return r_user(ctx, emp_id)


# ---- public: shift communications --------------------------------------------
def get_wc(wc_id, active=True):
    try:
        wc = q("SELECT * FROM workcenters WHERE id=?", (int(wc_id),), one=True)
    except (TypeError, ValueError):
        wc = None
    if not wc or (active and not wc["active"]):
        raise ApiError(400, "Select a valid workcenter")
    return wc


def get_comm(cid):
    c = q("SELECT * FROM comms WHERE id=?", (int(cid),), one=True)
    if not c or c["deleted"] or c["void"]:
        raise ApiError(404, "Entry not found (it may have been deleted)")
    return c


def comm_text(v):
    text = CTRL_RX.sub("", str(v or "")).strip()
    if len(text) < 3:
        raise ApiError(400, "Write the shift communication")
    if len(text) > 2000:
        raise ApiError(400, "Text too long (max 2000 characters)")
    return text


def who_may_change(ctx, c):
    """Edit / delete rule: the writer, until someone has read the entry;
    Admin (logged in on this PC) at any time. Returns (emp_id, name)."""
    if check_session(ctx["token"], ctx["ip"]):
        return "ADMIN", "Admin"
    u = need_user(ctx["body"].get("emp_id"))
    if u["emp_id"] != c["emp_id"]:
        raise ApiError(403, "Only the person who wrote this entry (or Admin) can change it")
    if q("SELECT 1 FROM acks WHERE comm_id=? LIMIT 1", (c["id"],)):
        raise ApiError(403, "This entry is already read & understood by the next shift, so it cannot be "
                            "changed. Write a new entry, or ask Admin.")
    return u["emp_id"], u["name"]


@route("GET", "/api/board")
def r_board(ctx):
    """Handover screen data for one workcenter."""
    return board(get_wc(ctx["params"].get("wc"), active=False)["id"])


@route("GET", "/api/comms")
def r_comms(ctx):
    return find_comms(ctx["params"])


@route("GET", "/api/export")
def r_export(ctx):
    """All matching records + change log; the browser turns it into an .xlsx file."""
    return export_data(ctx["params"])


@route("POST", "/api/comms")
def r_comm_add(ctx):
    """Save a new shift communication. Date / time / shift come from the server
    clock. 'for_previous' (allowed only in the first grace minutes of a shift)
    records a late handover against the shift that has just ended."""
    b = ctx["body"]
    u = need_user(b.get("emp_id"))
    wc = get_wc(b.get("wc_id"))
    text = comm_text(b.get("text"))
    n = now()
    ck = clock()
    if b.get("for_previous") and ck["in_grace"]:
        d, c = ck["prev_date"], ck["prev_shift"]
    else:
        d, c = ck["shift_date"], ck["shift"]
    with LOCK:
        cid = x("INSERT INTO comms(shift_date,shift,wc_id,wc_code,wc_name,category,priority,text,action_by,"
                "target_date,status,emp_id,emp_name,created_at,created_ip) VALUES(?,?,?,?,?,'','',?,'','','',?,?,?,?)",
                (d, c, wc["id"], wc["code"], wc["name"], text, u["emp_id"], u["name"], ts(n), ctx["ip"]))
        DIRTY_DATES.add(d)
    audit("COMM_ADD", "#%s %s %s shift %s" % (cid, wc["code"], d, c), u["emp_id"], ctx["ip"])
    return attach([q("SELECT * FROM comms WHERE id=?", (cid,), one=True)])[0]


@route("POST", r"/api/comms/(\d+)/edit")
def r_comm_edit(ctx, cid):
    """Change the text of an entry. The old text goes to the change log."""
    c = get_comm(cid)
    by, name = who_may_change(ctx, c)
    text = comm_text(ctx["body"].get("text"))
    if text == c["text"]:
        return {"ok": True, "changed": False}
    t = ts()
    with LOCK:
        x("UPDATE comms SET text=?, edited_at=?, edited_by=? WHERE id=?", (text, t, name, c["id"]))
        x("INSERT INTO comm_changes(comm_id,action,old_text,new_text,emp_id,emp_name,changed_at,ip)"
          " VALUES(?,?,?,?,?,?,?,?)", (c["id"], "EDIT", c["text"], text, by, name, t, ctx["ip"]))
        DIRTY_DATES.add(c["shift_date"])
    audit("COMM_EDIT", "#%s %s - old text kept in change log" % (c["id"], c["wc_code"]), by, ctx["ip"])
    return {"ok": True, "changed": True}


@route("DELETE", r"/api/comms/(\d+)")
def r_comm_delete(ctx, cid):
    """Delete an entry: it disappears from every screen; the text is kept in the change log."""
    c = get_comm(cid)
    by, name = who_may_change(ctx, c)
    t = ts()
    with LOCK:
        x("UPDATE comms SET deleted=1, deleted_at=?, deleted_by=? WHERE id=?", (t, name, c["id"]))
        x("INSERT INTO comm_changes(comm_id,action,old_text,new_text,emp_id,emp_name,changed_at,ip)"
          " VALUES(?,?,?,?,?,?,?,?)", (c["id"], "DELETE", c["text"], "", by, name, t, ctx["ip"]))
        DIRTY_DATES.add(c["shift_date"])
    audit("COMM_DELETE", "#%s %s %s shift %s" % (c["id"], c["wc_code"], c["shift_date"], c["shift"]), by, ctx["ip"])
    return {"ok": True}


@route("POST", "/api/ack")
def r_ack(ctx):
    """'Read & understood' tick for one or more entries. The UNIQUE index makes
    a second tick by the same person harmless; nobody ticks their own entry."""
    b = ctx["body"]
    u = need_user(b.get("emp_id"))
    ids = b.get("ids") or []
    if not isinstance(ids, list) or not ids or len(ids) > 500:
        raise ApiError(400, "Select the entries you have read")
    added, already, done = 0, 0, []
    t = ts()
    with LOCK:
        for i in ids:
            try:
                i = int(i)
            except (TypeError, ValueError):
                continue
            c = q("SELECT id, shift_date, emp_id FROM comms WHERE id=? AND " + LIVE, (i,), one=True)
            if not c or c["emp_id"] == u["emp_id"]:
                continue
            try:
                DB.execute("INSERT INTO acks(comm_id,emp_id,emp_name,acked_at,ip) VALUES(?,?,?,?,?)",
                           (i, u["emp_id"], u["name"], t, ctx["ip"]))
                added += 1
                done.append(str(i))
                DIRTY_DATES.add(c["shift_date"])
            except sqlite3.IntegrityError:
                already += 1
        DB.commit()
    if added:
        audit("READ_ACK", "Read & understood #" + ", #".join(done)[:400], u["emp_id"], ctx["ip"])
    return {"added": added, "already": already, "name": u["name"]}


@route("GET", "/api/status")
def r_status(ctx):
    """Shift status matrix for one date: per workcenter and shift -> number of
    entries and number of people who have read them."""
    d = pdate(ctx["params"].get("date") or clock()["shift_date"]).isoformat()
    pts = q("SELECT wc_id, shift, COUNT(*) n FROM comms WHERE shift_date=? AND " + LIVE
            + " GROUP BY wc_id, shift", (d,))
    acks = q("SELECT c.wc_id, c.shift, COUNT(DISTINCT a.emp_id) readers, GROUP_CONCAT(DISTINCT a.emp_name) names"
             " FROM acks a JOIN comms c ON c.id=a.comm_id WHERE c.shift_date=? AND c.deleted=0 AND c.void=0"
             " GROUP BY c.wc_id, c.shift", (d,))
    m = {}
    for r in pts:
        m.setdefault(r["wc_id"], {}).setdefault(r["shift"], {}).update(entries=r["n"])
    for r in acks:
        m.setdefault(r["wc_id"], {}).setdefault(r["shift"], {}).update(readers=r["readers"], names=r["names"] or "")
    wcs = []
    for w in wc_list(False):
        if w["active"] or w["id"] in m:          # removed workcenters still show if they had data
            w["shifts"] = m.get(w["id"], {})
            wcs.append(w)
    return {"date": d, "clock": clock(), "shifts": get_shifts(), "workcenters": wcs}


@route("GET", "/api/revisions")
def r_revs(ctx):
    return {"current": doc_info(), "history": q("SELECT * FROM revisions ORDER BY id DESC")}


# ---- admin: login / logout ----------------------------------------------------
@route("POST", "/api/admin/login")
def r_login(ctx):
    """Check the PIN (with lock-out) and hand out a session token."""
    ip = ctx["ip"]
    left = GUARD.seconds_locked(ip)
    if left:
        raise ApiError(429, "Too many wrong PINs from this PC. Try again in %d minute(s)." % (left // 60 + 1))
    pin = str(ctx["body"].get("pin") or "")[:64]
    if not verify_pin(pin, CFG["admin_pin_hash"]):
        locked = GUARD.failed(ip)
        security_log("ADMIN_LOGIN_FAIL", ip, "locked" if locked else "")
        audit("ADMIN_LOGIN_FAIL", "Wrong admin PIN" + (" - PC LOCKED" if locked else ""), "", ip)
        raise ApiError(401, "Wrong admin PIN" + (" - this PC is now locked for %s minutes"
                                                  % CFG.get("lockout_minutes", 15) if locked else ""))
    GUARD.succeeded(ip)
    audit("ADMIN_LOGIN", "Admin session started", "ADMIN", ip)
    return {"token": new_session(ip), "minutes": CFG.get("admin_session_minutes", 30)}


@route("POST", "/api/admin/logout", admin=True)
def r_logout(ctx):
    end_session(ctx["token"])
    audit("ADMIN_LOGOUT", "Admin session ended", "ADMIN", ctx["ip"])
    return {"ok": True}


# ---- admin: workcenters -----------------------------------------------------------
@route("GET", "/api/admin/workcenters", admin=True)
def r_wcs(ctx):
    rows = wc_list(False)
    counts = {r["wc_id"]: r["n"] for r in q("SELECT wc_id, COUNT(*) n FROM comms GROUP BY wc_id")}
    for r in rows:
        r["records"] = counts.get(r["id"], 0)
    return rows


@route("POST", "/api/admin/workcenters", admin=True)
def r_wc_add(ctx):
    b = ctx["body"]
    code, name = clean(b.get("code"), 20).upper(), clean(b.get("name"), 60)
    if not code or not name:
        raise ApiError(400, "Code and name are required")
    with LOCK:
        if q("SELECT 1 FROM workcenters WHERE code=?", (code,)):
            raise ApiError(409, "This workcenter code already exists")
        srt = (q("SELECT COALESCE(MAX(sort),0) m FROM workcenters", one=True)["m"] or 0) + 1
        wid = x("INSERT INTO workcenters(code,name,area,active,sort,created_at) VALUES(?,?,?,1,?,?)",
                (code, name, clean(b.get("area"), 40), srt, ts()))
    audit("WC_ADD", "%s - %s" % (code, name), "ADMIN", ctx["ip"])
    return {"id": wid}


@route("POST", r"/api/admin/workcenters/(\d+)", admin=True)
def r_wc_upd(ctx, wid):
    """Edit / remove (deactivate) / restore a workcenter. Every changed field is
    written to the audit trail as old -> new."""
    wid = int(wid)
    b = ctx["body"]
    w = q("SELECT * FROM workcenters WHERE id=?", (wid,), one=True)
    if not w:
        raise ApiError(404, "Workcenter not found")
    code = clean(b.get("code", w["code"]), 20).upper()
    name = clean(b.get("name", w["name"]), 60)
    area = clean(b.get("area", w["area"]), 40)
    active = 1 if b.get("active", w["active"]) else 0
    try:
        srt = int(b.get("sort", w["sort"]))
    except (TypeError, ValueError):
        srt = w["sort"]
    if not code or not name:
        raise ApiError(400, "Code and name are required")
    if code != w["code"] and q("SELECT 1 FROM workcenters WHERE code=? AND id!=?", (code, wid)):
        raise ApiError(409, "This workcenter code already exists")
    x("UPDATE workcenters SET code=?,name=?,area=?,active=?,sort=? WHERE id=?", (code, name, area, active, srt, wid))
    new = {"code": code, "name": name, "area": area, "active": active, "sort": srt}
    changes = ["%s: %s -> %s" % (k, w[k], v) for k, v in new.items() if str(w[k]) != str(v)]
    audit("WC_EDIT", "%s: %s" % (w["code"], "; ".join(changes) or "no change"), "ADMIN", ctx["ip"])
    return {"ok": True}


@route("DELETE", r"/api/admin/workcenters/(\d+)", admin=True)
def r_wc_del(ctx, wid):
    """Permanent delete is allowed ONLY when the workcenter has no records."""
    wid = int(wid)
    w = q("SELECT * FROM workcenters WHERE id=?", (wid,), one=True)
    if not w:
        raise ApiError(404, "Workcenter not found")
    if q("SELECT 1 FROM comms WHERE wc_id=? LIMIT 1", (wid,)):
        raise ApiError(409, "This workcenter has shift-communication records. They must be kept for audit "
                            "- use 'Remove (deactivate)' instead.")
    x("DELETE FROM workcenters WHERE id=?", (wid,))
    audit("WC_DELETE", "%s - %s" % (w["code"], w["name"]), "ADMIN", ctx["ip"])
    return {"ok": True}


# ---- admin: users ----------------------------------------------------------------
@route("GET", "/api/admin/users", admin=True)
def r_users(ctx):
    return q("SELECT emp_id,name,designation,dept,active,created_at FROM users ORDER BY name")


@route("POST", r"/api/admin/users/([^/]+)", admin=True)
def r_user_upd(ctx, emp_id):
    emp_id = norm_id(emp_id)
    u = get_user(emp_id)
    if not u:
        raise ApiError(404, "User not found")
    b = ctx["body"]
    new = {"name": clean(b.get("name", u["name"]), 60), "designation": clean(b.get("designation", u["designation"]), 40),
           "dept": clean(b.get("dept", u["dept"]), 40), "active": 1 if b.get("active", u["active"]) else 0}
    if len(new["name"]) < 2:
        raise ApiError(400, "Name is required")
    x("UPDATE users SET name=?,designation=?,dept=?,active=? WHERE emp_id=?",
      (new["name"], new["designation"], new["dept"], new["active"], emp_id))
    changes = ["%s: %s -> %s" % (k, u[k], v) for k, v in new.items() if str(u[k]) != str(v)]
    audit("USER_EDIT", "%s: %s" % (emp_id, "; ".join(changes) or "no change"), "ADMIN", ctx["ip"])
    return {"ok": True}


@route("DELETE", r"/api/admin/users/([^/]+)", admin=True)
def r_user_del(ctx, emp_id):
    """Permanent delete only for an employee with no entries and no read ticks
    (e.g. added by mistake). Anyone else is deactivated instead."""
    emp_id = norm_id(emp_id)
    u = get_user(emp_id)
    if not u:
        raise ApiError(404, "Employee not found")
    if q("SELECT 1 FROM comms WHERE emp_id=? LIMIT 1", (emp_id,)) or q("SELECT 1 FROM acks WHERE emp_id=? LIMIT 1", (emp_id,)):
        raise ApiError(409, "This employee has entries or read ticks on record - use 'Deactivate' instead.")
    x("DELETE FROM users WHERE emp_id=?", (emp_id,))
    audit("USER_DELETE", "%s - %s" % (emp_id, u["name"]), "ADMIN", ctx["ip"])
    return {"ok": True}


# ---- admin: settings, QAMS document control -------------------------------------
@route("POST", "/api/admin/settings", admin=True)
def r_settings(ctx):
    """Update shift timings, the late-handover window and/or the document title."""
    b = ctx["body"]
    if "shifts" in b:
        sh = b["shifts"]
        if not isinstance(sh, list) or not sh or len(sh) > 6:
            raise ApiError(400, "Invalid shifts")
        clean_sh = []
        for s in sh:
            code = clean((s or {}).get("code"), 3).upper()
            if not code or not TIME_RX.match(str(s.get("start", ""))) or not TIME_RX.match(str(s.get("end", ""))):
                raise ApiError(400, "Shift times must be HH:MM (24 h)")
            clean_sh.append({"code": code, "start": s["start"], "end": s["end"]})
        if len({s["code"] for s in clean_sh}) != len(clean_sh):
            raise ApiError(400, "Shift codes must be unique")
        set_setting("shifts", clean_sh)
        audit("SETTINGS_SHIFTS", "; ".join("%s %s-%s" % (s["code"], s["start"], s["end"]) for s in clean_sh),
              "ADMIN", ctx["ip"])
    if "grace_minutes" in b:
        try:
            g = int(b["grace_minutes"])
        except (TypeError, ValueError):
            raise ApiError(400, "Late handover time must be a number of minutes")
        if not 0 <= g <= 120:
            raise ApiError(400, "Late handover time must be 0 to 120 minutes")
        set_setting("grace_minutes", g)
        audit("SETTINGS_GRACE", "Late handover window %s min" % g, "ADMIN", ctx["ip"])
    if "doc_title" in b:
        t = clean(b["doc_title"], 120)
        if len(t) < 3:
            raise ApiError(400, "Title is required")
        set_setting("doc_title", t)
        audit("SETTINGS_DOC_TITLE", t, "ADMIN", ctx["ip"])
    return {"ok": True}


@route("POST", "/api/admin/revisions", admin=True)
def r_rev_add(ctx):
    """Issue the next QAMS revision (00 -> 01 -> 02 ...). The footer of every
    screen and printout reads the latest revision automatically."""
    b = ctx["body"]
    last = q("SELECT * FROM revisions ORDER BY id DESC LIMIT 1", one=True)
    desc, reason = clean(b.get("description"), 500), clean(b.get("reason"), 200)
    by, appr = clean(b.get("changed_by"), 60), clean(b.get("approved_by"), 60)
    if len(desc) < 5 or not reason or not by or not appr:
        raise ApiError(400, "Fill description of change, reason / DCR No., changed by and approved by")
    doc_no = clean(b.get("doc_no"), 60) or last["doc_no"]
    try:
        rev = "%02d" % (int(last["rev_no"]) + 1)
    except (TypeError, ValueError):
        rev = str(last["rev_no"]) + "-1"
    x("INSERT INTO revisions(doc_no,rev_no,rev_date,description,reason,changed_by,approved_by,created_at)"
      " VALUES(?,?,?,?,?,?,?,?)", (doc_no, rev, now().strftime("%Y-%m-%d"), desc, reason, by, appr, ts()))
    audit("QAMS_REVISION", "%s Rev %s: %s (reason: %s; approved: %s)" % (doc_no, rev, desc, reason, appr), by, ctx["ip"])
    return doc_info()


@route("POST", "/api/admin/docno", admin=True)
def r_docno(ctx):
    """Correct the Doc No on the CURRENT revision (first-time set-up / typo).
    No new revision, but still written to the audit trail."""
    new = clean(ctx["body"].get("doc_no"), 60)
    if len(new) < 3:
        raise ApiError(400, "Enter the QAMS document number")
    last = q("SELECT * FROM revisions ORDER BY id DESC LIMIT 1", one=True)
    x("UPDATE revisions SET doc_no=? WHERE id=?", (new, last["id"]))
    audit("QAMS_DOCNO_CORRECTION", "%s -> %s (Rev %s, no new revision)" % (last["doc_no"], new, last["rev_no"]),
          "ADMIN", ctx["ip"])
    return doc_info()


# ---- admin: audit, backup, security ----------------------------------------------
@route("GET", "/api/admin/audit", admin=True)
def r_audit(ctx):
    return q("SELECT * FROM audit ORDER BY id DESC LIMIT 500")


@route("GET", "/api/admin/backup", admin=True)
def r_backup_info(ctx):
    return dict(LAST_BACKUP, dir=BACKUP_DIR, every=CFG.get("backup_every_minutes", 60), db=DB_PATH)


@route("POST", "/api/admin/backup", admin=True)
def r_backup_now(ctx):
    do_backup()
    audit("BACKUP_MANUAL", LAST_BACKUP.get("error") or "OK", "ADMIN", ctx["ip"])
    return dict(LAST_BACKUP, dir=BACKUP_DIR, every=CFG.get("backup_every_minutes", 60), db=DB_PATH)


@route("GET", "/api/admin/security", admin=True)
def r_security(ctx):
    """Security dashboard data (read-only). Re-sealing is deliberately NOT
    possible from the browser - only on the server PC with --seal."""
    verify_integrity()
    tail = []
    if os.path.exists(SECURITY_LOG):
        with open(SECURITY_LOG, encoding="utf-8", errors="replace") as f:
            tail = f.readlines()[-100:]
    return {"integrity": INTEGRITY, "default_pin": DEFAULT_PIN_IN_USE,
            "allowed_networks": [str(n) for n in ALLOWED_NETS], "https": HTTPS_ON,
            "rate_limit": CFG.get("rate_limit_per_minute"), "write_limit": CFG.get("write_limit_per_minute"),
            "max_failed_logins": CFG.get("max_failed_logins"), "lockout_minutes": CFG.get("lockout_minutes"),
            "session_minutes": CFG.get("admin_session_minutes"), "locked_pcs": GUARD.snapshot(),
            "active_sessions": len(SESSIONS), "log": [l.rstrip("\n") for l in reversed(tail)]}


# =============================================================================
# 11. HTTP REQUEST HANDLER
#     Every request passes these gates in order, before any route runs:
#       1 network allow-list   2 URL length   3 rate limit
#       4 CSRF (header + Origin) for writes   5 admin session for admin routes
#     Responses always carry the security headers.
# =============================================================================
MIME = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml",
        ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff"}
DEFAULT_PIN_IN_USE = False
HTTPS_ON = False


class Handler(BaseHTTPRequestHandler):
    timeout = 20                 # seconds: drops slow / stuck connections ("slowloris")

    def version_string(self):
        return "MAPL"           # do not advertise the Python version to scanners

    def log_message(self, fmt, *args):
        pass                     # keep the server window quiet (security events are logged separately)

    # ---- response helpers ----
    def send_bytes(self, body, ctype, code=200, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in SECURITY_HEADERS.items():
            self.send_header(k, v)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, obj, code=200):
        self.send_bytes(json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", code)

    def body_json(self):
        """Read and parse the JSON body with a strict size limit."""
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError(400, "Bad request")
        if n > MAX_BODY:
            raise ApiError(413, "Request too large")
        raw = self.rfile.read(n) if n else b""
        if not raw:
            return {}
        try:
            v = json.loads(raw.decode("utf-8"))
            return v if isinstance(v, dict) else {}
        except ValueError:
            raise ApiError(400, "Bad request")

    # ---- the security gates ----
    def gate(self, method, ip):
        """Return None when the request may continue, else (code, message)."""
        if not ip_allowed(ip):
            security_log("BLOCKED_NETWORK", ip, self.path[:120])
            return 403, "Access denied: this PC's network is not allowed"
        if len(self.path) > MAX_URL:
            security_log("BLOCKED_LONG_URL", ip, str(len(self.path)))
            return 414, "Request URL too long"
        if not READ_LIMIT.allow(ip):
            security_log("RATE_LIMIT", ip, self.path[:120])
            return 429, "Too many requests - please wait a minute"
        if method in ("POST", "DELETE"):
            if not WRITE_LIMIT.allow(ip):
                security_log("WRITE_RATE_LIMIT", ip, self.path[:120])
                return 429, "Too many changes in one minute - please wait"
            if self.headers.get(CSRF_HEADER[0]) != CSRF_HEADER[1]:
                security_log("BLOCKED_CSRF", ip, self.path[:120])
                return 403, "Request blocked (missing application header)"
            origin = self.headers.get("Origin")
            if origin and urlparse(origin).netloc != self.headers.get("Host", ""):
                security_log("BLOCKED_ORIGIN", ip, origin[:120])
                return 403, "Request blocked (foreign origin)"
        return None

    def handle_any(self, method):
        ip = self.client_address[0]
        blocked = self.gate(method, ip)
        if blocked:
            return self.send_json({"error": blocked[1]}, blocked[0])
        u = urlparse(self.path)
        path = unquote(u.path)
        if path.startswith("/api/"):
            return self.handle_api(method, path, u.query, ip)
        if method not in ("GET", "HEAD"):
            return self.send_json({"error": "Not found"}, 404)
        return self.serve_static(path)

    def handle_api(self, method, path, query, ip):
        params = {k: v[0] for k, v in parse_qs(query).items()}
        for m, rx, admin, fn in ROUTES:
            if m != method:
                continue
            mt = rx.match(path)
            if not mt:
                continue
            try:
                token = self.headers.get("X-Admin-Token", "")
                if admin and not check_session(token, ip):
                    raise ApiError(401, "Admin login required (session expired or invalid)")
                ctx = {"params": params, "ip": ip, "token": token,
                       "body": self.body_json() if method in ("POST", "DELETE") else {}}
                res = fn(ctx, *mt.groups())
                if isinstance(res, tuple) and res and res[0] == "__raw__":
                    self.send_bytes(res[1], res[2], extra=res[3])
                else:
                    self.send_json(res)
            except ApiError as e:
                self.send_json({"error": e.msg}, e.code)
            except Exception as e:
                traceback.print_exc()                          # full detail only on the server console
                self.send_json({"error": "Server error (%s)" % type(e).__name__}, 500)
            return
        return self.send_json({"error": "Not found"}, 404)

    def serve_static(self, path):
        """Serve files from static/ only: no path escape (../), no hidden
        files, and only known file types."""
        if path in ("/", "/index.html"):
            path = "/index.html"
        elif path in ("/guide", "/guide/"):
            path = "/guide.html"
        fp = os.path.normpath(os.path.join(STATIC, path.lstrip("/\\")))
        name = os.path.basename(fp)
        if (not fp.startswith(STATIC + os.sep) or name.startswith(".")
                or os.path.splitext(fp)[1].lower() not in STATIC_EXT or not os.path.isfile(fp)):
            return self.send_json({"error": "Not found"}, 404)
        with open(fp, "rb") as f:
            body = f.read()
        self.send_bytes(body, MIME.get(os.path.splitext(fp)[1].lower(), "application/octet-stream"))

    def do_GET(self):
        self.handle_any("GET")

    def do_HEAD(self):
        self.handle_any("HEAD")

    def do_POST(self):
        self.handle_any("POST")

    def do_DELETE(self):
        self.handle_any("DELETE")


# =============================================================================
# 12. COMMAND LINE AND START-UP
# =============================================================================
def lan_ip():
    """Best guess of this PC's LAN address (only used for the start banner)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))      # no packet is actually sent
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "127.0.0.1"


def cmd_set_pin():
    """Interactive PIN change on the server PC (the PIN is never echoed)."""
    print("Set the MAPL admin PIN (min 6 characters, mix letters and numbers).")
    p1 = getpass.getpass("New PIN: ")
    p2 = getpass.getpass("Repeat PIN: ")
    if p1 != p2:
        sys.exit("PINs do not match - nothing changed.")
    if len(p1) < 6:
        sys.exit("PIN too short - nothing changed.")
    CFG["admin_pin_hash"] = hash_pin(p1)
    CFG["admin_pin"] = ""
    save_config(CFG)
    print("Admin PIN updated (stored as a hash). Restart the server if it is running.")


def main():
    global DEFAULT_PIN_IN_USE, HTTPS_ON
    ap = argparse.ArgumentParser(description="MAPL Digital Shift Communication server")
    ap.add_argument("--no-browser", action="store_true", help="do not open a browser window")
    ap.add_argument("--set-pin", action="store_true", help="set / change the admin PIN and exit")
    ap.add_argument("--seal", action="store_true", help="record program file fingerprints and exit")
    args = ap.parse_args()

    if args.set_pin:
        return cmd_set_pin()
    if args.seal:
        n = seal_files()
        print("Sealed %d program files into integrity.json." % n)
        return

    init_db()
    DEFAULT_PIN_IN_USE = ensure_pin_hashed()
    verify_integrity(report=False)

    port = int(CFG["port"])
    try:
        srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    except OSError as e:
        print("\n  ERROR: cannot start on port %s (%s)." % (port, e))
        print("  Another program may be using this port. Change \"port\" in config.json and start again.\n")
        sys.exit(1)
    srv.daemon_threads = True

    # Optional HTTPS: certificate + key issued by company IT
    cert, key = CFG.get("https_certfile"), CFG.get("https_keyfile")
    if cert and key:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(os.path.join(BASE, cert) if not os.path.isabs(cert) else cert,
                            os.path.join(BASE, key) if not os.path.isabs(key) else key)
        srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
        HTTPS_ON = True
    scheme = "https" if HTTPS_ON else "http"

    threading.Thread(target=background_loop, daemon=True).start()

    line = "=" * 72
    print(line)
    print("  MAPL - DIGITAL SHIFT COMMUNICATION SERVER  (v%s)" % APP_VERSION)
    print(line)
    print("  On this PC         : %s://localhost:%s" % (scheme, port))
    print("  From other PCs     : %s://%s:%s" % (scheme, lan_ip(), port))
    print("  Database           : %s" % DB_PATH)
    print("  Audit backups to   : %s  (every %s min)" % (BACKUP_DIR, CFG.get("backup_every_minutes", 60)))
    print("  Allowed networks   : %s" % ", ".join(str(n) for n in ALLOWED_NETS))
    print("  File integrity     : %s" % INTEGRITY["status"].upper())
    if DEFAULT_PIN_IN_USE:
        print("  !! WARNING: default admin PIN in use - run:  python server.py --set-pin")
    if INTEGRITY["status"] == "ALERT":
        print("  !! WARNING: program files differ from the sealed version - see Admin > Security")
    print(line)
    print("  KEEP THIS WINDOW OPEN (minimise it). Closing it stops the system.")
    print("  Press Ctrl+C to stop.")
    print(line)
    if not args.no_browser:
        try:
            import webbrowser
            webbrowser.open("%s://localhost:%s" % (scheme, port))
        except Exception:
            pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        print("\nStopping... taking a final backup.")
        do_backup()


if __name__ == "__main__":
    main()
