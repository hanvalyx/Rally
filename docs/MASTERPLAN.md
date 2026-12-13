# Master Plan: Collaborative Live Quiz Platform

## 1. Improved Master Prompt (copy and paste)

Act as a senior full-stack engineer, product designer, and QA lead. Design and build a polished, mobile-friendly, Kahoot-inspired live quiz web application that I can actually deploy and use for team-building events. Do not merely create mockups. Implement a working end-to-end product with a host dashboard, collaborative quiz editor, and participant experience.

### Core experience
- **Host:** Create a quiz, edit questions, upload images for both questions and individual answer options, preview it, launch a live session, control question progression, and show a leaderboard after every question.
- **Collaborators:** From the draft quiz, generate an **editable sharing link**. Invited people can open it and add, edit, reorder, and delete questions. Support multiple simultaneous editors, clear save status, and conflict-safe updates. Keep edit access separate from the participant link.
- **Participants:** Join using a simple URL or short game PIN (and ideally a QR code), choose a nickname, wait in a lobby, answer questions on their own phones, and see correct answers, points, and the leaderboard after each round. No account should be required to play.

### Question formats
Implement single-answer multiple choice, multiple-select, true/false, and image-based questions first. Design the question model so future formats can include polls, puzzles/ordering, short answers, matching, and word clouds. Each question can have optional question imagery, optional images on each answer choice, configurable timer, points, explanation, and correct answer(s). Distinguish scored questions from unscored polls.

### Gameplay
Use a server-authoritative real-time session: lobby, countdown, question open, answer lock, reveal, leaderboard, next question, and final podium. Show an updated leaderboard **after every question**, with cumulative scores, rank changes, and ties handled consistently. Use a transparent scoring formula based on correctness and response speed; prevent duplicate submissions and late answers. Handle disconnects and rejoining gracefully.

### Editing and sharing
Provide draft/published states, autosave, question reordering, image uploads with previews, reusable quizzes, and quiz duplication. Generate separate URLs for **editing**, **host control**, and **playing**. For collaborative editing, use authenticated invitations or scoped edit tokens with revocation, expiration, and role permissions. Never expose host privileges through an edit or participant URL.

### Quality and UX
Make the UI engaging, responsive, accessible, and easy to understand. Provide host views suitable for projection and participant views optimized for mobile. Include clear error states, loading indicators, keyboard accessibility, color contrast, and alt text for images. Support up to 50 participants in the initial release, with a clear scaling path.

### Engineering requirements
Choose a practical stack and explain tradeoffs. A reasonable default is Next.js + TypeScript + Tailwind CSS, PostgreSQL, object storage for uploaded images, and WebSockets or a managed realtime service. Implement server-side authorization, input validation, secure uploads, rate limiting, session expiration, and basic anti-cheat protections. Do not put secrets in client code.

### Deliverables and working style
1. Start with a concise architecture and data model, including Quiz, Question, Option, Collaborator, Session, Player, Answer, and Score.
2. Define page routes, roles, permission rules, and the real-time event/state model.
3. Break implementation into milestones, then **build the application**, not just describe it.
4. Provide database migrations, seed/demo data, environment-variable template, and local setup instructions.
5. Include automated tests for scoring, permissions, state transitions, and reconnection, plus a manual end-to-end test checklist.
6. Provide deployment steps, operational considerations, and known limitations.
7. Demonstrate this complete flow: create draft -> share editor link -> collaborator adds an image question -> host launches -> players join -> answer -> reveal -> leaderboard -> final podium.

Make reasonable assumptions instead of blocking on minor details. Prioritize a reliable MVP before advanced features. Clearly distinguish implemented functionality from future ideas, and never claim a feature works without testing it.

---

## 2. Product vision and success criteria

**Goal:** An affordable, easy-to-run live quiz platform for team-building, with rich image questions and genuinely collaborative quiz preparation.

**MVP success criteria:**
- A host creates and saves a quiz with at least 10 questions.
- Two editors can collaborate through a protected shared draft link without losing edits.
- Images display correctly on questions and on individual options.
- At least 50 players can join on mobile without creating accounts.
- Answers close at the deadline; scoring is calculated on the server.
- Correct answers and an updated leaderboard appear after **every** question.
- The session completes with a final podium; reconnecting players retain identity and score.

