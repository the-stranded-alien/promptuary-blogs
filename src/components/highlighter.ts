/** Light highlight.js build with only the languages posts use. Add a language here when a post needs it. */
import { Light as SyntaxHighlighter } from 'react-syntax-highlighter';
import bash from 'react-syntax-highlighter/dist/esm/languages/hljs/bash';
import c from 'react-syntax-highlighter/dist/esm/languages/hljs/c';
import cpp from 'react-syntax-highlighter/dist/esm/languages/hljs/cpp';
import css from 'react-syntax-highlighter/dist/esm/languages/hljs/css';
import diff from 'react-syntax-highlighter/dist/esm/languages/hljs/diff';
import dockerfile from 'react-syntax-highlighter/dist/esm/languages/hljs/dockerfile';
import go from 'react-syntax-highlighter/dist/esm/languages/hljs/go';
import ini from 'react-syntax-highlighter/dist/esm/languages/hljs/ini';
import java from 'react-syntax-highlighter/dist/esm/languages/hljs/java';
import javascript from 'react-syntax-highlighter/dist/esm/languages/hljs/javascript';
import json from 'react-syntax-highlighter/dist/esm/languages/hljs/json';
import kotlin from 'react-syntax-highlighter/dist/esm/languages/hljs/kotlin';
import makefile from 'react-syntax-highlighter/dist/esm/languages/hljs/makefile';
import nginx from 'react-syntax-highlighter/dist/esm/languages/hljs/nginx';
import plaintext from 'react-syntax-highlighter/dist/esm/languages/hljs/plaintext';
import python from 'react-syntax-highlighter/dist/esm/languages/hljs/python';
import rust from 'react-syntax-highlighter/dist/esm/languages/hljs/rust';
import shell from 'react-syntax-highlighter/dist/esm/languages/hljs/shell';
import sql from 'react-syntax-highlighter/dist/esm/languages/hljs/sql';
import swift from 'react-syntax-highlighter/dist/esm/languages/hljs/swift';
import typescript from 'react-syntax-highlighter/dist/esm/languages/hljs/typescript';
import xml from 'react-syntax-highlighter/dist/esm/languages/hljs/xml';
import yaml from 'react-syntax-highlighter/dist/esm/languages/hljs/yaml';

const langs: Record<string, unknown> = {
  bash, sh: bash, zsh: bash, c, cpp, css, diff, dockerfile, go, ini, toml: ini, java,
  javascript, js: javascript, jsx: javascript, json, kotlin, makefile, nginx, plaintext, text: plaintext,
  python, py: python, rust, shell, console: shell, sql, swift, typescript, ts: typescript, tsx: typescript,
  xml, html: xml, yaml, yml: yaml,
};
for (const [name, lang] of Object.entries(langs)) SyntaxHighlighter.registerLanguage(name, lang);

export const knownLanguage = (l: string) => (l in langs ? l : 'plaintext');
export default SyntaxHighlighter;
