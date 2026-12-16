# Deployment & operations

Rally is a single persistent Node.js process (HTTP + WebSockets + SQLite + image files on disk).
It **cannot** run on pure serverless functions (they can't hold WebSocket connections).

## Option 1 — Run it on a laptop for an event (simplest)

1. Put the laptop and the players' phones on the same Wi-Fi (or the laptop on the office LAN).
2. `npm ci && npm run build && npm start` (or `npm ci && npm run build:start`)
3. The server prints its LAN URLs, e.g. `http://10.0.0.12:3000`. Open **that** address (not `localhost`)
   on the host laptop so the join link and QR code point at an address phones can reach.
   It also logs which client build it serves (`serving client build` with the build time) and warns when
   `dist/client` is missing or older than the sources in `client/` — rebuild with `npm run build` if so.
4. If phones can't connect: allow Node.js through Windows Defender Firewall for Private networks,
   or ask IT — many corporate guest/office networks isolate devices from each other ("client isolation").
   In that case use Option 2 (Render) — phones then join over the internet instead of your local network.

## Option 2 — Deploy to Render (public HTTPS address, phones join from any network)

Use this when phones can't reach your computer (corporate networks, Remote Desktop, guest Wi-Fi) or for any
real event: players open a normal `https://` address on mobile data or any Wi-Fi. The repository contains a
`Dockerfile` and a Render Blueprint (`render.yaml`), so there is nothing to configure by hand.

1. **Put the code on GitHub.** On github.com create a new, **empty** repository (private is fine; don't add a
   README or licence). Then, in this project folder (everything is already committed):

   ```powershell
   git remote add origin https://github.com/<your-account>/<repo-name>.git
   ```

   ```powershell
   git push -u origin main
   ```

   `.gitignore` keeps your local database (`data/`, with password hashes), `.env`, `dist/` and `node_modules/`
   out of the repository. If you change code later, commit it (`git add -A`, `git commit -m "…"`) and `git push`.
2. **Create a Render account** at https://render.com (signing in with GitHub is easiest). The free plan needs no card.
3. In Render choose **New → Blueprint** and connect GitHub. For a private repository, let Render's GitHub app access
   it (Render shows a "Configure account" link if the repository is missing). Click **Connect** next to the
   repository, type a **Blueprint name** (e.g. `rally`) and keep the branch `main`. Render reads `render.yaml`.
4. Fill in the values it asks for:
   - `SIGNUP_CODE` — a phrase you share only with co-editors; nobody can create an account without it.
   - `BOOTSTRAP_OWNER_EMAIL` / `BOOTSTRAP_OWNER_PASSWORD` — **your** login on the hosted site (use a new
     password, 8+ characters). Whenever the database is empty, Rally creates this account plus the published
     *Team Kickoff Trivia* demo quiz. Once any account exists it does nothing.
5. Click **Deploy Blueprint**. The first build takes a few minutes; the service **Logs** show `Rally server listening` when
   it's ready.
6. Open the address Render shows (e.g. `https://rally-xxxx.onrender.com`), sign in with the bootstrap email and
   password, open the quiz, press **Start live game**, and scan the QR code with a phone.
7. To bring in co-editors, send them an invite link from **Share** *and* the sign-up code.

Updating: push to the repository's default branch and Render redeploys automatically.

**Free plan limits — read before an event**

- It **sleeps after 15 minutes** without visitors; the next visit takes about a minute. Open the site a few
  minutes before you start.
- Its disk is **wiped on every sleep, restart and deploy**: accounts, quizzes you built and images are lost (the
  bootstrap brings back your login and the demo quiz only). A game in progress would also be lost if it slept.
- For real use switch to a paid instance and add a disk: in `render.yaml` set `plan: starter` and uncomment the
  `disk` block (mounted at `/data`, 1 GB is plenty), then commit and push — Render applies it. Starter is about
  US $7/month plus $0.25/GB for the disk (check Render's pricing page for current numbers).
- Change the plan, the disk and fixed settings (`TRUST_PROXY`, `CLIENT_IP_HEADER`, `BOOTSTRAP_OWNER_NAME`) in
  `render.yaml`, **not** in the dashboard: Render re-applies `render.yaml` on every push and undoes dashboard edits
  to them. The secrets you typed in step 4 (`SIGNUP_CODE`, `BOOTSTRAP_OWNER_*`) live only in the dashboard
  (Environment tab) and are safe to change there.

## Option 3 — Any other container host or VM

The `Dockerfile` works anywhere that runs a long-lived container with a persistent volume (Railway + Volume,
Fly.io + Volume, a VM with Docker and a local disk). Keep `DATABASE_PATH` on **local or block storage**: SQLite's
WAL mode does not work on network file shares (SMB/NFS such as Azure Files, which Azure App Service uses for mounted
storage) — expect "database is locked" errors or corruption there.

```bash
docker build -t rally .
docker run -d -p 3000:3000 -v rally-data:/data   -e PUBLIC_URL=https://quiz.example.com -e TRUST_PROXY=1 -e SIGNUP_CODE=choose-one rally
```

Without Docker, on any machine with Node 24+:

```bash
npm ci && npm run build
export DATABASE_PATH=/data/rally.db UPLOAD_DIR=/data/uploads
export PUBLIC_URL=https://quiz.example.com   # https turns on Secure cookies
export TRUST_PROXY=1                          # only when behind an HTTPS proxy / load balancer
export SIGNUP_CODE=choose-one                 # recommended on any public address
npm start
```

Rules for every host:

- Run exactly **one** instance (in-memory game state + SQLite). Disable autoscaling to >1.
- The platform's proxy must allow WebSocket upgrades on `/socket.io/` (the client falls back to long-polling if not).
- Health check: `GET /api/health`.
- Render (`RENDER_EXTERNAL_URL`) and Railway (`RAILWAY_PUBLIC_DOMAIN`) public addresses are detected automatically
  for join links and QR codes; elsewhere set `PUBLIC_URL`.
- Rate limits are per visitor IP. Behind a single proxy `TRUST_PROXY=1` is right. Behind a multi-hop edge, set
  `CLIENT_IP_HEADER` to the header the edge sets with the real client address (`cf-connecting-ip` for Cloudflare,
  which is what Render uses — `render.yaml` already does this) — but only if **all** traffic passes through that
  edge, otherwise clients could forge it. Never raise `TRUST_PROXY` above the real number of proxies: clients could
  then spoof their address and bypass the limits.
- Back up `DATABASE_PATH` (and its `-wal` file) plus `UPLOAD_DIR`. With the server stopped, a file copy is a
  consistent backup; while running use `sqlite3 rally.db ".backup backup.db"` (the `sqlite3` CLI is not
  installed on Windows by default — stop the server and copy the files instead).
- `.dockerignore` keeps `node_modules`, `data/` (your local database with emails and password hashes, and
  uploads), `dist/`, `.env` and scratch folders out of the image. `npm prune --omit=dev` in the image is safe
  because the server runs `.ts` via Node's built-in type stripping.

## Environment variables

See `.env.example` (it lists every variable `server/config.ts` reads). Important in production: `PUBLIC_URL`
(an `https://` URL turns on Secure cookies, HSTS and upgrade-insecure-requests unless `COOKIE_SECURE` says
otherwise), `TRUST_PROXY=1` behind a platform proxy, persistent `DATABASE_PATH` / `UPLOAD_DIR`, and
`MEDIA_QUOTA_BYTES` (per-account image storage, default 1 GB). Never set `DISABLE_RATE_LIMIT` in production.

`DEFAULT_THEME` (`auto` | `classic` | `christmas`, default `auto`) is the look for visitors who never used the theme
switcher; `auto` shows the Christmas look from 1 December to 6 January (by each visitor's own date) and the classic
look otherwise. Set `classic` to switch the seasonal look off site-wide, or `christmas` to force it. A live game
always keeps the theme the host had when starting it, on every screen and phone in that game (also across restarts).
An unknown value falls back to `auto` with a warning in the log.

In development, `npm run dev` proxies the Vite dev server to `API_TARGET`, or `http://localhost:$PORT` when unset,
so changing `PORT` in `.env` moves both sides together.

## Operational notes

- **Logs**: one JSON line per HTTP request and per notable event on stdout. Invite tokens are redacted wherever
  they appear in the URL (`/invite/…`, `/api/invites/…`, and percent-encoded in `?next=` after a sign-in
  redirect); passwords, cookies and tokens are never logged. A crash caused by a bug is logged as
  `uncaught exception` / `unhandled promise rejection` before the process exits with code 1 — run it under a
  supervisor (systemd, Docker `--restart`, the platform) so it comes straight back; live games resume on boot.
- **Session expiry**: live sessions idle longer than `SESSION_IDLE_HOURS` are expired and their PIN released.
- **Restarts**: active sessions are restored from the database on boot; players reconnect automatically with
  their stored token and keep their score. A question that was open when the server died keeps running until its
  original deadline (it closes immediately if the deadline passed while the server was down); a countdown restarts
  from the beginning; lobby, reveal, leaderboard and paused games wait for the host. Never-started lobbies older than
  about 2 hours are expired instead of restored.
- **Image storage**: images are never deleted automatically (not even with their quiz). Each account may store
  up to `MEDIA_QUOTA_BYTES` of images, counting uploads and the copies made by duplicating a quiz
  (`413 quota_exceeded` beyond that); duplicating is also limited to 10 copies per 10 minutes per account.
  Because the files stay on disk, deleting a quiz does not give its images' bytes back to the account: an
  account that hits the quota needs the operator to raise `MEDIA_QUOTA_BYTES`.
- **Data retention**: player nicknames/answers are kept with session results. To purge old games and all of their
  player data (players, answers, score events), on any OS and even while the server runs:

  ```bash
  npm run purge -- --older-than-days 90 --dry-run   # show what would be deleted
  npm run purge -- --older-than-days 90
  ```

  Live sessions are never touched. If you use the `sqlite3` CLI instead, foreign keys are **off** by default
  in every new `sqlite3` connection, so a bare `DELETE FROM game_sessions` would leave nicknames behind as
  orphans. Turn them on in the same session first:

  ```sql
  PRAGMA foreign_keys = ON;
  DELETE FROM game_sessions WHERE status <> 'active' AND ended_at < <epoch-ms>;
  ```
- **Capacity**: designed and load-tested for 50 players per session (see README for measured numbers);
  hard cap 200 per session.

## Scaling path (not built)

1. Postgres instead of SQLite (SQL is portable; replace `server/db/db.ts` helpers with `pg`).
2. S3-compatible storage implementing `MediaStorage` (`server/media/storage.ts`).
3. Multiple instances: `@socket.io/redis-adapter`, sticky sessions, and route each live session to the node that
   owns it (or move session state into Redis); Redis-backed rate limiter.
4. CDN in front of `/media/*` (keys are immutable).