**Assumptions:** Browser-based app; one host per live session; 50 concurrent players for MVP; account required for hosts/editors, but not participants; English UI first. These are product defaults, not user-confirmed constraints.

## 3. Users, roles, and links

| Role | Capabilities | Access |
|---|---|---|
| Owner | Create, manage, invite/revoke editors, publish, delete, host | Signed-in dashboard |
| Editor | Edit quiz content, upload media, reorder questions | Invitation or revocable scoped edit link |
| Host | Start/end session, advance slides, pause, show results | Authenticated host-control route |
| Player | Join, answer, see own points and standings | Public join URL or PIN |
| Spectator | View projected questions, answers, and leaderboard | Read-only display route |

**Never use one universal share link.** Provide:
- `/quiz/{id}/edit` with authenticated editor authorization or a redeemable invite token.
- `/host/session/{sessionId}` restricted to authorized hosts.
- `/join/{pin}` for participants, plus a QR code to that route.
- `/display/{sessionId}` as a read-only projector view, if enabled.

Invitation tokens should be random, stored hashed, optionally expire, and be revocable. Require confirmation before redeeming an editor invite. Do not put long-lived sensitive tokens in analytics logs.

## 4. Feature priority

### P0: Must ship in MVP
- Host signup/login and quiz library.
- Quiz editor with title, description, questions, reorder, autosave, and preview.
- Question types: single-choice, multiple-select, true/false, and image choices.
- Image upload for question and **each answer option**.
- Editor invitations, permissions, and collaborative updates.
- Host lobby, player PIN/URL, nickname entry, participant roster.
- Real-time question display, countdown, submission, reveal, leaderboard after every question, final podium.
- Server-side scoring, duplicate-answer protection, reconnect handling.
- Basic accessibility, mobile support, security, testing, deployment.

### P1: Next release
- Quiz templates, duplication, categories, question bank.
- Detailed results and CSV export.
- Customizable timer/points per question, optional background music and sound effects.
- Team mode, random question/option ordering, moderation of nicknames.
- Better collaborative presence indicators and edit history.

### P2: Later exploration
- Polls, ordering, matching, short text, word cloud.
- AI-assisted question suggestions (human review required).
- Brand/theme customization, multilingual UI, analytics dashboard.
- Larger sessions, tournament mode, reusable live-session reports.

## 5. Key user journeys

### A. Quiz authoring
1. Owner signs in and selects **Create Quiz**.
2. Adds title and questions, chooses type, sets timer and scoring.
3. Uploads question image and/or answer-option images; previews mobile layout.
4. Reorders questions, saves draft, and previews full quiz.
5. Publishes a playable version. Live sessions use a fixed published snapshot so mid-game edits do not change active questions.

### B. Collaborative draft editing
1. Owner selects **Share to Edit** and invites colleagues.
2. Collaborator opens link, signs in or redeems secure invite.
3. Collaborator adds or edits questions; changes sync to other editors.
4. Autosave confirms persistence. Concurrent edits to the same question are resolved through field-level revisions or optimistic concurrency with a conflict prompt.
5. Owner can revoke access or restore earlier content if version history is enabled.

### C. Live event
1. Host selects a published quiz and clicks **Start Live Game**.
2. Projector shows join PIN and QR code; players join from phones.
3. Host starts the first question; server broadcasts the timer/deadline.
4. Each player submits one answer; server records the first valid submission.
5. At deadline or host close, submissions lock, correct answers appear, points update.
6. **Leaderboard appears after every question** with cumulative ranks and rank movement.
7. Host advances; final question leads to podium and results summary.

## 6. UX and pages

