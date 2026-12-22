import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { DEFAULTS, useSettings, type SectionId } from '../context/ThemeContext';
import { LOOKS, THEMES, type LookId, type Settings, type ThemeChoice, type Tri } from '../settings';
import { deleteAll, makeBackup, mergeLibrary, readBackup, readLibrary, spaceUsed, useLibrary, writeLibrary, type Backup } from '../lib/library';
import { BACKUP_KEY } from '../lib/keys';
import { LANGUAGES, support, voices } from '../lib/onDevice';
import { download, localDay } from '../lib/platform';
import { install, useInstall } from '../lib/pwa';
import { APP_VERSION, RELEASES } from '../lib/releases';
import { toast } from '../lib/toast';
import { Check, Download, Lock, Refresh, Shield, Trash, Upload } from '../icons';
import Dialog from './Dialog';
import Segmented, { radioKeys } from './Segmented';
import { SECTIONS } from './sections';

export default function SettingsDialog() {
  const { settings, set, replace, section: start, close } = useSettings();
  const [section, setSection] = useState<SectionId>(start);
  const panel = useRef<HTMLDivElement>(null);
  const title = useId();
  const go = (id: SectionId) => { setSection(id); panel.current?.scrollTo(0, 0); };
  return (
    <Dialog title="Settings" note="Saved in this browser." className="settings" bare onClose={close}>
      <div className="settings-body">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button key={s.id} type="button" onClick={() => go(s.id)} aria-current={section === s.id ? 'true' : undefined} className="settings-tab"><s.icon size={16} /><span>{s.label}</span></button>
          ))}
        </nav>
        <div ref={panel} className="settings-panel" role="region" aria-labelledby={title} tabIndex={0}>
          <h3 id={title} className="settings-title">{SECTIONS.find((s) => s.id === section)?.label}</h3>
          {section === 'appearance' && <Appearance settings={settings} set={set} />}
          {section === 'accessibility' && <Accessibility settings={settings} set={set} />}
          {section === 'reading' && <Reading settings={settings} set={set} />}
          {section === 'features' && <Features settings={settings} set={set} />}
          {section === 'storage' && <Storage settings={settings} replace={replace} />}
          {section === 'app' && <AppPanel />}
          {section === 'versions' && <Versions />}
          {section === 'about' && <About />}
        </div>
      </div>
    </Dialog>
  );
}

type SetFn = <K extends keyof Settings>(key: K, value: Settings[K]) => void;
interface P { settings: Settings; set: SetFn }

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mb-6 last:mb-0">
      <h4 className="m-0 text-[14px] font-bold">{title}</h4>
      {hint && <p className="m-0 mt-0.5 meta">{hint}</p>}
      <div className="mt-3 grid gap-2">{children}</div>
    </section>
  );
}

