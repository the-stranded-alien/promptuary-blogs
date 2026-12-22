import { useState } from 'react';
import { useSettings, type SectionId } from '../context/ThemeContext';
import { fold, keys, wordsOf } from '../lib/platform';
import { support } from '../lib/onDevice';
import { Search } from '../icons';
import Dialog from './Dialog';

const SHORTCUTS: [string, string][] = [
  [keys('Mod+K'), 'Find a post or an action'], ['/', 'Find a post or an action'], [',', 'Settings'], ['?', 'Help and shortcuts'], ['Esc', "Close what's open"],
];

interface Topic { q: string; a: string; open?: [string, SectionId]; ai?: boolean }
const TOPICS: { title: string; items: Topic[] }[] = [
  { title: 'Finding posts', items: [
    { q: 'Searching', a: `Press ${keys('Mod+K')} and type a title, a topic or a tag. Capitals and accents don't matter.` },
    { q: 'Browsing', a: 'Latest lists every post, week by week. Each topic has its own page, and a tag shows everything about one subject.' },
    { q: 'Following the blog', a: 'Add the RSS feed to a reader app. The link is at the bottom of every page.' },
  ] },
  { title: 'Reading', items: [
    { q: 'Making the text easier to read', a: 'Change the text size, line spacing and column width in Settings.', open: ['Open Reading', 'reading'] },
    { q: 'Listening to a post', a: 'Press Listen above the post. It uses the voices on your device. You can choose the voice and the speed.', open: ['Open Features', 'features'] },
    { q: 'Summaries and translations', a: "Summarise and Translate appear above a post when your browser has AI built in. They work on your device, and can be wrong: the original post is the one to trust.", open: ['Open Features', 'features'], ai: true },
    { q: 'Hiding AI features', a: 'One switch in Settings removes every AI button.', open: ['Open Features', 'features'] },
  ] },
  { title: 'Your reading list', items: [
    { q: 'Saving a post', a: 'Press Save above any post. Find it again under Saved posts at the top. Undo appears when you remove one.' },
    { q: 'Where is my list kept?', a: "In this browser, on this device. There is no account, and it isn't uploaded.", open: ['Open Storage', 'storage'] },
    { q: 'Moving to another device', a: 'Back up in Settings, send yourself the file, and choose Restore on the other device.', open: ['Open Storage', 'storage'] },
    { q: 'Turning off reading history', a: "Turn off Remember what I read in Settings. You can delete what's there too.", open: ['Open Features', 'features'] },
  ] },
  { title: 'The app', items: [
    { q: 'Reading offline', a: 'After your first visit, the newest posts open without a connection, and so does any post you opened or saved.', open: ['Open App', 'app'] },
    { q: 'Looks and themes', a: 'Pick one of four looks and any colour theme. System follows your device.', open: ['Open Appearance', 'appearance'] },
    { q: 'What changed in the last version?', a: 'Every version is listed in Settings.', open: ['Open Versions', 'versions'] },
  ] },
];

export default function HelpDialog() {
  const { settings, open, close } = useSettings();
  const [query, setQuery] = useState('');
  const words = wordsOf(query);
  const match = (text: string) => words.every((w) => fold(text).includes(w));
  const speech = support().speech;
  const topics = TOPICS.map((t) => ({ ...t, items: t.items.filter((i) => (!i.ai || settings.onDeviceAi) && (speech || !i.q.startsWith('Listening')) && match(`${t.title} ${i.q} ${i.a}`)) })).filter((t) => t.items.length);
  const shortcuts = SHORTCUTS.filter(([k, what]) => match(`${k} ${what} shortcuts keyboard`));
  return (
    <Dialog title="Help" className="help" onClose={close}>
      <div className="help-search" role="search">
        <Search size={16} />
        <input type="search" data-first-focus="" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search help" aria-label="Search help" />
      </div>
      <div className="help-body">
        <div>
          {topics.map((t) => (
            <section key={t.title}>
              <h3 className="eyebrow">{t.title}</h3>
              {t.items.map((i) => (
                <div key={i.q} className="topic">
                  <h4>{i.q}</h4>
                  <p>{i.a}</p>
                  {i.open && <button type="button" className="text-link" onClick={() => open('settings', i.open![1])}>{i.open[0]}</button>}
                </div>
              ))}
            </section>
          ))}
        </div>
        {shortcuts.length > 0 && (
          <section>
            <h3 className="eyebrow">Shortcuts</h3>
            <dl className="shortcuts">{shortcuts.map(([k, what]) => <div key={k}><dt>{what}</dt><dd><kbd className="kbd">{k}</kbd></dd></div>)}</dl>
          </section>
        )}
      </div>
      <p role="status" className="meta m-0">{!topics.length && !shortcuts.length && `Nothing in Help matches “${query}”. Try one word.`}</p>
    </Dialog>
  );
}
