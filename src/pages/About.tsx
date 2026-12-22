import { Link } from 'react-router-dom';
import { TOPICS, postsInTopic, posts } from '../data/posts';
import { TopicIcon } from '../components/Cover';
import { Avatar } from '../components/ui';
import { useTitle } from '../lib/title';
import { ArrowRight, Github, Globe, Linkedin } from '../icons';

const SOCIAL = [
  { href: 'https://portfolio.guptasahil.in', label: 'Portfolio', icon: <Globe size={16} /> },
  { href: 'https://github.com/the-stranded-alien', label: 'GitHub', icon: <Github size={16} /> },
  { href: 'https://www.linkedin.com/in/sahilgupta1611', label: 'LinkedIn', icon: <Linkedin size={16} /> },
];

export default function About() {
  useTitle('About');
  const sources = posts.reduce((n, p) => n + p.sourceCount, 0);
  return (
    <div>
      <header className="aurora border-b border-line">
        <div className="shell py-14 max-w-[900px] flex flex-col sm:flex-row gap-7 items-start">
          <Avatar size={88} />
          <div className="space-y-4">
            <p className="eyebrow">About</p>
            <h1 className="text-[clamp(36px,5vw,56px)] font-extrabold tracking-[-0.045em] leading-[1.04] text-ink-1">Technical writing on the tools we build with now</h1>
            <p className="text-lg leading-relaxed text-ink-2">
              I'm Sahil Gupta, a software engineer. The Promptuary Blog is where I work through the technology that matters
              right now: how LLMs and agents actually work, how to build and run them, and the engineering practice around them.
            </p>
            <div className="flex flex-wrap gap-2.5">
              {SOCIAL.map(({ href, label, icon }) => (
                <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="btn btn-sm">{icon}{label}<span className="sr-only"> (opens in a new tab)</span></a>
              ))}
            </div>
          </div>
        </div>
      </header>

      <div className="shell max-w-[900px] py-14 space-y-14">
        <section className="space-y-4">
          <h2 className="text-[26px] font-extrabold tracking-[-0.03em] text-ink-1">How posts are made</h2>
          <div className="grid sm:grid-cols-3 gap-4">
            {[
              ['Researched', 'Each post starts from primary sources: papers, documentation, specifications, postmortems and engineering blogs.'],
              ['Sourced', `Every claim links back. So far ${posts.length} posts cite ${sources} sources, listed at the end of each post.`],
              ['Written with AI help', 'Research and drafts are assisted by Claude, then checked against the sources. Corrections are welcome on GitHub.'],
            ].map(([h, b]) => (
              <div key={h} className="card p-5 space-y-2"><h3 className="font-bold text-ink-1">{h}</h3><p className="text-[15px] leading-relaxed text-ink-2">{b}</p></div>
            ))}
          </div>
        </section>
        <section className="space-y-4">
          <h2 className="text-[26px] font-extrabold tracking-[-0.03em] text-ink-1">Topics</h2>
          <ul className="list-none m-0 p-0 grid sm:grid-cols-2 gap-4">
            {TOPICS.map((t) => (
              <li key={t.id}>
                <Link to={`/topic/${t.id}`} className={`group f-${t.facet} card lift flex gap-4 p-5 h-full no-underline text-ink-1`}>
                  <span className="grid place-items-center w-11 h-11 shrink-0 rounded-2xl bg-[var(--c-soft)] [--ip-mc-fill:var(--c)]"><TopicIcon topic={t.id} size={24} /></span>
                  <span className="space-y-1">
                    <span className="flex items-center gap-2 font-bold">{t.label} <span className="meta font-normal">{postsInTopic(t.id).length}</span><ArrowRight size={14} className="transition-transform group-hover:translate-x-1" /></span>
                    <span className="block text-[15px] leading-relaxed text-ink-2">{t.blurb}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