| Route/page | Main UI elements |
|---|---|
| `/dashboard` | My quizzes, create, duplicate, recent drafts |
| `/quiz/new`, `/quiz/{id}/edit` | Question list, drag reorder, type selector, rich image option cards, preview, share |
| `/quiz/{id}/share` | Invite editor, copy link, revoke access, role list |
| `/quiz/{id}/preview` | Desktop/projector and phone preview |
| `/host/session/{id}` | Lobby controls, player count, start/pause/next, reveal/leaderboard controls |
| `/join/{pin}` | Nickname, lobby, answer buttons, timer, points, reconnect |
| `/display/{id}` | Large-format question, answer reveal, leaderboard, podium |
| `/results/{id}` | Summary, standings, question-level stats (P1 export) |

Design principles: bright game-show styling, big tap targets, obvious progress, high contrast, clear image crops, minimal typing, and reduced-motion support.

## 7. Technical architecture

**Suggested baseline:** Next.js/React + TypeScript + Tailwind CSS; PostgreSQL with Prisma or equivalent; S3-compatible object storage; WebSockets with a persistent server or managed realtime provider; hosted auth for editors/owners.

**Important deployment choice:** Do not assume ordinary serverless request handlers can maintain long-lived WebSocket sessions. Select a supported realtime provider or deploy a persistent WebSocket service.

```text
Owner / Editors -> Web app -> Auth + Quiz API -> PostgreSQL
                               |-> Image upload API -> Object storage
Host -> Session API -> Realtime game engine <-> Players / Display
                         |-> Session state + answers + scores in DB
```

- Backend owns game phase, server clock, deadlines, correctness, and scoring.
- Clients receive only information appropriate to their role; correct answers must not leak before reveal.
- Persist answers and score changes transactionally; use idempotency keys for retries.
- Use signed upload URLs, file-size/type checks, content validation, and private storage policies as appropriate.
- Support horizontal scaling later with shared pub/sub and coordinated session state.

## 8. Data model

| Entity | Key fields |
|---|---|
| User | id, email, display_name |
| Quiz | id, owner_id, title, status, draft_revision, created_at |
| QuizCollaborator | quiz_id, user_id, role, invited_at |
| Invite | id, quiz_id, token_hash, role, expires_at, revoked_at |
| Question | id, quiz_id, type, prompt, image_key, order, duration_sec, points, explanation, revision |
| Option | id, question_id, text, image_key, is_correct, order |
| PublishedQuizSnapshot | id, quiz_id, version, immutable_content |
| GameSession | id, snapshot_id, host_id, pin, phase, current_index, deadline, status |
| Player | id, session_id, nickname, reconnect_token_hash, total_score |
| Answer | id, session_id, question_id, player_id, selected_option_ids, received_at, awarded_points |
| ScoreEvent | id, session_id, player_id, question_id, delta, reason |

Constraints: unique `(session_id, player_id, question_id)` for accepted answers; unique active PIN; ordered question/option indices; transactional score update; access-control checks on every mutation.

## 9. Real-time protocol and game states

**State machine:** `LOBBY -> COUNTDOWN -> QUESTION_OPEN -> ANSWER_LOCKED -> REVEAL -> LEADERBOARD -> NEXT_QUESTION` (loop), then `FINISHED`. Allow `PAUSED` and `CANCELLED` with explicit transition rules.

**Events:** `player_joined`, `roster_updated`, `countdown_started`, `question_opened`, `answer_submitted`, `answer_acknowledged`, `question_closed`, `answer_revealed`, `leaderboard_updated`, `game_finished`, `session_reconnected`.

Server checks on every event: authenticated role, correct session, valid phase, allowed deadline, and replay/duplicate protection. Rejoining clients receive a current-state snapshot rather than relying on missed events.

## 10. Scoring and leaderboard rules

Default proposed formula for scored questions:

- Correct: `points = round(base_points * (0.5 + 0.5 * remaining_time / question_duration))`.
- Incorrect or unanswered: `0`.
- Multiple-select: full points only if selected options exactly match the correct set; partial credit can be a later feature.
- True/false and single-choice follow the same correctness rule.
- Polls have no correct answer and award zero points.
- Rank by cumulative points descending; tied scores share a rank, with a documented deterministic display order.

**Example:** 1,000 base points, 20-second question, correct response with 10 seconds left = 750 points. Calculate time using server timestamps, not client clocks. Record score events to support audits and corrections.

## 11. Security, privacy, and reliability

