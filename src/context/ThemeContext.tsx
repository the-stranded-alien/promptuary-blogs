import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { SETTINGS_KEY } from '../lib/keys';
import { applySettings, loadSettings, saveSettings, DEFAULTS, type Settings } from '../settings';

export type SectionId = 'appearance' | 'accessibility' | 'reading' | 'features' | 'storage' | 'app' | 'versions' | 'about';
export type Panel = 'settings' | 'help' | 'search' | null;

interface SettingsContextValue {
  settings: Settings;
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  /** Replaces every setting at once: a restore, or going back to the defaults. */
  replace: (s: Settings) => void;
  /** Only one of Settings, Help and search is open at a time. */
  panel: Panel;
  open: (panel: Exclude<Panel, null>, section?: SectionId) => void;
  close: () => void;
  section: SectionId;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);
const SYSTEM = ['(prefers-color-scheme: dark)', '(prefers-contrast: more)', '(prefers-reduced-motion: reduce)', '(prefers-reduced-transparency: reduce)'];

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [panel, setPanel] = useState<Panel>(null);
  const [section, setSection] = useState<SectionId>('appearance');
  const [, setSystem] = useState(0);

  useEffect(() => {
    applySettings(settings);
    saveSettings(settings);
  }, [settings]);

  // "System" options follow the device while the page is open.
  useEffect(() => {
    const queries = SYSTEM.map((q) => matchMedia(q));
    const sync = () => { applySettings(settings); setSystem((n) => n + 1); };
    queries.forEach((q) => q.addEventListener('change', sync));
    return () => queries.forEach((q) => q.removeEventListener('change', sync));
  }, [settings]);

  // A change in another tab shows here at once.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === SETTINGS_KEY && e.newValue) setSettings(loadSettings()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const set = useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => {
    const change = () => setSettings((s) => ({ ...s, [key]: value }));
    const still = document.documentElement.classList.contains('reduce-motion');
    if ((key === 'theme' || key === 'look') && !still && !document.hidden && document.startViewTransition) document.startViewTransition(() => flushSync(change));
    else change();
  }, []);
  const open = useCallback((p: Exclude<Panel, null>, s?: SectionId) => { setSection(s ?? 'appearance'); setPanel(p); }, []);
  const close = useCallback(() => setPanel(null), []);
  const value = useMemo(() => ({ settings, set, replace: setSettings, panel, open, close, section }), [settings, set, panel, open, close, section]);

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used within ThemeProvider');
  return ctx;
}
export { DEFAULTS };
