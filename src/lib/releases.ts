/** Release notes, newest first (Settings → Versions, and once after an update). The first entry is the shipped version. */
export interface Release { version: string; date: string; title: string; notes: string[] }

export const RELEASES: Release[] = [
  {
    version: '2.2.2',
    date: '2026-12-23',
    title: 'A picture for shared links',
    notes: ['A link to the blog or to a post now shows a picture when you share it.'],
  },
  {
    version: '2.2.1',
    date: '2026-12-23',
    title: 'A small fix',
    notes: ['“The blog was updated” appears only when there is a new version, not after another kind of error.'],
  },
  {
    version: '2.2.0',
    date: '2026-12-23',
    title: 'Works offline, and a backup for your reading list',
    notes: [
      'The newest posts, and any you opened or saved, now open without a connection. You can install the blog as an app.',
      'Press ⌘K or Ctrl+K to find a post or do anything here. Press ? for help and shortcuts.',
      'Back up and restore your saved posts, history and settings. Deleting any of them can be undone.',
      'A theme that follows your device, a tidier Settings, and pages that start faster.',
    ],
  },
  {
    version: '2.1.0',
    date: '2026-12-22',
    title: 'Make it yours',
    notes: [
      'Four looks and twelve colour themes, in any combination.',
      'Choose text size, line spacing and column width, and turn on high contrast or less motion.',
      'Listen to a post, or have it summarised or translated on your own device.',
      'Save posts for later, and carry on where you stopped reading.',
    ],
  },
  {
    version: '2.0.0',
    date: '2026-12-22',
    title: 'A new technical blog',
    notes: [
      'Every post has key points, a table of contents, numbered sources and further reading.',
      'Browse by topic or week by week, and search every post.',
      'Each post has its own cover, drawn from its topic.',
    ],
  },
];
export const APP_VERSION = RELEASES[0].version;
