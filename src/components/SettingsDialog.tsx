import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSettings } from '../context/ThemeContext';
import { LOOKS, THEMES, type LookId, type Settings, type Tri } from '../settings';
import { clearHistory, clearSaved, exportLibrary, useLibrary } from '../lib/library';
import { LANGUAGES, support, voices } from '../lib/onDevice';
import { Palette, Contrast, TextStyle, Device, Lock, X, Settings as Gear, Check, Download, Trash, Refresh } from '../icons';

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'accessibility', label: 'Accessibility', icon: Contrast },
  { id: 'reading', label: 'Reading', icon: TextStyle },
  { id: 'device', label: 'On device', icon: Device },
  { id: 'data', label: 'Your data', icon: Lock },
] as const;

export default function SettingsDialog() {
  const { settingsOpen, section } = useSettings();
  return settingsOpen ? <Dialog initial={section} /> : null;
}

function Dialog({ initial }: { initial: string }) {
  const { settings, set, reset, closeSettings } = useSettings();
  const [section, setSection] = useState(initial);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSettings();
      if (e.key === 'Tab' && dialogRef.current) {
        const f = dialogRef.current.querySelectorAll<HTMLElement>('button, [href], input, select, [tabindex]:not([tabindex="-1"])');
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; prevFocus?.focus(); };
  }, [closeSettings]);

  return (
    <div className="fixed inset-0 z-[110] grid place-items-center p-3 sm:p-6 bg-[var(--bg-overlay)] anim-fade" onMouseDown={(e) => { if (e.target === e.currentTarget) closeSettings(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="settings-title" className="panel settings w-full max-w-[880px] h-[min(720px,92vh)] flex flex-col overflow-hidden anim-pop">
        <header className="flex items-center justify-between gap-3 px-5 h-16 border-b border-line shrink-0">
          <h2 id="settings-title" className="m-0 flex items-center gap-2.5 text-[18px] font-extrabold tracking-tight"><Gear size={20} />Settings</h2>
          <div className="flex items-center gap-2">
            <span className="hidden sm:inline meta">Saved in this browser only</span>
            <button ref={closeRef} onClick={closeSettings} className="icon-btn" aria-label="Close settings"><X size={18} /></button>
          </div>
        </header>
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
          <nav className="settings-nav shrink-0" aria-label="Settings sections">
            {SECTIONS.map((s) => (
              <button key={s.id} onClick={() => setSection(s.id)} aria-current={section === s.id ? 'page' : undefined} className="settings-tab">
                <s.icon size={16} /><span>{s.label}</span>
              </button>
            ))}
          </nav>
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-7" role="region" aria-label={SECTIONS.find((s) => s.id === section)?.label} tabIndex={0}>
            {section === 'appearance' && <Appearance settings={settings} set={set} />}
            {section === 'accessibility' && <Accessibility settings={settings} set={set} />}
            {section === 'reading' && <Reading settings={settings} set={set} />}
            {section === 'device' && <OnDevice settings={settings} set={set} />}
            {section === 'data' && <Data settings={settings} reset={reset} />}
          </div>
        </div>
      </div>
    </div>
  );
}

type SetFn = <K extends keyof Settings>(key: K, value: Settings[K]) => void;
interface P { settings: Settings; set: SetFn }

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mb-8 last:mb-0">
      <h3 className="m-0 text-[15px] font-bold">{title}</h3>
      {hint && <p className="m-0 mt-1 meta">{hint}</p>}
      <div className="mt-3.5">{children}</div>
    </section>
  );
}

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`setting-row ${disabled ? 'opacity-55' : 'cursor-pointer'}`}>
      <span className="min-w-0"><span className="block font-semibold text-[14px]">{label}</span>{hint && <span className="block meta mt-0.5">{hint}</span>}</span>
      <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Segmented<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

