import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams, Navigate } from 'react-router-dom';
import { posts, searchPosts, TOPICS, TOPIC_BY_ID, groupByWeek, weekLabel, type TopicId } from '../data/posts';
import { RowItem } from '../components/PostCard';
import { TopicIcon } from '../components/Cover';
import { useTitle } from '../lib/title';
import { Search, X } from '../icons';

const PAGE = 40;

/** /latest (every topic, filterable) and /topic/:topic share this page. */
export default function Archive() {
  const { topic: topicParam } = useParams<{ topic?: string }>();
  const [params, setParams] = useSearchParams();
  const [limit, setLimit] = useState(PAGE);
  const fixedTopic = topicParam as TopicId | undefined;
  const topic = fixedTopic ?? (params.get('topic') as TopicId | null);
  const tag = params.get('tag');
  const q = params.get('q') ?? '';

  const filtered = useMemo(() => {
    const found = new Set(searchPosts(q));
    return posts.filter((p) => (!topic || p.topic === topic) && (!tag || p.tags.includes(tag)) && found.has(p));
  }, [topic, tag, q]);
  useTitle(fixedTopic ? TOPIC_BY_ID[fixedTopic]?.label : 'Latest');

  if (fixedTopic && !TOPIC_BY_ID[fixedTopic]) return <Navigate to="/latest" replace />;
  const t = topic ? TOPIC_BY_ID[topic] ?? null : null;
  const weeks = groupByWeek(filtered.slice(0, limit));

  const set = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    setParams(p, { replace: true });
    setLimit(PAGE);
  };

  return (
    <div className={t ? `f-${t.facet}` : ''}>
      <header className="aurora border-b border-line">
        <div className="shell pt-12 pb-8 space-y-4">
          <div className="flex items-center gap-4">
            {fixedTopic && t && (
              <span className="grid place-items-center w-14 h-14 rounded-2xl bg-surface shadow-sm [--ip-mc-fill:var(--c)]"><TopicIcon topic={t.id} size={30} /></span>
            )}
            <div>
              <p className="eyebrow">{fixedTopic ? 'Topic' : 'Every post, newest first'}</p>
              <h1 className="text-[clamp(36px,5vw,60px)] font-extrabold leading-[1.04] tracking-[-0.045em] text-ink-1">
                {fixedTopic && t ? t.label : 'Latest'}
              </h1>
            </div>
          </div>
          <p className="text-lg text-ink-2 max-w-[60ch]">{fixedTopic && t ? t.blurb : 'Grouped by week, so you can see what each week was about.'} <span className="text-ink-3">{filtered.length === 1 ? '1 post.' : `${filtered.length} posts.`}</span></p>

          <div className="flex flex-col md:flex-row gap-3 md:items-center pt-2">
            <div className="relative md:w-[320px]">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3"><Search size={16} /></span>
              <label htmlFor="archive-q" className="sr-only">Filter posts</label>
              <input
                id="archive-q"
                type="search"
                value={q}
                onChange={(e) => set('q', e.target.value || null)}
                placeholder="Filter by words…"
                className="w-full h-11 pl-10 pr-4 rounded-full bg-surface border border-line text-ink-1 placeholder:text-ink-4 outline-none focus:border-[var(--border-strong)]"
              />
            </div>
            {!fixedTopic && (
              <div className="scroll-x flex gap-2" role="group" aria-label="Filter by topic">
                <button onClick={() => set('topic', null)} aria-pressed={!topic} className={`btn btn-sm shrink-0 ${!topic ? 'btn-primary' : ''}`}>All</button>
                {TOPICS.map((tp) => (
                  <button key={tp.id} onClick={() => set('topic', topic === tp.id ? null : tp.id)} aria-pressed={topic === tp.id}
                    className={`f-${tp.facet} btn btn-sm shrink-0 ${topic === tp.id ? '!bg-[var(--c-soft)] !border-[var(--c)]' : ''}`}>
                    <span className="w-2 h-2 rounded-full bg-[var(--c)]" aria-hidden="true" />{tp.short}
                  </button>
                ))}
              </div>
            )}
          </div>
          {tag && (
            <p className="flex items-center gap-2 text-ink-2" role="status">
              Tagged <span className="tag">#{tag}</span>
              <button onClick={() => set('tag', null)} className="icon-btn" aria-label={`Remove tag filter ${tag}`}><X size={14} /></button>
            </p>
          )}
        </div>
      </header>

      <div className="shell pt-6">
        {weeks.length === 0 && (
          <div className="card text-center py-16 px-6 my-10 space-y-3">
            <p className="text-xl font-bold text-ink-1">No posts match these filters</p>
            <p className="text-ink-2">Try fewer words, or another topic.</p>
            <Link to={fixedTopic ? `/topic/${fixedTopic}` : '/latest'} className="btn mt-2">Clear filters</Link>
          </div>
        )}
        {weeks.map((w) => (
          <section key={w.week} aria-labelledby={`w-${w.week}`} className="grid md:grid-cols-[180px_1fr] gap-x-10 border-b border-line last:border-0">
            <div className="pt-7 md:pb-7">
              <h2 id={`w-${w.week}`} className="md:sticky md:top-24 text-[14px] font-bold text-ink-1 tabular-nums">
                <span className="block eyebrow mb-1">Week of</span>{weekLabel(w.week)}
              </h2>
            </div>
            <div className="divide-y divide-[var(--border)]">
              {w.posts.map((p) => <RowItem key={p.slug} post={p} />)}
            </div>
          </section>
        ))}
        {filtered.length > limit && (
          <div className="pt-8 text-center">
            <button className="btn" onClick={() => setLimit((l) => l + PAGE)}>Show older posts ({filtered.length - limit} more)</button>
          </div>
        )}
      </div>
    </div>
  );
}
