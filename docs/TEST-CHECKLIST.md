# Manual end-to-end test checklist

Run before every event or release. Use one laptop as host (projector), a second browser profile
(or incognito window) as the collaborator, and 2+ phones on the same network as players.

Setup: `npm run build && npm run seed && npm start`, then open `http://<laptop-LAN-IP>:3000`.
(In dev, use `npm run dev` and `http://<laptop-LAN-IP>:5173`.)

## A. Authoring
- [ ] Register a new account; sign out; sign back in. Wrong password shows a clear error.
- [ ] Create a quiz; edit title and description; reload — changes persisted.
- [ ] Add one question of each type: single choice, multiple select, true/false, poll.
- [ ] Upload a question image (PNG/JPEG/GIF/WebP); add alt text; preview shows it.
- [ ] Upload a different image to **each** answer option of one question.
- [ ] Try uploading a `.txt` renamed to `.png` and an `.svg` — both rejected with a clear message.
- [ ] Try an image larger than 5 MB — rejected.
- [ ] Reorder questions by drag-and-drop **and** with the keyboard Move up/down buttons; reload — order kept.
- [ ] Duplicate a question; delete a question (confirm dialog).
- [ ] Save indicator cycles "Saving…" → "All changes saved". Disconnect Wi-Fi briefly → "Offline — retrying", reconnect → saves.
- [ ] Publish with an incomplete question → issues dialog lists it and jumps to it. Fix → publish succeeds (version shown).
- [ ] Edit after publishing → dashboard shows "Unpublished changes".
- [ ] Preview page: projector + phone views, "show correct answer" toggle, keyboard arrows.
- [ ] Duplicate the whole quiz from the dashboard — copy opens with all images intact.

## B. Collaboration
- [ ] Owner opens Share → creates an **editor** invite (72 h) → URL shown once with copy button.
- [ ] Collaborator (other browser) opens the link → asked to sign in/register → confirmation card → Accept → lands in editor.
- [ ] Both editors see each other's avatars (presence) and which question the other is on.
- [ ] Collaborator adds an image question → appears on the owner's screen without reload.
- [ ] Both edit the **same** question at the same time → one gets a conflict prompt (Keep mine / Use theirs); no edit is silently lost.
- [ ] Editor role cannot see Publish / Start live game / invite management.
- [ ] Owner revokes the invite → opening the link again shows "revoked".
- [ ] Owner removes the collaborator → collaborator's editor shows "access removed" and returns to dashboard; quiz no longer listed for them.

## C. Live game
- [ ] Owner clicks **Start live game** → host screen shows PIN, QR code and join URL.
- [ ] Phone scans QR → nickname → appears in host roster. Duplicate nickname is rejected.
- [ ] Join via PIN entry on the home page from a second phone.
- [ ] Open the projector view (`/display/...`) in another window — mirrors the stage, no controls.
- [ ] Host locks joining → a new phone cannot join; unlock → can join.
- [ ] Host kicks a player → their phone shows "removed"; they cannot rejoin with the same nickname session.
- [ ] Start → countdown → question with timer on all screens; phones show answer buttons.
- [ ] Answer on phones; host answered-count increases; the phone shows "Answer locked in"; tapping again does nothing.
- [ ] Let the timer run out with one phone unanswered → that phone shows "Time's up", 0 points.
- [ ] Reveal: correct answer highlighted (colour **and** icon/text), distribution bars, explanation.
- [ ] Leaderboard appears after **every** question, with rank movement arrows; tied scores share a rank.
- [ ] Pause during a question → timers freeze everywhere; Resume → continues from remaining time.
- [ ] Refresh a phone mid-question → it rejoins automatically with same nickname, score and (if already answered) its answer.
- [ ] Turn a phone's Wi-Fi off for 10 s then on → reconnects automatically.
- [ ] Close and reopen the host tab mid-game → host view restores the current state.
- [ ] Last question → "Show podium" → podium on stage, final rank on each phone.
- [ ] Results page: standings, per-question stats, CSV download opens correctly in Excel.

## D. Accessibility & devices
- [ ] Complete a full game on: iPhone Safari, Android Chrome, desktop Chrome/Edge.
- [ ] Keyboard-only: sign in, edit a question, reorder, publish, run host controls (Space/Enter = primary action).
- [ ] Screen reader spot-check (NVDA/VoiceOver): answer buttons announce letter + text; timer milestones and results announced.
- [ ] OS "reduce motion" on → no large animations.
- [ ] Projector at 1080p readable from the back of the room.

## E. Security spot checks
- [ ] Opening `/host/session/<id>` while signed in as a different user → access denied.
- [ ] Join link / display link never shows host controls.
- [ ] Browser devtools on a phone during an open question: no correct-answer data in the socket frames.
