import { beforeEach, describe, expect, it, vi } from 'vitest';
import pkg from '../../package.json';
import { DEFAULTS, cleanSettings } from '../settings';
import { RELEASES } from './releases';

const KEY = 'promptuary-blog:library';
let store: Map<string, string>;
let full = false;
beforeEach(() => {
  store = new Map();
  full = false;
  vi.resetModules();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { if (full) throw new Error('full'); store.set(k, v); },
  });
});
const fresh = async () => ({ ...(await import('./library')), toast: await import('./toast') });
const saved = () => JSON.parse(store.get(KEY)!).saved;
// Exactly what 2.1.0 wrote
const OLD = { saved: ['b', 'a'], history: [{ slug: 'a', progress: 40, at: 1000 }] };

describe('the library', () => {
  it('opens what 2.1.0 saved, and leaves out only what is broken', async () => {
    store.set(KEY, JSON.stringify({ saved: ['b', 7, 'a', 'a'], history: [...OLD.history, null, { slug: 'c', progress: 400 }] }));
    const { readLibrary } = await fresh();
    expect(readLibrary()).toEqual({ saved: ['b', 'a'], history: [...OLD.history, { slug: 'c', progress: 100, at: 0 }] });
  });
  it('puts an unreadable library aside before saving over it', async () => {
    store.set(KEY, '{half');
    const { toggleSaved } = await fresh();
    toggleSaved('x');
    expect(store.get(`${KEY}-unreadable`)).toBe('{half');
    expect(saved()).toEqual(['x']);
  });
  it('keeps the list on screen when the browser is full', async () => {
    full = true;
    const { toggleSaved, readLibrary } = await fresh();
    toggleSaved('x');
    expect(readLibrary().saved).toEqual(['x']);
  });
  it('undoes a removal in the same place, keeping what was saved since', async () => {
    store.set(KEY, JSON.stringify({ saved: ['c', 'b', 'a'], history: [] }));
    vi.doMock('./toast', () => ({ toast: vi.fn() }));
    const lib = await fresh();
    lib.toggleSaved('b');
    expect(saved()).toEqual(['c', 'a']);
    const undo = vi.mocked(lib.toast.toast).mock.calls[0][1]!.run;
    lib.toggleSaved('new');
    undo();
    expect(saved()).toEqual(['new', 'c', 'b', 'a']);
    vi.doUnmock('./toast');
  });
  it('never lowers how far someone read', async () => {
    store.set(KEY, JSON.stringify(OLD));
    const { recordProgress, readLibrary } = await fresh();
    recordProgress('a', 10);
    expect(readLibrary().history[0].progress).toBe(40);
  });
});

describe('backups', () => {
  it('back up, empty browser, restore: the same data', async () => {
    store.set(KEY, JSON.stringify(OLD));
    const settings = { ...DEFAULTS, look: 'retro' as const, theme: 'nord' as const };
    const text = (await fresh()).makeBackup(settings, new Date('2026-12-23T10:00:00Z'));
    store.clear();
    vi.resetModules();
    const { readBackup, mergeLibrary, readLibrary } = await fresh();
    const b = readBackup(text);
    if (typeof b === 'string') throw new Error(b);
    expect(mergeLibrary(readLibrary(), b.library)).toEqual(OLD);
    expect(b.settings).toEqual(settings);
    expect(JSON.parse(text)).toMatchObject({ app: 'promptuary-blog', version: 1, counts: { saved: 2, history: 1 } });
  });
  it('reads the "Export my data" file from 2.1.0', async () => {
    const { readBackup } = await fresh();
    const b = readBackup(JSON.stringify({ exportedAt: '2026-12-22T10:00:00Z', settings: { ...DEFAULTS, theme: 'light' }, library: OLD }));
    expect(b).toMatchObject({ library: OLD, settings: { theme: 'light' }, date: '2026-12-22T10:00:00Z' });
  });
  it('says why a file is refused', async () => {
    const { readBackup } = await fresh();
    expect(readBackup('hello')).toMatch(/isn't a Blog backup/);
    expect(readBackup('null')).toMatch(/isn't a Blog backup/);
    expect(readBackup('{}')).toMatch(/isn't a Blog backup/);
    expect(readBackup('{"app":"promptuary-notes","library":{}}')).toMatch(/another app/);
    expect(readBackup('{"app":"promptuary-blog","version":2,"library":{}}')).toMatch(/newer version/);
  });
  it('merges without removing anything', async () => {
    const { mergeLibrary } = await fresh();
    const here = { saved: ['z', 'a'], history: [{ slug: 'a', progress: 90, at: 5 }] };
    expect(mergeLibrary(here, OLD)).toEqual({ saved: ['z', 'a', 'b'], history: [{ slug: 'a', progress: 90, at: 1000 }] });
  });
});

describe('settings', () => {
  it('keeps every valid choice and replaces the rest with defaults', () => {
    expect(cleanSettings({ theme: 'light', look: 'nope', textSize: 9, justify: 'yes', speechRate: 1.25 })).toEqual({ ...DEFAULTS, theme: 'light', speechRate: 1.25 });
    expect(cleanSettings(null)).toEqual(DEFAULTS);
  });
});

it('has release notes in order, four at most, and one version number', () => {
  const n = (v: string) => v.split('.').reduce((a, x) => a * 1000 + Number(x), 0);
  RELEASES.forEach((r, i) => {
    expect(r.notes.length).toBeLessThanOrEqual(4);
    if (i) expect(n(r.version)).toBeLessThan(n(RELEASES[i - 1].version));
  });
  expect(pkg.version).toBe(RELEASES[0].version);
});
