/** Offline copy, update notice and installing. */
import { useSyncExternalStore } from 'react';
import { SETTINGS_KEY, VERSION_KEY } from './keys';
import { APP_VERSION } from './releases';
import { toast } from './toast';

/** A file of the app that couldn't be fetched, as Chrome, Firefox and Safari put it. */
export const isMissingCode = (error: unknown) => error instanceof Error && /dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(error.message);

const updated = () => toast('The blog was updated.', { label: 'Reload', run: () => location.reload() }, true);

export function startWorker() {
  // A page opened before a deploy can ask for a file that is gone. An error inside a file that did load is something else
  window.addEventListener('vite:preloadError', (e) => { if (navigator.onLine && isMissingCode((e as Event & { payload?: unknown }).payload)) updated(); });
  if (!('serviceWorker' in navigator)) return;
  if (!import.meta.env.PROD) {
    // A worker left on this port by a production build would serve old files
    navigator.serviceWorker.getRegistrations().then((all) => all.forEach((r) => r.unregister())).catch(() => {});
    return;
  }
  const first = !navigator.serviceWorker.controller;
  let told = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (first || told) return;
    told = true;
    updated();
  });
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
}

/**
 * Whether this visit is the first one after an update. Worked out once, when the
 * page loads: React may run a component's first render twice, and the second
 * answer would be no. A reader from before 2.2.0 has settings but no version.
 */
export const isUpdate = (() => {
  try {
    const last = localStorage.getItem(VERSION_KEY);
    const known = last !== null || localStorage.getItem(SETTINGS_KEY) !== null;
    if (last !== APP_VERSION) localStorage.setItem(VERSION_KEY, APP_VERSION);
    return known && last !== APP_VERSION;
  } catch { return false; }
})();

const onLine = (l: () => void) => {
  window.addEventListener('online', l);
  window.addEventListener('offline', l);
  return () => { window.removeEventListener('online', l); window.removeEventListener('offline', l); };
};
export const useOnline = () => useSyncExternalStore(onLine, () => navigator.onLine, () => true);

type InstallState = 'installed' | 'available' | 'unavailable';
interface InstallPrompt extends Event { prompt(): Promise<unknown> }
let offer: InstallPrompt | null = null;
let installed = typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e as InstallPrompt; tell(); });
  window.addEventListener('appinstalled', () => { installed = true; offer = null; tell(); });
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const state = (): InstallState => (installed ? 'installed' : offer ? 'available' : 'unavailable');
export const useInstall = () => useSyncExternalStore(subscribe, state, () => 'unavailable' as const);
export async function install() {
  const o = offer;
  if (!o) return;
  offer = null;
  await o.prompt();
  tell();
}