const Label = ({ label, hint }: { label: string; hint?: ReactNode }) => (
  <span className="min-w-0 flex-1"><span className="block font-semibold text-[13px]">{label}</span>{hint && <span className="block text-[12.5px] leading-snug text-ink-3 mt-0.5">{hint}</span>}</span>
);

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children?: ReactNode }) {
  return <div className="setting-row"><Label label={label} hint={hint} />{children}</div>;
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="setting-row is-switch cursor-pointer">
      <Label label={label} hint={hint} />
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function TriRow({ label, hint, value, onChange }: { label: string; hint: string; value: Tri; onChange: (v: Tri) => void }) {
  return (
    <Row label={label} hint={hint}>
      <Segmented label={label} value={value} onChange={onChange} options={[{ value: 'system', label: 'System' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
    </Row>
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

const Swatch = ({ colours: [bg, card, dot], half }: { colours: [string, string, string]; half?: boolean }) => (
  <span className={`swatch ${half ? 'swatch-half' : ''}`} aria-hidden="true" style={{ background: bg }}><span style={{ background: card }} /><span style={{ background: dot }} /></span>
);

function ThemeButton({ id, label, settings, set, children }: P & { id: ThemeChoice; label: string; children: ReactNode }) {
  const on = settings.theme === id;
  return (
    <button type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => set('theme', id)} className="choice choice-sm">
      {children}
      <span className="flex items-center justify-between gap-1 mt-1.5 min-h-5">
        <span className="font-semibold text-[13px]">{label}</span>
        {on && <span className="choice-check"><Check size={12} variant="outline" /></span>}
      </span>
    </button>
  );
}

function Appearance({ settings, set }: P) {
  const sorted = [...THEMES].sort((a, b) => Number(a.dark) - Number(b.dark));
  const light = THEMES.find((t) => t.id === 'light')!, dark = THEMES.find((t) => t.id === 'dark')!;
  return (
    <>
      <Group title="Look" hint="The style of the whole site. Every look works with every theme.">
        <div className="grid grid-cols-2 gap-2.5" role="radiogroup" aria-label="Look" onKeyDown={radioKeys}>
          {LOOKS.map((l) => {
            const on = settings.look === l.id;
            return (
              <button key={l.id} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => set('look', l.id)} className="choice text-left">
                <LookPreview id={l.id} />
                <span className="flex items-center justify-between gap-2 mt-2 min-h-5">
                  <span className="font-bold text-[13px]">{l.label}</span>
                  {on && <span className="choice-check"><Check size={12} variant="outline" /></span>}
                </span>
                <span className="block meta text-[12px] mt-0.5 leading-snug">{l.blurb}</span>
              </button>
            );
          })}
        </div>
      </Group>
      <Group title="Theme" hint="System is light or dark, whichever your device uses.">
        <div className="grid grid-cols-2 min-[420px]:grid-cols-3 md:grid-cols-4 gap-2.5" role="radiogroup" aria-label="Theme" onKeyDown={radioKeys}>
          <ThemeButton id="system" label="System" settings={settings} set={set}>
            <span className="relative block"><Swatch colours={light.swatch} /><Swatch colours={dark.swatch} half /></span>
          </ThemeButton>
          {sorted.map((t) => <ThemeButton key={t.id} id={t.id} label={t.label} settings={settings} set={set}><Swatch colours={t.swatch} /></ThemeButton>)}
        </div>
      </Group>
    </>
  );
}

/* ── Accessibility ──────────────────────────────────────────── */
function Accessibility({ settings, set }: P) {
  return (
    <Group title="Contrast and effects" hint="System follows your device's own setting.">
      <TriRow label="High contrast" hint="Solid surfaces, stronger text and borders, no gradients." value={settings.highContrast} onChange={(v) => set('highContrast', v)} />
      <TriRow label="Reduce motion" hint="Turns off hover lifts, fades and smooth scrolling." value={settings.reduceMotion} onChange={(v) => set('reduceMotion', v)} />
      <TriRow label="Reduce transparency" hint="Replaces glass and blur with solid panels." value={settings.reduceTransparency} onChange={(v) => set('reduceTransparency', v)} />
    </Group>
  );
}

/* ── Reading ────────────────────────────────────────────────── */
function Reading({ settings, set }: P) {
  return (
    <>
      <Group title="Text" hint="Applies to post pages.">
        <Row label="Text size"><Segmented label="Text size" value={settings.textSize} onChange={(v) => set('textSize', v)} options={[{ value: 0, label: 'S' }, { value: 1, label: 'M' }, { value: 2, label: 'L' }, { value: 3, label: 'XL' }]} /></Row>
        <Row label="Line spacing"><Segmented label="Line spacing" value={settings.lineSpacing} onChange={(v) => set('lineSpacing', v)} options={[{ value: 0, label: 'Tight' }, { value: 1, label: 'Normal' }, { value: 2, label: 'Airy' }]} /></Row>
        <Row label="Column width"><Segmented label="Column width" value={settings.width} onChange={(v) => set('width', v)} options={[{ value: 'narrow', label: 'Narrow' }, { value: 'default', label: 'Default' }, { value: 'wide', label: 'Wide' }]} /></Row>
        <Toggle label="Justify text" hint="Even right edges, with hyphenation." checked={settings.justify} onChange={(v) => set('justify', v)} />
        <div className="preview-prose card p-4" data-size={settings.textSize} data-leading={settings.lineSpacing} data-justify={settings.justify || undefined}>
          <p className="eyebrow m-0 mb-1.5">Preview</p>
          <p className="m-0">An agent loop is a model, a set of tools and a stopping rule. Most of the engineering lives in the tools: what they can touch, and how they fail.</p>
        </div>
      </Group>
      <Group title="Page">
        <Toggle label="Show “In short”" hint="The key points at the top of a post." checked={settings.showTakeaways} onChange={(v) => set('showTakeaways', v)} />
        <Toggle label="Show cover art" hint="Turn off for a text-only reading list." checked={settings.showCovers} onChange={(v) => set('showCovers', v)} />
      </Group>
    </>
  );
}

/* ── Features ───────────────────────────────────────────────── */
function Status({ ok }: { ok: boolean }) {
  return <span className={`status ${ok ? 'is-ok' : ''}`}>{ok ? 'Available' : 'Not in this browser'}</span>;
}

function Features({ settings, set }: P) {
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
      <Group title="AI on your device" hint="Summaries and translations use the AI built into your browser. Posts aren't sent anywhere. It needs a recent Chrome or Edge, which downloads a model once.">
        <Toggle label="Hide AI features" hint="Removes the Summarise and Translate buttons." checked={!settings.onDeviceAi} onChange={(v) => set('onDeviceAi', !v)} />
        {settings.onDeviceAi && <>
          <Row label="Summaries"><Status ok={s.summarizer} /></Row>
          <Row label="Translations"><Status ok={s.translator} /></Row>
          <label className="setting-row">
            <Label label="Translate posts into" />
            <select className="select" value={settings.translateTo} onChange={(e) => set('translateTo', e.target.value)}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </label>
        </>}
      </Group>
      <Group title="Read aloud" hint={s.speech ? "Uses your device's voices." : "This browser can't read aloud."}>
        {s.speech && <>
          <label className="setting-row">
            <Label label="Voice" />
            <select className="select max-w-[60%]" value={settings.voiceURI} onChange={(e) => set('voiceURI', e.target.value)}>
              <option value="">System default</option>
              {vs.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang}){v.localService ? '' : ', uses the internet'}</option>)}
            </select>
          </label>
          <Row label="Speed"><Segmented label="Speed" value={settings.speechRate} onChange={(v) => set('speechRate', v)} options={[{ value: 0.85, label: '0.85×' }, { value: 1, label: '1×' }, { value: 1.25, label: '1.25×' }, { value: 1.5, label: '1.5×' }]} /></Row>
        </>}
      </Group>
      <Group title="Reading history">
        <Toggle label="Remember what I read" hint="Shows “Continue reading” on the first page. Turning it off keeps what's there: delete that in Storage." checked={settings.rememberHistory} onChange={(v) => set('rememberHistory', v)} />
      </Group>
    </>
  );
}

