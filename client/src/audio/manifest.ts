/**
 * Rally sound manifest — which sound plays for each cue, and where to swap in your own files.
 *
 * WHAT YOU HEAR BY DEFAULT
 *   Every music track and sound effect is ORIGINAL and generated live in the browser with the Web
 *   Audio API (oscillators, filtered noise and envelopes driven by a small step sequencer). There are
 *   no audio files, so there is nothing to license, nothing to download, and it works offline and
 *   behind corporate proxies. Each synth track is a self-contained definition (tempo, patterns,
 *   instruments) in client/src/audio/tracks/<id>.ts; the effects are in client/src/audio/sfx.ts.
 *
 * REPLACING A SOUND WITH YOUR OWN (LICENSED) FILE — no game code changes needed
 *   1. Put the file in client/public/audio/ (e.g. client/public/audio/question.mp3). It is then served
 *      from the same site as /audio/question.mp3. Use MP3 or OGG/WebM (Opus); MP3 plays everywhere.
 *      Only same-site URLs work: the app's Content-Security-Policy blocks other hosts.
 *   2. Point the cue at it in AUDIO_FILES below, e.g.   question: '/audio/question.mp3',
 *      or, with options,   podium: { url: '/audio/podium.mp3', loop: false, gain: 0.8 },
 *      Use AUDIO_FILES_CHRISTMAS for a file that should only replace the Christmas-theme version.
 *   3. Rebuild (npm run build) and restart. If the file is missing or can't be decoded, Rally quietly
 *      falls back to the built-in synth sound for that cue.
 *   Files are fetched once, when sound is first switched on in a window (nothing is downloaded while
 *   AUDIO_FILES is empty). Music files loop by default except the podium; effects never loop.
 *   Make sure you hold the rights to any file you add (royalty-free / properly licensed for your event).
 *
 * CUES
 *   Music (one at a time, crossfaded):  lobby · question · leaderboard · podium
 *   Effects:  countdownTick (each 3-2-1 beat) · countdownGo (questions open) · timeUp (answers lock)
 *             · reveal (correct answer shown)
 *
 * Sound plays only on the host's screens (host page, or a /display window that opted in), never on
 * players' phones. Turn sound on only on the one device connected to the room's speakers.
 */
import type { ThemeName } from '../../../shared/theme.ts';

export const MUSIC_TRACK_IDS = ['lobby', 'question', 'leaderboard', 'podium'] as const;
export type MusicTrackId = (typeof MUSIC_TRACK_IDS)[number];

export const SFX_IDS = ['countdownTick', 'countdownGo', 'timeUp', 'reveal'] as const;
export type SfxId = (typeof SFX_IDS)[number];

export type AudioCueId = MusicTrackId | SfxId;

/** A replacement audio file for one cue. */
export interface AudioFileEntry {
  /** Same-site URL, e.g. '/audio/question.mp3' (file in client/public/audio/). */
  url: string;
  /** Loop the file. Default: true for music except 'podium'; effects never loop. */
  loop?: boolean;
  /** Level for this file, 0–1 (default 1). Handy when a file is mastered much louder than the rest. */
  gain?: number;
}

export type AudioFileMap = Partial<Record<AudioCueId, string | AudioFileEntry>>;

export interface AudioManifest {
  /** Files used in every theme (unless the theme below has its own). */
  files: AudioFileMap;
  /** Christmas-theme-only files (take precedence over `files` in Christmas games). */
  christmas: AudioFileMap;
}

// ---------------------------------------------------------------------------
// Edit here to use your own files (see the instructions at the top).
// ---------------------------------------------------------------------------

export const AUDIO_FILES: AudioFileMap = {
  // lobby: '/audio/lobby.mp3',
  // question: '/audio/question.mp3',
  // leaderboard: '/audio/leaderboard.mp3',
  // podium: { url: '/audio/podium.mp3', loop: false },
  // countdownTick: '/audio/tick.mp3',
  // countdownGo: '/audio/go.mp3',
  // timeUp: '/audio/time-up.mp3',
  // reveal: '/audio/reveal.mp3',
};

export const AUDIO_FILES_CHRISTMAS: AudioFileMap = {
  // lobby: '/audio/lobby-christmas.mp3',
};

export const AUDIO_MANIFEST: AudioManifest = { files: AUDIO_FILES, christmas: AUDIO_FILES_CHRISTMAS };

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export interface ResolvedAudioFile {
  url: string;
  loop: boolean;
  gain: number;
}

export function isMusicTrack(cue: AudioCueId): cue is MusicTrackId {
  return (MUSIC_TRACK_IDS as readonly string[]).includes(cue);
}

/** Default looping: music loops (except the podium, which plays its fanfare once); effects never loop. */
export function defaultLoop(cue: AudioCueId): boolean {
  return isMusicTrack(cue) && cue !== 'podium';
}

/** Only same-site paths (or same-origin absolute URLs) are accepted; anything else is ignored. */
export function isUsableAudioUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url.trim()) return false;
  const u = url.trim();
  if (u.startsWith('//') || u.includes('\\') || /^[a-z][a-z\d+.-]*:/i.test(u)) return false; // other hosts / schemes
  return u.startsWith('/') || u.startsWith('./') || u.startsWith('../') || /^[\w-][\w./-]*$/.test(u);
}

function normalize(cue: AudioCueId, entry: string | AudioFileEntry | undefined): ResolvedAudioFile | null {
  if (!entry) return null;
  const raw = typeof entry === 'string' ? { url: entry } : entry;
  if (!isUsableAudioUrl(raw.url)) return null;
  const gain = typeof raw.gain === 'number' && Number.isFinite(raw.gain) ? Math.min(1, Math.max(0, raw.gain)) : 1;
  // Effects never loop, whatever the entry says (a looping buzzer would never stop).
  const loop = isMusicTrack(cue) ? (typeof raw.loop === 'boolean' ? raw.loop : defaultLoop(cue)) : false;
  return { url: raw.url.trim(), loop, gain };
}

/**
 * The file to play for `cue` in `theme`, or null to use the built-in synth sound.
 * Theme-specific entries win over the shared ones.
 */
export function resolveAudioFile(cue: AudioCueId, theme: ThemeName, manifest: AudioManifest = AUDIO_MANIFEST): ResolvedAudioFile | null {
  const themed = theme === 'christmas' ? normalize(cue, manifest.christmas[cue]) : null;
  return themed ?? normalize(cue, manifest.files[cue]);
}

/** Every distinct file URL the manifest refers to (preloaded once sound is unlocked). */
export function manifestUrls(manifest: AudioManifest = AUDIO_MANIFEST): string[] {
  const urls = new Set<string>();
  for (const map of [manifest.files, manifest.christmas]) {
    for (const cue of [...MUSIC_TRACK_IDS, ...SFX_IDS]) {
      const file = normalize(cue, map[cue]);
      if (file) urls.add(file.url);
    }
  }
  return [...urls];
}
