# Setting up Rally on a new computer

Use this when you unzip `Rally-project.zip` on another computer (for example your personal laptop).
The zip holds only the source code: no downloaded packages, no local database, no git history.
Quizzes created on the old computer are not included — the demo quiz is recreated in step 3.

Commands are for **Windows PowerShell**. On a Mac use the **Terminal** app; the commands are the same.

## 1. Install two free tools (one time only)

1. **Node.js 24 or newer** — go to https://nodejs.org, download the **LTS** installer, and run it with the default
   options.
2. **Git** — go to https://git-scm.com/downloads, download the Windows installer, and run it with the default
   options. (Mac: open Terminal and type `git --version`; if Git is missing, the Mac offers to install it.)

Check both worked: open a **new** PowerShell window and run each line. Node should say `v24` or higher.

```powershell
node --version
```

```powershell
git --version
```

## 2. Unzip the project

Right-click `Rally-project.zip` → **Extract All…** → pick a folder such as `C:\Projects` → **Extract**.
You get a folder named `rally`.

Avoid OneDrive, Dropbox or Google Drive folders: they try to sync thousands of package files and slow everything down.

## 3. Install and try it on this computer

Open the `rally` folder in File Explorer, click the address bar, type `powershell` and press **Enter**.
A PowerShell window opens in that folder. Run these one at a time:

```powershell
npm install
```

```powershell
npm run seed
```

```powershell
npm run dev
```

`npm install` takes about a minute. `npm run seed` creates the demo accounts and the *Team Kickoff Trivia* quiz.
`npm run dev` starts Rally and keeps running (stop it with **Ctrl+C**).

Open http://localhost:5173 and sign in with `host@demo.test` / `rally-demo-123`.

**Playing with phones on the same Wi-Fi:** the PowerShell window shows a line like
`Network: http://192.168.1.23:5173`. Open **that** address on the laptop for the host screen (not `localhost`),
start a game, and scan the QR code with phones connected to the **same Wi-Fi**. If Windows asks whether Node.js may
use the network, tick **Private networks** and click **Allow**. Public Wi-Fi (cafés, hotels) often blocks this; a
phone hotspot or home Wi-Fi works.

## 4. Put it on your personal GitHub (needed for online hosting)

Tell Git who you are — use your **personal** name and email (one time on this computer):

```powershell
git config --global user.name "Your Name"
```

```powershell
git config --global user.email "you@example.com"
```

Tip: on github.com, **Settings → Emails → Keep my email addresses private** shows a `…@users.noreply.github.com`
address you can use above instead of your real email.

On github.com click **New repository**: give it a name (e.g. `rally`), choose **Private**, leave README, .gitignore
and license **off**, keep the hash algorithm on **SHA-1**, and click **Create repository**. Copy the URL it shows.

Back in PowerShell, in the `rally` folder (press **Ctrl+C** first if Rally is still running):

```powershell
git init -b main
```

```powershell
git add -A
```

```powershell
git commit -m "Rally live quiz"
```

Replace the URL in the next line with the one GitHub showed you:

```powershell
git remote add origin https://github.com/your-name/rally.git
```

```powershell
git push -u origin main
```

A browser window may ask you to sign in to GitHub — approve it. Refresh the repository page: your files are there.

After you change anything later: `git add -A`, then `git commit -m "what changed"`, then `git push`.

## 5. Put it online with Render (phones join from anywhere)

Follow **docs/DEPLOYMENT.md → "Option 2 — Deploy to Render"**, starting at step 2 (you just did step 1):

1. Sign up at https://render.com with your personal GitHub account.
2. **New → Blueprint** → **Connect** next to your `rally` repository → type a Blueprint name (e.g. `rally`).
3. Fill in `SIGNUP_CODE` (a phrase for co-editors), `BOOTSTRAP_OWNER_EMAIL` and `BOOTSTRAP_OWNER_PASSWORD` (your
   login on the hosted site — a new password, 8+ characters).
4. Click **Deploy Blueprint** and wait for `Rally server listening` in the Logs.
5. Open your `https://….onrender.com` address, sign in, open *Team Kickoff Trivia*, press **Start live game**, and
   scan the QR code — on mobile data or any Wi-Fi.

Free plan reminder: it sleeps after 15 minutes without visitors and forgets quizzes you built when it does (your
login and the demo quiz come back). For real events switch to the Starter plan with a disk — see DEPLOYMENT.md.
