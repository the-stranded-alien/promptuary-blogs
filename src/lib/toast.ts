/** One short message at the bottom of the screen, with at most one action. */
import { useSyncExternalStore } from 'react';

export interface Toast { id: number; text: string; action?: { label: string; run: () => void }; stays?: boolean }
let current: Toast | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let count = 0;
const listeners = new Set<() => void>();
const show = (t: Toast | null) => { current = t; listeners.forEach((l) => l()); };

export function dismiss() { clearTimeout(timer); show(null); }

/** `stays`: until dismissed. Otherwise it goes after 8 seconds, the time there is for Undo. */
export function toast(text: string, action?: Toast['action'], stays = false) {
  clearTimeout(timer);
  show({ id: ++count, text, action, stays });
  if (!stays) timer = setTimeout(() => show(null), 8000);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useToast = () => useSyncExternalStore(subscribe, () => current, () => null);