/* ── Storage ────────────────────────────────────────────────── */
const LIMIT = 5_000_000; // what browsers allow a site in localStorage, in characters
const size = (n: number) => (n < 1000 ? 'less than 1 KB' : `${Math.round(n / 1000)} KB`);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

function Storage({ settings, replace }: { settings: Settings; replace: (s: Settings) => void }) {
  const lib = useLibrary();
  const file = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  const [found, setFound] = useState<Backup | null>(null);
  const [kept, setKept] = useState<boolean | null>(null);
  const [last, setLast] = useState(() => { try { return localStorage.getItem(BACKUP_KEY); } catch { return null; } });
  const canKeep = !!navigator.storage?.persist;
  const used = spaceUsed();
  useEffect(() => { navigator.storage?.persisted?.().then(setKept).catch(() => {}); }, []);

  const keep = async () => {
    const yes = await navigator.storage.persist().catch(() => false);
    setKept(yes);
    setMessage(yes ? "Protected. The browser won't clear your list by itself." : 'The browser said no for now. Browsers often agree once you install the blog or visit more. Until then, keep a backup.');
  };
  const backUp = () => {
    download(`promptuary-blog-backup-${localDay(Date.now())}.json`, makeBackup(settings));
    const now = new Date().toISOString();
    try { localStorage.setItem(BACKUP_KEY, now); } catch { /* only the date is lost */ }
    setLast(now);
    setMessage('Backup downloaded.');
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    const result = f.size > 5_000_000 ? "This file is too large to be a Blog backup." : readBackup(await f.text().catch(() => ''));
    if (file.current) file.current.value = '';
    setFound(typeof result === 'string' ? null : result);
    setMessage(typeof result === 'string' ? result : '');
  };
  const restore = (b: Backup) => {
    const before = { lib: readLibrary(), settings };
    writeLibrary(mergeLibrary(before.lib, b.library));
    if (b.settings) replace(b.settings);
    setFound(null);
    toast('Your backup was restored.', { label: 'Undo', run: () => { writeLibrary(before.lib); replace(before.settings); } });
  };

  return (
    <>
      <p className="m-0 mb-5 text-[13px] text-ink-2 leading-relaxed">There are no accounts, cookies or analytics here. Your saved posts, reading history and settings stay in this browser. Nothing is uploaded.</p>
      <div className="grid gap-2">
        <div className="setting-row flex-wrap">
          <span className="flex w-full justify-between gap-3 text-[13px]"><b>Space used</b><span className="text-ink-2">{size(used)} of about 5 MB</span></span>
          <span className="space" role="progressbar" aria-label="Space used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((used / LIMIT) * 100))}><i style={{ width: `${Math.min(100, Math.max(1, (used / LIMIT) * 100))}%` }} /></span>
        </div>
        <Row label="Keep my data" hint={kept ? "Protected. The browser won't clear it by itself." : canKeep ? 'Browsers may clear site data when the disk is nearly full. Ask this one not to.' : "This browser can't promise to keep site data, so keep a backup."}>
          {kept ? <span className="status is-ok">Protected</span> : canKeep && <button type="button" className="btn btn-sm" onClick={keep}><Shield size={14} />Keep my data</button>}
        </Row>
        <Row label="Back up" hint={last ? `Last backup: ${day(last)}.` : 'Saves your list, history and settings to one file.'}>
          <button type="button" className="btn btn-sm" onClick={backUp}><Download size={14} />Back up</button>
        </Row>
        <Row label="Restore" hint="Adds a backup to what's here, and brings back its settings. No post is removed.">
          <button type="button" className="btn btn-sm" onClick={() => file.current?.click()}><Upload size={14} />Restore…</button>
          <input ref={file} type="file" accept=".json,application/json" hidden aria-label="Backup file" onChange={(e) => void pick(e.target.files?.[0])} />
        </Row>
        <div role="status">
          {found && (
            <div className="found">
              <p>This backup{found.date && ` from ${day(found.date)}`} has <b>{count(found.library.saved.length, 'saved post')}</b> and <b>{count(found.library.history.length, 'post')}</b> in the history.</p>
              <button type="button" className="btn btn-sm" onClick={() => setFound(null)}>Cancel</button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => restore(found)}>Restore</button>
            </div>
          )}
          {message && <p className="m-0 py-1 text-[13px] text-ink-2">{message}</p>}
        </div>
        <Row label="Saved posts" hint={count(lib.saved.length, 'post')}><button type="button" className="btn btn-sm" onClick={() => deleteAll('saved')} disabled={!lib.saved.length} aria-label="Delete saved posts"><Trash size={14} />Delete</button></Row>
        <Row label="Reading history" hint={count(lib.history.length, 'post')}><button type="button" className="btn btn-sm" onClick={() => deleteAll('history')} disabled={!lib.history.length} aria-label="Delete reading history"><Trash size={14} />Delete</button></Row>
        <Row label="Reset settings" hint="Puts every setting back to how it started. Your list stays.">
          <button type="button" className="btn btn-sm" aria-label="Reset settings" onClick={() => { const before = settings; replace(DEFAULTS); toast('Settings are back to how they started.', { label: 'Undo', run: () => replace(before) }); }}><Refresh size={14} />Reset</button>
        </Row>
      </div>
    </>
  );
}

