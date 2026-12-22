// Runs after `vite build`: writes dist/sw.js with the files to keep offline, and the list of this
// build's files that scripts/keep-previous-assets.mjs reads on the next deploy.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { loadPosts } from './posts-lib.mjs'

const all = readdirSync('dist', { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => `${f.parentPath}/${f.name}`.replace(/^dist\//, '/')).sort()
const bodies = all.filter((f) => f.startsWith('/assets/posts/'))
// Fonts for other alphabets are kept when a page first uses them
const otherAlphabet = /-(cyrillic|greek|vietnamese|latin-ext)[-\w]*\.woff2$/
const shell = all.filter((f) => /^\/(index\.html|manifest\.webmanifest|favicon\.svg|icon-192\.png)$/.test(f) || (f.startsWith('/assets/') && !bodies.includes(f) && !otherAlphabet.test(f)))
const newest = loadPosts('src/content/posts').posts.filter((p) => p.status === 'published').slice(0, 12).map(({ slug }) => {
  const file = bodies.find((f) => new RegExp(`^/assets/posts/${slug}-[\\w-]{8}\\.js$`).test(f))
  if (!file) throw new Error(`No file for the post ${slug}`)
  return file
})
if (!shell.includes('/index.html')) throw new Error('dist/index.html is missing. Run vite build first.')
const hash = createHash('sha256')
for (const f of shell) hash.update(f).update(readFileSync(`dist${f}`))
const id = hash.digest('hex').slice(0, 12)
const list = (files) => JSON.stringify(files.map((f) => (f === '/index.html' ? '/' : f)))
const worker = readFileSync('src/sw.js', 'utf8').replace('__BUILD_ID__', id).replace('["__FILES__"]', list(shell)).replace('["__NEWEST__"]', list(newest))
if (/__(BUILD_ID|FILES|NEWEST)__/.test(worker)) throw new Error("src/sw.js has changed: its placeholders weren't filled in.")
writeFileSync('dist/sw.js', worker)
writeFileSync('dist/asset-manifest.json', JSON.stringify({ build: id, assets: all.filter((f) => f.startsWith('/assets/')).map((f) => f.slice(1)) }))
const kb = (files) => Math.round(files.reduce((n, f) => n + readFileSync(`dist${f}`).length, 0) / 1024)
console.log(`Offline copy ${id}: ${shell.length} files, ${kb(shell)} KB, and the ${newest.length} newest posts, ${kb(newest)} KB`)
