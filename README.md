# MAPL – Digital Shift Communication System

**MAPL, Bengaluru** · internal shop-floor application · v1.1

This app replaces the paper shift-communication register. It covers all three shifts and every workcenter. It runs as a web page on the **plant network only**: there is no internet, no cloud, and nothing to install on shop-floor PCs.

**Live demo (starts empty, runs in your browser):** https://krishnamoorthypandey.github.io/mapl-shift-communication/  
Admin PIN in the demo: `demo`. The demo opens with the 16 workcenters and no entries; whatever you type is saved only in your own browser. Use **Clear demo** in the top strip to wipe it and start empty again.

![Welcome screen](docs/screenshots/welcome.png)

![Home screen](docs/screenshots/home.png)

---

## What it does

| Need | How the system handles it |
|---|---|
| Vertical sliding home page | Five full-screen sections slide up and down (mouse wheel, swipe, arrow keys or the markers on the right): Welcome, Open a workcenter, Today at a glance, Search past records, How it works. |
| Zoom into the material | Section backgrounds go one level deeper as you slide down: 01 surface finish (machined skin), 02 microstructure (alloy grains under a microscope), 03 crystal lattice, 04 unit cell (rotating 3D cube of atoms), 05 atom. Each level zooms in from a blur; a "Level NN" note shows the depth. |
| Animated craft in every section | Each section has its own line-drawn craft (airliner, helicopter, fighter, twin-turboprop transport, UAV) that draws itself, explodes into its named parts and reassembles, over a radar, rotor disk, dimension lines or flight path, on an isogrid lattice background. Work pages show the same crafts faintly in the corner. |
| One board for all shifts and workcenters | The "Open a workcenter" section has one search-and-select box: type a name or code (or tap to see the list) and open the workcenter. Each entry shows whether it is updated this shift. |
| Who is writing | The person types their **Employee ID** and the **name fills in automatically**. A new person adds themselves once, on the same screen. |
| No back-dating | **Date, time and shift are automatic**, taken from the server clock. A night shift is recorded under the date on which it started. |
| Proof that it was read | Every point has an **"I have read & understood" tick box**. Each reader ticks with their ID, and their name and time are stored. |
| Find any past day | **Search / History** filters by date or date range, workcenter, shift or keyword. Results can be printed, saved as PDF or downloaded as an Excel file (CSV). |
| Management view | **Daily Status** shows a workcenter × shift matrix: updated, not updated, and number of readers. |
| QAMS control | The **Doc No, Rev No and Rev Date** are always shown in the footer and on every printout. The **Revise** button issues the next revision, and the full revision history is kept. |
| Audit evidence | Entries can **never be edited or deleted**: corrections are added as updates, and a wrong entry is voided with a reason. Every action goes into the **Audit Trail**. A backup and a **readable CSV for each day** are written to a folder automatically. |
| Workcenters | The 16 MAPL workcenters (Routing Cell … RM Stores) are pre-loaded. Admin can **add, rename, remove (hide) or restore** workcenters. Their old records are always kept. |
| Security | Network allow-list, rate limiting, hashed admin PIN, brute-force lock-out, session tokens, CSRF protection, browser security headers and a **file tamper check**. See [SECURITY.md](SECURITY.md). |

![Workcenter screen](docs/screenshots/workcenter.png)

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
├── static/
│   ├── index.html         Page skeleton (no inline scripts)
│   ├── css/app.css        Corporate theme (Calibri; red, black, grey and white only; honeycomb)
│   ├── js/app.js          All screens and logic of the dashboard
│   ├── guide.html         Installation and user guide (opens from Help)
│   └── logo.png           Company logo shown in the header
├── docs/
│   ├── GITHUB_SETUP.md    How to put this project on GitHub
│   └── screenshots/       Images used in this README
├── README.md  SECURITY.md  CHANGELOG.md
├── .gitignore             Keeps data/, config.json, keys and backups out of Git
└── .gitattributes         Correct line endings for .bat / .sh files
```

These are created at runtime and are **never committed**: `data/` holds the live database and security log, `audit_records/` holds the backups and daily CSV files, and `config.json` holds the site settings.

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
5. In the app, go to **Admin → QAMS Doc Control → Create New Revision**.

Details are in [CHANGELOG.md](CHANGELOG.md).

---

*Developed and maintained by MAPL. Internal use only. Keep this repository **private**.*
