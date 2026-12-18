# Rally — Architecture & Build Contract

Rally is a collaborative live-quiz platform for team-building events (genre: real-time classroom/party quiz).
This document is the **contract** all modules are built against. Types live in `shared/types.ts`;
limits in `shared/constants.ts`; validation in `shared/validation.ts`; scoring in `shared/scoring.ts`;
the state machine in `shared/machine.ts`. When this doc and those files disagree, the files win.

## 1. Stack and trade-offs

| Concern | Choice | Why / trade-off |
|---|---|---|
| Language | TypeScript everywhere | Server runs `.ts` directly via Node ≥24 type stripping (no build step). Erasable syntax only: **no enums, namespaces, parameter properties**; relative imports **must include `.ts`/`.tsx`**; use `import type` for types. |
| Server | Express 5 + Socket.IO 4 in one persistent Node process | Live games need long-lived WebSockets; serverless handlers can't hold them. One process = simple ops for ≤200 players/session. |
| DB | SQLite via built-in `node:sqlite` (WAL) | Zero native deps, zero setup on Windows. SQL is kept portable; Postgres is the documented scale path. API: `db.prepare(sql).get/all/run(...)`; helpers `one/all/run/tx` in `server/db/db.ts`. `tx()` is synchronous — never `await` inside it. |
| Images | Local disk behind `MediaStorage` interface (`server/media/storage.ts`) | Swap for S3-compatible storage when running >1 instance. |
| Client | React 19 + React Router 7 + Tailwind CSS 4 (Vite 7) | SPA served by Express in production; Vite dev server proxies `/api`, `/media`, `/socket.io`. |
| Auth | Email + password (scrypt) with httpOnly cookie sessions | Self-contained (no external IdP needed on a corporate laptop). Players never need accounts. |
| Validation | zod 4 schemas shared by client & server | |
| Tests | Vitest (node env) + socket.io-client integration tests | |

Scaling path (documented, not built): Postgres; `@socket.io/redis-adapter` + sticky sessions; session ownership per node (route `/game` by sessionId); S3 storage; Redis rate limiter.

## 2. Roles and links

| Role | How | Can |
|---|---|---|
| Owner | signed in, `quizzes.owner_id` | everything on the quiz |
| Host collaborator | signed in, redeemed a `host` invite | view/edit/duplicate/publish/launch |
| Editor collaborator | signed in, redeemed an `editor` invite | view/edit/duplicate |
| Session host | the user who created the session (`game_sessions.host_id`) | control that live session |
| Player | anyone with the PIN / join URL + nickname | answer, see own result + top 5 |
| Display | anyone with the display URL (unguessable session UUID) | read-only projector view (never sees correct answers before reveal) |

Capability matrix: `server/quizzes/permissions.ts` (single source of truth). No access → **404**; role lacks capability → **403**.

Separate URLs — never one universal link:
- Edit: `/quiz/:quizId/edit` (signed-in collaborator) · Invite: `/invite/:token` (redeem after sign-in + explicit confirm)
- Host control: `/host/session/:sessionId` (signed-in session host only)
- Play: `/join/:pin` (+ QR code) · Projector: `/display/:sessionId`

Invite tokens: 32 random bytes (base64url), stored as SHA-256, optional expiry (default 72h) and max uses, revocable. Revoking an invite stops new redemptions; removing a collaborator revokes their access immediately (and kicks their editor sockets). Paths containing invite tokens are redacted in logs; `Referrer-Policy: no-referrer`.

## 3. Data model

