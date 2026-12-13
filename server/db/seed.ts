/**
 * Demo data seed.
 *
 *   npm run seed              # idempotent: creates whatever is missing, never duplicates
 *   npm run seed -- --reset   # deletes the database file (and the images it referenced) first
 *
 * Creates:
 *   - host@demo.test   ("Demo Host")   password rally-demo-123  — owner of the demo quiz
 *   - editor@demo.test ("Demo Editor") password rally-demo-123  — 'editor' collaborator
 *   - "Team Kickoff Trivia": 10 questions (single, multi, true/false, poll, 4 image questions —
 *     two of them with an image on EVERY answer option), all with alt text and explanations,
 *     published as snapshot v1.
 *
 * The seed goes through the same server modules as the HTTP API (zod question schema +
 * normalisation, image sniffing, media ownership checks, insertQuestion/touchQuiz, publishQuiz)
 * so the data is exactly what the app itself would have written. Images are generated at runtime
 * by scripts/lib/png.ts and stored through the MediaStorage interface.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { loadConfig, type AppConfig } from '../config.ts';
import { one, openDatabase, run, tx, type DB } from './db.ts';
import { createLocalStorage, type MediaStorage } from '../media/storage.ts';
import { inspectImage, newMediaKey } from '../media/image.ts';
import { hashPassword, newId } from '../lib/crypto.ts';
import { assertMediaOwned, countQuestions, getQuizRow, insertQuestion, referencedImageKeys, touchQuiz, type QuestionContent } from '../quizzes/repo.ts';
import { publishQuiz } from '../quizzes/snapshots.ts';
import { MEDIA_KEY_RE } from '../../shared/constants.ts';
import { questionInputSchema, registerSchema } from '../../shared/validation.ts';
import type { QuestionType } from '../../shared/types.ts';
import { barChart, shapePoster, shapeTile, tricolour, type GeneratedImage } from '../../scripts/lib/quizImages.ts';

export const DEMO_PASSWORD = 'rally-demo-123';
export const DEMO_HOST = { email: 'host@demo.test', displayName: 'Demo Host' } as const;
export const DEMO_EDITOR = { email: 'editor@demo.test', displayName: 'Demo Editor' } as const;
export const DEMO_QUIZ_TITLE = 'Team Kickoff Trivia';
const DEMO_QUIZ_DESCRIPTION = 'A 10-question warm-up for team events: science, geography, shapes, flags and a quick poll.';

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

interface SeedOption {
  text: string;
  correct?: boolean;
  image?: GeneratedImage;
}

interface SeedQuestion {
  type: QuestionType;
  prompt: string;
  durationSec: number;
  points: number;
  explanation: string;
  image?: GeneratedImage;
  options: SeedOption[];
}

/** The demo quiz. Images are generated on each call (cheap: a few ms each). */
export function demoQuestions(): SeedQuestion[] {
  return [
    {
      type: 'single',
      prompt: 'Which planet is known as the Red Planet?',
      durationSec: 20,
      points: 1000,
      explanation: 'Iron oxide (rust) in the dust and rocks on its surface gives Mars its reddish colour.',
      options: [{ text: 'Venus' }, { text: 'Mars', correct: true }, { text: 'Jupiter' }, { text: 'Saturn' }],
    },
    {
      type: 'truefalse',
      prompt: 'An octopus has three hearts.',
      durationSec: 15,
      points: 1000,
      explanation: 'Two hearts pump blood through the gills and a third pumps it around the rest of the body.',
      options: [{ text: 'True', correct: true }, { text: 'False' }],
    },
    {
      type: 'multi',
      prompt: 'Which of these are primary colours of light? (Select all that apply)',
      durationSec: 30,
      points: 2000,
      explanation: 'Screens mix red, green and blue light (RGB). Yellow light is what you see when red and green mix.',
      options: [
        { text: 'Red', correct: true },
        { text: 'Green', correct: true },
        { text: 'Blue', correct: true },
        { text: 'Yellow' },
      ],
    },
    {
      type: 'single',
      prompt: 'Our snack budget chart: in which quarter did the team spend the most?',
      durationSec: 30,
      points: 1000,
      explanation: 'Q3 is the tallest bar at 90 — the summer offsite ice-cream order did it.',
      image: barChart(
        [
          { label: 'Q1', value: 40, color: '#2563eb' },
          { label: 'Q2', value: 65, color: '#0d9488' },
          { label: 'Q3', value: 90, color: '#ea580c' },
          { label: 'Q4', value: 55, color: '#7c3aed' },
        ],
        'Bar chart of snack spending per quarter: Q1 40, Q2 65, Q3 90, Q4 55.',
      ),
      options: [{ text: 'Q1' }, { text: 'Q2' }, { text: 'Q3', correct: true }, { text: 'Q4' }],
    },
    {
      type: 'poll',
      prompt: 'How do you like to kick off a Monday?',
      durationSec: 20,
      points: 0,
      explanation: 'No wrong answers here — it is just a fun way to get to know the team.',
      options: [{ text: 'Coffee first' }, { text: 'Team stand-up' }, { text: 'Inbox zero' }, { text: 'A quick walk' }],
    },
    {
      type: 'single',
      prompt: 'Which of these is the flag of Ireland?',
      durationSec: 20,
      points: 1000,
      explanation: "Ireland's tricolour is green, white and orange from the flagpole side. Italy swaps orange for red, and Côte d'Ivoire reverses the order.",
      // Image-only options: every option carries an image (and alt text), no option text.
      options: [
        { text: '', image: tricolour(['#009246', '#ffffff', '#ce2b37'], 'vertical', 'Vertical tricolour flag: green, white, red.') },
        { text: '', correct: true, image: tricolour(['#169b62', '#ffffff', '#ff883e'], 'vertical', 'Vertical tricolour flag: green, white, orange.') },
        { text: '', image: tricolour(['#f77f00', '#ffffff', '#009e60'], 'vertical', 'Vertical tricolour flag: orange, white, green.') },
        { text: '', image: tricolour(['#0055a4', '#ffffff', '#ef4135'], 'vertical', 'Vertical tricolour flag: blue, white, red.') },
      ],
    },
    {
      type: 'single',
      prompt: 'How many sides does this shape have?',
      durationSec: 20,
      points: 1000,
      explanation: 'It is a regular hexagon — six equal sides, like the cells of a honeycomb.',
      image: shapePoster('hexagon', '#f59e0b', '#1e293b', 'A single orange regular polygon on a dark navy background.'),
      options: [{ text: '5' }, { text: '6', correct: true }, { text: '7' }, { text: '8' }],
    },
    {
      type: 'truefalse',
      prompt: 'The Great Wall of China is easy to see from the Moon with the naked eye.',
      durationSec: 15,
      points: 1000,
      explanation: 'A popular myth: the wall is long but only a few metres wide, far too narrow to see from the Moon.',
      options: [{ text: 'True' }, { text: 'False', correct: true }],
    },
    {
      type: 'multi',
      prompt: 'Which of these shapes have exactly four sides? (Select all that apply)',
      durationSec: 30,
      points: 2000,
      explanation: 'Squares and diamonds (rhombuses) are both quadrilaterals. Triangles have three sides, pentagons five.',
      options: [
        { text: 'Square', correct: true, image: shapeTile('square', '#16a34a', '#ecfdf5', 'A green square on a pale background.') },
        { text: 'Triangle', image: shapeTile('triangle', '#dc2626', '#fef2f2', 'A red triangle on a pale background.') },
        { text: 'Diamond', correct: true, image: shapeTile('diamond', '#2563eb', '#eff6ff', 'A blue diamond on a pale background.') },
        { text: 'Pentagon', image: shapeTile('pentagon', '#9333ea', '#faf5ff', 'A purple pentagon on a pale background.') },
      ],
    },
    {
      type: 'single',
      prompt: 'Which is the largest ocean on Earth?',
      durationSec: 20,
      points: 1000,
      explanation: 'The Pacific covers roughly a third of the planet — more area than all of the land combined.',
      options: [{ text: 'Atlantic' }, { text: 'Indian' }, { text: 'Pacific', correct: true }, { text: 'Arctic' }],
    },
  ];
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

export interface SeedResult {
  hostId: string;
  editorId: string;
  quizId: string;
  /** Emails of users created by this run (empty when they already existed). */
  createdUsers: string[];
  createdQuiz: boolean;
  /** Snapshot version published by this run, or null when it was already published. */
  publishedNow: number | null;
  publishedVersion: number;
  questionCount: number;
  /** Images stored by this run. */
  imagesStored: number;
}

async function ensureUser(
  db: DB,
  user: { email: string; displayName: string },
  created: string[],
  password: string = DEMO_PASSWORD,
): Promise<string> {
  // Same validation + hashing as POST /api/auth/register (also normalises the email).
  const input = registerSchema.parse({ email: user.email, password, displayName: user.displayName });
  const existing = one<{ id: string }>(db, 'SELECT id FROM users WHERE email = ?', input.email);
  if (existing) return existing.id;
  const id = newId();
  const passwordHash = await hashPassword(input.password);
  run(
    db,
    'INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    id,
    input.email,
    input.displayName,
    passwordHash,
    Date.now(),
  );
  created.push(input.email);
  return id;
}

interface StoredImage {
  key: string;
  mime: string;
  sizeBytes: number;
  width: number;
  height: number;
}

/** Validate exactly like the upload route (magic bytes + header dimensions), then store under a random key. */
async function storeImage(storage: MediaStorage, img: GeneratedImage, stored: StoredImage[]): Promise<string> {
  const info = inspectImage(img.png);
  if (!info || info.width !== img.width || info.height !== img.height) throw new Error('Generated image failed validation');
  const key = newMediaKey(info.ext);
  await storage.put(key, img.png);
  stored.push({ key, mime: info.mime, sizeBytes: img.png.length, width: info.width, height: info.height });
  return key;
}

async function createDemoQuiz(db: DB, storage: MediaStorage, ownerId: string): Promise<{ quizId: string; imagesStored: number }> {
  const questions = demoQuestions();
  const stored: StoredImage[] = [];

  // 1. Files first (async; cannot run inside the synchronous transaction).
  const keyed: { q: SeedQuestion; imageKey: string | null; optionKeys: (string | null)[] }[] = [];
  try {
    for (const q of questions) {
      const imageKey = q.image ? await storeImage(storage, q.image, stored) : null;
      const optionKeys: (string | null)[] = [];
      for (const o of q.options) optionKeys.push(o.image ? await storeImage(storage, o.image, stored) : null);
      keyed.push({ q, imageKey, optionKeys });
    }
  } catch (err) {
    await removeStored(storage, stored);
    throw err;
  }

  // 2. Rows atomically: quiz, media ownership rows, questions + options.
  const quizId = newId();
  const now = Date.now();
  try {
    tx(db, () => {
      run(
        db,
        'INSERT INTO quizzes (id, owner_id, title, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        quizId,
        ownerId,
        DEMO_QUIZ_TITLE,
        DEMO_QUIZ_DESCRIPTION,
        now,
        now,
      );
      for (const m of stored) {
        run(
          db,
          `INSERT INTO media (key, quiz_id, uploader_id, mime, size_bytes, width, height, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          m.key,
          quizId,
          ownerId,
          m.mime,
          m.sizeBytes,
          m.width,
          m.height,
          now,
        );
      }
      keyed.forEach(({ q, imageKey, optionKeys }, position) => {
        // Same schema + type normalisation as PUT /api/quizzes/:id/questions/:qid.
        const parsed = questionInputSchema.parse({
          type: q.type,
          prompt: q.prompt,
          imageKey,
          imageAlt: q.image?.alt ?? '',
          durationSec: q.durationSec,
          points: q.points,
          explanation: q.explanation,
          options: q.options.map((o, i) => ({
            id: newId(),
            text: o.text,
            imageKey: optionKeys[i],
            imageAlt: o.image?.alt ?? '',
            isCorrect: o.correct === true,
          })),
          baseRevision: 0,
        });
        const content: QuestionContent = {
          type: parsed.type,
          prompt: parsed.prompt,
          imageKey: parsed.imageKey,
          imageAlt: parsed.imageAlt,
          durationSec: parsed.durationSec,
          points: parsed.points,
          explanation: parsed.explanation,
          options: parsed.options,
        };
        assertMediaOwned(db, quizId, referencedImageKeys(content));
        insertQuestion(db, { id: newId(), quizId, position, content, userId: ownerId, now });
      });
      touchQuiz(db, quizId, { structure: true, now });
    });
  } catch (err) {
    await removeStored(storage, stored);
    throw err;
  }
  return { quizId, imagesStored: stored.length };
}

async function removeStored(storage: MediaStorage, stored: readonly StoredImage[]): Promise<void> {
  for (const m of stored) await storage.delete(m.key).catch(() => undefined);
}

/**
 * Idempotently create the demo users, quiz, collaborator and published snapshot.
 * Safe to call on a database that already holds (some of) the demo data.
 */
export async function seedDemoData(db: DB, storage: MediaStorage): Promise<SeedResult> {
  const createdUsers: string[] = [];
  const hostId = await ensureUser(db, DEMO_HOST, createdUsers);
  const editorId = await ensureUser(db, DEMO_EDITOR, createdUsers);

  let quizId = one<{ id: string }>(
    db,
    'SELECT id FROM quizzes WHERE owner_id = ? AND title = ? AND deleted_at IS NULL ORDER BY created_at LIMIT 1',
    hostId,
    DEMO_QUIZ_TITLE,
  )?.id;
  let createdQuiz = false;
  let imagesStored = 0;
  if (!quizId) {
    const created = await createDemoQuiz(db, storage, hostId);
    quizId = created.quizId;
    imagesStored = created.imagesStored;
    createdQuiz = true;
  }

  run(
    db,
    `INSERT INTO quiz_collaborators (quiz_id, user_id, role, invite_id, added_by, created_at)
     VALUES (?, ?, 'editor', NULL, ?, ?)
     ON CONFLICT (quiz_id, user_id) DO NOTHING`,
    quizId,
    editorId,
    hostId,
    Date.now(),
  );

  let publishedNow: number | null = null;
  let publishedVersion = getQuizRow(db, quizId)?.published_version ?? null;
  if (publishedVersion === null) {
    publishedVersion = publishQuiz(db, quizId, hostId).version; // validates; throws 422 with issues if invalid
    publishedNow = publishedVersion;
  }

  return {
    hostId,
    editorId,
    quizId,
    createdUsers,
    createdQuiz,
    publishedNow,
    publishedVersion,
    questionCount: countQuestions(db, quizId),
    imagesStored,
  };
}

// ---------------------------------------------------------------------------
// Bootstrap for hosts with ephemeral disks (BOOTSTRAP_OWNER_EMAIL / BOOTSTRAP_OWNER_PASSWORD)
// ---------------------------------------------------------------------------

export interface BootstrapOwner {
  email: string;
  password: string;
  displayName?: string;
}

/**
 * Fresh-database bootstrap, run by server/index.ts at startup when BOOTSTRAP_OWNER_EMAIL and
 * BOOTSTRAP_OWNER_PASSWORD are set. Meant for hosts whose disk is wiped on every restart (e.g.
 * Render's free tier): it recreates the operator's own account and the published demo quiz.
 *
 * It does NOTHING once the database has any account, so it never touches real data, never
 * resets a password and never creates the public demo logins (no known password on the internet).
 * Throws (zod error) if the email/password would be rejected by the register form.
 */
export async function bootstrapOwner(db: DB, storage: MediaStorage, owner: BootstrapOwner): Promise<{ created: boolean; quizId?: string }> {
  if (one<{ ok: number }>(db, 'SELECT 1 AS ok FROM users LIMIT 1')) return { created: false };
  const ownerId = await ensureUser(db, { email: owner.email, displayName: owner.displayName?.trim() || 'Quiz host' }, [], owner.password);
  const { quizId } = await createDemoQuiz(db, storage, ownerId);
  publishQuiz(db, quizId, ownerId);
  return { created: true, quizId };
}

// ---------------------------------------------------------------------------
// --reset
// ---------------------------------------------------------------------------

/** Delete the database file (+ WAL/SHM) and the uploaded images it referenced. */
async function resetDatabase(config: AppConfig): Promise<{ deletedImages: number; existed: boolean }> {
  const file = config.databasePath;
  if (!fs.existsSync(file)) return { deletedImages: 0, existed: false };

  // Collect media keys first so only images owned by this database are removed.
  let keys: string[] = [];
  try {
    const old = new DatabaseSync(file);
    try {
      keys = (old.prepare('SELECT key FROM media').all() as { key: string }[]).map((r) => r.key);
    } finally {
      old.close();
    }
  } catch {
    keys = []; // not a Rally database (or no media table yet): nothing to clean up
  }

  for (const f of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      fs.rmSync(f, { force: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EBUSY' || code === 'EPERM') {
        throw new Error(`Cannot delete ${f}: it is in use. Stop the Rally server and try again.`);
      }
      throw err;
    }
  }

  const storage = createLocalStorage(config.uploadDir);
  let deletedImages = 0;
  for (const key of keys) {
    if (!MEDIA_KEY_RE.test(key)) continue;
    await storage.delete(key);
    deletedImages++;
  }
  return { deletedImages, existed: true };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function printSummary(result: SeedResult, config: AppConfig, dbPath: string): void {
  const base = config.publicUrl || `http://localhost:${config.port}`;
  const lines = [
    '',
    `Rally demo data is ready  (database: ${dbPath})`,
    `  Users:  ${result.createdUsers.length ? `created ${result.createdUsers.join(', ')}` : 'already present'}`,
    `  Quiz:   "${DEMO_QUIZ_TITLE}" — ${result.questionCount} questions, ` +
      `${result.createdQuiz ? `created with ${result.imagesStored} generated images` : 'already present'}, ` +
      `published v${result.publishedVersion}${result.publishedNow === null ? ' (unchanged)' : ''}`,
    '',
    '  Sign in with:',
    `    ${DEMO_HOST.email.padEnd(18)} / ${DEMO_PASSWORD}   ${DEMO_HOST.displayName} — owner (edit, publish, launch, share)`,
    `    ${DEMO_EDITOR.email.padEnd(18)} / ${DEMO_PASSWORD}   ${DEMO_EDITOR.displayName} — editor collaborator (edit only)`,
    '',
    `  App:        ${base}   (npm run build && npm start; in dev use http://localhost:5173 with npm run dev)`,
    `  Sign in:    ${base}/login`,
    `  Dashboard:  ${base}/dashboard`,
    `  Edit quiz:  ${base}/quiz/${result.quizId}/edit`,
    `  Preview:    ${base}/quiz/${result.quizId}/preview`,
    `  Share:      ${base}/quiz/${result.quizId}/share`,
    '',
  ];
  console.log(lines.join('\n'));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: npm run seed [-- --reset]\n  --reset  delete the database file (and its uploaded images) and recreate it');
    return;
  }
  const unknown = args.filter((a) => a !== '--reset');
  if (unknown.length) throw new Error(`Unknown argument(s): ${unknown.join(' ')} (try --help)`);

  const config = loadConfig();
  if (config.databasePath === ':memory:') throw new Error('DATABASE_PATH is :memory: — nothing to seed');

  if (args.includes('--reset')) {
    const { existed, deletedImages } = await resetDatabase(config);
    console.log(existed ? `Reset: deleted ${config.databasePath} and ${deletedImages} uploaded image(s).` : 'Reset: no existing database.');
  }

  const db = openDatabase(config.databasePath); // runs migrations
  try {
    const result = await seedDemoData(db, createLocalStorage(config.uploadDir));
    printSummary(result, config, config.databasePath);
  } finally {
    db.close();
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = path.resolve(fileURLToPath(import.meta.url));
  const target = path.resolve(entry);
  return process.platform === 'win32' ? self.toLowerCase() === target.toLowerCase() : self === target;
}

if (isEntryPoint()) {
  main().catch((err: unknown) => {
    console.error(`Seed failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
