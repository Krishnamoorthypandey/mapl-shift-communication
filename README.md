# MAPL – Digital Shift Communication System

**MAPL, Bengaluru** · internal shop-floor application · v2.0

This app replaces the paper shift-communication register for all three shifts and every workcenter. It runs as a web page on the **plant network only**: no internet, no cloud, nothing to install on shop-floor PCs.

**Live demo (starts empty, runs in your browser):** https://krishnamoorthypandey.github.io/mapl-shift-communication/  
Admin PIN in the demo: `demo`. Entries are saved only in your own browser; **Clear demo** in the top bar wipes them.

![Shift handover screen](docs/screenshots/handover.png)

---

## How it works

| Step | What happens |
|---|---|
| **End of shift** | Select the **workcenter** (value-help popup with search), enter the **Employee ID** or choose the name, click **+ Write Communication** and type the communication. Only the text is needed: no category, priority or type. |
| **Start of next shift** | The incoming person selects the same workcenter. The **previous shift communication is shown first**, each entry with a **Read & understood** tick box. Tick (or *Select all*) and **Confirm**: name and time are stored. Same for every shift. |
| **Automatic date, time, shift** | Taken from the server clock, so nobody can back-date. Shift 3 (22:00–06:00) is recorded under the date it started. In the first 30 minutes of a shift the writer chooses whether the entry is from the shift that just ended or the current one (late handover). |
| **Edit / delete** | The writer can edit or delete their own entry until the next shift has read it. Admin can edit or delete any entry. The old text is always kept in the change log. |
| **Records + Excel** | Search by date range, workcenter, shift or word. **Download Excel** (search result) or **Download all records (Excel)**: a real `.xlsx` with the sheets *Shift Communication* and *Change Log*. Print / save as PDF. |
| **Shift status** | Workcenter × shift view for any date: written and read / written, not read / not written. |
| **Admin** | Add, edit, remove, restore or delete **workcenters** and **employees**; shift timings and late-handover time; QAMS document control with revision history; audit trail; backup; security. |
| **QAMS control** | Doc No, Rev No and Rev Date on every screen and printout. |
| **Security** | Network allow-list, rate limiting, hashed admin PIN, lock-out, session tokens, CSRF protection, security headers and a file tamper check. See [SECURITY.md](SECURITY.md). |

**Screen style:** plain industrial look (grey background, white panels, one calm blue for actions; colour used only for status). Popups follow the SAP Fiori (SAP BTP app) pattern: title bar, content, footer toolbar with the main button and Cancel; value-help lists with search; message box for confirmations; message toast at the bottom. The only animation is the short opening screen with the Mahindra Aerospace logo (once per browser session, tap to skip).

![Opening screen](docs/screenshots/opening.png)

![New shift communication popup](docs/screenshots/write-popup.png)

![Records with Excel download](docs/screenshots/records.png)

---

## Quick start (server PC)

1. Install **Python 3.8 or newer** on one PC that stays on 24×7. That is the only software needed.
2. Copy or clone this folder to, for example, `D:\mapl-shift-communication`.
3. Double-click **`START_SERVER.bat`**. On the first start it creates `config.json`.
4. Set a private admin PIN:
   ```
   python server.py --set-pin
   ```
5. Seal the approved files so that the tamper check is active:
   ```
   python server.py --seal
   ```
6. On every shop-floor PC, open `http://<server-PC-IP>:8080` and bookmark it.

The full installation and user guide is in **`static/guide.html`**; it also opens from the **Help** button in the app. To publish this project to GitHub, see **[docs/GITHUB_SETUP.md](docs/GITHUB_SETUP.md)**.

---

## Project structure

```
mapl-shift-communication/
├── server.py              Web server + JSON API + database + backup + security layer
├── START_SERVER.bat       Windows launcher (double-click)
├── start_server.sh        Linux launcher
├── config.example.json    Settings template (copied to config.json on first start)
├── integrity.json         Sealed SHA-256 fingerprints of the program files
├── index.html             Start page of the online demo (GitHub Pages)
├── static/
│   ├── index.html         Page skeleton + opening screen (no inline scripts)
│   ├── css/app.css        Screen style (Calibri; grey / white / blue; Fiori-style popups)
│   ├── js/app.js          All screens and logic
│   ├── js/xlsx.js         Small Excel (.xlsx) writer, no external library
│   ├── js/demo.js         Online demo mode (only on github.io / file:// / ?demo)
│   ├── guide.html         Installation and user guide (opens from Help)
│   └── logo.png           Company logo
├── docs/
│   ├── GITHUB_SETUP.md    How to put this project on GitHub
│   └── screenshots/       Images used in this README
├── README.md  SECURITY.md  CHANGELOG.md
├── .gitignore             Keeps data/, config.json, keys and backups out of Git
└── .gitattributes         Correct line endings for .bat / .sh files
```

These are created at runtime and are **never committed**: `data/` holds the live database and security log, `audit_records/` holds the backups and daily CSV files, and `config.json` holds the site settings.

**Upgrading from v1.1:** copy the new files over the old ones and keep `data/` and `config.json`. On start the database gets the new edit / delete columns automatically; all old records stay. Then run `python server.py --seal`.

---

## Technology

- **Backend:** Python 3 standard library only (`http.server`, `sqlite3`, `hashlib`, `ssl` …). No pip packages and no internet.
- **Database:** SQLite, a single file, in WAL mode, with an online backup every hour.
- **Frontend:** plain HTML, CSS and JavaScript, with no external libraries or CDNs. It works fully offline.
- **Font:** Calibri, which is already on company Windows PCs.

## Configuration (`config.json`)

| Key | Default | Meaning |
|---|---|---|
| `port` | 8080 | Web port |
| `backup_dir` | `audit_records` | Backup / audit folder. Point it to the file server, e.g. `//MAPL-FS01/Quality/ShiftComm_Audit` |
| `backup_every_minutes` | 60 | How often the automatic backup runs |
| `allowed_networks` | private LAN ranges | Only these networks can open the app. Narrow this to the plant subnet. |
| `rate_limit_per_minute` / `write_limit_per_minute` | 600 / 60 | Maximum requests per PC per minute |
| `max_failed_logins` / `lockout_minutes` | 5 / 15 | Brute-force protection for the admin PIN |
| `admin_session_minutes` | 30 | Admin is logged out after this idle time |
| `https_certfile` / `https_keyfile` | empty | Certificate files from IT; filling these enables HTTPS |

## Changing the software

Any change to the program files is a **QAMS-controlled change**:

1. Raise a DCR and get it approved.
2. Make and test the change.
3. Run `python server.py --seal`.
4. Commit and push to GitHub.
5. In the app, go to **Admin → Document Control → Issue new revision**.

Details are in [CHANGELOG.md](CHANGELOG.md).

---

*Developed and maintained by MAPL. Internal use only. Keep this repository **private**.*
