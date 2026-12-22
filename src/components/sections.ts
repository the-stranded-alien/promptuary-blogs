import type { SectionId } from '../context/ThemeContext';
import { App, Contrast, History, Info, Lightning, Palette, Storage, TextStyle, type Icon } from '../icons';

/** The sections of Settings, in order. `words` help search find them. */
export const SECTIONS: { id: SectionId; label: string; icon: Icon; words: string }[] = [
  { id: 'appearance', label: 'Appearance', icon: Palette, words: 'look theme dark light colour' },
  { id: 'accessibility', label: 'Accessibility', icon: Contrast, words: 'high contrast motion transparency' },
  { id: 'reading', label: 'Reading', icon: TextStyle, words: 'text size line spacing width justify covers' },
  { id: 'features', label: 'Features', icon: Lightning, words: 'hide ai read aloud voice translate history' },
  { id: 'storage', label: 'Storage', icon: Storage, words: 'back up restore delete space data' },
  { id: 'app', label: 'App', icon: App, words: 'install offline' },
  { id: 'versions', label: 'Versions', icon: History, words: 'release notes whats new' },
  { id: 'about', label: 'About', icon: Info, words: 'version source privacy' },
];
