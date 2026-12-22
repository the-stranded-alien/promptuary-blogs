const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** How a shortcut is written on this computer: "Mod+K" is ⌘K or Ctrl+K. */
export const keys = (combo: string) => combo.replace('Mod+', mac ? '⌘' : 'Ctrl+');

/** Lower case, without accents, for searching. */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
export const wordsOf = (q: string) => fold(q).split(/\s+/).filter(Boolean);

/** A day as YYYY-MM-DD where the reader is. */
export const localDay = (time: number | Date) => {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
