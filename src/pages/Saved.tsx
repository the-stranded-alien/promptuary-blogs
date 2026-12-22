import { Link } from 'react-router-dom';
import { useEffect } from 'react';
import { getPost, fmtDate, type PostMeta } from '../data/posts';
import { RowItem } from '../components/PostCard';
import { useLibrary, toggleSaved } from '../lib/library';
import { Bookmark, History, Lock } from '../icons';

export default function Saved() {
  const lib = useLibrary();
  const saved = lib.saved.map(getPost).filter(Boolean) as PostMeta[];
  const history = lib.history.map((h) => ({ h, p: getPost(h.slug) })).filter((x) => x.p) as { h: { slug: string; progress: number; at: number }; p: PostMeta }[];

  useEffect(() => { document.title = 'Saved · Promptuary Blog'; return () => { document.title = 'Promptuary Blog'; }; }, []);

  return (
    <div className="pb-10">
      <section className="aurora border-b border-line">
        <div className="shell pt-10 pb-8 space-y-3">
          <p className="eyebrow flex items-center gap-2"><Lock size={14} /> Stored in this browser only</p>
          <h1 className="text-[clamp(32px,4.4vw,52px)] font-extrabold leading-[1.05] tracking-[-0.04em]">Your library</h1>
          <p className="text-ink-2 text-[17px] max-w-[60ch]">Posts you saved and posts you started. No account needed, and nothing leaves your device.</p>
        </div>
      </section>
      <div className="shell grid gap-14 pt-10 lg:grid-cols-[1.4fr_1fr]">
        <section aria-labelledby="saved-h">
          <h2 id="saved-h" className="flex items-center gap-2.5 text-[22px] font-extrabold tracking-tight pb-3 border-b border-line"><Bookmark size={20} /> Saved <span className="meta">{saved.length}</span></h2>
          {saved.length === 0 ? (
            <div className="card p-8 mt-6 text-center">
              <p className="font-semibold m-0">Nothing saved yet</p>
              <p className="meta mt-1.5 mb-4">Press Save on any post to keep it here for later.</p>
              <Link to="/latest" className="btn btn-sm">Browse the latest posts</Link>
            </div>
          ) : (
            <ul className="list-none m-0 p-0 divide-y divide-[var(--border)]">
              {saved.map((p) => (
                <li key={p.slug} className="pb-5">
                  <RowItem post={p} />
                  <button className="btn btn-sm -mt-2" onClick={() => toggleSaved(p.slug)} aria-label={`Remove ${p.title} from saved`}>Remove</button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="hist-h">
          <h2 id="hist-h" className="flex items-center gap-2.5 text-[22px] font-extrabold tracking-tight pb-3 border-b border-line"><History size={20} /> Recently read</h2>
          {history.length === 0 ? <p className="meta mt-6">Posts you open will show up here with how far you got.</p> : (
            <ul className="list-none m-0 p-0 mt-4 grid gap-3">
              {history.slice(0, 20).map(({ h, p }) => (
                <li key={p.slug}>
                  <Link to={`/blog/${p.slug}`} className="card lift block p-4 no-underline text-ink-1">
                    <span className="block font-bold leading-snug">{p.title}</span>
                    <span className="meta block mt-1">{fmtDate(new Date(h.at).toISOString().slice(0, 10), 'short')} · {h.progress >= 95 ? 'Finished' : `${h.progress}% read`}</span>
                    <span className="progress mt-2.5" aria-hidden="true"><span style={{ width: `${Math.max(4, h.progress)}%` }} /></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
