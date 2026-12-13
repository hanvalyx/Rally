# Rally — live team quizzes

Rally is a self-hosted, collaborative live-quiz app for team-building events: build a quiz with
teammates, project it, and let everyone play from their phones — no player accounts needed.

- **Host** creates quizzes, uploads images for questions **and each answer option**, previews, publishes,
  launches a live game, controls pacing, and shows a leaderboard after **every** question and a final podium.
- **Collaborators** get a revocable, expiring **edit invite link**, then add/edit/reorder questions at the same time
  as others with live presence, autosave and conflict-safe saves. Edit access never grants hosting unless the
  invite role is *host*.
- **Players** join with a 6-digit PIN, the join URL or a QR code, pick a nickname, answer on their phone,
  and see their result, points and rank after each question. Refreshing or losing Wi-Fi rejoins automatically.

## Quick start (Windows PowerShell)

Requires **Node.js 24+** (built-in SQLite and TypeScript type stripping are used — no database server, no build
step for the server).

```powershell
npm install
```

```powershell
npm run seed
```

```powershell
npm run dev
```

Open http://localhost:5173 and sign in with the demo account:

| Account | Email | Password |
|---|---|---|
| Quiz owner / host | `host@demo.test` | `rally-demo-123` |
| Collaborator (editor) | `editor@demo.test` | `rally-demo-123` |

The seed creates **Team Kickoff Trivia** (10 questions: single choice, multiple select, true/false, a poll,
and image questions — one with an image on every answer option), already published, with the editor added
as a collaborator.

### Running an event on your laptop

```powershell
npm run build
```

```powershell
npm start
```

The server prints its LAN address (e.g. `http://10.0.0.12:3000`). Open **that** address on the host laptop —
the join link and QR code use the address the host is browsing from, so phones on the same network can reach it.
If phones can't connect, allow Node.js through Windows Firewall (Private networks) or see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — some office networks block device-to-device traffic.

### Moving to another computer

Unzipped the project on a new laptop? Follow [docs/NEW-COMPUTER-SETUP.md](docs/NEW-COMPUTER-SETUP.md): install Node.js and Git,
`npm install`, try it locally, push to your own GitHub, then deploy to Render.

### Hosting it online (phones on any network)