- Separate authorization for quiz editing, hosting, playing, and spectating.
- Expiring/revocable edit invites; no privilege escalation via guessable URLs.
- Rate-limit PIN attempts, nickname submissions, invites, and answer requests.
- Sanitize text; validate file types, sizes, dimensions, and upload ownership.
- Avoid collecting participant emails unless needed; set retention/deletion policy for player data.
- Protect against duplicate submissions, client-side score tampering, premature answer reveal, and stale sessions.
- Handle network drops, page refresh, late join policy, host disconnect, and game restart.
- Add logs/metrics for join failures, event latency, errors, and session completion.

## 12. Delivery roadmap (indicative, 6 weeks)

| Phase | Timing | Deliverable | Exit check |
|---|---|---|---|
| 0. Scope and UX | Week 1 | Requirements, wireframes, state machine, schema | Core journeys agreed |
| 1. Quiz builder | Week 2 | Auth, CRUD, question types, image uploads, preview | Saved image-rich quiz works |
| 2. Collaboration | Week 3 | Invite links, permissions, concurrent-safe autosave | Two editors can update a draft |
| 3. Live gameplay | Week 4 | PIN join, lobby, timer, answers, server scoring | 10-player end-to-end run |
| 4. Results and polish | Week 5 | Reveal, leaderboard each round, podium, reconnect | 50-player simulated test |
| 5. QA and launch | Week 6 | Security checks, fixes, monitoring, deployment docs | Full acceptance checklist passes |

Timing assumes a small experienced team and use of managed services; solo development may take longer.

## 13. Test plan and acceptance checklist

### Functional
- [ ] Owner can create, save, reopen, reorder, duplicate, and publish a quiz.
- [ ] Images can be uploaded independently to question and every answer option.
- [ ] Single-choice, multiple-select, and true/false questions validate correctly.
- [ ] Two editors can work without silently overwriting each other's edits.
- [ ] Revoked edit link no longer grants access.
- [ ] Player can join by PIN/URL without an account.
- [ ] One player cannot submit twice for the same question.
- [ ] Late submissions are rejected according to server deadline.
- [ ] Correct answer and updated leaderboard show after **each** question.
- [ ] Cumulative scores, ties, and final podium are consistent.
- [ ] Refresh/reconnect restores current game state and player score.

### Nonfunctional
- [ ] 50 simulated concurrent players can complete a quiz with acceptable latency.
- [ ] Mobile layouts work on common screen sizes.
- [ ] Keyboard navigation, labels, contrast, and image alt text are checked.
- [ ] Unauthorized users cannot access editor/host APIs.
- [ ] Uploaded files are validated and stored safely.
- [ ] Errors are logged without leaking secrets or invite tokens.

## 14. Build order for an AI coding agent

1. Scaffold app, authentication, database, migrations, and seed data.
2. Implement quiz/question/option CRUD and validation.
3. Add media upload and preview for both prompts and choices.
4. Add editor invite flow, authorization, and conflict-safe autosave.
5. Build published quiz snapshot and session state machine.
6. Add PIN joining, lobby, and WebSocket events.
7. Implement server-authoritative answer handling and scoring.
8. Build reveal, **per-question leaderboard**, and final podium.
9. Add reconnection, error handling, rate limits, accessibility, and tests.
10. Deploy staging, run complete demo and load test, then production release.

At each step: run tests, demonstrate working behavior, document environment variables, and state what remains unfinished. Never replace functioning features with mock data without explicitly labeling it.

## 15. Open product decisions

These should be decided before final deployment, but do not need to block a prototype:
1. Should editor access require login, or should anonymous token-based editing be allowed?
2. Is the expected maximum 50, 100, or 500+ players?
3. Should players see the full leaderboard or just top 5 plus their own rank?
4. Should the host manually advance every question or enable autoplay?
5. Are team scoring, anonymous polls, and question import required for launch?
6. What hosting budget, custom domain, and data retention period are acceptable?

**Recommended MVP defaults:** login for editors; no login for players; 50-player target; top 5 plus personal rank on phones and top 10 on projector; manual host progression; free/low-cost managed services where feasible.