function TriRow({ label, hint, value, onChange }: { label: string; hint: string; value: Tri; onChange: (v: Tri) => void }) {
  return (
    <div className="setting-row">
      <span className="min-w-0"><span className="block font-semibold text-[14px]">{label}</span><span className="block meta mt-0.5">{hint}</span></span>
      <Segmented label={label} value={value} onChange={onChange} options={[{ value: 'system', label: 'System' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
    </div>
  );
}

/* ── Appearance ─────────────────────────────────────────────── */
function LookPreview({ id }: { id: LookId }) {
  return (
    <span className={`look-preview lp-${id}`} aria-hidden="true">
      <span className="lp-card"><span className="lp-line w-[70%]" /><span className="lp-line w-[45%]" /><span className="lp-chip" /></span>
    </span>
  );
}

function Appearance({ settings, set }: P) {
  return (
    <>
      <Group title="Look" hint="The style of the whole site. Every look works with every colour theme.">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" role="radiogroup" aria-label="Look">
          {LOOKS.map((l) => (
            <button key={l.id} role="radio" aria-checked={settings.look === l.id} onClick={() => set('look', l.id)} className="choice text-left">
              <LookPreview id={l.id} />
              <span className="flex items-center justify-between gap-2 mt-2.5">
                <span className="font-bold text-[14px]">{l.label}</span>
                {settings.look === l.id && <span className="choice-check"><Check size={12} variant="outline" /></span>}
              </span>
              <span className="block meta text-[12px] mt-0.5 leading-snug">{l.blurb}</span>
            </button>
          ))}
        </div>
      </Group>
      <Group title="Colour theme" hint={`${THEMES.length} themes. Light themes first, then dark.`}>
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5" role="radiogroup" aria-label="Colour theme">
          {[...THEMES].sort((a, b) => Number(a.dark) - Number(b.dark)).map((t) => (
            <button key={t.id} role="radio" aria-checked={settings.theme === t.id} onClick={() => set('theme', t.id)} className="choice choice-sm">
              <span className="swatch" aria-hidden="true" style={{ background: t.swatch[0] }}>
                <span style={{ background: t.swatch[1] }} />
                <span style={{ background: t.swatch[2] }} />
              </span>
              <span className="flex items-center justify-between gap-1 mt-2">
                <span className="font-semibold text-[13px]">{t.label}</span>
                {settings.theme === t.id && <span className="choice-check"><Check size={12} variant="outline" /></span>}
              </span>
            </button>
          ))}
        </div>
      </Group>
    </>
  );
}

/* ── Accessibility ──────────────────────────────────────────── */
function Accessibility({ settings, set }: P) {
  return (
    <>
      <Group title="Contrast and effects" hint="System follows your operating system's setting.">
        <div className="grid gap-2">
          <TriRow label="High contrast" hint="Solid surfaces, stronger text and borders, no gradients." value={settings.highContrast} onChange={(v) => set('highContrast', v)} />
          <TriRow label="Reduce motion" hint="Turns off hover lifts, page fades and smooth scrolling." value={settings.reduceMotion} onChange={(v) => set('reduceMotion', v)} />
          <TriRow label="Reduce transparency" hint="Replaces glass and blur with solid panels." value={settings.reduceTransparency} onChange={(v) => set('reduceTransparency', v)} />
        </div>
      </Group>
      <Group title="Shortcuts">
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 m-0 text-[14px]">
          {[['⌘K or /', 'Search posts'], [',', 'Open settings'], ['Esc', 'Close a dialog']].map(([k, v]) => (
            <div key={k} className="contents"><dt><kbd className="kbd">{k}</kbd></dt><dd className="m-0 text-ink-2">{v}</dd></div>
          ))}
        </dl>
      </Group>
    </>
  );
}

/* ── Reading ────────────────────────────────────────────────── */
function Reading({ settings, set }: P) {
  return (
    <>
      <Group title="Text" hint="Applies to post pages.">
        <div className="grid gap-2">
          <div className="setting-row"><span className="font-semibold text-[14px]">Text size</span>
            <Segmented label="Text size" value={settings.textSize} onChange={(v) => set('textSize', v)} options={[{ value: 0, label: 'S' }, { value: 1, label: 'M' }, { value: 2, label: 'L' }, { value: 3, label: 'XL' }]} /></div>
          <div className="setting-row"><span className="font-semibold text-[14px]">Line spacing</span>
            <Segmented label="Line spacing" value={settings.lineSpacing} onChange={(v) => set('lineSpacing', v)} options={[{ value: 0, label: 'Tight' }, { value: 1, label: 'Normal' }, { value: 2, label: 'Airy' }]} /></div>
          <div className="setting-row"><span className="font-semibold text-[14px]">Column width</span>
            <Segmented label="Column width" value={settings.width} onChange={(v) => set('width', v)} options={[{ value: 'narrow', label: 'Narrow' }, { value: 'default', label: 'Default' }, { value: 'wide', label: 'Wide' }]} /></div>
          <Toggle label="Justify text" hint="Even right edges, with hyphenation." checked={settings.justify} onChange={(v) => set('justify', v)} />
        </div>
      </Group>
      <Group title="Page">
        <div className="grid gap-2">
          <Toggle label="Show “In short” takeaways" checked={settings.showTakeaways} onChange={(v) => set('showTakeaways', v)} />
          <Toggle label="Show cover art" hint="Turn off for a text-only reading list." checked={settings.showCovers} onChange={(v) => set('showCovers', v)} />
        </div>
      </Group>
      <div className="preview-prose card p-5" data-size={settings.textSize} data-leading={settings.lineSpacing} data-justify={settings.justify || undefined}>
        <p className="eyebrow m-0 mb-2">Preview</p>
        <p className="m-0">An agent loop is a model, a set of tools and a stopping rule. Most of the engineering lives in the tools: what they can touch, how they fail, and what the model sees when they do.</p>
      </div>
    </>
  );
}

function Status({ ok }: { ok: boolean }) {
  return <span className={`status ${ok ? 'is-ok' : ''}`}>{ok ? 'Available' : 'Not in this browser'}</span>;
}

/* ── On device ──────────────────────────────────────────────── */
function OnDevice({ settings, set }: P) {
  const s = support();
  const [vs, setVs] = useState(voices);
  useEffect(() => {
    if (!s.speech) return;
    const on = () => setVs(voices());
    speechSynthesis.addEventListener('voiceschanged', on);
    return () => speechSynthesis.removeEventListener('voiceschanged', on);
  }, [s.speech]);
  return (
    <>
      <p className="m-0 mb-6 text-[14px] text-ink-2 leading-relaxed">These features run on your computer with your browser's own models and voices. Posts are never sent to a server. Summaries and translations need a recent Chrome with built-in AI; the model downloads once.</p>
      <Group title="Built-in AI">
        <div className="grid gap-2">
          <Toggle label="Show summarize and translate" hint="Adds buttons to post pages when your browser supports them." checked={settings.onDeviceAi} onChange={(v) => set('onDeviceAi', v)} />
          <div className="setting-row"><span className="font-semibold text-[14px]">Summarizer</span><Status ok={s.summarizer} /></div>
          <div className="setting-row"><span className="font-semibold text-[14px]">Translator</span><Status ok={s.translator} /></div>
          <label className="setting-row">
            <span className="font-semibold text-[14px]">Translate posts into</span>
            <select className="select" value={settings.translateTo} onChange={(e) => set('translateTo', e.target.value)}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </label>
        </div>
      </Group>
      <Group title="Read aloud" hint="Uses your system's voices.">
        <div className="grid gap-2">
          <div className="setting-row"><span className="font-semibold text-[14px]">Speech</span><Status ok={s.speech} /></div>
          <label className="setting-row">
            <span className="font-semibold text-[14px]">Voice</span>
            <select className="select max-w-[60%]" value={settings.voiceURI} onChange={(e) => set('voiceURI', e.target.value)} disabled={!s.speech}>
              <option value="">System default</option>
              {vs.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>)}
            </select>
          </label>
          <div className="setting-row"><span className="font-semibold text-[14px]">Speed</span>
            <Segmented label="Speed" value={settings.speechRate} onChange={(v) => set('speechRate', v)} options={[{ value: 0.85, label: '0.85×' }, { value: 1, label: '1×' }, { value: 1.25, label: '1.25×' }, { value: 1.5, label: '1.5×' }]} /></div>
        </div>
      </Group>
    </>
  );
}

/* ── Data ───────────────────────────────────────────────────── */
function Data({ settings, reset }: { settings: Settings; reset: () => void }) {
  const lib = useLibrary();
  const { set } = useSettings();
  return (
    <>
      <p className="m-0 mb-6 text-[14px] text-ink-2 leading-relaxed">This blog has no accounts, cookies or analytics. Your settings, saved posts and reading history live in this browser's local storage and nowhere else.</p>
      <Group title="Library">
        <div className="grid gap-2">
          <Toggle label="Remember what I read" hint="Powers “Continue reading” on the home page." checked={settings.rememberHistory} onChange={(v) => { set('rememberHistory', v); if (!v) clearHistory(); }} />
          <div className="setting-row"><span className="text-[14px]"><b>{lib.saved.length}</b> saved posts</span><button className="btn btn-sm" onClick={clearSaved} disabled={!lib.saved.length}><Trash size={14} />Clear</button></div>
          <div className="setting-row"><span className="text-[14px]"><b>{lib.history.length}</b> posts in history</span><button className="btn btn-sm" onClick={clearHistory} disabled={!lib.history.length}><Trash size={14} />Clear</button></div>
        </div>
      </Group>
      <Group title="Backup and reset">
        <div className="flex flex-wrap gap-2.5">
          <button className="btn" onClick={() => exportLibrary(settings)}><Download size={16} />Export my data (JSON)</button>
          <button className="btn" onClick={reset}><Refresh size={16} />Reset settings</button>
        </div>
      </Group>
    </>
  );
}