See `server/db/migrations/001_init.sql`. Key rules:
- Quiz status is derived: `draft` if `published_version IS NULL`, else `published`; `has_unpublished_changes` flips to 1 on any content edit and to 0 on publish.
- Quizzes are **soft-deleted** (`deleted_at`) so snapshots, sessions and media referenced by past games stay valid.
- `questions.position` is 0..n-1, contiguous. `options` PK is `(question_id, id)`; option ids are client-generated UUIDs.
- Revisions: `quizzes.meta_revision` (title/description), `quizzes.structure_revision` (add/delete/reorder/duplicate), `questions.revision` (per-question content). Every successful write increments the relevant revision.
- Media: an `image_key` on a question/option must reference a `media` row **with the same `quiz_id`** (upload ownership). Unknown/foreign keys → 400.
- Snapshots are immutable JSON (`QuizSnapshot`). Sessions reference a snapshot; edits to the draft never affect running games.
- `answers` unique `(session_id, player_id, question_index)`; `score_events` unique per player per question; active PIN unique (partial index).
- `game_sessions.theme` (migration `004_session_theme.sql`): `classic` | `christmas` (CHECK), fixed when the game is created; rows from before the migration are `classic` (the only look that existed then). See §9 "Themes".
- Migration `005_image_display_partial_credit.sql` (additive, every existing row preserved): `questions.image_display` (JSON `ImageDisplay`, NULL = the original look), `answers.accuracy` (0–1; NULL for polls and for answers recorded before partial credit — `is_correct` says which), `score_events.reason` also allows `partial` (table rebuilt with all rows copied).
- Migration `006_christmas_cast.sql` (additive): `cast_members` — one row per (host account, slot 1 \| 2) of the Christmas cast (§5 "Christmas cast"); no row = that slot's defaults.
- **Migrations are append-only.** `migrate()` skips any file name already recorded in `schema_migrations`, so editing a file that has been applied anywhere (a developer's `data/rally.db`, Render) never reaches that database and its schema silently drifts from fresh installs. Treat every existing file — 005 included — as frozen; put further schema changes in a new `006_*.sql`.

## 4. Security baseline (all modules)

- Every mutating `/api` request needs header `X-Requested-With: rally` (enforced globally by `csrfGuard`; the client `api.ts` sends it). Socket handshakes are Origin-checked.
- Validate every body with the shared zod schemas via `parseBody(schema, req.body)` (throws 400 with details).
- Authorize every route: `currentUser(req)` (401) then `requireQuizCapability(db, user.id, quizId, cap)`.
- Throw `HttpError` helpers from `server/lib/http.ts`; never `res.status(500)` by hand.
- Never log tokens, passwords, cookies. Never return `password_hash`, `token_hash`, `reconnect_token_hash`.
- Rate limits (in-memory, per IP unless noted): register 5/10min, login 10/min, invite redeem 20/min, invite create 30/hour per user, media upload 60/10min per user, Christmas cast writes 30/10min per user, socket events 30/sec per socket (drop excess). PIN lookups and player joins use the NAT-friendly policy in §8 "Joining and rate limits"; session creation, duplication and per-account media quota limits are described in §5 and docs/DEPLOYMENT.md.
- Uploads: max `MAX_UPLOAD_BYTES` (5 MB); accept PNG/JPEG/GIF/WebP **detected by magic bytes** (ignore client MIME/extension); parse width/height from the header, reject >6000px either side or 0; store under a random key `<22+ char base64url>.<ext>`; serve with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`, `Cache-Control: public, max-age=31536000, immutable`. SVG is rejected (script risk).
- Correct answers are **never** sent to players/display before REVEAL. Scores are computed only on the server from server timestamps.

## 5. HTTP API

All JSON. Errors: `ApiErrorBody` `{ error: { code, message, details? } }`. Times are epoch ms.

### Auth (`server/auth/routes.ts`, mounted `/api/auth`)
| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/register` | `registerSchema` | 201 `{ user: PublicUser }` + sets cookie. 409 `email_taken` |
| POST | `/login` | `loginSchema` | 200 `{ user }` + cookie. 401 `invalid_credentials` (same message for unknown email & wrong password; run scrypt even for unknown email) |
| POST | `/logout` | – | 204, clears cookie, deletes session row |
| GET | `/me` | – | 200 `{ user }` or 401 |

### Quizzes (`server/quizzes/routes.ts`, mounted `/api/quizzes`)
| Method | Path | Cap | Body | Response |
|---|---|---|---|---|
| GET | `/` | signed in | – | `{ quizzes: QuizSummary[] }` owned + collaborating, non-deleted, `updatedAt` desc |
| POST | `/` | signed in | `createQuizSchema` | 201 `{ quiz: QuizDraft }` (title default "Untitled quiz", **no** questions) |
| GET | `/:id` | view | – | `{ quiz: QuizDraft }` (questions ordered by position, options by position) |
| PATCH | `/:id` | edit | `quizMetaInputSchema` | `{ quiz: QuizMeta }`; 409 `MetaConflictDetails` if `baseRevision !== meta_revision` |
| DELETE | `/:id` | delete | – | 204 (soft delete) |
| POST | `/:id/duplicate` | duplicate | – | 201 `{ quiz: QuizDraft }` new quiz owned by caller, title "Copy of …", new question/option ids, **media files copied to new keys** and new media rows for the new quiz, never published |
| POST | `/:id/questions` | edit | `createQuestionSchema` | 201 `{ question: Question, structureRevision }`, defaults from `defaultQuestionFields(type)`; inserted after `afterQuestionId` or appended; positions renumbered; max 100 questions → 422 |
| PUT | `/:id/questions/:qid` | edit | `questionInputSchema` | `{ question }` (revision+1); 409 `QuestionConflictDetails` if `baseRevision !== revision`; options fully replaced in a transaction; media ownership checked |
| DELETE | `/:id/questions/:qid` | edit | – | `{ structureRevision }`; positions renumbered |
| POST | `/:id/questions/:qid/duplicate` | edit | – | 201 `{ question, structureRevision }` inserted right after the source |
| PUT | `/:id/order` | edit | `reorderSchema` | `{ questionIds, structureRevision }`; 409 `OrderConflictDetails` if the id **set** differs from current |
| GET | `/:id/validate` | view | – | `{ issues: ValidationIssue[] }` |
| POST | `/:id/publish` | publish | – | `{ version, publishedAt }`; 422 `{ issues }` in details if invalid. Writes `quiz_snapshots` (version = previous+1), sets `published_version`, `has_unpublished_changes=0` |
| GET | `/:id/collaborators` | view | – | `{ collaborators: Collaborator[] }` owner first; `email` only when caller is owner |
| DELETE | `/:id/collaborators/:userId` | manage_access | – | 204; also emits `editor:access_revoked` to that user's editor sockets and disconnects them from the room. A collaborator may also remove **themselves** (leave). |
| GET | `/:id/invites` | manage_access | – | `{ invites: InviteInfo[] }` newest first |
| POST | `/:id/invites` | manage_access | `inviteCreateSchema` | 201 `InviteCreated` (token returned only here) |
| DELETE | `/:id/invites/:inviteId` | manage_access | – | 204 (sets `revoked_at`) |

Every successful content mutation must (a) bump revisions and `quizzes.updated_at`, set `has_unpublished_changes=1`, and (b) broadcast the matching editor event (§7) via `broadcastToQuiz`.

### Invites (`server/invites/routes.ts`, mounted `/api/invites`) — signed in
| Method | Path | Response |
|---|---|---|
| GET | `/:token` | `InvitePreview` (always 200; `valid:false` + reason for bad tokens). Does not consume. |
| POST | `/:token/redeem` | `{ quizId, role }`. Adds/upgrades collaborator (never downgrades; owner redeeming → no-op success), increments `use_count` atomically, rejects revoked/expired/exhausted with 410 `invite_invalid`. |

### Media (`server/media/routes.ts`)
| Method | Path | Cap | Response |
|---|---|---|---|
| POST | `/api/quizzes/:id/media` (multipart field `file`) | edit | 201 `MediaUploadResult` |
| GET | `/media/:key` | public (unguessable key) | image bytes with headers from §4; 404 if missing |

### Sessions (`server/sessions/routes.ts`, mounted `/api`)
| Method | Path | Auth | Response |
|---|---|---|---|
| POST | `/quizzes/:id/sessions` | launch | 201 `SessionCreated`. Uses `snapshotVersion` or latest; 422 if never published. Generates a unique 6-digit PIN among active sessions (retry on collision). Limits (`GameManager.limits`): at most **5 live sessions per host** — at the cap, launching a quiz again ends (`cancelled`) the host's oldest LOBBY of that same quiz that **no player has joined**; if there is none → 409 `too_many_sessions`. At most **200 live sessions server-wide** → 503 `server_busy`. **20 creations / 10 min per user** → 429. Sessions of one snapshot share one parsed copy in memory. Optional `theme` (`classic` \| `christmas`; the client sends the host's currently resolved theme) is stored with the session and returned; without it the server default applies (`DEFAULT_THEME`, `auto` resolved on the **server's** date); anything else (including `auto`) → 400. |
| GET | `/quizzes/:id/sessions` | view | `{ sessions: SessionListItem[] }` |
| GET | `/sessions` | signed in | `{ sessions: SessionListItem[] }` sessions hosted by the caller |
| GET | `/sessions/:id` | session host | `{ session: SessionListItem }` |
| GET | `/sessions/:id/results` | session host or quiz `launch` cap | `SessionResults` |
| GET | `/sessions/:id/results.csv` | same | CSV (rank, nickname, score, fully correct count, per-question points, then the partial-credit count as the **last** column so the original column positions are unchanged). Escape cells; prefix `'` to values starting with `= + - @` (CSV injection). |
| GET | `/sessions/:id/qr.svg` | public | SVG QR code of the join URL (`<origin>/join/<pin>`) |
| GET | `/join/:pin` | public, rate-limited (§8 "Joining and rate limits") | `JoinLookup` (incl. the game's `theme` and the session host's Christmas `cast`); 404 if no active session with that PIN; 429 once the caller's IP used its PIN-miss budget (even for a live PIN) |

### Christmas cast (`server/cast/routes.ts`, mounted `/api/cast`) — signed in, own cast only
Two photo-faced chibi characters per **host account** (contract: `shared/cast.ts`), shown in the Christmas theme on the join screen (once the PIN is known) and in the lobby. Stored server-side because players' phones must see them. No path takes a user id: everyone reads and changes only their own cast.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/` | – | `{ cast: CastMemberEditable[] }` both slots (defaults where unset: slot 1 `santa`, slot 2 `elf`, no photos, `DEFAULT_CAST_CROP`, `removeBackground: true`, `updatedAt: null`) |
| PUT | `/:slot` | multipart, every part optional (not all missing → 400 `empty_update`): `source` photo (PNG/JPEG/WebP by magic bytes, ≤ `MAX_UPLOAD_BYTES`, ≤ 6000 px; GIF/SVG → `unsupported_type`), `head` rendered head (PNG `head_not_png`, square `head_not_square`, 256–1024 px `head_wrong_size`; **required** with a new `source` or a `meta.crop` different from the stored one → `head_required`), `meta` text field JSON `{ name?, costume?, crop?, removeBackground? }` merged over the stored slot (bad JSON / out of `CAST_CROP_LIMITS` / name > `CAST_NAME_MAX` after `cleanLine` → `invalid_meta` with field details). A meta-only update may also be a JSON body of the same shape. | `{ member: CastMemberEditable }` |
| DELETE | `/:slot` | – | `{ member }` = the slot's defaults |

Slot other than `1`/`2` → 404 (checked with auth and the rate limit **before** the body is buffered); >`MAX_UPLOAD_BYTES` → 413. Files go to media storage under fresh random keys (`/media/<key>`, §4 headers); the row is read + upserted in one transaction, then the replaced files are deleted (new files are removed if the write fails). The `source` is only ever returned to its owner (`sourceUrl`); players and projectors get `CastMemberView` (`slot`, `name`, `costume`, `headUrl`) through `JoinLookup.cast` and `StageView.cast` (host + display; `PlayerView` has none) — only in games with the Christmas theme, the only ones that show the cast: a Classic game sends `DEFAULT_CAST` there (`shownCast()` in `server/game/views.ts`), so its PIN never hands out the host's photo URLs. Each `GameSession` caches its host's cast (loaded at creation / restore); after every save or reset the route calls `GameManager.castChanged(hostId)`, which refreshes that host's in-memory sessions and re-broadcasts the live ones to host + display (`session_state`, event `roster_updated`), so an open lobby updates at once. Cast files are not counted in the media quota (at most 4 files per account, each save replaces).

`GET /api/config` (public, `server/app.ts`) returns `PublicConfig`: `maxUploadBytes`, `signupCodeRequired`, `defaultTheme` (`auto` \| `classic` \| `christmas`, from `DEFAULT_THEME`).

## 6. Client routes (`client/src/main.tsx` — already wired)

`/` home (PIN entry + host sign-in) · `/login` · `/register` · `/dashboard` · `/quiz/new` · `/quiz/:quizId/edit` · `/quiz/:quizId/share` · `/quiz/:quizId/preview` · `/invite/:token` · `/host/session/:sessionId` · `/cast` (signed in: the Christmas cast editor) · `/join` · `/join/:pin` · `/display/:sessionId` · `/results/:sessionId` · `*`.

Infra already written: `client/src/lib/api.ts` (fetch wrapper, `uploadImage`, `errorMessage`), `client/src/lib/socket.ts` (`connectNamespace`, `emitWithAck`), `client/src/lib/auth.tsx` (`AuthProvider`, `useAuth`, `RequireAuth`, `safeNext`).

## 7. Collaborative editing protocol (`/editor` namespace)

Mutations go over **HTTP**; the socket is for fan-out + presence.

Client → server:
- `editor:join` `{ quizId }` ack `{ ok: true, presence: EditorPresence[] } | SocketError`. Server checks cookie user has `view` on the quiz, joins room `quiz:<id>` and a per-user room `user:<userId>`.
- `editor:focus` `{ quizId, questionId | null }` → updates presence.
- `editor:leave` `{ quizId }`.

Server → client (constants in `server/realtime/io.ts` `EDITOR_EVENTS`):
`quiz:meta_updated` QuizMeta · `quiz:question_upserted` `{ question, structureRevision }` · `quiz:question_deleted` `{ questionId, structureRevision }` · `quiz:order_updated` `{ questionIds, structureRevision }` · `quiz:published` `{ version, publishedAt }` · `editor:presence` EditorPresence[] · `editor:access_revoked` `{ quizId }`.

Client behaviour (editor page):
- Each question card keeps `{ server: Question, local: draft fields, dirty }`. Edits debounce-autosave (~700 ms) with `PUT` + `baseRevision = server.revision`.
- Save indicator per quiz: `Saving…` / `All changes saved` / `Offline — retrying` / `Conflict`.
- Remote `question_upserted` for a question that is **not dirty** → replace silently (brief highlight "Updated by X"). If dirty → mark "Changed by X" and on 409 show a conflict prompt: **Keep mine** (re-PUT with the new `baseRevision`) or **Use theirs** (discard local).
- Never apply a remote upsert with `revision <=` the one already held.
- Structure changes (add/delete/reorder/duplicate) apply immediately from responses and broadcasts; on order 409, refetch.
- Presence avatars at the top; a small badge on question cards others are focused on.
- If `editor:access_revoked` → show a blocking notice and route to dashboard.

## 8. Live game engine (`/game` namespace)

### Server ownership
`GameManager` (`server/game/manager.ts`) holds one in-memory `GameSession` per active session (rehydrated from DB on boot). The server owns phase, clock, deadlines, correctness, scoring. All transitions go through `nextPhase()` from `shared/machine.ts`; invalid actions → `wrong_phase` error. Each transition persists `game_sessions` columns and broadcasts.

Timing (server clock, `Date.now()`):
- `start`/`next` → COUNTDOWN for `config.countdownMs`, `countdownEndsAt` set. During the countdown (and PAUSED from it) every view's `question` carries the prompt, `imageUrl`, `imageAlt` and `imageDisplay` (so the upcoming image can be shown next to the 3-2-1) but `options: []` — no option ids, texts or images are sent before QUESTION_OPEN.
- COUNTDOWN elapsed → QUESTION_OPEN: `question_opened_at = now`, `deadline = now + durationSec*1000`.
- Lock when: deadline passes (timer), **all connected, non-kicked players have answered**, or host `close`. Auto-lock still waits for an unanswered player whose connection dropped less than `GameManager.reconnectGraceMs` (5 s) ago — a page refresh, Wi-Fi blip or server restart (every player counts as just-dropped at boot) — and re-checks when that grace runs out. Resuming from PAUSED re-checks auto-lock (players may have left or been kicked during the pause). On lock: within one `tx()` compute/commit scores (`score_events` row per player with reason `correct` \| `partial` \| `incorrect` \| `no_answer` \| `poll`, `players.total_score` updated, `last_rank` saved), update each player's in-memory streak, then immediately `reveal` → REVEAL. (ANSWER_LOCKED is a transient state that is still broadcast as `question_closed`.)
- Host `show_leaderboard` → LEADERBOARD (cannot skip: leaderboard after **every** question). Host `next` → COUNTDOWN for the next question, or `finish` → FINISHED (podium). `finish` from LEADERBOARD before the last question ends early.
- `pause` (COUNTDOWN/QUESTION_OPEN) freezes remaining ms; `resume` restores with a new deadline. `cancel` from any non-terminal phase → CANCELLED.
- Terminal phases set `status` (`finished`/`cancelled`) and `ended_at`, release the PIN, and drop the session from memory after a short delay (sockets get a final state first).
- Idle expiry: sessions with no activity for `config.sessionIdleMs` → `expired` (checked by an interval sweep, every minute).
- Restart: before hydrating anything, one UPDATE expires sessions idle past `config.sessionIdleMs` and never-started LOBBY sessions with no activity (session row or any player's join/last seen) for 2 h. The rest are hydrated most-recently-active first, within the same caps as creation (5 per host, 200 total); rows over a cap or that cannot be hydrated are expired so their PINs are released. An open question whose deadline has not passed stays open.
- Ended sessions requested by `display:attach` / `host:attach` / `player:resume` are hydrated read-only and cached briefly (LRU of 20, 5 min); `player:resume` checks the reconnect token against the DB **before** hydrating.
- Logs (JSON, no nicknames/tokens/IPs): `session_created`, `session_started`, `session_ended` (`status` finished/cancelled/expired, players, questions played, answer-handling ms), `sessions_expired` (restore), `player_kicked`, `join_rejected` (`code`), `join_rate_limited` (once per key and window), `slow_game_op` (lock / broadcast ≥ 100 ms).

Joining and rate limits (`server/game/joinGuard.ts`, shared by `GET /api/join/:pin` and `player:join`; supersedes the PIN-lookup / player-join entries in §4). At an event many phones share one NAT'd public IP, so successful joins are not throttled the way guessing is:
- Client IP = Express `req.ip`; for sockets the same `trust proxy` hop rule is applied to `X-Forwarded-For` (`config.trustProxy` entries from the right, never the leftmost).
- **PIN misses** (unknown/malformed PIN), HTTP and socket combined: **60/min per IP** (typo headroom for a whole venue behind one NAT). A PIN whose game ended recently is not counted as a miss (phones reloading the previous game's join page). Once the budget is used up, every lookup/join from that IP gets 429 / `rate_limited` until the window ends — live PINs included, so the limit cannot be used as an oracle.
- Requests against a live session: **lookups 600/min and joins 200/min per session + IP** (the per-session player cap, join lock and nickname uniqueness bound the rest). **10 join attempts/min per socket.**
- `player:join` may carry `joinId` (client UUID per nickname attempt). Re-sending the same `joinId` + nickname within 2 min (e.g. after a lost ack) returns the same player with a **new** reconnect token (the old one is retired) instead of `nickname_taken`; never for a kicked player.

Answers (`player:answer`, `AnswerSubmitRequest`):
- Reject unless phase is QUESTION_OPEN, `questionIndex` is current, `now <= deadline + ANSWER_GRACE_MS` (`too_late`), player not kicked, every optionId belongs to the question, and type rules hold (single/truefalse: exactly 1; poll: exactly 1; multi: 1..n distinct).
- First valid submission wins: insert into `answers` (unique constraint). Same `submissionId` again → ack with `duplicate: true` (idempotent); different submission → `already_answered`.
- `response_ms = min(now, deadline) - question_opened_at`. Judged and scored by `scoreAnswer()` (see "Scoring" below): `awarded_points`, `is_correct` (1 only when **fully** correct; NULL for polls) and `accuracy` (0–1; NULL for polls) are stored immediately and revealed only at REVEAL.
- Ack the player with `AnswerAck` (no correctness). Broadcast updated `answeredCount` to host/display (`answer_submitted`).

Scoring (`shared/scoring.ts`, server clock only). `speed = remaining / duration`, clamped to 0–1.
- single / true-false: unchanged — correct = `round(base × (0.5 + 0.5 × speed))`, wrong 0 (`computePoints` / `isAnswerCorrect`).
- poll: 0 points, outcome `poll`.
- multi-select partial credit: K correct options, W wrong options in the question, c / w of them picked. `accuracy = clamp(c/K − (W > 0 ? w/W : 0), 0, 1)`. accuracy 1 → full credit (the formula above, identical to before); 0 < accuracy < 1 → outcome `partial`, `round(base × 0.5 × accuracy × (0.75 + 0.25 × speed))`; 0 → `incorrect`, 0 points. A partial answer always earns less than `base × 0.5`, the slowest full-credit score (accuracy beats speed); picking every option scores 0 whenever the question has a wrong option; more correct picks never earn less.
- `RevealInfo.correctCount` / `QuestionStats.correctCount` count fully correct answers; `partialCount` counts partial credit. CSV: `Rank, Nickname, Score, Correct, Q1…Qn, Partial` — the pre-partial-credit layout with `Partial` appended at the end, so templates that read the export by column position (Q1 = column E) keep working.
- Backward compatible (migration 005): answers stored before partial credit have `accuracy` NULL and keep their all-or-nothing meaning (accuracy derived from `is_correct`); existing `score_events` rows are untouched.

Leaderboard: `buildLeaderboard()` (competition ranking, deterministic order). `previousRank` = rank after the previous question (as shown then — players kicked since still counted; identical live, after a restart and in results). `streak` (every entry) = consecutive fully correct answers up to the latest locked question. Stage shows top 10, phones top 5 + own rank, host standings shows all. Podium = every player in ranks 1–3 **with score > 0** (ties may produce >1 per rank — show all tied); an empty podium means nobody scored (e.g. a poll-only quiz).

Streaks: a fully correct answer extends the streak; partial credit, a wrong answer or no answer ends it (`streakLost` = the streak that just ended when it was ≥ 2, else 0); polls (answered or not) neither extend nor end it. Kept in memory per player and rebuilt on restart / for results by replaying `score_events` in question order (`streakHistory`, poll questions recognised by snapshot type).

Player feedback (`PlayerView.feedback`: REVEAL / LEADERBOARD / FINISHED only, `null` otherwise; host and display views have none): `streak`, `bestStreak`, `streakLost`; `rank` (= `me.rank`), `previousRank`, `rankDelta = previousRank − rank` (positive = climbed); `nextUp` = the closest strictly higher score on the shared standings (its rank, the first nickname at that score in display order, `pointsBehind > 0`; null when nobody is ahead); `leadBy` = margin over the next score when first and not tied (else null); `playerCount`; `questionsLeft` (0 once FINISHED). Everything is derived from the same standings the leaderboards show (kicked players excluded), so all phones agree. The phone turns these facts into messages.

### Socket protocol
Handshake auth: hosts by session cookie; players by join/resume; display by sessionId.

Client → server (all with ack):
| Event | Payload | Who | Ack |
|---|---|---|---|
| `host:attach` | `{ sessionId }` | cookie user == host_id | `{ ok: true } \| SocketError` then a `session_state` |
| `host:action` | `{ sessionId, action: 'start'\|'close'\|'show_leaderboard'\|'next'\|'finish'\|'pause'\|'resume'\|'cancel' }` | host | `{ ok: true } \| SocketError` |
| `host:kick` | `{ sessionId, playerId }` | host | ok — player gets `kicked`, cannot rejoin with that token, nickname stays reserved |
| `host:lock_join` | `{ sessionId, locked: boolean }` | host | ok |
| `display:attach` | `{ sessionId }` | anyone | ok then `session_state` (DisplayView) |
| `player:join` | `PlayerJoinRequest` + optional `joinId` (UUID) | anyone (rate-limited) | `PlayerJoinOk \| SocketError` (`nickname_taken`, `join_locked`, `session_ended`, `not_found`, `rate_limited`, max players → `join_locked`) then `session_state` |
| `player:resume` | `PlayerResumeRequest` | token holder | `{ ok: true, sessionId, playerId } \| SocketError` then `session_state` with event `session_reconnected` |
| `player:answer` | `AnswerSubmitRequest` | joined player on this socket | `AnswerAck \| SocketError` |

Server → client:
- `session_state` — `SessionStateMessage` with a **full role-specific view** (`HostView` / `DisplayView` / `PlayerView`) after every transition, roster change (`player_joined`/`roster_updated`), answer count change (`answer_submitted`, host+display only), a change of the host's Christmas cast (`roster_updated`, host+display only, §5), and on attach/resume. Clients render purely from the latest view and use `serverNow` to estimate clock offset for timers. Player views are built per player (own `myAnswer`, `result` incl. `outcome` / `accuracy` / `correctSelected` / `correctTotal` / `wrongSelected`, `me.rank`, `feedback`). `PublicQuestion.imageDisplay` is the question's image framing from the snapshot (`null` = original look, e.g. snapshots published before image settings existed).
- `kicked` `{ message }`.

Rooms: `game:<sid>:host`, `game:<sid>:display`, `game:<sid>:players`, and per-player `player:<playerId>`. A player reconnecting on a new socket replaces the old binding (`connected` reflects ≥1 live socket). Late joiners are allowed (unless join locked) and start at 0. Players may also rejoin by resuming with their token after refresh (stored in `localStorage` key `rally:player:<sessionId>`, and `rally:lastSession:<pin>` → sessionId).

## 9. UI direction (all client work)

Original identity — **do not imitate any existing quiz product's branding** (no purple-gradient lookalike, no triangle/diamond/circle/square answer set, no copied names/sounds).
- Name: **Rally**. Tone: bright game-show energy on a deep "stage" background for host/projector views; clean light UI for authoring.
- Answer tiles: up to 6 options, each with a distinct **colour + icon shape + letter (A–F)** so colour is never the only cue (colour-blind safe). Palette must keep ≥4.5:1 text contrast.
- Big tap targets (≥48px, answer buttons fill the phone viewport), obvious progress (question n/total, timer ring/bar), minimal typing.
- Accessibility: semantic landmarks, labels on every input, visible focus rings, keyboard operation (drag-reorder has Move up/down buttons too), `aria-live` for timer milestones/results, alt text on all quiz images (editor requires/prompts alt text), `prefers-reduced-motion` disables non-essential animation.
- States: every async view has loading, empty, and error states with a retry.
- Projector views must be legible from the back of a room (prompt ≥ 40px at 1080p).

### Themes (`shared/theme.ts`)
Two looks: `classic` (the original design) and `christmas` (festive: snow, lights, Santa). Both must meet every rule above (contrast, colour + shape + letter tiles, reduced motion).
- A viewer's **preference** is `auto` \| `classic` \| `christmas`, saved in `localStorage['rally:theme']`; without one the server default applies (`PublicConfig.defaultTheme`, env `DEFAULT_THEME`, default `auto`). `auto` = Christmas from 1 Dec to 6 Jan inclusive (`seasonalTheme()`), Classic otherwise, resolved in the browser on the viewer's local date. The resolved theme is set as `data-theme` on `<html>`.
- A **live game** has one theme for everyone: launching sends the host's resolved theme in `POST /api/quizzes/:id/sessions`; it is stored in `game_sessions.theme` and sent in `SessionCreated`, `JoinLookup`, every `HostView` / `DisplayView` / `PlayerView` (`theme`) and `SessionListItem`, and survives restarts. Game pages apply the game's theme while mounted, overriding the viewer's preference.
- CSS (`client/src/styles.css`): Classic tokens are the `@theme` defaults; `[data-theme="christmas"]` re-values them (keep colour tokens as hex). For browsers without `color-mix()`, the build step `scripts/lib/themeColorFallbacks.ts` (a Vite plugin) adds each theme's own static fallback for opacity-modifier colours such as `bg-stage-800/85`; Tailwind on its own only emits the Classic value.

## 10. Testing

`npm test` (Vitest). Integration tests create an app with `createApp({ databasePath: ':memory:' | tmp, uploadDir: tmp, countdownMs: 50, disableRateLimit: true, logRequests: false })`, `listen(0)`, and drive it with `fetch` (send `X-Requested-With: rally` + cookie) and `socket.io-client` (`extraHeaders: { cookie }` for hosts). Suites: scoring, state machine, permissions/authorization, invites, conflict-safe saves, uploads, game flow incl. late answers/duplicates/reconnect/kick, and a 50-player simulation (`scripts/loadtest.ts`).
