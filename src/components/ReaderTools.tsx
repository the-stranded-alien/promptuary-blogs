import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { useSettings } from '../context/ThemeContext';
import { toggleSaved, useLibrary } from '../lib/library';
import { toast } from '../lib/toast';
import { LANGUAGES, proseOf, speak, summarizeOnDevice, support, translateOnDevice } from '../lib/onDevice';
import { Bookmark, Volume, Pause, Play, Sparkles, Translate, Check, Link as LinkIcon, Settings as Gear, X } from '../icons';

interface Props {
  slug: string;
  title: string;
  md: string;
  translated: { lang: string; md: string } | null;
  onTranslated: (t: { lang: string; md: string } | null) => void;
}

type Speech = 'idle' | 'playing' | 'paused';

/** The bar under a post's hero: save, listen, summarize, translate, share. */
export default function ReaderTools({ slug, title, md, translated, onTranslated }: Props) {
  const { settings, open } = useSettings();
  const lib = useLibrary();
  const saved = lib.saved.includes(slug);
  const s = support();
  const ai = settings.onDeviceAi;
  const [speech, setSpeech] = useState<Speech>('idle');
  const [summary, setSummary] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | { what: string; pct: number }>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const abort = useRef<AbortController | null>(null);

  // Stop speaking and cancel model work when leaving the post.
  useEffect(() => () => { if (s.speech) speechSynthesis.cancel(); abort.current?.abort(); }, [slug, s.speech]);

  const listen = () => {
    if (!s.speech || !md) return;
    if (speech === 'playing') { speechSynthesis.pause(); setSpeech('paused'); return; }
    if (speech === 'paused') { speechSynthesis.resume(); setSpeech('playing'); return; }
    speak(`${title}.\n\n${proseOf(translated?.md ?? md)}`, { voiceURI: settings.voiceURI, rate: settings.speechRate, onEnd: () => setSpeech('idle') });
    setSpeech('playing');
  };
  const stop = () => { speechSynthesis.cancel(); setSpeech('idle'); };

  const run = async (what: string, job: (signal: AbortSignal, progress: (f: number) => void) => Promise<void>) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setBusy({ what, pct: 0 });
    try {
      await job(ctl.signal, (f) => setBusy({ what: f < 1 ? 'Getting the AI model. This happens once' : what, pct: Math.round(f * 100) }));
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message || 'Something went wrong on this device.');
    } finally {
      if (abort.current === ctl) setBusy(null);
    }
  };

  const summarize = () => run('Summarising on your device', async (signal, progress) => {
    setSummary(await summarizeOnDevice(md, title, progress, signal));
  });

  const translate = () => {
    if (translated) { onTranslated(null); return; }
    const lang = settings.translateTo;
    void run(`Translating to ${LANGUAGES.find((l) => l.code === lang)?.label ?? lang}`, async (signal, progress) => {
      const out = await translateOnDevice(md, lang, progress, signal, (partial) => onTranslated({ lang, md: partial }));
      onTranslated({ lang, md: out });
    });
  };

  const share = async () => {
    const url = window.location.href;
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ title, url }); return; } catch { /* cancelled */ } }
    try { await navigator.clipboard.writeText(url); } catch { toast("The link couldn't be copied. Copy it from the address bar."); return; }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const langLabel = LANGUAGES.find((l) => l.code === settings.translateTo)?.label ?? settings.translateTo;

  return (
    <div className="mb-10">
      <div className="reader-bar" role="toolbar" aria-label="Reading tools">
        <button className={`tool ${saved ? 'is-on' : ''}`} onClick={() => toggleSaved(slug)} aria-pressed={saved}>
          <Bookmark size={16} /><span>{saved ? 'Saved' : 'Save'}</span>
        </button>
        {s.speech && (
          <span className="inline-flex">
            <button className={`tool ${speech !== 'idle' ? 'is-on' : ''}`} onClick={listen} disabled={!md} aria-label={speech === 'playing' ? 'Pause reading aloud' : speech === 'paused' ? 'Resume reading aloud' : 'Listen to this post'}>
              {speech === 'playing' ? <Pause size={16} /> : speech === 'paused' ? <Play size={16} /> : <Volume size={16} />}
              <span>{speech === 'playing' ? 'Pause' : speech === 'paused' ? 'Resume' : 'Listen'}</span>
            </button>
            {speech !== 'idle' && <button className="tool" onClick={stop} aria-label="Stop reading aloud"><X size={14} /></button>}
          </span>
        )}
        {ai && s.summarizer && (
          <button className="tool ai" onClick={summarize} disabled={!md || !!busy}><Sparkles size={16} /><span>Summarise</span></button>
        )}
        {ai && s.translator && (
          <button className={`tool ai ${translated ? 'is-on' : ''}`} onClick={translate} disabled={!md || (!!busy && !translated)} aria-pressed={!!translated}>
            <Translate size={16} /><span>{translated ? 'Show original' : `Translate (${langLabel})`}</span>
          </button>
        )}
        <span className="flex-1" />
        <button className="tool" onClick={share} aria-live="polite">{copied ? <Check size={16} /> : <LinkIcon size={16} />}<span>{copied ? 'Copied' : 'Share'}</span></button>
        <button className="tool tool-icon" onClick={() => open('settings', 'reading')} aria-label="Reading settings"><Gear size={16} /></button>
      </div>

      {(busy || error) && (
        <div className="mt-3 flex items-center gap-3 text-[14px]" role="status">
          {busy && <>
            <span className="spinner" aria-hidden="true" />
            <span className="text-ink-2">{busy.what}{busy.pct > 0 && busy.pct < 100 ? ` · ${busy.pct}%` : '…'}</span>
            <button className="btn btn-sm ml-auto" onClick={() => { abort.current?.abort(); setBusy(null); }}>Stop</button>
          </>}
          {error && <span className="text-ink-2">{error}</span>}
        </div>
      )}

      {ai && summary && (
        <aside className="summary-box mt-4" aria-label="On-device summary">
          <div className="flex items-center justify-between gap-3 mb-2">
            <p className="eyebrow ai m-0 flex items-center gap-2"><Sparkles size={16} /> Summary</p>
            <button className="icon-btn w-8 h-8" onClick={() => setSummary(null)} aria-label="Close summary"><X size={14} /></button>
          </div>
          <div className="prose-blog prose-sm"><ReactMarkdown>{summary}</ReactMarkdown></div>
          <p className="meta m-0 mt-3">Written on your device by AI. Check it before you rely on it.</p>
        </aside>
      )}
    </div>
  );
}
