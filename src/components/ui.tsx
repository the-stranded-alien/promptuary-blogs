import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';

/** The Promptuary lock-up: cube + "Promptuary Blog". */
export function Logo() {
  return (
    <Link to="/" className="flex items-center gap-2.5 shrink-0 no-underline" aria-label="Promptuary Blog home">
      <img src="/favicon.svg" width={30} height={30} alt="" className="shrink-0" />
      <span className="text-[18px] leading-none tracking-[-0.03em] text-ink-1 hidden min-[380px]:inline">
        <span className="font-bold">Promptuary</span>{' '}
        <span className="font-medium text-ink-3">Blog</span>
      </span>
    </Link>
  );
}

/** Section heading with an optional action on the right. */
export function SectionHead({ title, kicker, action, id }: { title: ReactNode; kicker?: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <div className="flex items-end justify-between gap-4 pb-4 mb-6 border-b border-line">
      <div className="space-y-1">
        {kicker && <p className="eyebrow">{kicker}</p>}
        <h2 id={id} className="text-[26px] sm:text-[30px] font-extrabold tracking-[-0.03em] leading-tight text-ink-1">{title}</h2>
      </div>
      {action}
    </div>
  );
}

/** The author's initials. */
export function Avatar({ size = 40 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-grid place-items-center shrink-0 rounded-full font-bold tracking-[-0.03em] text-[var(--on-amber)] bg-amber"
      style={{ width: size, height: size, fontSize: size * 0.38 }}
    >
      SG
    </span>
  );
}
