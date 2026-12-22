import { useEffect } from 'react';

/** The tab: "Page · Blog", or just "Blog" on the home page. */
export function useTitle(page?: string) {
  useEffect(() => { document.title = page ? `${page} · Blog` : 'Blog'; }, [page]);
}
