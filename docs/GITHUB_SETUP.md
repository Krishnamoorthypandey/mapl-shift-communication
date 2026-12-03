# Putting this project on GitHub

This guide shows how to upload the project to GitHub so that it can be reviewed, approved and version-controlled.

> **Before you start:** this is company software carrying the company name and logo. Check with your manager or IT whether it should go to a **private repository on your personal account** or to the **company GitHub organisation**. Always create the repository as **Private**.
> Production data is never uploaded: `.gitignore` already excludes `data/`, `audit_records/`, `config.json` and any certificates.

---

## Step 1 – Create the empty repository on GitHub

1. Sign in at <https://github.com>.
2. Click **+** (top right), then **New repository**.
3. Fill in:
   - **Owner:** your account, or the company organisation if you have one
   - **Repository name:** `mapl-shift-communication`
   - **Description:** `MAPL Digital Shift Communication System – shop-floor shift handover with read acknowledgement and QAMS control`
   - Visibility: **Private**
   - Leave **"Add a README" unticked**, because the project already has one.
4. Click **Create repository** and keep the page open. It shows the repository address, for example `https://github.com/<owner>/mapl-shift-communication.git`.

---

## Step 2 – Upload the files (choose ONE option)

### Option A – GitHub Desktop (easiest, no commands)
1. Install **GitHub Desktop** from <https://desktop.github.com> (ask IT if installs are blocked).
2. **File → Add local repository…** and choose the unzipped `mapl-shift-communication` folder.
   When it says *"This directory does not appear to be a Git repository"*, click **create a repository**, then **Create repository**.
3. In the bottom-left **Summary** box type `MAPL Shift Communication v1.1` and click **Commit to main**.
4. Click **Publish repository**, keep **"Keep this code private"** ticked, choose the owner, and click **Publish**.

### Option B – Git command line
Install Git for Windows from <https://git-scm.com>, open **Command Prompt** in the project folder, and run:

```bat
cd D:\mapl-shift-communication
git init
git config user.name  "Your Name"
git config user.email "your.name@mahindra.com"
git add .
git status
git commit -m "MAPL Digital Shift Communication v1.1"
git branch -M main
git remote add origin https://github.com/<owner>/mapl-shift-communication.git
git push -u origin main
```

Check the `git status` output before you commit: it must **not** list `data/`, `audit_records/` or `config.json`.

When asked to sign in, use the browser login window, or a **Personal Access Token** (GitHub → Settings → Developer settings → Personal access tokens) instead of your password.

### Option C – Upload in the browser (no software)
1. On the new empty repository page, click **"uploading an existing file"**.
2. Open the unzipped folder, select **everything inside it** (including the `static` and `docs` folders), and drag it into the browser window.
3. Type the commit message `MAPL Shift Communication v1.1` and click **Commit changes**.

> The browser upload hides files starting with a dot on some PCs. If `.gitignore` and `.gitattributes` are missing afterwards, use **Add file → Create new file**, name it `.gitignore`, and paste the content from the zip.

---

## Step 3 – Check the upload

On the repository page you should see `README.md` with the screenshots, plus `server.py`, `static/`, `docs/`, `SECURITY.md` and `CHANGELOG.md`.
Make sure there is **no** `data` folder, **no** `config.json` and **no** `.db` file.

## Step 4 – Mark the version for the proposal

1. Click **Releases → Create a new release**.
2. Under **Choose a tag**, type `v1.1` and click **Create new tag**.
3. Title: `v1.1 – Digital Shift Communication (proposal)`. In the description, paste the v1.1 section from `CHANGELOG.md`.
4. Click **Publish release**. GitHub creates a downloadable zip of exactly this version.

## Step 5 – Share with your head / reviewers

Open **Settings → Collaborators** (or **Manage access**), click **Add people**, and enter their GitHub username or email with the **Read** role.
Send them the repository link. The README shows what the system does, with screenshots.

---

## Later: making a change (QAMS-controlled)

1. Raise a DCR and get it approved.
2. Edit the files and test them on a test PC.
3. Run `python server.py --seal` to update `integrity.json`.
4. Add a section to `CHANGELOG.md`.
5. Commit and push:
   ```bat
   git add .
   git commit -m "v1.2: <short description of the change> (DCR-xxx)"
   git push
   ```
6. Create a new GitHub release, for example `v1.2`.
7. On the server PC: stop the server, replace the program files with the release files (**keep `data/` and `config.json`**), and start it again.
8. In the app, go to **Admin → QAMS Doc Control → Create New Revision**.

## Installing on the server PC from GitHub

- **Without Git:** on the release page, download **Source code (zip)** and unzip it to `D:\mapl-shift-communication`.
- **With Git:** run `git clone https://github.com/<owner>/mapl-shift-communication.git D:\mapl-shift-communication`.

Then follow the Quick start in `README.md`.