If phones can't reach your computer — corporate networks, Remote Desktop, guest Wi-Fi — deploy to Render with
the included `render.yaml` + `Dockerfile`: players then join at a public `https://…onrender.com` address from
mobile data or any Wi-Fi. Step-by-step (about 10 minutes, free plan available):
[docs/DEPLOYMENT.md → Deploy to Render](docs/DEPLOYMENT.md#option-2--deploy-to-render-public-https-address-phones-join-from-any-network).
On a public address set `SIGNUP_CODE` so only people you invite can create host/editor accounts.

## The demo flow (masterplan deliverable 7)

```powershell
npm run demo
```

Runs the complete flow against a fresh in-process server over real HTTP + WebSockets and prints each step:
owner creates a draft → creates an editor invite link → collaborator redeems it and uploads an image question
with option images (owner's editor receives it live) → owner publishes and launches → 5 players join by PIN →
they answer with varied timing → reveal → leaderboard after every question → final podium → results + CSV.
It also scans every message sent to phones/projector to prove no correct answer leaks before the reveal.

To try it by hand: sign in as the host in one browser, as the editor in a private window, open the quiz in both,
then press **Start live game** and join from your phone.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | API server (port 3000, auto-restart) + Vite dev server (port 5173, LAN-exposed) |
| `npm run build` | Production client build into `dist/client` |
| `npm start` | Production server on port 3000 (serves the built client) |
| `npm run seed` | Demo users + published demo quiz (`-- --reset` wipes the database first) |
| `npm test` | All automated tests (Vitest) |
| `npm run typecheck` | TypeScript check of the whole repo |
| `npm run demo` | Headless end-to-end demo of the full flow |
| `npm run loadtest -- --players 50` | Bot players play a full game; prints latency and consistency checks |
| `npm run purge -- --older-than-days 90` | Delete ended games older than N days with all their player data (`--dry-run` to preview) |

## How it works

| Piece | Choice |
|---|---|
| Server | One Node.js process: Express 5 (HTTP API) + Socket.IO 4 (realtime) |
| Database | SQLite via Node's built-in `node:sqlite` (WAL); SQL migrations in `server/db/migrations` |
| Images | Local disk behind a storage interface (S3-compatible storage is a drop-in later) |
| Client | React 19, React Router 7, Tailwind CSS 4, Vite 7 |
| Shared | `shared/` — types, zod validation, scoring formula, game state machine (used by client and server) |

Why not Next.js + Postgres (the masterplan's suggestion)? Live games need long-lived WebSocket
connections, which serverless functions can't hold, so a persistent Node server is required anyway. SQLite
and local storage make it run on any laptop with zero setup; Postgres, S3 and Redis are the documented scale path.

Full design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — roles and links, data model, API, realtime
protocol, game state machine, scoring, security baseline.

### Scoring

Correct answer: `points = round(base × (0.5 + 0.5 × time_remaining / question_duration))`, using **server**
timestamps only. Wrong or no answer: 0. Multiple-select needs the exact set. Polls are unscored. Example:
1000 points, 20 s question, answered with 10 s left → 750. Tied scores share a rank (1, 1, 3); ties are listed
alphabetically.

### Security highlights

Server-side authorization on every route and socket event; separate edit / host / play / projector links;
invite and reconnect tokens are random and stored only as SHA-256 hashes; CSRF header + Origin checks
(including WebSocket handshakes); scrypt passwords and httpOnly cookies; image type detected from file bytes
(SVG rejected), size and dimension limits; correct answers never sent to players before the reveal;
rate limits on login, invites, uploads and socket events, with NAT-friendly join limits (strict on PIN
guessing, generous for a whole office joining a live game); caps on live sessions per host and per server;
a per-account image storage quota; removed collaborators can't come back through an old invite link;
invite tokens redacted from logs (including inside `?next=` redirects).

All of this was put through an adversarial review: 44 confirmed findings (one critical — a malformed cookie
could crash the server) were fixed, independently re-verified, and covered by regression tests.

## Testing

`npm test` runs 300 automated tests: scoring, state machine, authorization/permissions, invites, conflict-safe
saves, collaboration broadcasts, uploads, the live game (late and duplicate answers, auto-lock, kicks, pause),
reconnection (including a full server restart mid-game), sessions/results/CSV, the end-to-end flow,
cross-cutting security checks (including abuse limits and a malformed-cookie crash regression), the SPA fallback, and client-side logic (editor sync engine, auth state, toasts, render checks).

Load test (`npm run loadtest -- --players 50`, in-process on a laptop): 50/50 players joined, 500/500 answers
accepted exactly once, answer acknowledgement p95 **1.8 ms**, state broadcast to all 50 phones p95 **4 ms**,
server memory ~120 MB, and player totals = answer points = score events. A 200-player run also passes.
(This measures server cost over loopback, not Wi-Fi latency.)

Manual checklist before an event: [docs/TEST-CHECKLIST.md](docs/TEST-CHECKLIST.md).

## Implemented vs. future

**Implemented (MVP + some P1):** accounts for hosts/editors; quiz library with duplicate/delete; editor with
autosave, drag + keyboard reorder, per-question timer and points, explanations, alt text; single choice,
multiple select, true/false, polls; question and per-option images; editor/host invite links with expiry, max
uses and revocation; collaborator removal; live presence and conflict prompts; publish snapshots (live games
are unaffected by later edits); PIN/URL/QR join; lobby with kick and join lock; countdown, timer, auto-lock;
reveal with answer distribution; leaderboard with rank movement after every question; pause/resume; end early;
podium; reconnect/rejoin; restart recovery; results page with per-question stats and CSV export; projector
display route.

**Not built yet (future):** ordering/matching/short-answer/word-cloud question types, team mode, random
question/option order, sound and music, autoplay pacing, AI question suggestions, themes, multilingual UI,
edit history/restore, email invitations, password reset, multi-instance scaling.

## Known limitations

- One server process: live game state, presence and rate limits are in memory. Run a single instance.
- No password reset or email sending yet.
- Players are anonymous: anyone with the PIN can join until the host locks joining.
- The UI has **not yet been checked in a real browser** — browser automation was blocked on the build machine, so
  screens were verified with server-side render tests and protocol replays against a real server. Do a real-device
  pass (desktop Chrome/Edge, iOS Safari, Android Chrome) with the manual checklist before the first event.

## Project layout

```text
shared/        types, constants, validation, scoring, state machine (client + server)
server/        Express app, auth, quizzes, invites, media, sessions, game engine, realtime namespaces
  db/          SQLite access, migrations, seed
client/        React app (Vite root)
  src/ui/      design-system components     src/game-ui/  stage / phone game visuals
  src/pages/   home, auth, dashboard, editor/*, game/*
tests/         Vitest suites (+ tests/editor for the client sync engine)
scripts/       demo, load test, PNG generator for seed images
docs/          ARCHITECTURE, DEPLOYMENT, TEST-CHECKLIST, MASTERPLAN (original brief)
```
