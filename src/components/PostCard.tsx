import { Link } from 'react-router-dom';
import { TOPIC_BY_ID, fmtDate, type PostMeta } from '../data/posts';
import Cover from './Cover';

type H = 'h2' | 'h3';

export function TopicChip({ post, link = false }: { post: Pick<PostMeta, 'topic'>; link?: boolean }) {
  const t = TOPIC_BY_ID[post.topic];
  const cls = `chip f-${t.facet}`;
  return link ? <Link to={`/topic/${t.id}`} className={cls}>{t.label}</Link> : <span className={cls}>{t.label}</span>;
}

function Meta({ post, className = '' }: { post: PostMeta; className?: string }) {
  return (
    <p className={`meta flex items-center gap-2 ${className}`}>
      <time dateTime={post.date}>{fmtDate(post.date)}</time>
      <span aria-hidden="true">·</span>
      <span>{post.readingTime} min read</span>
    </p>
  );
}

/** The week's lead: large cover, big headline. */
export function LeadStory({ post, as: Tag = 'h2' }: { post: PostMeta; as?: H }) {
  return (
    <Link to={`/blog/${post.slug}`} className="group card lift block overflow-hidden no-underline text-ink-1 h-full">
      <Cover post={post} label className="aspect-[16/9] w-full" />
      <div className="p-6 sm:p-8 space-y-3.5">
        <div className="flex items-center gap-3 flex-wrap"><TopicChip post={post} /><span className="eyebrow">Featured deep dive</span></div>
        <Tag className="text-[clamp(26px,3.2vw,40px)] break-words font-extrabold leading-[1.08] tracking-[-0.035em]">
          <span className="title-link">{post.title}</span>
        </Tag>
        <p className="text-[17px] leading-relaxed text-ink-2 line-clamp-3">{post.dek}</p>
        <Meta post={post} />
      </div>
    </Link>
  );
}

/** Compact item with a thumbnail, for the side stack and rails. */
export function StackItem({ post, as: Tag = 'h3', index }: { post: PostMeta; as?: H; index?: number }) {
  return (
    <Link to={`/blog/${post.slug}`} className="group flex gap-4 items-start no-underline text-ink-1 py-4 first:pt-0 last:pb-0">
      {index !== undefined && (
        <span className="text-[28px] font-extrabold leading-none tracking-[-0.04em] text-ink-4 tabular-nums w-8 shrink-0 pt-0.5" aria-hidden="true">
          {String(index).padStart(2, '0')}
        </span>
      )}
      <div className="flex-1 min-w-0 space-y-1.5">
        <TopicChip post={post} />
        <Tag className="text-[16.5px] break-words font-bold leading-snug tracking-[-0.015em]">
          <span className="title-link">{post.title}</span>
        </Tag>
        <p className="meta">{fmtDate(post.date, 'short')} · {post.readingTime} min</p>
      </div>
      <Cover post={post} className="w-[92px] h-[68px] rounded-xl shrink-0" />
    </Link>
  );
}

/** Standard card with a cover on top. */
export function TileCard({ post, as: Tag = 'h3' }: { post: PostMeta; as?: H }) {
  return (
    <Link to={`/blog/${post.slug}`} className="group card lift flex flex-col overflow-hidden no-underline text-ink-1 h-full">
      <Cover post={post} className="aspect-[16/10] w-full" />
      <div className="p-5 flex flex-col gap-2.5 flex-1">
        <TopicChip post={post} />
        <Tag className="text-[19px] break-words font-bold leading-snug tracking-[-0.02em] line-clamp-3">
          <span className="title-link">{post.title}</span>
        </Tag>
        <p className="text-[15px] leading-relaxed text-ink-2 line-clamp-2">{post.dek}</p>
        <Meta post={post} className="mt-auto pt-2" />
      </div>
    </Link>
  );
}

/** Archive row: text first, thumbnail on the right. */
export function RowItem({ post, as: Tag = 'h3' }: { post: PostMeta; as?: H }) {
  return (
    <Link to={`/blog/${post.slug}`} className="group grid grid-cols-[1fr_auto] gap-5 sm:gap-8 items-center py-6 no-underline text-ink-1">
      <div className="min-w-0 space-y-2">
        <div className="flex items-center gap-3 flex-wrap">
          <TopicChip post={post} />
          <span className="meta">{fmtDate(post.date, 'short')} · {post.readingTime} min read</span>
        </div>
        <Tag className="text-[20px] sm:text-[22px] font-bold leading-snug tracking-[-0.02em]">
          <span className="title-link">{post.title}</span>
        </Tag>
        <p className="text-[15.5px] leading-relaxed text-ink-2 line-clamp-2 max-w-[68ch]">{post.dek}</p>
      </div>
      <Cover post={post} className="w-[112px] h-[84px] sm:w-[176px] sm:h-[116px] rounded-2xl" />
    </Link>
  );
}
