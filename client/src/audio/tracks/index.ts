/**
 * Synth track registry: one self-contained module per music cue. To change a track, edit its module;
 * to replace it with a recording, see ../manifest.ts (no code changes needed).
 */
import type { ThemeName } from '../../../../shared/theme.ts';
import type { MusicTrackId } from '../manifest.ts';
import type { TrackDefinition } from '../sequencer.ts';
import type { TrackBuilder } from './common.ts';
import { leaderboardTrack } from './leaderboard.ts';
import { lobbyTrack } from './lobby.ts';
import { podiumTrack } from './podium.ts';
import { questionTrack } from './question.ts';

export const SYNTH_TRACKS: Record<MusicTrackId, TrackBuilder> = {
  lobby: lobbyTrack,
  question: questionTrack,
  leaderboard: leaderboardTrack,
  podium: podiumTrack,
};

const cache = new Map<string, TrackDefinition>();

/** The synth definition of `track` for `theme` (built once, then cached). */
export function synthTrack(track: MusicTrackId, theme: ThemeName): TrackDefinition {
  const key = `${track}:${theme}`;
  let def = cache.get(key);
  if (!def) {
    def = SYNTH_TRACKS[track](theme);
    cache.set(key, def);
  }
  return def;
}
