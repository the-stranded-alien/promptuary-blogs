/**
 * The reader's own library: saved posts and reading progress.
 * Stored only in this browser (localStorage). Nothing is sent anywhere.
 */
import { useSyncExternalStore } from 'react';

const KEY = 'promptuary-blog:library';

export interface HistoryEntry { slug: string; progress: number; at: number }
export interface Library { saved: string[]; history: HistoryEntry[] }

const EMPTY: Library = { saved: [], history: [] };
let cache: Library | null = null;
const listeners = new Set<() => void>();

function read(): Library {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as Partial<Library>) : {};
    cache = {
      saved: Array.isArray(v.saved) ? v.saved.filter((s) => typeof s === 'string') : [],
      history: Array.isArray(v.history) ? v.history.filter((h) => h && typeof h.slug === 'string') : [],
    };
  } catch {
    cache = EMPTY;
  }
  return cache;
}

function write(next: Library) {
  cache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* private mode: this visit only */ }
  listeners.forEach((l) => l());
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) { cache = null; listeners.forEach((l) => l()); }
  });
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useLibrary(): Library {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

export function toggleSaved(slug: string) {
  const lib = read();
  const saved = lib.saved.includes(slug) ? lib.saved.filter((s) => s !== slug) : [slug, ...lib.saved];
  write({ ...lib, saved });
}

export function recordProgress(slug: string, progress: number) {
  const lib = read();
  const prev = lib.history.find((h) => h.slug === slug);
  const p = Math.max(prev?.progress ?? 0, Math.round(progress));
  if (prev && prev.progress === p && Date.now() - prev.at < 60_000) return;
  const history = [{ slug, progress: p, at: Date.now() }, ...lib.history.filter((h) => h.slug !== slug)].slice(0, 100);
  write({ ...lib, history });
}

export function clearHistory() { write({ ...read(), history: [] }); }
export function clearSaved() { write({ ...read(), saved: [] }); }

export function exportLibrary(settings: unknown) {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), settings, library: read() }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'promptuary-blog-data.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
