import { Link } from 'react-router-dom';
import { TOPICS } from '../data/posts';
import { Github, Globe, Linkedin, Lock, Rss } from '../icons';

const ELSEWHERE = [
  { href: 'https://portfolio.guptasahil.in', label: 'Portfolio', icon: <Globe size={16} /> },
  { href: 'https://github.com/the-stranded-alien', label: 'GitHub', icon: <Github size={16} /> },
  { href: 'https://www.linkedin.com/in/sahilgupta1611', label: 'LinkedIn', icon: <Linkedin size={16} /> },
];

const FAMILY = [
  { href: 'https://news.promptuary.in', label: 'Newsletter', c: 'var(--pr-amber)' },
  { href: 'https://markdown.promptuary.in', label: 'Markdown', c: 'var(--pr-violet)' },
  { href: 'https://draw.promptuary.in', label: 'Draw', c: 'var(--pr-magenta)' },
  { href: 'https://pdf.promptuary.in', label: 'PDF', c: 'var(--pr-teal)' },
  { href: 'https://promptuary.in', label: 'More Promptuary apps', c: 'var(--pr-violet)' },
];

const linkCls = 'inline-flex items-center gap-2 text-[14.5px] text-ink-2 no-underline hover:text-ink-1 hover:underline underline-offset-4';

export default function Footer() {
  return (
    <footer className="mt-24 border-t border-line bg-surface">
      <div className="h-1 bg-[var(--pr-prism)]" aria-hidden="true" />
      <div className="shell pt-12 pb-9 space-y-10">
        <div className="grid gap-10 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div className="max-w-sm space-y-4">
            <div className="flex items-center gap-2.5">
              <img src="/favicon.svg" width={30} height={30} alt="" />
              <span className="text-lg tracking-[-0.03em]"><b className="font-bold">Promptuary</b> <span className="font-medium text-[var(--accent-ink)]">Blog</span></span>
            </div>
            <p className="text-ink-2 leading-relaxed">Technical deep dives on LLMs, agents, cloud and software engineering, with code you can run and every source linked.</p>
            <a href="/rss.xml" className="btn btn-sm"><Rss size={16} /> RSS feed</a>
          </div>
          <FooterCol title="Topics">
            {TOPICS.map((t) => <li key={t.id}><Link to={`/topic/${t.id}`} className={linkCls}>{t.label}</Link></li>)}
          </FooterCol>
          <FooterCol title="Elsewhere">
            {ELSEWHERE.map(({ href, label, icon }) => (
              <li key={href}><a href={href} target="_blank" rel="noopener noreferrer" className={linkCls}>{icon}{label}<span className="sr-only"> (opens in a new tab)</span></a></li>
            ))}
          </FooterCol>
          <FooterCol title="Promptuary">
            {FAMILY.map(({ href, label, c }) => (
              <li key={href}>
                <a href={href} target="_blank" rel="noopener" className={linkCls}>
                  <span className="w-2 h-2 rounded-full" style={{ background: c }} aria-hidden="true" />
                  {label}<span className="sr-only"> (opens in a new tab)</span>
                </a>
              </li>
            ))}
          </FooterCol>
        </div>
        <div className="pt-6 border-t border-line flex flex-col sm:flex-row items-center justify-between gap-3 meta">
          <p>© {new Date().getFullYear()} Sahil Gupta. Posts link their sources; quotes belong to their authors.</p>
          <p className="flex items-center gap-1.5"><Lock size={14} /> Your list and settings stay in this browser. Nothing is uploaded.</p>
        </div>
      </div>
    </footer>
  );
}

function FooterCol({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <h2 className="eyebrow">{title}</h2>
      <ul className="list-none p-0 m-0 space-y-2">{children}</ul>
    </div>
  );
}
