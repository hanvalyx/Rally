/**
 * Host sound settings, saved per browser in localStorage 'rally:sound' = { enabled, volume }.
 * Default: sound on at 60 %. A small module-level store (like the theme and Santa photo stores) so
 * useSoundSettings() works anywhere, and changes made in another tab arrive via the 'storage' event.
 *
 * The projector page's "Play sound on this screen" choice is separate and per tab
 * (sessionStorage 'rally:sound:display', default off), so opening /display never adds a second
 * sound source by surprise.
 */
import { useSyncExternalStore } from 'react';

export const SOUND_STORAGE_KEY = 'rally:sound';
export const DISPLAY_SOUND_KEY = 'rally:sound:display';

export interface SoundSettings {
  enabled: boolean;
  /** 0–1 (linear slider position; the engine applies a perceptual curve). */
  volume: number;
}

export const DEFAULT_SOUND_SETTINGS: SoundSettings = Object.freeze({ enabled: true, volume: 0.6 });

export function clampVolume(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return DEFAULT_SOUND_SETTINGS.volume;
  return Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
}

/** Anything (parsed JSON, garbage, null) → valid settings; unknown fields are dropped. */
export function normalizeSoundSettings(value: unknown): SoundSettings {
  if (!value || typeof value !== 'object') return { ...DEFAULT_SOUND_SETTINGS };
  const v = value as Record<string, unknown>;
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFAULT_SOUND_SETTINGS.enabled,
    volume: 'volume' in v ? clampVolume(v.volume) : DEFAULT_SOUND_SETTINGS.volume,
  };
}

function storage(kind: 'local' | 'session'): Storage | null {
  try {
    if (typeof window === 'undefined' || !window) return null;
    return (kind === 'local' ? window.localStorage : window.sessionStorage) ?? null;
  } catch {
    return null;
  }
}

export function loadSoundSettings(): SoundSettings {
  try {
    const raw = storage('local')?.getItem(SOUND_STORAGE_KEY);
    return raw ? normalizeSoundSettings(JSON.parse(raw)) : { ...DEFAULT_SOUND_SETTINGS };
  } catch {
    return { ...DEFAULT_SOUND_SETTINGS };
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

let snapshot: SoundSettings | null = null;
const listeners = new Set<() => void>();
let storageHooked = false;

function emit(): void {
  for (const l of [...listeners]) l();
}

function same(a: SoundSettings, b: SoundSettings): boolean {
  return a.enabled === b.enabled && a.volume === b.volume;
}

export function getSoundSettingsSnapshot(): SoundSettings {
  if (!snapshot) snapshot = loadSoundSettings();
  return snapshot;
}

/** Saves a change (merged into the current settings) and notifies subscribers. Never throws. */
export function saveSoundSettings(next: Partial<SoundSettings>): SoundSettings {
  const merged = normalizeSoundSettings({ ...getSoundSettingsSnapshot(), ...next });
  try {
    storage('local')?.setItem(SOUND_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    /* storage full or blocked: the change still applies to this page */
  }
  if (!same(merged, getSoundSettingsSnapshot())) {
    snapshot = merged;
    emit();
  }
  return merged;
}

/** Re-reads localStorage (other tab changed it). */
export function refreshSoundSettings(): void {
  const fresh = loadSoundSettings();
  if (!snapshot || !same(fresh, snapshot)) {
    snapshot = fresh;
    emit();
  }
}

function onStorage(e: StorageEvent): void {
  if (e.key === null || e.key === SOUND_STORAGE_KEY) refreshSoundSettings();
}

export function subscribeSoundSettings(listener: () => void): () => void {
  listeners.add(listener);
  if (!storageHooked && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onStorage);
    storageHooked = true;
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && storageHooked && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
      storageHooked = false;
    }
  };
}

/** Test helper: forget the cached snapshot (next read goes to storage again). */
export function resetSoundSettingsCache(): void {
  snapshot = null;
}

export function useSoundSettings(): SoundSettings {
  return useSyncExternalStore(subscribeSoundSettings, getSoundSettingsSnapshot, () => DEFAULT_SOUND_SETTINGS);
}

// ---------------------------------------------------------------------------
// Projector opt-in (per tab)
// ---------------------------------------------------------------------------

export function loadDisplaySoundOn(): boolean {
  try {
    return storage('session')?.getItem(DISPLAY_SOUND_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveDisplaySoundOn(on: boolean): void {
  try {
    storage('session')?.setItem(DISPLAY_SOUND_KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}
