import type { CSSProperties } from 'react';

/**
 * Syntax colours for react-syntax-highlighter (highlight.js classes), drawn
 * from the Promptuary facets. Values are CSS variables, set per theme in
 * index.css, so light, sepia and dark all pass 4.5:1 on the code background.
 */
const c = (name: string): CSSProperties => ({ color: `var(--code-${name})` });

export const codeTheme: Record<string, CSSProperties> = {
  hljs: { display: 'block', overflowX: 'auto', color: 'var(--text-1)', background: 'var(--code-bg)' },
  'hljs-comment': { ...c('comment'), fontStyle: 'italic' },
  'hljs-quote': { ...c('comment'), fontStyle: 'italic' },
  'hljs-meta': c('comment'),
  'hljs-keyword': c('keyword'),
  'hljs-selector-tag': c('keyword'),
  'hljs-literal': c('keyword'),
  'hljs-doctag': c('keyword'),
  'hljs-string': c('string'),
  'hljs-regexp': c('string'),
  'hljs-addition': c('string'),
  'hljs-meta-string': c('string'),
  'hljs-number': c('number'),
  'hljs-symbol': c('number'),
  'hljs-bullet': c('number'),
  'hljs-deletion': c('number'),
  'hljs-title': c('title'),
  'hljs-section': c('title'),
  'hljs-name': c('title'),
  'hljs-tag': c('title'),
  'hljs-selector-id': c('title'),
  'hljs-selector-class': c('title'),
  'hljs-attr': c('attr'),
  'hljs-attribute': c('attr'),
  'hljs-variable': c('attr'),
  'hljs-template-variable': c('attr'),
  'hljs-type': c('builtin'),
  'hljs-built_in': c('builtin'),
  'hljs-class': c('builtin'),
  'hljs-link': { ...c('builtin'), textDecoration: 'underline' },
  'hljs-emphasis': { fontStyle: 'italic' },
  'hljs-strong': { fontWeight: 700 },
};
