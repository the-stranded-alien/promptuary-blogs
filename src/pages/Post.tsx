import { useParams, Link, Navigate } from 'react-router-dom';
import details from 'virtual:post-details';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import SyntaxHighlighter, { knownLanguage } from '../components/highlighter';
import { getPost, loadBody, posts, related, fmtDate, TOPIC_BY_ID, type PostDetails, type PostMeta, type SourceLink } from '../data/posts';
import { TileCard, TopicChip } from '../components/PostCard';
import Cover from '../components/Cover';
import { Avatar } from '../components/ui';
import { codeTheme } from '../styles/codeTheme';
import ReaderTools from '../components/ReaderTools';
import { useSettings } from '../context/ThemeContext';
import { recordProgress } from '../lib/library';
import { useTitle } from '../lib/title';
import Segmented from '../components/Segmented';
import { LANGUAGES } from '../lib/onDevice';
import { toast } from '../lib/toast';
import { ArrowLeft, ArrowRight, Check, Copy, External, FontSize, Lightning, List, Translate } from '../icons';

/* ── Helpers ─────────────────────────────────────────────────── */
const slugify = (s: string) => s.toLowerCase().replace(/[`*_~[\]()]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const textOf = (n: ReactNode): string =>
  typeof n === 'string' || typeof n === 'number' ? String(n)
    : Array.isArray(n) ? n.map(textOf).join('')
    : n && typeof n === 'object' && 'props' in n ? textOf((n as { props: { children?: ReactNode } }).props.children) : '';

function useToc(md: string) {
  return useMemo(() => [...md.matchAll(/^(##|###) (.+)$/gm)].map((m) => ({
    depth: m[1].length, text: m[2].replace(/[*_`]/g, ''), id: slugify(m[2]),
  })), [md]);
}


/* ── Reading progress (the page's one prism moment) ───────────── */
function ReadingProgress({ slug, remember }: { slug: string; remember: boolean }) {
  const [pct, setPct] = useState(0);
  useEffect(() => {
    let last = 0;
    const update = () => {
      const { scrollTop, scrollHeight, clientHeight } = document.documentElement;
      const s = scrollHeight - clientHeight;
      const p = s > 0 ? Math.min(100, (scrollTop / s) * 100) : 0;
      setPct(p);
      if (remember && Math.abs(p - last) >= 5) { last = p; recordProgress(slug, p); }
    };
    if (remember) recordProgress(slug, 0);
    window.addEventListener('scroll', update, { passive: true });
    update();
    return () => window.removeEventListener('scroll', update);
  }, [slug, remember]);
  return (
    <div className="reading-progress fixed top-0 left-0 right-0 h-[3px] z-[60]" aria-hidden="true">
      <div className="h-full bg-[var(--pr-prism)]" style={{ width: `${pct}%` }} />
    </div>
  );
}

function CodeBlock({ language, children }: { language: string; children: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-8 overflow-hidden rounded-[var(--radius-md)] border border-[var(--code-border)] bg-[var(--code-bg)]">
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-[var(--code-border)]">
        <span className="text-xs font-mono font-semibold uppercase tracking-[0.08em] text-ink-3">{language || 'code'}</span>
        <button
          onClick={() => { navigator.clipboard.writeText(children).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => toast("The code couldn't be copied. Select it and copy it by hand.")); }}
          aria-label={copied ? 'Copied' : 'Copy code'}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-2 hover:text-ink-1 cursor-pointer"
        >
          {copied ? <><Check size={14} />Copied</> : <><Copy size={14} />Copy</>}
        </button>
      </div>
      <SyntaxHighlighter
        language={knownLanguage(language || 'text')}
        style={codeTheme}
        tabIndex={0}
        customStyle={{ margin: 0, borderRadius: 0, padding: '1.1rem 1.25rem', fontSize: '0.86rem', lineHeight: '1.7', fontFamily: 'var(--font-mono)', background: 'transparent' }}
        codeTagProps={{ style: { fontFamily: 'var(--font-mono)' } }}
      >
        {children}
      </SyntaxHighlighter>
    </div>
  );
}

