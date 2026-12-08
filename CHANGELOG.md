# Changelog

All notable changes to this project. A change to the program files needs a DCR, a re-seal (`python server.py --seal`) and a QAMS revision in the app.

## [2.0] – 2026-12-08
### Changed
- **Shift handover is now the main screen.** Select workcenter and employee, then: previous shift communication first (left) with *Read & understood* tick boxes, *Select all* and *Confirm*; entries written this shift (right) with **+ Write Communication**. If the previous shift wrote nothing, the last earlier communication is shown.
- **Only the communication text is entered.** Category, priority, status, action-by and target date are removed from the entry.
- **Plain industrial look:** grey background, white panels, one calm blue for actions, colour only for status. Vertical sliding home page, aircraft drawings, radar and lattice backgrounds removed; the opening logo screen (jet under the Mahindra Aerospace logo) is kept.
- **SAP Fiori (SAP BTP) style popups:** dialogs with footer toolbar, value-help lists with search for workcenter and employee, *New Employee* and *New Shift Communication* popups, message boxes for confirm / delete, message toast.
- Standard industrial wording throughout (Shift Handover, Records, Shift Status, Employees, Document Control). Count lines such as "0 of 16 workcenters updated" removed.
- Menu: Shift Handover · Records · Shift Status · Admin · Help.

### Added
- **Edit and delete** of entries: by the writer until the entry is read, by Admin at any time. Old text kept in the new `comm_changes` table (change log); deleted entries are hidden, never erased.
- **Excel download** (`.xlsx`): search result or **all records**, with sheets *Shift Communication* and *Change Log* and the QAMS header.
- **Late handover:** in the first minutes of a shift (Admin → Shift Timings, default 30) the writer chooses the shift that just ended or the current shift.
- Employees: choose name from a list, admin **Delete** for employees without records.
- Employee ID on a shared PC is cleared after 15 minutes without use.
- Database upgrade from v1.1 runs automatically on start.

### Removed
- Remarks / status updates and *Void* (replaced by edit / delete with change log). Old v1.1 voided entries are treated as deleted.

## [1.1] – 2026-12-03
### Added
- **Vertical sliding home page:** five full-screen sections (Welcome, Open a workcenter, Today at a glance, Search past records, How it works) that slide with the mouse wheel, a swipe, arrow / Page keys or the side markers; each section animates in when shown. Built on CSS scroll-snap, no extra library.
- **A different craft in every section:** helicopter (rotor spinning, rotor-disk backdrop) on Open a workcenter, delta-wing fighter (radar sweep, target brackets) on Today, twin-turboprop transport (props turning, span and length dimension lines) on Search records, and a UAV (moving flight path with waypoints) on How it works; each draws itself, explodes into named parts and reassembles. Sections are text-left / craft-right; on phones the craft sits faintly behind the text. Work pages (workcenter, history, daily status, admin) show their craft faintly in the corner, on the light lattice background.
- **Logo reveal:** once per browser session a jet flies across and unveils the Mahindra Aerospace logo with a red trail, then a red wipe opens the first section (tap to skip). The welcome section shows an aircraft structure that draws itself as one unit, then explodes into its parts (nose, wings, engines, tailplanes, tail cone) with 14 part names, reassembles and repeats, over a radar with a rotating sweep and blips; the background is an endlessly drifting isogrid lattice (aerospace / defence panel rib pattern).
- **Online demo mode** (GitHub Pages): the dashboard runs in the browser and starts empty, so entries can be made live during a demonstration; **Clear demo** wipes them. The plant server is unaffected.
- **Security layer:** network allow-list, rate limiting, PBKDF2-hashed admin PIN (`--set-pin`), brute-force lock-out, IP-bound admin session tokens, CSRF protection, Content-Security-Policy and other security headers, request size and time limits, static file guard, optional HTTPS.
- **File integrity (tamper) check** with `--seal`, plus a new **Admin → Security** tab showing alerts, protections and the security log.
- `config.example.json`. The live `config.json` is now created automatically and kept out of Git.
- GitHub repository files: README, SECURITY, CHANGELOG, `docs/GITHUB_SETUP.md`, `.gitignore`, `.gitattributes`.
- Full code comments in `server.py`, `app.js` and `app.css`.

### Changed
- Flat corporate style: square corners, plain-text labels (no badges or pills), sentence-case lead-in lines above uppercase headlines, text links with an arrow, workcenter tiles with a corner arrow.
- Corporate look: black menu, banners, section headers and footer; white working areas; colours limited to red, black, grey and white (red = needs attention, black = done); light-red switch blocks (selected priority, active tab, current shift); honeycomb pattern and red diagonal accent.
- The 16 MAPL workcenters are pre-loaded: Routing Cell, Laser Cutting Cell, Press Brake Cell, Hand Dressing Cell, Manual Deburring & Trimming, Heat Treatment Cell, Stretch Forming Center, Machine Shop, Assembly, Paint Booth, Flat Pattern Inspection, Forming Inspection, NDT Inspection, Assembly Inspection, Stores, RM Stores.
- Home screen: one "Open a workcenter" search-and-select box instead of a grid of tiles, with this shift's status per workcenter and an "Add new workcenter" link.
- Shifts are named **Shift 1 (06:00–14:00), Shift 2 (14:00–22:00) and Shift 3 (22:00–06:00)**. Timings can be edited in Admin.
- Clean official text interface: no emojis or icon symbols.
- Font changed to **Calibri**. All small text is now bold and darker for readability on the shop floor.
- The frontend is split into `index.html`, `css/app.css` and `js/app.js`, with no inline scripts.
- Company name shown as **MAPL** throughout

## [1.0] – 2026-12-03
### Added
- First version: workcenter dashboard, Employee-ID auto name, add new user, automatic date/time/shift, read & understood ticks, search any past date, daily status matrix, admin (workcenters, users, shifts, categories), QAMS doc number and revision history, audit trail, automatic backups and daily CSV records.
