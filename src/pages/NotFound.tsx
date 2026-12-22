import { Link } from 'react-router-dom';
import { keys } from '../lib/platform';
import { useTitle } from '../lib/title';

export default function NotFound() {
  useTitle('Page not found');
  return (
    <div className="aurora border-b border-line">
      <div className="shell py-28 text-center space-y-5">
        <p className="eyebrow">Error 404</p>
        <h1 className="text-[clamp(36px,5vw,60px)] font-extrabold tracking-[-0.045em] text-ink-1">This page isn't here</h1>
        <p className="text-lg text-ink-2">The link may be old, or the post may have moved. Search with {keys('Mod+K')}, or start from the latest posts.</p>
        <div className="flex justify-center gap-3"><Link to="/" className="btn btn-primary">Go to today</Link><Link to="/latest" className="btn">Latest posts</Link></div>
      </div>
    </div>
  );
}
