# Security – MAPL Digital Shift Communication

These protections are **built into the application** (defence in depth). They **add to** the company's antivirus, Windows Firewall and network security; they do not replace them. Keep the server PC under normal IT control: company antivirus, Windows updates and a domain account.

## 1. Protections built into `server.py`

| # | Protection | What it stops | Setting (`config.json`) |
|---|---|---|---|
| 1 | **Network allow-list** (application firewall) | Any PC outside the allowed networks gets *Access denied* | `allowed_networks` |
| 2 | **Rate limiting** per PC | Flooding, scripts or bots hammering the server (HTTP 429) | `rate_limit_per_minute`, `write_limit_per_minute` |
| 3 | **Admin PIN hashing** (PBKDF2-SHA256, 200 000 rounds, random salt) | Reading the PIN from the config file | `python server.py --set-pin` |
| 4 | **Brute-force lock-out** | Guessing the PIN: after 5 wrong tries the PC is locked for 15 minutes | `max_failed_logins`, `lockout_minutes` |
| 5 | **Admin session tokens** (256-bit random, tied to the PC's IP, idle timeout) | Re-use of a session from another PC, or a forgotten open session | `admin_session_minutes` |
| 6 | **CSRF protection** (custom header + Origin check on every write) | Another web page silently sending changes through a user's browser | – |
| 7 | **Security headers**: Content-Security-Policy, X-Frame-Options, nosniff, no-referrer | Injected scripts, click-jacking and data leaking to other sites | – |
| 8 | **Output escaping** in the browser + **parameterised SQL** | Cross-site scripting (XSS) and SQL injection | – |
| 9 | **Input limits**: 64 KB body, 2 048-character URL, 20 s socket timeout, control characters stripped | Oversized or slow-attack requests and junk data | – |
| 10 | **Static file guard**: only files in `static/`, only known types, no hidden files, no `../` | Reading `config.json`, the database or source code through the web | – |
| 11 | **CSV-injection guard** | Excel formulas hidden inside exported cells | – |
| 12 | **File integrity (tamper) check**: SHA-256 of every program file | Unapproved or malicious changes to `server.py` or the web files. Checked at start and every hour; alerts appear in the console, `data/security.log`, the Audit Trail and Admin → Security | `python server.py --seal` |
| 13 | **Audit trail + security log** | Undetected misuse. Every login, failed login, lock-out, change, revision and alert is recorded | – |
| 14 | **Optional HTTPS** (TLS 1.2+) | Eavesdropping on the network | `https_certfile`, `https_keyfile` |

> Re-sealing is possible **only on the server PC** (`--seal`), never from the browser. That way an attacker who gets the admin PIN still cannot hide a file change.

## 2. Hardening checklist at installation (IT + QA)

1. **Change the admin PIN** with `python server.py --set-pin`. Use at least 6 characters, mixing letters and numbers.
2. **Narrow the allowed networks** to the plant subnet only, for example:
   ```json
   "allowed_networks": ["127.0.0.0/8", "10.20.0.0/16"]
   ```
3. **Windows Firewall:** allow the port only from the plant subnet. Run this in an *Administrator* Command Prompt and change the subnet to match the plant:
   ```
   netsh advfirewall firewall add rule name="MAPL Shift Communication" dir=in action=allow protocol=TCP localport=8080 remoteip=10.20.0.0/16 profile=domain,private
   ```
4. **Folder permissions:** only IT/QA admins may modify `D:\mapl-shift-communication`. Operators never need access to this folder.
5. **Backups:** set `backup_dir` to the company file server that IT already backs up.
6. **Seal** the approved files: `python server.py --seal`. Admin → Security must show *Program files match the sealed version*.
7. **Optional HTTPS:** ask IT for a certificate for the server's name, put the files in the folder, set `https_certfile` / `https_keyfile`, and restart.
8. Keep the **company antivirus** active on the server PC. Do **not** add exclusions for this folder.

## 3. If Admin → Security shows a TAMPER ALERT

1. Check the **Audit Trail** and `data/security.log` for what changed and when.
2. If the change **was not approved**: stop the server, replace the program files with the official version from the GitHub release (keep `data/` and `config.json`), restart, and inform IT security.
3. If the change **was approved** (for example a new release): run `python server.py --seal` and record a QAMS revision.

## 4. Reporting a security problem

Report it to the system owner (QA) and the MAPL IT team. Do not open a public GitHub issue for security problems.
