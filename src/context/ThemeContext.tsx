import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { applySettings, loadSettings, saveSettings, DEFAULTS, type Settings } from '../settings';

interface SettingsContextValue {
  settings: Settings;
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  reset: () => void;
  settingsOpen: boolean;
  openSettings: (section?: string) => void;
  closeSettings: () => void;
  section: string;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [settingsOpen, setOpen] = useState(false);
  const [section, setSection] = useState('appearance');

  useEffect(() => {
    applySettings(settings);
    saveSettings(settings);
  }, [settings]);

  // "System" options follow the OS while the page is open.
  useEffect(() => {
    const queries = ['(prefers-contrast: more)', '(prefers-reduced-motion: reduce)', '(prefers-reduced-transparency: reduce)'].map((q) => matchMedia(q));
    const sync = () => applySettings(settings);
    queries.forEach((q) => q.addEventListener('change', sync));
    return () => queries.forEach((q) => q.removeEventListener('change', sync));
  }, [settings]);

  const set = useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((s) => ({ ...s, [key]: value }));
  }, []);
  const reset = useCallback(() => setSettings(DEFAULTS), []);
  const openSettings = useCallback((s?: string) => { if (s) setSection(s); setOpen(true); }, []);
  const closeSettings = useCallback(() => setOpen(false), []);

  return (
    <SettingsContext.Provider value={{ settings, set, reset, settingsOpen, openSettings, closeSettings, section }}>
      {children}
    </SettingsContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used within ThemeProvider');
  return ctx;
}
