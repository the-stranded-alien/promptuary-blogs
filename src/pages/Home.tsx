import { Link } from 'react-router-dom';
import { posts, TOPICS, postsInTopic, groupByWeek, weekLabel, trendingTags, fmtDate } from '../data/posts';
import { LeadStory, StackItem, TileCard } from '../components/PostCard';
import { TopicIcon } from '../components/Cover';
import { SectionHead } from '../components/ui';
import { ArrowRight, Fire, History } from '../icons';
import { useLibrary } from '../lib/library';
import { useTitle } from '../lib/title';
import { getPost } from '../data/posts';

function isoWeek(d: Date) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - y0.getTime()) / 86400000 + 1) / 7);
}

export default function Home() {
  useTitle();
  const news = posts.filter((p) => p.topic !== 'essays');
  const lead = news.find((p) => p.featured) ?? news[0];
  const rest = news.filter((p) => p !== lead);
  const stack = rest.slice(0, 4);
  const latest = rest.slice(4, 10);
  const weeks = groupByWeek(news).slice(0, 4);
  const tags = trendingTags(12);
  const today = new Date();
  const sourceCount = posts.reduce((n, p) => n + p.sourceCount, 0);
  const lib = useLibrary();
  const resume = lib.history.filter((h) => h.progress > 3 && h.progress < 95).map((h) => ({ h, p: getPost(h.slug) })).filter((x) => x.p).slice(0, 3);

  if (!lead) return <div className="shell py-24 text-center text-ink-2">No posts yet.</div>;

  return (
    <div className="pb-8">
      {/* ── Masthead: compact, so stories start above the fold ── */}
      <section className="aurora masthead border-b border-line">
        <div className="shell pt-8 pb-6 sm:pt-10 sm:pb-7 grid gap-6 lg:grid-cols-[1fr_auto] lg:items-end">
          <div className="space-y-4">
            <p className="eyebrow">
              {today.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · Week {isoWeek(today)}
            </p>
            <h1 className="text-[clamp(34px,4.8vw,58px)] font-extrabold leading-[1.04] tracking-[-0.045em] text-ink-1">
              Deep dives on the tech that <span className="prism-text">matters now.</span>
            </h1>
            <p className="max-w-[58ch] text-[17px] sm:text-lg leading-relaxed text-ink-2">
              Hands-on technical writing on LLMs, agents, cloud and software engineering: how things work, how to build with them, and what to watch out for. Every post links its sources.
            </p>
          </div>
          <dl className="flex gap-2 sm:gap-4">
            {[
              [posts.length, 'posts'],
              [sourceCount, 'sources cited'],
              [fmtDate(posts[0].date, 'short'), 'last update'],
            ].map(([v, l]) => (
              <div key={l} className="card stat flex-1 min-w-0 px-3 sm:px-4 py-3 sm:min-w-[96px]">
                <dt className="meta leading-tight sm:whitespace-nowrap">{l}</dt>
                <dd className="m-0 text-[20px] sm:text-[22px] whitespace-nowrap font-extrabold tracking-[-0.03em] tabular-nums text-ink-1">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
        {tags.length > 0 && (
          <div className="shell pb-5">
            <div className="scroll-x flex items-center gap-2 -mx-1 px-1">
              <span className="eyebrow inline-flex items-center gap-1.5 shrink-0 mr-1 text-ink-2"><Fire size={16} /> Popular tags</span>
              {tags.map((t) => <Link key={t} to={`/latest?tag=${encodeURIComponent(t)}`} className="tag shrink-0">#{t}</Link>)}
            </div>
          </div>
        )}
      </section>

      <div className="shell space-y-20 pt-10">
        {resume.length > 0 && (
          <section aria-labelledby="resume">
            <h2 id="resume" className="eyebrow flex items-center gap-2 mb-3"><History size={16} /> Continue reading</h2>
            <div className="grid gap-3 md:grid-cols-3">
              {resume.map(({ h, p }) => (
                <Link key={p!.slug} to={`/blog/${p!.slug}`} className="card lift p-4 no-underline text-ink-1">
                  <span className="block font-bold leading-snug line-clamp-2">{p!.title}</span>
                  <span className="progress mt-3" aria-hidden="true"><span style={{ width: `${h.progress}%` }} /></span>
                  <span className="meta block mt-1.5">{h.progress}% read</span>
                </Link>
              ))}
            </div>
          </section>
        )}
        {/* ── Lead + this week ───────────────────────────────── */}
        <section aria-labelledby="top-stories" className="grid gap-8 grid-cols-1 lg:grid-cols-[1.55fr_1fr]">
          <h2 id="top-stories" className="sr-only">Top stories</h2>
          <LeadStory post={lead} as="h3" />
          <div className="card p-6">
            <p className="eyebrow mb-5">Also new</p>
            <div className="divide-y divide-[var(--border)]">
              {stack.map((p, i) => <StackItem key={p.slug} post={p} index={i + 1} />)}
            </div>
            <Link to="/latest" className="btn btn-sm mt-6 w-full group">
              Every post, newest first <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />
            </Link>
          </div>
        </section>

        {/* ── Latest ─────────────────────────────────────────── */}
        {latest.length > 0 && (
          <section aria-labelledby="latest">
            <SectionHead id="latest" kicker="Fresh" title="Latest posts" action={<Link to="/latest" className="btn btn-sm shrink-0">View all <ArrowRight size={14} /></Link>} />
            <div className="grid gap-6 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
              {latest.map((p) => <TileCard key={p.slug} post={p} />)}
            </div>
          </section>
        )}

        {/* ── Week by week ───────────────────────────────────── */}
        <section aria-labelledby="weeks">
          <SectionHead id="weeks" kicker="The archive" title="Week by week" action={<Link to="/latest" className="btn btn-sm shrink-0">Full archive <ArrowRight size={14} /></Link>} />
          <div className="grid gap-5 grid-cols-1 md:grid-cols-2 xl:grid-cols-4">
            {weeks.map((w) => (
              <div key={w.week} className="card p-5">
                <p className="text-[13px] font-bold text-ink-1 mb-3 tabular-nums">{weekLabel(w.week)}</p>
                <ul className="list-none m-0 p-0 space-y-3">
                  {w.posts.slice(0, 5).map((p) => (
                    <li key={p.slug}>
                      <Link to={`/blog/${p.slug}`} className="group flex gap-2.5 no-underline text-ink-1">
                        <span className={`f-${TOPICS.find((t) => t.id === p.topic)?.facet} mt-[7px] w-2 h-2 rounded-full bg-[var(--c)] shrink-0`} aria-hidden="true" />
                        <span className="text-[14.5px] font-semibold leading-snug"><span className="title-link">{p.title}</span></span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {/* ── Topic rails ────────────────────────────────────── */}
        {TOPICS.map((t) => {
          const list = postsInTopic(t.id);
          if (list.length === 0) return null;
          return (
            <section key={t.id} aria-labelledby={`topic-${t.id}`} className={`f-${t.facet}`}>
              <div className="flex flex-wrap items-end justify-between gap-4 pb-4 mb-6 border-b-2 border-[var(--c)]">
                <div className="flex items-center gap-3">
                  <span className="grid place-items-center w-11 h-11 rounded-2xl bg-[var(--c-soft)] [--ip-mc-fill:var(--c)]"><TopicIcon topic={t.id} size={24} /></span>
                  <div>
                    <h2 id={`topic-${t.id}`} className="text-[24px] sm:text-[28px] font-extrabold tracking-[-0.03em] leading-tight text-ink-1">{t.label}</h2>
                    <p className="text-[14px] text-ink-3 hidden sm:block">{t.blurb}</p>
                  </div>
                </div>
                <Link to={`/topic/${t.id}`} className="btn btn-sm shrink-0">{list.length} posts <ArrowRight size={14} /></Link>
              </div>
              <div className="grid gap-6 grid-cols-1 lg:grid-cols-2">
                <TileCard post={list[0]} />
                <div className="divide-y divide-[var(--border)]">
                  {list.slice(1, 5).map((p) => <StackItem key={p.slug} post={p} />)}
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
