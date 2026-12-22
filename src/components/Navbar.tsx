import { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useSettings } from '../context/ThemeContext';
import { activeTheme } from '../settings';
import { TOPICS } from '../data/posts';
import { keys } from '../lib/platform';
import { Search, X, Sun, Moon, Menu, Rss, Settings as Gear, Bookmark, Help } from '../icons';
import { Logo } from './ui';

const NAV_LINKS = [
  { to: '/', label: 'Today' },
  { to: '/latest', label: 'Latest' },
  ...TOPICS.filter((t) => t.id !== 'essays').map((t) => ({ to: `/topic/${t.id}`, label: t.short })),
  { to: '/about', label: 'About' },
];

const linkCls = ({ isActive }: { isActive: boolean }) =>
  `nav-link relative px-2.5 xl:px-3 py-1.5 rounded-full text-[14px] font-semibold no-underline whitespace-nowrap transition-colors ${
    isActive ? 'nav-active' : 'text-ink-2 hover:text-ink-1 hover:bg-surface-3'
  }`;

export default function Navbar() {
  const { settings, set, open, close } = useSettings();
  const isDark = activeTheme(settings).dark;
  const themeLabel = isDark ? 'Switch to light theme' : 'Switch to dark theme';
  const flip = () => set('theme', isDark ? 'light' : 'dark');
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); open('search'); return; }
      const el = e.target as HTMLElement;
      if (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      if (e.key === '/') { e.preventDefault(); open('search'); }
      else if (e.key === ',') { e.preventDefault(); open('settings'); }
      else if (e.key === '?') { e.preventDefault(); open('help'); }
      else if (e.key === 'Escape') { setMenuOpen(false); close(); } // close: a panel that is still loading
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  return (
    <header className="site-nav sticky top-0 z-50">
      <div className="nav-row">
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => setMenuOpen((o) => !o)} className="lg:hidden icon-btn" aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen}>
            {menuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
          <Logo />
        </div>

        <nav className="hidden lg:flex items-center justify-center gap-0.5 min-w-0" aria-label="Main">
          {NAV_LINKS.map(({ to, label }) => <NavLink key={to} to={to} end={to === '/'} className={linkCls}>{label}</NavLink>)}
        </nav>
        <span className="lg:hidden" />

        <div className="flex items-center gap-1">
          <button type="button" onClick={() => open('search')} className="find hidden sm:inline-flex">
            <Search size={16} /><span className="lg:sr-only xl:not-sr-only">Search</span><kbd aria-hidden="true">{keys('Mod+K')}</kbd>
          </button>
          <button type="button" onClick={() => open('search')} className="icon-btn tip sm:hidden" aria-label="Search" data-tooltip="Search"><Search size={18} /></button>
          <NavLink to="/saved" className="icon-btn tip hidden md:inline-grid" aria-label="Saved posts" data-tooltip="Saved posts"><Bookmark size={18} /></NavLink>
          <button type="button" onClick={flip} className="icon-btn tip hidden md:inline-grid" aria-label={themeLabel} data-tooltip={themeLabel}>{isDark ? <Sun size={18} /> : <Moon size={18} />}</button>
          <button type="button" onClick={() => open('settings')} className="icon-btn tip gear-btn" aria-label="Settings" data-tooltip="Settings"><Gear size={18} /></button>
          <button type="button" onClick={() => open('help')} className="icon-btn tip tip-end" aria-label="Help" data-tooltip="Help"><Help size={18} /></button>
        </div>
      </div>

      {menuOpen && (
        <nav className="nav-menu lg:hidden" aria-label="Menu">
          <div className="shell py-3 grid grid-cols-2 gap-1">
            {NAV_LINKS.map(({ to, label }) => (
              <NavLink key={to} to={to} end={to === '/'} onClick={() => setMenuOpen(false)} className={linkCls}>{label}</NavLink>
            ))}
          </div>
          <div className="shell pb-4 flex flex-wrap items-center gap-2">
            <NavLink to="/saved" onClick={() => setMenuOpen(false)} className="btn btn-sm"><Bookmark size={16} />Saved</NavLink>
            <button type="button" onClick={flip} className="btn btn-sm">{isDark ? <Sun size={16} /> : <Moon size={16} />}{isDark ? 'Light theme' : 'Dark theme'}</button>
            <a href="/rss.xml" className="btn btn-sm"><Rss size={16} />RSS</a>
          </div>
        </nav>
      )}
    </header>
  );
}