/* ── App, Versions, About ───────────────────────────────────── */
function AppPanel() {
  const state = useInstall();
  return (
    <>
      <p className="m-0 mb-4 text-[13px] text-ink-2 leading-relaxed">Installed, the blog opens in its own window and from your dock or home screen. The newest posts, and any you opened or saved, work offline either way.</p>
      <div className="setting-row">
        <img src="/icon-192.png" alt="" width={42} height={42} />
        <Label label="Blog" hint={`Version ${APP_VERSION}`} />
        {state === 'installed' && <span className="status is-ok">Installed</span>}
        {state === 'available' && <button type="button" className="btn btn-sm btn-primary" onClick={() => void install()}>Install</button>}
      </div>
      {state === 'unavailable' && <p className="meta mt-3 leading-relaxed">This browser doesn't offer installing from here. In Chrome or Edge, use the install icon in the address bar. In Safari, choose File → Add to Dock on a Mac, or Share → Add to Home Screen on iPhone and iPad.</p>}
    </>
  );
}

function Versions() {
  return RELEASES.map((r) => (
    <div key={r.version} className="release">
      <h4>{r.version} · {r.title}</h4>
      <time className="meta" dateTime={r.date}>{day(r.date)}</time>
      <ul>{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </div>
  ));
}

function About() {
  return (
    <div className="grid justify-items-start gap-3 text-[14px]">
      <img src="/favicon.svg" alt="" width={48} height={48} />
      <h4 className="m-0 text-[16px] font-bold">Promptuary Blog <span className="status">Version {APP_VERSION}</span></h4>
      <p className="m-0 text-ink-2 leading-relaxed">Technical deep dives on LLMs, agents, cloud and software engineering. Research and drafts are made with AI help, and every post links its sources.</p>
      <p className="m-0 flex items-center gap-2 text-[13px] text-ink-2"><Lock size={14} /> Your list and settings stay in this browser. Nothing is uploaded.</p>
      <div className="flex flex-wrap gap-2">
        <a className="btn btn-sm" href="https://promptuary.in" target="_blank" rel="noopener">More Promptuary apps<span className="sr-only"> (opens in a new tab)</span></a>
        <a className="btn btn-sm" href="https://github.com/the-stranded-alien/promptuary-blogs" target="_blank" rel="noopener">Source on GitHub<span className="sr-only"> (opens in a new tab)</span></a>
      </div>
    </div>
  );
}
