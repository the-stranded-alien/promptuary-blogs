/**
 * Reader settings. Everything is stored in this browser only (localStorage).
 * The pre-paint script in index.html applies the same classes before React
 * loads, so keep STORAGE_KEY and the class names in sync with it.
 */
export const STORAGE_KEY = 'promptuary-blog:settings';

export type LookId = 'glass' | 'brutal' | 'retro' | 'minimal';
export type ThemeId =
  | 'light' | 'dark' | 'sepia' | 'midnight'
  | 'ocean' | 'forest' | 'sun' | 'nord' | 'solarized' | 'monokai' | 'neon' | 'marble';
export type Tri = 'system' | 'on' | 'off';

export interface Settings {
  look: LookId;
  theme: ThemeId;
  highContrast: Tri;
  reduceMotion: Tri;
  reduceTransparency: Tri;
  textSize: 0 | 1 | 2 | 3;
  lineSpacing: 0 | 1 | 2;
  width: 'narrow' | 'default' | 'wide';
  justify: boolean;
  showTakeaways: boolean;
  showCovers: boolean;
  onDeviceAi: boolean;
  translateTo: string;
  voiceURI: string;
  speechRate: number;
  rememberHistory: boolean;
}

export const DEFAULTS: Settings = {
  look: 'glass',
  theme: 'light',
  highContrast: 'system',
  reduceMotion: 'system',
  reduceTransparency: 'system',
  textSize: 1,
  lineSpacing: 1,
  width: 'default',
  justify: false,
  showTakeaways: true,
  showCovers: true,
  onDeviceAi: true,
  translateTo: 'es',
  voiceURI: '',
  speechRate: 1,
  rememberHistory: true,
};

export interface LookDef { id: LookId; label: string; blurb: string }
export const LOOKS: LookDef[] = [
  { id: 'glass', label: 'Glass', blurb: 'Frosted panels over a colour aurora.' },
  { id: 'brutal', label: 'Brutal', blurb: 'Thick ink lines, flat fills, hard shadows.' },
  { id: 'retro', label: 'Retro', blurb: 'Neon horizon, grid floor, mono labels.' },
  { id: 'minimal', label: 'Minimal', blurb: 'Quiet surfaces, soft depth, no decoration.' },
];

export interface ThemeDef { id: ThemeId; label: string; dark: boolean; swatch: [string, string, string] }
/** Swatches are previews only; the real values live in index.css. */
export const THEMES: ThemeDef[] = [
  { id: 'light', label: 'Light', dark: false, swatch: ['#F4F3FA', '#FFFFFF', '#FEAA02'] },
  { id: 'dark', label: 'Dark', dark: true, swatch: ['#0E0C1A', '#16142A', '#9D7BFF'] },
  { id: 'sepia', label: 'Sepia', dark: false, swatch: ['#F3ECDC', '#FBF7EE', '#8A5300'] },
  { id: 'midnight', label: 'Midnight', dark: true, swatch: ['#070B1A', '#0E1430', '#7AA2FF'] },
  { id: 'ocean', label: 'Ocean', dark: true, swatch: ['#0A1824', '#0F2130', '#38BDF8'] },
  { id: 'forest', label: 'Forest', dark: false, swatch: ['#E3ECE2', '#F7FAF6', '#2F7D4F'] },
  { id: 'sun', label: 'Sun', dark: false, swatch: ['#FBEDD0', '#FFFDF7', '#C2410C'] },
  { id: 'nord', label: 'Nord', dark: true, swatch: ['#242933', '#2E3440', '#88C0D0'] },
  { id: 'solarized', label: 'Solarized', dark: false, swatch: ['#EEE8D5', '#FDF6E3', '#165C8D'] },
  { id: 'monokai', label: 'Monokai', dark: true, swatch: ['#1E1F1A', '#272822', '#FF6B9A'] },
  { id: 'neon', label: 'Neon', dark: true, swatch: ['#07060F', '#0F0D20', '#FF2BD6'] },
  { id: 'marble', label: 'Marble', dark: false, swatch: ['#ECECEC', '#FFFFFF', '#111111'] },
];
export const themeById = (id: string) => THEMES.find((t) => t.id === id) ?? THEMES[0];

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Settings>) };
      if (!LOOKS.some((l) => l.id === s.look)) s.look = DEFAULTS.look;
      if (!THEMES.some((t) => t.id === s.theme)) s.theme = DEFAULTS.theme;
      return s;
    }
    // Carry over the theme chosen in the previous version of the blog.
    const old = localStorage.getItem('promptuary-blog:theme');
    if (old === 'dark' || old === 'sepia') return { ...DEFAULTS, theme: old };
  } catch { /* private mode or bad JSON: defaults */ }
  return DEFAULTS;
}

export function saveSettings(s: Settings) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch { /* private mode: this visit only */ }
}

const mq = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;
export const resolveTri = (v: Tri, query: string) => (v === 'system' ? mq(query) : v === 'on');

/** Put the look, theme and accessibility classes on <html>. */
export function applySettings(s: Settings) {
  const root = document.documentElement;
  const theme = themeById(s.theme);
  root.dataset.look = s.look;
  root.dataset.theme = theme.id;
  root.classList.toggle('dark', theme.dark);
  root.classList.toggle('high-contrast', resolveTri(s.highContrast, '(prefers-contrast: more)'));
  root.classList.toggle('reduce-motion', resolveTri(s.reduceMotion, '(prefers-reduced-motion: reduce)'));
  root.classList.toggle('reduce-transparency', resolveTri(s.reduceTransparency, '(prefers-reduced-transparency: reduce)'));
  root.classList.toggle('no-covers', !s.showCovers);
  root.style.colorScheme = theme.dark ? 'dark' : 'light';
  requestAnimationFrame(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', getComputedStyle(document.body).backgroundColor);
  });
}
