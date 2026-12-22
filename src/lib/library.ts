/**
 * The reader's own library: saved posts and reading progress.
 * Stored only in this browser (localStorage). Nothing is sent anywhere.
 */
import { useSyncExternalStore } from 'react';
import { cleanSettings, type Settings } from '../settings';
import { LIBRARY_KEY as KEY, SETTINGS_KEY } from './keys';
import { APP_VERSION } from './releases';
import { toast } from './toast';

export interface HistoryEntry { slug: string; progress: number; at: number }
export interface Library { saved: string[]; history: HistoryEntry[] }

const EMPTY: Library = { saved: [], history: [] };
const HISTORY_MAX = 100;
let cache: Library | null = null;
const listeners = new Set<() => void>();

/** Keeps what is usable. One bad item doesn't hide the others. */
export function cleanLibrary(v: unknown): Library {
  const { saved, history } = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
  return {
    saved: Array.isArray(saved) ? [...new Set(saved.filter((s): s is string => typeof s === 'string'))] : [],
    history: (Array.isArray(history) ? history : [])
      .filter((h) => h && typeof h === 'object' && typeof h.slug === 'string')
      .map((h) => ({ slug: h.slug, progress: Math.min(100, Math.max(0, num(h.progress))), at: num(h.at) })),
  };
}

export function readLibrary(): Library {
  if (cache) return cache;
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* no storage: this visit only */ }
  try {
    cache = raw ? cleanLibrary(JSON.parse(raw)) : EMPTY;
  } catch {
    // Can't be read: put it aside before anything is saved over it
    try { localStorage.setItem(`${KEY}-unreadable`, raw!); } catch { /* full */ }
    cache = EMPTY;
  }
  return cache;
}

let warned = false;
export function writeLibrary(next: Library) {
  cache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); warned = false; } catch {
    if (!warned) toast("This browser wouldn't save that, so your list will only last until you close the page.");
    warned = true;
  }
  listeners.forEach((l) => l());
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === null) { cache = null; listeners.forEach((l) => l()); }
  });
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useLibrary(): Library {
  return useSyncExternalStore(subscribe, readLibrary, () => EMPTY);
}

/** Back to how it was, in the same order, with anything added since on top. */
const putBack = (key: 'saved' | 'history', old: Library) => () => {
  const now = readLibrary();
  if (key === 'saved') writeLibrary({ ...now, saved: [...now.saved.filter((s) => !old.saved.includes(s)), ...old.saved] });
  else writeLibrary({ ...now, history: [...now.history, ...old.history.filter((h) => !now.history.some((n) => n.slug === h.slug))].slice(0, HISTORY_MAX) });
};

export function toggleSaved(slug: string) {
  const lib = readLibrary();
  const had = lib.saved.includes(slug);
  writeLibrary({ ...lib, saved: had ? lib.saved.filter((s) => s !== slug) : [slug, ...lib.saved] });
  if (had) toast('Removed from your saved posts.', { label: 'Undo', run: putBack('saved', lib) });
}

export function recordProgress(slug: string, progress: number) {
  const lib = readLibrary();
  const prev = lib.history.find((h) => h.slug === slug);
  const p = Math.max(prev?.progress ?? 0, Math.round(progress));
  if (prev && prev.progress === p && Date.now() - prev.at < 60_000) return;
  writeLibrary({ ...lib, history: [{ slug, progress: p, at: Date.now() }, ...lib.history.filter((h) => h.slug !== slug)].slice(0, HISTORY_MAX) });
}

export function deleteAll(key: 'saved' | 'history') {
  const lib = readLibrary();
  if (!lib[key].length) return;
  writeLibrary({ ...lib, [key]: [] });
  toast(key === 'saved' ? 'Your saved posts were deleted.' : 'Your reading history was deleted.', { label: 'Undo', run: putBack(key, lib) });
}

/* ── Backup ─────────────────────────────────────────────────── */
export const makeBackup = (settings: Settings, now = new Date()) => {
  const library = readLibrary();
  return JSON.stringify({
    app: 'promptuary-blog', version: 1, appVersion: APP_VERSION, createdAt: now.toISOString(),
    counts: { saved: library.saved.length, history: library.history.length },
    settings, library,
  }, null, 2);
};

export interface Backup { library: Library; settings: Settings | null; date: string | null }

/** Reads a backup, or says in words why the file isn't one. Also reads the "Export my data" file from 2.1.0. */
export function readBackup(text: string): Backup | string {
  let v: Record<string, unknown>;
  try { v = JSON.parse(text); } catch { return "This file isn't a Blog backup. Choose one named promptuary-blog-backup."; }
  if (!v || typeof v !== 'object') return "This file isn't a Blog backup. Choose one named promptuary-blog-backup.";
  if (v.app !== undefined && v.app !== 'promptuary-blog') return 'This backup is from another app. Choose one from Blog.';
  if (!v.library || typeof v.library !== 'object') return "This file isn't a Blog backup. Choose one named promptuary-blog-backup.";
  if (typeof v.version === 'number' && v.version > 1) return 'This backup was made by a newer version of the blog. Reload the page, then try again.';
  const date = v.createdAt ?? v.exportedAt;
  return {
    library: cleanLibrary(v.library),
    settings: v.settings && typeof v.settings === 'object' ? cleanSettings(v.settings) : null,
    date: typeof date === 'string' && !Number.isNaN(Date.parse(date)) ? date : null,
  };
}

/** Adds a backup to what is here. Nothing is removed; the furthest progress and the newest visit are kept. */
export function mergeLibrary(here: Library, other: Library): Library {
  const history = new Map(here.history.map((h) => [h.slug, h]));
  for (const h of other.history) {
    const mine = history.get(h.slug);
    history.set(h.slug, mine ? { slug: h.slug, progress: Math.max(mine.progress, h.progress), at: Math.max(mine.at, h.at) } : h);
  }
  return {
    saved: [...here.saved, ...other.saved.filter((s) => !here.saved.includes(s))],
    history: [...history.values()].sort((a, b) => b.at - a.at).slice(0, HISTORY_MAX),
  };
}

/** What the reader's own data takes up here, in characters. */
export function spaceUsed() {
  try {
    return [KEY, `${KEY}-unreadable`, SETTINGS_KEY].reduce((n, k) => n + (localStorage.getItem(k)?.length ?? 0), 0);
  } catch { return 0; }
}
