import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useSettings } from '../context/ThemeContext';
import { themeById } from '../settings';
import { posts, TOPIC_BY_ID, TOPICS, fmtDate } from '../data/posts';
import { Search, X, Sun, Moon, Menu, Rss, Settings as Gear, Bookmark } from '../icons';
import { Logo } from './ui';

const NAV_LINKS = [
  { to: '/', label: 'Today' },
  { to: '/latest', label: 'Latest' },
  ...TOPICS.filter((t) => t.id !== 'essays').map((t) => ({ to: `/topic/${t.id}`, label: t.short })),
  { to: '/about', label: 'About' },
];

export default function Navbar() {
  const { settings, set, openSettings } = useSettings();
  const isDark = themeById(settings.theme).dark;
  const flip = () => set('theme', isDark ? 'light' : 'dark');
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(true); }
      else if (/input|textarea|select/i.test((e.target as HTMLElement).tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      else if (e.key === '/') { e.preventDefault(); setSearchOpen(true); }
      else if (e.key === ',') { e.preventDefault(); openSettings(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSettings]);

  const linkCls = ({ isActive }: { isActive: boolean }) =>
    `nav-link relative px-3 py-2 rounded-full text-[14px] font-semibold no-underline whitespace-nowrap transition-colors ${
      isActive ? 'nav-active' : 'text-ink-2 hover:text-ink-1 hover:bg-surface-3'
    }`;

  return (
    <header className="site-nav sticky top-0 z-50">
      <nav className="shell h-16 flex items-center justify-between gap-4" aria-label="Main">
        <Logo />

        <div className="hidden lg:flex items-center gap-0.5">
          {NAV_LINKS.map(({ to, label }) => (
            <NavLink key={to} to={to} end={to === '/'} className={linkCls}>{label}</NavLink>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <button onClick={() => setSearchOpen(true)} className="btn btn-sm hidden sm:inline-flex text-ink-3 gap-3 pr-2" aria-label="Search posts (Command K)">
            <Search size={16} /> <span>Search</span>
            <kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded-md bg-surface-3 text-ink-3">⌘K</kbd>
          </button>
          <button onClick={() => setSearchOpen(true)} className="icon-btn sm:hidden" aria-label="Search posts"><Search size={18} /></button>
          <a href="/rss.xml" className="icon-btn hidden sm:inline-grid" aria-label="RSS feed"><Rss size={18} /></a>
          <NavLink to="/saved" className="icon-btn hidden sm:inline-grid" aria-label="Saved posts"><Bookmark size={18} /></NavLink>
          <button onClick={flip} className="icon-btn" aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}>{isDark ? <Sun size={18} /> : <Moon size={18} />}</button>
          <button onClick={() => openSettings('appearance')} className="icon-btn gear-btn" aria-label="Settings: looks, themes, accessibility, reading" title="Settings (,)"><Gear size={18} /></button>
          <button
            onClick={() => setMenuOpen((o) => !o)}
            className="lg:hidden icon-btn"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
          >
            {menuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </nav>

      {menuOpen && (
        <div className="lg:hidden border-t border-line bg-surface">
          <div className="shell py-3 grid grid-cols-2 gap-1">
            {NAV_LINKS.map(({ to, label }) => (
              <NavLink key={to} to={to} end={to === '/'} onClick={() => setMenuOpen(false)} className={linkCls}>{label}</NavLink>
            ))}
          </div>
          <div className="shell pb-4 flex items-center gap-2">
            <NavLink to="/saved" onClick={() => setMenuOpen(false)} className="btn btn-sm"><Bookmark size={16} />Saved</NavLink>
            <button onClick={() => { setMenuOpen(false); openSettings('appearance'); }} className="btn btn-sm"><Gear size={16} />Settings</button>
          </div>
        </div>
      )}

      {searchOpen && <SearchDialog onClose={() => setSearchOpen(false)} />}
    </header>
  );
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return posts.slice(0, 8);
    return posts
      .filter((p) => {
        const hay = `${p.title} ${p.dek} ${p.tags.join(' ')} ${TOPIC_BY_ID[p.topic].label}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 12);
  }, [q]);

  useEffect(() => {
    inputRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  const go = (slug: string) => { onClose(); navigate(`/blog/${slug}`); };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && results[active]) go(results[active].slug);
  };

  return (
    <div className="fixed inset-0 z-[100] grid place-items-start justify-center pt-[12vh] px-4 bg-[var(--bg-overlay)] anim-fade" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Search posts" className="panel w-full max-w-[640px] overflow-hidden anim-pop" onKeyDown={onKey}>
        <div className="flex items-center gap-3 px-4 h-14 border-b border-line">
          <Search size={18} />
          <label htmlFor="search-input" className="sr-only">Search posts</label>
          <input
            id="search-input"
            ref={inputRef}
            value={q}
            onChange={(e) => { setQ(e.target.value); setActive(0); }}
            placeholder="Search by title, topic or tag…"
            className="flex-1 h-full bg-transparent outline-none text-[16px] text-ink-1 placeholder:text-ink-4"
            role="combobox"
            aria-expanded="true"
            aria-controls="search-results"
            aria-activedescendant={results[active] ? `sr-${results[active].slug}` : undefined}
            autoComplete="off"
          />
          <button onClick={onClose} className="icon-btn" aria-label="Close search"><X size={16} /></button>
        </div>
        <ul id="search-results" role="listbox" aria-label="Results" className="list-none m-0 p-2 max-h-[56vh] overflow-y-auto">
          {results.length === 0 && <li className="px-3 py-8 text-center text-ink-3">No posts match “{q}”. Try a topic such as agents or GPUs.</li>}
          {results.map((p, i) => {
            const t = TOPIC_BY_ID[p.topic];
            return (
              <li
                key={p.slug}
                id={`sr-${p.slug}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => go(p.slug)}
                className={`f-${t.facet} flex items-start gap-3 px-3 py-2.5 rounded-xl cursor-pointer ${i === active ? 'bg-surface-3' : ''}`}
              >
                <span className="mt-2 w-2 h-2 rounded-full bg-[var(--c)] shrink-0" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block font-semibold text-ink-1 leading-snug">{p.title}</span>
                  <span className="block meta mt-0.5">{t.label} · {fmtDate(p.date)}</span>
                </span>
              </li>
            );
          })}
        </ul>
        <p className="px-4 py-2.5 border-t border-line meta flex gap-4">
          <span><kbd className="font-mono">↑↓</kbd> to move</span><span><kbd className="font-mono">Enter</kbd> to open</span><span><kbd className="font-mono">Esc</kbd> to close</span>
        </p>
      </div>
    </div>
  );
}
