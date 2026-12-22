import { useState } from 'react';
import { useSettings } from '../context/ThemeContext';
import { isUpdate } from '../lib/pwa';
import { RELEASES } from '../lib/releases';
import { Lightning, X } from '../icons';

/** One quiet card, the first time the blog is opened after an update. */
export default function WhatsNew() {
  const { open } = useSettings();
  const [shown, setShown] = useState(isUpdate);
  if (!shown) return null;
  return (
    <aside className="whats-new" aria-labelledby="whats-new">
      <header><Lightning size={18} /><h2 id="whats-new">What's new in {RELEASES[0].version}</h2><button type="button" className="icon-btn" aria-label="Close" onClick={() => setShown(false)}><X size={16} /></button></header>
      <ul>{RELEASES[0].notes.map((n) => <li key={n}>{n}</li>)}</ul>
      <button type="button" className="btn btn-sm" onClick={() => { setShown(false); open('settings', 'versions'); }}>See all versions</button>
    </aside>
  );
}
