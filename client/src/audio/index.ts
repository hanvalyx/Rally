/**
 * Rally game audio (host + projector only; never on players' phones).
 *
 *   manifest.ts        cue ids + optional replacement files (start here to swap in licensed music)
 *   tracks/*.ts        one original synth track per music cue (tempo, patterns, instruments)
 *   sfx.ts             original synth sound effects
 *   synth.ts           Web Audio instruments          sequencer.ts  patterns + look-ahead scheduler
 *   engine.ts          AudioContext, buses, crossfades, limiter, file playback
 *   director.ts        game phase → music / effects    claim.ts      one playing window per browser
 *   settings.ts        'rally:sound' { enabled, volume }
 *   useGameAudio.ts    the React hook for pages        SoundControls.tsx  toggle, volume, unlock chip
 */
export { useGameAudio, type GameAudioControls, type SoundRole, type UseGameAudioOptions } from './useGameAudio.ts';
export { SoundControls, SoundUnlockChip, IconSpeaker, SOUND_DEVICE_HINT, UNLOCK_LABEL, YIELDED_LABEL, type SoundControlsProps } from './SoundControls.tsx';
export { AUDIO_MANIFEST, AUDIO_FILES, AUDIO_FILES_CHRISTMAS, MUSIC_TRACK_IDS, SFX_IDS, resolveAudioFile, type MusicTrackId, type SfxId, type AudioCueId } from './manifest.ts';
export { DEFAULT_SOUND_SETTINGS, SOUND_STORAGE_KEY, useSoundSettings, type SoundSettings } from './settings.ts';
