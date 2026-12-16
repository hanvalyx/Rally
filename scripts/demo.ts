/**
 * npm run demo
 *
 * Boots a real Rally server in-process on a temporary database (ephemeral port) and runs the
 * complete masterplan journey over real HTTP + Socket.IO, printing a ✓ per verified step:
 *
 *   owner registers → draft → questions → editor invite → collaborator registers, previews and
 *   redeems → collaborator uploads images and adds an image question (owner's editor gets the
 *   live broadcast) → publish → launch → 5 players join by PIN → every question: varied answers →
 *   reveal → leaderboard (ranks + movement asserted) → podium → results + CSV.
 *
 * Rate limiting stays ENABLED (as in production). Exits non-zero on the first failed check.
 */
import { startLocalServer, type LocalServer } from './lib/server.ts';
import { runMasterplanFlow, type FlowPlayer, type FlowQuestion } from './lib/flow.ts';
import { table } from './lib/client.ts';

const OWNER_QUESTIONS: FlowQuestion[] = [
  {
    type: 'single',
    prompt: 'Which planet is known as the Red Planet?',
    options: [{ text: 'Venus' }, { text: 'Mars', correct: true }, { text: 'Jupiter' }, { text: 'Saturn' }],
    durationSec: 10,
    points: 1000,
    explanation: 'Iron oxide dust gives Mars its red colour.',
  },
  {
    type: 'multi',
    prompt: 'Which of these are primary colours of light?',
    options: [{ text: 'Red', correct: true }, { text: 'Green', correct: true }, { text: 'Blue', correct: true }, { text: 'Yellow' }],
    durationSec: 10,
    points: 2000,
    explanation: 'Screens mix red, green and blue light.',
  },
  {
    type: 'truefalse',
    prompt: 'An octopus has three hearts.',
    options: [{ text: 'True', correct: true }, { text: 'False' }],
    durationSec: 10,
    points: 1000,
    explanation: 'Two pump blood through the gills, one through the body.',
  },
  {
    type: 'poll',
    prompt: 'How do you like to kick off a Monday?',
    options: [{ text: 'Coffee first' }, { text: 'Team stand-up' }, { text: 'Inbox zero' }, { text: 'A quick walk' }],
    durationSec: 10,
    points: 0,
    explanation: 'No wrong answers — just getting to know the team.',
  },
];

const IMAGE_QUESTION: FlowQuestion = {
  type: 'single',
  prompt: 'Which of these shapes has the most sides?',
  options: [{ text: 'Triangle' }, { text: 'Square' }, { text: 'Pentagon' }, { text: 'Hexagon', correct: true }],
  durationSec: 15,
  points: 1000,
  explanation: 'A hexagon has six sides — one more than a pentagon.',
  // Framed separately for the projector (filled, zoomed in) and the phones (whole picture, medium).
  imageDisplay: {
    stage: { fit: 'cover', zoom: 1.25, x: 40, y: 60, size: 'large' },
    phone: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'medium', show: true },
  },
};

/**
 * Plans per question: Q1 single, Q2 multi (Ada answers first but picks only 2 of the 3 correct colours →
 * partial credit, still below every full answer), Q3 true/false (Margaret skips → host closes), Q4 poll, Q5 image.
 */
const PLAYERS: FlowPlayer[] = [
  { nickname: 'Ada', plan: [{ pick: 'correct', delayMs: 150 }, { pick: 'partial', delayMs: 100 }, { pick: 'correct', delayMs: 400 }, { pick: 0, delayMs: 500 }, { pick: 'correct', delayMs: 1000 }] },
  { nickname: 'Grace', plan: [{ pick: 'correct', delayMs: 900 }, { pick: 'correct', delayMs: 1200 }, { pick: 'wrong', delayMs: 300 }, { pick: 1, delayMs: 250 }, { pick: 'correct', delayMs: 300 }] },
  { nickname: 'Linus', plan: [{ pick: 'wrong', delayMs: 300 }, { pick: 'correct', delayMs: 250 }, { pick: 'correct', delayMs: 200 }, { pick: 2, delayMs: 700 }, { pick: 'wrong', delayMs: 250 }] },
  { nickname: 'Margaret', plan: [{ pick: 'correct', delayMs: 1600 }, { pick: 'correct', delayMs: 700 }, { pick: 'skip', delayMs: 0 }, { pick: 3, delayMs: 400 }, { pick: 'correct', delayMs: 500 }] },
  { nickname: 'Tim', plan: [{ pick: 'wrong', delayMs: 200 }, { pick: 'correct', delayMs: 1800 }, { pick: 'correct', delayMs: 150 }, { pick: 1, delayMs: 900 }, { pick: 'correct', delayMs: 700 }] },
];

async function main(): Promise<number> {
  const started = Date.now();
  console.log('Rally end-to-end demo — real HTTP + Socket.IO against an in-process server\n');
  let server: LocalServer | undefined;
  try {
    server = await startLocalServer({ countdownMs: 1000, disableRateLimit: false });
    console.log(`Server: ${server.baseUrl}  (temp data: ${server.tmpDir})\n`);

    const result = await runMasterplanFlow({
      baseUrl: server.baseUrl,
      ownerQuestions: OWNER_QUESTIONS,
      imageQuestion: IMAGE_QUESTION,
      players: PLAYERS,
      expectRankMovement: true,
      log: (line) => console.log(line),
    });

    console.log('\nFinal standings');
    console.log(
      table(
        ['Rank', 'Player', 'Score', 'Correct', 'Partial', 'Streak', ...result.outcomes.map((o) => `Q${o.index + 1}`)],
        result.finalStandings.map((e) => [
          e.rank,
          e.nickname,
          e.score,
          result.outcomes.filter((o) => o.correctNicknames.includes(e.nickname)).length,
          result.outcomes.filter((o) => o.partialNicknames.includes(e.nickname)).length,
          e.streak,
          ...result.outcomes.map((o) => o.points[e.nickname]),
        ]),
        ['r', 'l', 'r', 'r', 'r', 'r', ...result.outcomes.map(() => 'r' as const)],
      ),
    );
    const partials = result.outcomes.flatMap((o) => o.partialNicknames.map((n) => `${n} +${o.points[n]} on Q${o.index + 1}`));
    if (partials.length === 0) throw new Error('the demo is meant to show multi-select partial credit, but nobody earned any');
    console.log(`\nPartial credit: ${partials.join(', ')}`);
    console.log(
      `\nPodium: ${result.podium.map((e) => `${e.rank}. ${e.nickname}`).join('  ')}` +
        `\nAll ${result.steps.length} steps passed in ${((Date.now() - started) / 1000).toFixed(1)} s ` +
        `(${result.scannedMessages} live messages checked for answer leaks).`,
    );
    return 0;
  } catch (err) {
    console.error(`\nDEMO FAILED: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof Error && !(err.constructor.name === 'CheckError') && err.stack) console.error(err.stack);
    return 1;
  } finally {
    await server?.close().catch(() => undefined);
  }
}

// Hard stop so a hung socket can never leave the demo running forever.
const watchdog = setTimeout(() => {
  console.error('\nDEMO FAILED: timed out after 180 s');
  process.exit(1);
}, 180_000);
watchdog.unref();

process.exitCode = await main();
