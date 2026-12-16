# Rally full update — Christmas theme + theme switcher + Santa mode + 5 game enhancements

This folder contains every file that changed since the version on your Mac (commit 47ac3e2,
"Add Render deployment"). 116 files: 45 new, 71 updated, none deleted. It already includes the
Christmas theme / theme picker / Santa mode you have not pulled yet — you do not need any earlier zip.

## What's inside
1. Partial credit for multiple-answer questions (single answer, true/false and polls unchanged).
2. The 3-2-1 countdown shows the question's picture (big screen and phones), never the options.
3. "Adjust image" on each question picture: Fit/Fill, zoom, drag to reposition, size, show on phones —
   separately for the Big screen and Phones, with a live preview.
4. Music and sound effects on the host screen (lobby, question, leaderboard, podium, countdown, time's up),
   with Sound on/off and volume. All sounds are original and generated in the browser (no licences needed).
5. Player feedback on phones: answer streaks, rank changes, points behind the next rank, encouragement.
Plus everything from before: Classic / Christmas / Automatic theme picker, Christmas look, Santa mode.

## Not included (your own files stay as they are)
- render.yaml and Dockerfile — unchanged, so your plan/disk/sign-up settings are kept.
- Your local database (data/) — never in the zip.

## Overwritten — read this
- client/src/game-ui/QuestionStage.tsx is replaced. If you hand-edited the picture size there, that edit
  is replaced by the new per-question Size setting (default = the original size).

## New dependencies
- @fontsource-variable/fredoka and @fontsource-variable/nunito (fonts for the Christmas theme).
  `npm install` adds them. No other new packages, no audio or image assets.

## Database changes (automatic, safe)
- 004_session_theme.sql: remembers each game's theme.
- 005_image_display_partial_credit.sql: picture settings per question, partial-credit scores.
They run by themselves the first time the server starts (locally and on Render). They only ADD things:
every existing quiz, question, picture, game, answer and score is kept exactly as it is. Tested on a
copy of a database full of existing games. Render also keeps daily snapshots of paid disks.

## How to apply (Mac, Terminal) — on a separate branch so your current version stays safe
1. Go to your project and save any unsaved work first:
       cd   (drag your rally folder in)   then Enter
       git status
   If it lists changes:   git add -A   then   git commit -m "My changes before the update"
2. Make a branch for the update (your main branch is not touched):
       git switch -c rally-update
3. Copy the update in (NOT Finder "Replace" — that would delete the rest of the project):
       type  ditto  and a space, drag THIS folder (rally-full-update) in, type a space,
       type  .  (a full stop = the current project folder), press Enter.
4. Install and check:
       npm install
       npm test            (optional, about a minute — should end with all tests passed)
       npm run dev
   Open http://localhost:5173 and go through the checklist below.
5. Happy with it? Stop with Ctrl+C, then save and publish:
       git add -A
       git commit -m "Christmas theme, theme switcher and 5 game enhancements"
       git switch main
       git merge rally-update
       git push
   Render redeploys in a few minutes; the database update runs by itself.
   Changed your mind before step 5? Just run  git switch main  — main is exactly as before.

You can delete UPDATE-GUIDE.md from the project before committing (or keep it — it's harmless).

## Checklist (local, before pushing)
Sign in as host@demo.test / rally-demo-123 (or your own account).
- Theme picker (top bar on a computer, bottom of the page on a phone): Classic looks like before; Christmas shows snow, Santa.
- Editor → a question with a picture → "Adjust image": drag, zoom, Fit/Fill, size, Phones tab → Save. Reopen: kept.
- Start live game (pick the theme first). Join from a private window or phone at /join with the PIN.
- Host screen: Sound button + volume in the presenter controls. Click once to allow sound if asked.
- Countdown of a picture question (demo quiz: Q4 chart, Q7 shape) shows the picture next to 3-2-1.
- Multiple-answer question (demo quiz Q3 or Q9): answer only one of the correct options → phone says
  "Partly right", gets fewer points than a full answer.
- After each question the phone shows streak / rank change / points behind the next place.
- Leaderboard: flame badge next to players on a 3+ streak.
- Final podium: celebration music; Santa mode still works (Christmas theme).

## Replacing the music later
See client/src/audio/manifest.ts: put an MP3 in client/public/audio/ and point the cue at it.

## Files in this update (A = new, M = updated)
    M  .env.example
    M  README.md
    A  client/public/favicon-christmas.svg
    A  client/src/audio/SoundControls.tsx
    A  client/src/audio/claim.ts
    A  client/src/audio/director.ts
    A  client/src/audio/engine.ts
    A  client/src/audio/index.ts
    A  client/src/audio/manifest.ts
    A  client/src/audio/sequencer.ts
    A  client/src/audio/settings.ts
    A  client/src/audio/sfx.ts
    A  client/src/audio/synth.ts
    A  client/src/audio/tracks/common.ts
    A  client/src/audio/tracks/index.ts
    A  client/src/audio/tracks/leaderboard.ts
    A  client/src/audio/tracks/lobby.ts
    A  client/src/audio/tracks/podium.ts
    A  client/src/audio/tracks/question.ts
    A  client/src/audio/useGameAudio.ts
    M  client/src/game-ui/CountdownSplash.tsx
    A  client/src/game-ui/Festive.tsx
    M  client/src/game-ui/JoinBanner.tsx
    M  client/src/game-ui/LeaderboardList.tsx
    M  client/src/game-ui/Podium.tsx
    A  client/src/game-ui/QuestionImage.tsx
    M  client/src/game-ui/QuestionStage.tsx
    A  client/src/game-ui/SantaHost.tsx
    M  client/src/game-ui/StageBackground.tsx
    A  client/src/game-ui/feedback.ts
    A  client/src/game-ui/festive.css
    M  client/src/game-ui/index.ts
    M  client/src/game-ui/options.ts
    M  client/src/game-ui/shapes.tsx
    A  client/src/lib/santaPhoto.ts
    A  client/src/lib/theme.tsx
    M  client/src/main.tsx
    M  client/src/pages/DashboardPage.tsx
    M  client/src/pages/HomePage.tsx
    M  client/src/pages/editor/PreviewPage.tsx
    M  client/src/pages/editor/QuizEditorPage.tsx
    M  client/src/pages/editor/components/ConflictDialog.tsx
    A  client/src/pages/editor/components/ImageDisplayDialog.tsx
    M  client/src/pages/editor/components/ImageField.tsx
    M  client/src/pages/editor/components/PreviewFrames.tsx
    M  client/src/pages/editor/components/QuestionEditor.tsx
    M  client/src/pages/editor/components/QuestionList.tsx
    M  client/src/pages/editor/editorModel.ts
    M  client/src/pages/editor/syncEngine.ts
    M  client/src/pages/game/DisplayPage.tsx
    M  client/src/pages/game/HostSessionPage.tsx
    M  client/src/pages/game/JoinPage.tsx
    M  client/src/pages/game/components/HostControlBar.tsx
    M  client/src/pages/game/components/PlayerScreens.tsx
    M  client/src/pages/game/components/StageScreen.tsx
    M  client/src/styles.css
    M  client/src/ui/AppShell.tsx
    M  client/src/ui/AuthLayout.tsx
    M  client/src/ui/Badge.tsx
    M  client/src/ui/Logo.tsx
    M  docs/ARCHITECTURE.md
    M  docs/DEPLOYMENT.md
    A  docs/NEW-COMPUTER-SETUP.md
    M  package-lock.json
    M  package.json
    M  scripts/demo.ts
    M  scripts/lib/flow.ts
    A  scripts/lib/themeColorFallbacks.ts
    M  scripts/loadtest.ts
    M  server/app.ts
    M  server/config.ts
    A  server/db/migrations/004_session_theme.sql
    A  server/db/migrations/005_image_display_partial_credit.sql
    M  server/game/manager.ts
    M  server/game/model.ts
    M  server/game/repo.ts
    M  server/game/results.ts
    M  server/game/session.ts
    M  server/game/views.ts
    M  server/quizzes/duplicate.ts
    M  server/quizzes/repo.ts
    M  server/quizzes/routes.ts
    M  server/quizzes/snapshots.ts
    M  server/sessions/routes.ts
    A  shared/imageDisplay.ts
    M  shared/scoring.ts
    A  shared/theme.ts
    M  shared/types.ts
    M  shared/validation.ts
    A  tests/client/audio.test.ts
    A  tests/client/countdown.test.tsx
    A  tests/client/feedback.test.ts
    M  tests/client/gameScreens.test.tsx
    A  tests/client/questionImage.test.tsx
    A  tests/client/santa.test.tsx
    A  tests/client/theme.test.tsx
    A  tests/client/themeTestUtils.ts
    A  tests/client/themedComponents.test.tsx
    M  tests/collab.test.ts
    M  tests/editor/editorPage.test.tsx
    A  tests/editor/imageDisplay.test.tsx
    M  tests/editor/render.test.tsx
    M  tests/editor/syncEngine.test.ts
    A  tests/feedback.test.ts
    M  tests/flow.test.ts
    M  tests/game.test.ts
    M  tests/helpers.ts
    M  tests/media.test.ts
    A  tests/partialCredit.test.ts
    M  tests/quizzes.test.ts
    M  tests/reconnect.test.ts
    M  tests/scoring.test.ts
    M  tests/sessions.test.ts
    A  tests/theme.test.ts
    A  tests/themeColorFallbacks.test.ts
    M  vite.config.ts