function LinkList({ items, numbered }: { items: SourceLink[]; numbered?: boolean }) {
  return (
    <ol className="list-none m-0 p-0 grid gap-2.5">
      {items.map((s, i) => (
        <li key={s.url + i}>
          <a href={s.url} target="_blank" rel="noopener noreferrer"
            className="group flex items-start gap-3.5 p-3.5 rounded-[var(--radius-md)] bg-surface border border-line no-underline text-ink-1 hover:border-[var(--border-strong)] transition-colors">
            {numbered && <span className="grid place-items-center w-7 h-7 shrink-0 rounded-full bg-[var(--c-soft)] text-[var(--c-ink)] text-[13px] font-bold tabular-nums">{i + 1}</span>}
            <span className="min-w-0 flex-1">
              <span className="block font-semibold leading-snug group-hover:underline underline-offset-2">{s.title}</span>
              <span className="block meta mt-0.5 truncate">{s.publisher}</span>
            </span>
            <span className="text-ink-3 mt-1 shrink-0"><External size={14} /></span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </li>
      ))}
    </ol>
  );
}

/* ── Page ────────────────────────────────────────────────────── */
export default function Post() {
  const { slug } = useParams<{ slug: string }>();
  const post = slug ? getPost(slug) : undefined;
  const [body, setBody] = useState<{ slug: string; md: string } | null>(null);
  const [failedSlug, setFailedSlug] = useState<string | null>(null);
  const { settings, set } = useSettings();
  const [translated, setTranslated] = useState<{ slug: string; lang: string; md: string } | null>(null);
  const md = body && body.slug === slug ? body.md : '';
  const tr = translated && translated.slug === slug ? translated : null;
  const shown = tr?.md ?? md;
  const toc = useToc(shown);
  const failed = failedSlug === slug;

  useEffect(() => {
    if (!post) return;
    let live = true;
    loadBody(post.slug).then((m) => live && setBody({ slug: post.slug, md: m })).catch(() => live && setFailedSlug(post.slug));
    return () => { live = false; };
  }, [post]);

  useTitle(post?.title);

  if (!post) return <Navigate to="/latest" replace />;

  const { takeaways, sources, further }: PostDetails = details[post.slug];
  const t = TOPIC_BY_ID[post.topic];
  const idx = posts.indexOf(post);
  const newer: PostMeta | undefined = posts[idx - 1];
  const older: PostMeta | undefined = posts[idx + 1];
  const more = related(post, 3);


  const heading = (Tag: 'h2' | 'h3') => ({ children }: { children?: ReactNode }) => <Tag id={slugify(textOf(children))}>{children}</Tag>;

  return (
    <article className={`f-${t.facet}`}>
      <ReadingProgress slug={post.slug} remember={settings.rememberHistory} />

      {/* ── Hero ── */}
      <header className="aurora hero border-b border-line">
        <div className={`shell pt-8 pb-10 grid gap-10 ${settings.showCovers ? 'lg:grid-cols-[1.25fr_1fr]' : ''} lg:items-center`}>
          <div className="space-y-5">
            <nav aria-label="Breadcrumb">
              <ol className="list-none m-0 p-0 flex items-center gap-2 text-sm text-ink-3">
                <li><Link to="/" className="text-ink-2 no-underline hover:underline">Today</Link></li>
                <li aria-hidden="true">/</li>
                <li><Link to={`/topic/${t.id}`} className="text-ink-2 no-underline hover:underline">{t.label}</Link></li>
              </ol>
            </nav>
            <TopicChip post={post} link />
            <h1 className="text-[clamp(32px,4.6vw,56px)] font-extrabold leading-[1.06] tracking-[-0.04em] text-ink-1">{post.title}</h1>
            <p className="text-[19px] sm:text-[21px] leading-relaxed text-ink-2 max-w-[60ch]">{post.dek}</p>
            <div className="flex items-center gap-3.5 pt-1">
              <Avatar size={42} />
              <div>
                <p className="font-semibold text-ink-1">Sahil Gupta</p>
                <p className="meta flex flex-wrap gap-x-2">
                  <time dateTime={post.date}>{fmtDate(post.date, 'day')}</time>
                  <span aria-hidden="true">·</span><span>{post.readingTime} min read</span>
                  {sources.length > 0 && <><span aria-hidden="true">·</span><a href="#sources" className="text-ink-3 underline underline-offset-2">{sources.length} sources</a></>}
                </p>
              </div>
            </div>
          </div>
          {settings.showCovers && <Cover post={post} label className="hero-cover aspect-[16/10] w-full rounded-[var(--radius-xl)]" />}
        </div>
      </header>

      {/* ── Body ── */}
      <div className="shell pt-10 grid gap-12 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className={`min-w-0 w-full mx-auto lg:mx-0 col-${settings.width}`}>
          <ReaderTools slug={post.slug} title={post.title} md={md} translated={tr} onTranslated={(t) => setTranslated(t && { slug: post.slug, ...t })} />
          {tr && (
            <p className="mb-8 flex items-center gap-2 text-[14px] text-ink-2 [--ip-mc-fill:var(--c)]" role="status">
              <Translate size={16} /> Translated on your device into {LANGUAGES.find((l) => l.code === tr.lang)?.label}. Machine translation can be wrong; the English original is the reference.
            </p>
          )}
          {settings.showTakeaways && !tr && takeaways.length > 0 && (
            <aside aria-label="Key takeaways" className="takeaways mb-10 p-6">
              <p className="flex items-center gap-2 eyebrow text-[var(--c-ink)] mb-3 [--ip-mc-fill:var(--c)]"><Lightning size={16} /> In short</p>
              <ul className="list-none m-0 p-0 space-y-2.5">
                {takeaways.map((k) => (
                  <li key={k} className="flex gap-3 text-[16.5px] leading-relaxed text-ink-1">
                    <span className="mt-[10px] w-1.5 h-1.5 rounded-full bg-[var(--c)] shrink-0" aria-hidden="true" />{k}
                  </li>
                ))}
              </ul>
            </aside>
          )}

          <div className="prose-blog" data-size={settings.textSize} data-leading={settings.lineSpacing} data-justify={settings.justify || undefined} lang={tr?.lang}>
            {failed && <div className="card p-6"><p className="font-semibold m-0">{navigator.onLine ? "This post didn't load" : "This post isn't saved on this device"}</p><p className="meta my-2">{navigator.onLine ? 'Reload the page to try again.' : 'Open it once you have a connection. The newest posts, and any you opened or saved, still open.'}</p><button type="button" className="btn btn-sm" onClick={() => location.reload()}>Try again</button></div>}
            {!md && !failed && <div className="space-y-4" aria-busy="true" aria-label="Loading post">{[92, 100, 86, 97, 74].map((w, i) => <div key={i} className="h-4 rounded bg-surface-3" style={{ width: `${w}%` }} />)}</div>}
            {shown && (
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  h2: heading('h2'),
                  h3: heading('h3'),
                  a({ href, children }) {
                    const ext = href?.startsWith('http');
                    return ext
                      ? <a href={href} target="_blank" rel="noopener noreferrer">{children}<span className="sr-only"> (opens in a new tab)</span></a>
                      : <a href={href}>{children}</a>;
                  },
                  table({ children }) { return <div className="table-wrap" tabIndex={0}><table>{children}</table></div>; },
                  code({ className, children }) {
                    const m = /language-(\w+)/.exec(className || '');
                    const raw = String(children).replace(/\n$/, '');
                    return m ? <CodeBlock language={m[1]}>{raw}</CodeBlock> : <code className={className}>{children}</code>;
                  },
                  pre({ children }) { return <>{children}</>; },
                }}
              >
                {shown}
              </ReactMarkdown>
            )}
          </div>

          {post.tags.length > 0 && (
            <div className="mt-10 flex items-center gap-2 flex-wrap">
              {post.tags.map((tag) => <Link key={tag} to={`/latest?tag=${encodeURIComponent(tag)}`} className="tag">#{tag}</Link>)}
            </div>
          )}

          {sources.length > 0 && (
            <section id="sources" aria-labelledby="sources-h" className="mt-14 pt-8 border-t border-line scroll-mt-24">
              <h2 id="sources-h" className="text-[22px] font-extrabold tracking-[-0.025em] text-ink-1 mb-1">Sources</h2>
              <p className="text-ink-3 mb-5 text-[15px]">Where the facts in this post come from.</p>
              <LinkList items={sources} numbered />
            </section>
          )}
          {further.length > 0 && (
            <section aria-labelledby="further-h" className="mt-10">
              <h2 id="further-h" className="text-[22px] font-extrabold tracking-[-0.025em] text-ink-1 mb-1">Further reading</h2>
              <p className="text-ink-3 mb-5 text-[15px]">Helpful articles if you want to go deeper.</p>
              <LinkList items={further} />
            </section>
          )}

          <nav aria-label="More posts" className="mt-14 grid sm:grid-cols-2 gap-4">
            {older ? (
              <Link to={`/blog/${older.slug}`} className="group card lift p-5 no-underline text-ink-1">
                <span className="meta inline-flex items-center gap-1.5"><ArrowLeft size={14} /> Older</span>
                <span className="block mt-1.5 font-bold leading-snug">{older.title}</span>
              </Link>
            ) : <span />}
            {newer && (
              <Link to={`/blog/${newer.slug}`} className="group card lift p-5 no-underline text-ink-1 sm:text-right">
                <span className="meta inline-flex items-center gap-1.5">Newer <ArrowRight size={14} /></span>
                <span className="block mt-1.5 font-bold leading-snug">{newer.title}</span>
              </Link>
            )}
          </nav>
        </div>

        {/* ── Side rail ── */}
        <aside className="hidden lg:block" aria-label="On this page">
          <div className="sticky top-24 space-y-6">
            {toc.length > 0 && (
              <div>
                <p className="eyebrow flex items-center gap-2 mb-3"><List size={16} /> On this page</p>
                <ul className="list-none m-0 p-0 border-l border-line">
                  {toc.map((h) => (
                    <li key={h.id}>
                      <a href={`#${h.id}`} className={`block py-1.5 text-[14px] leading-snug no-underline text-ink-2 hover:text-ink-1 border-l-2 border-transparent -ml-px hover:border-[var(--c)] ${h.depth === 3 ? 'pl-7' : 'pl-4'}`}>{h.text}</a>
                    </li>
                  ))}
                  {sources.length > 0 && <li><a href="#sources" className="block py-1.5 pl-4 text-[14px] no-underline text-ink-2 hover:text-ink-1 border-l-2 border-transparent -ml-px hover:border-[var(--c)]">Sources</a></li>}
                </ul>
              </div>
            )}
            <div>
              <p className="eyebrow flex items-center gap-2 mb-2"><FontSize size={16} /> Text size</p>
              <Segmented label="Text size" value={settings.textSize} onChange={(v) => set('textSize', v)} options={[{ value: 0, label: 'S' }, { value: 1, label: 'M' }, { value: 2, label: 'L' }, { value: 3, label: 'XL' }]} />
            </div>
          </div>
        </aside>
      </div>

      {more.length > 0 && (
        <section aria-labelledby="related" className="shell mt-20">
          <h2 id="related" className="text-[26px] font-extrabold tracking-[-0.03em] text-ink-1 pb-4 mb-6 border-b border-line">Related posts</h2>
          <div className="grid gap-6 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
            {more.map((p) => <TileCard key={p.slug} post={p} />)}
          </div>
        </section>
      )}
    </article>
  );
}
