/**
 * On-device features. Nothing leaves the reader's machine:
 * - Read aloud: the Web Speech API (speechSynthesis) with the system's voices.
 * - Summarize and translate: Chrome's built-in AI (Summarizer, Translator,
 *   LanguageDetector). The browser downloads a small model once and runs it
 *   locally. Every API is feature-detected; unsupported browsers just don't
 *   show the button.
 */

type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';
interface Monitor { addEventListener(type: 'downloadprogress', cb: (e: { loaded?: number }) => void): void }
interface CreateOpts { monitor?: (m: Monitor) => void; signal?: AbortSignal; [k: string]: unknown }
interface SummarizerApi {
  availability(o?: Record<string, unknown>): Promise<Availability>;
  create(o?: CreateOpts): Promise<{ summarize(text: string, o?: { context?: string; signal?: AbortSignal }): Promise<string>; destroy?(): void }>;
}
interface TranslatorApi {
  availability(o: { sourceLanguage: string; targetLanguage: string }): Promise<Availability>;
  create(o: CreateOpts & { sourceLanguage: string; targetLanguage: string }): Promise<{ translate(text: string, o?: { signal?: AbortSignal }): Promise<string>; destroy?(): void }>;
}

const g = globalThis as unknown as { Summarizer?: SummarizerApi; Translator?: TranslatorApi };

export const support = () => ({
  speech: typeof window !== 'undefined' && 'speechSynthesis' in window,
  summarizer: !!g.Summarizer,
  translator: !!g.Translator,
});

export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'es', label: 'Spanish' }, { code: 'fr', label: 'French' }, { code: 'de', label: 'German' },
  { code: 'hi', label: 'Hindi' }, { code: 'ja', label: 'Japanese' }, { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese (Simplified)' }, { code: 'pt', label: 'Portuguese' }, { code: 'it', label: 'Italian' },
  { code: 'nl', label: 'Dutch' }, { code: 'ru', label: 'Russian' }, { code: 'ar', label: 'Arabic' },
  { code: 'tr', label: 'Turkish' }, { code: 'vi', label: 'Vietnamese' }, { code: 'bn', label: 'Bengali' },
];

/** Plain prose from Markdown: drops code blocks, link targets and markup. */
export function proseOf(md: string) {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[|].*$/gm, '')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_>~]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Paragraph-sized chunks under `max` characters, for models with input limits. */
export function chunks(text: string, max = 3500) {
  const out: string[] = [];
  let cur = '';
  for (const para of text.split(/\n{2,}/)) {
    if ((cur + '\n\n' + para).length > max && cur) { out.push(cur); cur = para; }
    else cur = cur ? `${cur}\n\n${para}` : para;
  }
  if (cur) out.push(cur);
  return out;
}

/** Some browsers never answer. After four seconds that counts as no. */
const ready = (ask: Promise<Availability>) => Promise.race([ask, new Promise<Availability>((r) => setTimeout(() => r('unavailable'), 4000))]);

type Progress = (fraction: number) => void;
const monitor = (onProgress?: Progress) => (m: Monitor) =>
  m.addEventListener('downloadprogress', (e) => onProgress?.(e.loaded ?? 0));

export async function summarizeOnDevice(md: string, title: string, onProgress?: Progress, signal?: AbortSignal) {
  const api = g.Summarizer;
  if (!api) throw new Error("This browser can't summarise on your device.");
  const opts = { type: 'key-points', format: 'markdown', length: 'medium', expectedInputLanguages: ['en'], outputLanguage: 'en' };
  if ((await ready(api.availability(opts))) === 'unavailable') throw new Error("Summaries aren't available on this device.");
  const s = await api.create({ ...opts, sharedContext: `A technical blog post titled "${title}".`, monitor: monitor(onProgress), signal });
  try {
    const parts = chunks(proseOf(md), 9000);
    const sums: string[] = [];
    for (const part of parts) sums.push(await s.summarize(part, { signal }));
    return sums.length === 1 ? sums[0] : await s.summarize(sums.join('\n'), { signal });
  } finally { s.destroy?.(); }
}

export async function translateOnDevice(md: string, target: string, onProgress?: Progress, signal?: AbortSignal, onChunk?: (done: string) => void) {
  const api = g.Translator;
  if (!api) throw new Error("This browser can't translate on your device.");
  const pair = { sourceLanguage: 'en', targetLanguage: target };
  if ((await ready(api.availability(pair))) === 'unavailable') throw new Error("Translating into this language isn't available on this device.");
  const t = await api.create({ ...pair, monitor: monitor(onProgress), signal });
  try {
    // Keep code blocks as they are; translate the prose between them.
    const pieces = md.split(/(```[\s\S]*?```)/g);
    let out = '';
    for (const piece of pieces) {
      if (piece.startsWith('```') || !piece.trim()) { out += piece; continue; }
      for (const c of chunks(piece, 2000)) {
        out += (await t.translate(c, { signal })) + '\n\n';
        onChunk?.(out);
      }
    }
    return out;
  } finally { t.destroy?.(); }
}

/* ── Read aloud ─────────────────────────────────────────────── */
export function voices(): SpeechSynthesisVoice[] {
  if (!support().speech) return [];
  return speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('en'));
}

export function speak(text: string, { voiceURI, rate, onEnd, onBoundary }: { voiceURI?: string; rate?: number; onEnd?: () => void; onBoundary?: (charIndex: number) => void }) {
  speechSynthesis.cancel();
  // Long utterances stall in some engines, so queue paragraph by paragraph.
  const paras = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const voice = voices().find((v) => v.voiceURI === voiceURI);
  let offset = 0;
  paras.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p);
    if (voice) u.voice = voice;
    u.rate = rate ?? 1;
    const base = offset;
    u.onboundary = (e) => onBoundary?.(base + e.charIndex);
    if (i === paras.length - 1) u.onend = () => onEnd?.();
    speechSynthesis.speak(u);
    offset += p.length + 2;
  });
}
