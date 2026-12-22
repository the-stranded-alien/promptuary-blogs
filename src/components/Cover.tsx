import { useId, type ReactElement } from 'react';
import { TOPIC_BY_ID, type PostMeta, type TopicId } from '../data/posts';
import { Brain, Robot, Chip, Code, Shield, Write } from '../icons';

/**
 * Original cover art, drawn from the post's slug: the topic's facet colours
 * and a motif per topic (rings for models, a graph for agents, a chip grid
 * for cloud, code bars for engineering, nested shields for security).
 * Decorative, so it is hidden from assistive tech.
 */

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed: number) {
  let t = seed;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const W = 640, H = 400;
const WHITE = 'white'; // art overlay on the facet gradient, same in every theme

function motif(topic: TopicId, r: () => number): ReactElement[] {
  const out: ReactElement[] = [];
  const cx = W * (0.55 + r() * 0.3), cy = H * (0.35 + r() * 0.35);
  switch (topic) {
    case 'ai-models': {
      for (let i = 1; i <= 7; i++) out.push(<circle key={'r' + i} cx={cx} cy={cy} r={i * 34} fill="none" stroke={WHITE} strokeOpacity={0.5 - i * 0.05} strokeWidth={i === 3 ? 3 : 1.5} />);
      for (let i = 0; i < 14; i++) {
        const a = r() * Math.PI * 2, d = 34 * (1 + Math.floor(r() * 6));
        out.push(<circle key={'n' + i} cx={cx + Math.cos(a) * d} cy={cy + Math.sin(a) * d} r={3 + r() * 5} fill={WHITE} fillOpacity={0.55 + r() * 0.45} />);
      }
      break;
    }
    case 'agents': {
      const pts = Array.from({ length: 11 }, () => [W * (0.3 + r() * 0.68), H * (0.08 + r() * 0.84)] as const);
      pts.forEach(([x, y], i) => {
        const j = (i + 1 + Math.floor(r() * 3)) % pts.length;
        out.push(<line key={'l' + i} x1={x} y1={y} x2={pts[j][0]} y2={pts[j][1]} stroke={WHITE} strokeOpacity={0.45} strokeWidth={2} />);
      });
      pts.forEach(([x, y], i) => out.push(
        <g key={'p' + i}>
          <circle cx={x} cy={y} r={i === 0 ? 20 : 9 + r() * 6} fill={i === 0 ? WHITE : 'none'} fillOpacity={0.9} stroke={WHITE} strokeWidth={2.5} strokeOpacity={0.85} />
        </g>,
      ));
      break;
    }
    case 'cloud': {
      const size = 30, gap = 10, cols = 9, rows = 7;
      const ox = W - cols * (size + gap) + 20, oy = (H - rows * (size + gap)) / 2;
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
        const v = r();
        out.push(<rect key={`c${i}-${j}`} x={ox + i * (size + gap)} y={oy + j * (size + gap)} width={size} height={size} rx={6}
          fill={WHITE} fillOpacity={v > 0.8 ? 0.85 : v > 0.45 ? 0.28 : 0.1} />);
      }
      break;
    }
    case 'engineering': {
      for (let j = 0; j < 11; j++) {
        let x = W * 0.36 + (j % 3) * 22;
        const y = 40 + j * 31;
        const n = 1 + Math.floor(r() * 3);
        for (let k = 0; k < n; k++) {
          const w = 30 + r() * 120;
          out.push(<rect key={`b${j}-${k}`} x={x} y={y} width={w} height={14} rx={7} fill={WHITE} fillOpacity={k === 0 ? 0.75 : 0.35} />);
          x += w + 12;
        }
      }
      break;
    }
    case 'security': {
      const cx2 = W * 0.68, cy2 = H * 0.5;
      for (let i = 0; i < 8; i++) {
        const s = 40 + i * 34;
        out.push(<rect key={'s' + i} x={cx2 - s / 2} y={cy2 - s / 2} width={s} height={s} rx={14 + i * 4} fill="none" stroke={WHITE} strokeOpacity={0.62 - i * 0.06} strokeWidth={i === 2 ? 4 : 1.6} transform={`rotate(${i * 6 + r() * 6} ${cx2} ${cy2})`} />);
      }
      out.push(<circle key="core" cx={cx2} cy={cy2} r={14} fill={WHITE} fillOpacity={0.9} />);
      break;
    }
    default: {
      for (let i = 0; i < 12; i++) for (let j = 0; j < 8; j++) {
        out.push(<circle key={`d${i}-${j}`} cx={W * 0.32 + i * 34} cy={36 + j * 46} r={3 + r() * 6} fill={WHITE} fillOpacity={0.15 + r() * 0.6} />);
      }
    }
  }
  return out;
}

const ICONS: Record<TopicId, typeof Brain> = {
  'ai-models': Brain, agents: Robot, cloud: Chip, engineering: Code, security: Shield, essays: Write,
};

export function TopicIcon({ topic, size = 18 }: { topic: TopicId; size?: number }) {
  const Icon = ICONS[topic];
  return <Icon size={size} />;
}

export default function Cover({ post, className = '', label = false }: { post: Pick<PostMeta, 'slug' | 'topic'>; className?: string; label?: boolean }) {
  const id = useId().replace(/:/g, '');
  const r = rng(hash(post.slug));
  const angle = Math.floor(r() * 360);
  const facet = TOPIC_BY_ID[post.topic]?.facet ?? 'ink';

  return (
    <div className={`cover f-${facet} relative overflow-hidden bg-[var(--c)] ${className}`} aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" className="absolute inset-0 w-full h-full">
        <defs>
          <linearGradient id={`g${id}`} gradientTransform={`rotate(${angle} .5 .5)`}>
            <stop offset="0" style={{ stopColor: 'var(--c)' }} />
            <stop offset="1" style={{ stopColor: 'var(--c-2)' }} />
          </linearGradient>
          <radialGradient id={`h${id}`} cx="20%" cy="10%" r="80%">
            <stop offset="0" stopColor={WHITE} stopOpacity="0.35" />
            <stop offset="1" stopColor={WHITE} stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width={W} height={H} fill={`url(#g${id})`} />
        <rect width={W} height={H} fill={`url(#h${id})`} />
        {motif(post.topic, r)}
      </svg>
      {label && (
        <span className="absolute left-4 bottom-4 grid place-items-center w-12 h-12 rounded-2xl bg-surface text-ink-1 shadow-md [--ip-mc-fill:var(--c)]">
          <TopicIcon topic={post.topic} size={26} />
        </span>
      )}
    </div>
  );
}
