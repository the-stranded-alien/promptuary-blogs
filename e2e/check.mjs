// Real-Chrome check of the production build: npm run build && npm run test:browser
// Serves dist/ itself. Covers reading, the reader's own data, offline, axe, icons and overflow.
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { loadPosts } from '../scripts/posts-lib.mjs'

const OUT = resolve(process.argv[2] || 'e2e/out')
mkdirSync(OUT, { recursive: true })
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.xml': 'text/xml' }
const server = createServer((req, res) => {
  let p = join('dist', decodeURIComponent(new URL(req.url, 'http://x').pathname)), code = 200
  if (!extname(p)) p = join(p, 'index.html')
  if (!existsSync(p)) { if (extname(req.url)) { res.writeHead(404); return res.end() } p = 'dist/404.html'; code = 404 }
  res.writeHead(code, { 'content-type': TYPES[extname(p)] ?? 'text/plain' }); res.end(readFileSync(p))
}).listen(0)
await new Promise((r) => server.on('listening', r))
const BASE = `http://localhost:${server.address().port}`
const AXE = readFileSync('node_modules/axe-core/axe.min.js', 'utf8')
const { posts } = loadPosts('src/content/posts')
const live = posts.filter((p) => p.status === 'published')
const [first, second] = live, last = live.at(-1)
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const K = 'promptuary-blog:'
const SEEN = { [`${K}last-version`]: version }
// Exactly what 2.1.0 saved
const settings = (more) => ({ [`${K}settings`]: JSON.stringify({ look: 'glass', theme: 'light', highContrast: 'system', reduceMotion: 'system', reduceTransparency: 'system', textSize: 1, lineSpacing: 1, width: 'default', justify: false, showTakeaways: true, showCovers: true, onDeviceAi: true, translateTo: 'es', voiceURI: '', speechRate: 1, rememberHistory: true, ...more }) })
const LIB = { [`${K}library`]: JSON.stringify({ saved: [second.slug, last.slug], history: [{ slug: last.slug, progress: 40, at: Date.now() - 9e7 }] }) }

const browser = await chromium.launch({ channel: 'chrome' })
const problems = []
const ok = (cond, name) => { console.log(`${cond ? '✔' : '✘'} ${name}`); if (!cond) problems.push(name) }

async function open(path = '/', { width = 1280, height = 820, storage = {}, worker = false, ai = false, ...more } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: worker ? 'allow' : 'block', ...more })
  await ctx.addInitScript(([s, fake, windows]) => {
    if (windows) Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }) // Ctrl+K is wider than ⌘K
    if (!sessionStorage.seeded) { sessionStorage.seeded = 1; for (const k in s) localStorage.setItem(k, s[k]) }
    if (fake) {
      globalThis.Summarizer = { availability: async () => 'available', create: async () => ({ summarize: async () => '- A made up summary', destroy() {} }) }
      globalThis.Translator = { availability: () => new Promise(() => {}), create: async () => { throw new Error('never') } }
    } else { delete globalThis.Summarizer; delete globalThis.Translator }
  }, [storage, ai, [1024, 1100].includes(width)])
  const page = await ctx.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error' && !(worker && /ERR_FAILED/.test(m.text())) && !/ERR_INTERNET_DISCONNECTED|status of 404/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !/^(data|blob):/.test(r.url())) problems.push(`outside request: ${r.url()}`) })
  await page.goto(BASE + path)
  await page.getByRole('button', { name: 'Settings', exact: true }).waitFor()
  return page
}
const h1 = (page, name) => page.getByRole('heading', { level: 1, name, exact: true })
const dialog = (page) => page.locator('dialog[open]').waitFor()
const section = (page, name) => page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name, exact: true }).click()
const settingsAt = async (page, name) => { await page.getByRole('button', { name: 'Settings', exact: true }).click(); await section(page, name) }
const saved = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{"saved":[]}').saved, `${K}library`)
const focused = (page) => page.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent)

async function looks(width, height, look, theme, contrast) {
  const tag = `${width}-${look}-${theme}${contrast ? '-hc' : ''}`
  const page = await open('/', { width, height, ai: true, storage: { ...settings({ look, theme, highContrast: contrast ? 'on' : 'off' }), ...LIB, ...(width === 390 ? {} : SEEN) } })
  const audit = async (state, full = true) => {
    await page.waitForTimeout(60)
    if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: AXE })
    const found = await page.evaluate(async () => (await window.axe.run(document.querySelector('dialog[open]') ?? document)).violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3)}`))
    for (const v of found) problems.push(`${tag} ${state}: axe ${v}`)
    const other = await page.evaluate(() => {
      const out = []
      if (document.documentElement.scrollWidth > innerWidth) out.push('sideways scrolling from ' + [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.backdrop, .scroll-x, .table-wrap, pre, svg')).map((e) => `${e.tagName}.${e.className}`).slice(0, 4))
      const row = [...document.querySelectorAll('.nav-row > *')].map((e) => e.getBoundingClientRect()).filter((r) => r.width)
      row.forEach((r, i) => { if (i && r.left < row[i - 1].right - 1) out.push('header items overlap') })
      const nav = document.querySelector('.nav-row nav'); if (nav && nav.scrollWidth > nav.clientWidth + 1 && nav.clientWidth) out.push(`the header's links don't fit (${nav.scrollWidth} in ${nav.clientWidth})`)
      for (const el of document.querySelectorAll('.ip svg *')) { const c = getComputedStyle(el); if (/rgb\(10, 11, [1-4]\)/.test(c.fill + c.stroke)) out.push(`icon without a colour: ${el.closest('.ip').className}`) }
      return [...new Set(out)]
    })
    for (const v of other) problems.push(`${tag} ${state}: ${v}`)
    await page.screenshot({ path: `${OUT}/${tag}-${state}.png`, fullPage: full && state === 'home' })
  }
  await audit('home')
  if (width === 390) await page.getByRole('complementary', { name: /^What's new/ }).getByRole('button', { name: 'Close' }).click()
  await page.keyboard.press('ControlOrMeta+k'); await dialog(page); await audit('search'); await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Help', exact: true }).click(); await dialog(page); await audit('help'); await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  for (const name of ['Appearance', 'Accessibility', 'Reading', 'Features', 'App', 'Versions', 'About', 'Storage']) { await section(page, name); await audit(`settings-${name}`) }
  await page.getByRole('button', { name: 'Delete reading history' }).click(); await audit('toast')
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click(); await page.keyboard.press('Escape')
  if (width < 1024) { await page.getByRole('button', { name: 'Open menu' }).click(); await audit('menu') }
  for (const path of [`/blog/${first.slug}`, '/latest', '/saved', '/about']) {
    await page.goto(BASE + path)
    if (path.startsWith('/blog')) { await page.locator('.prose-blog p').first().waitFor(); await page.getByRole('button', { name: 'Summarise' }).click(); await page.getByText('A made up summary').waitFor() }
    await audit(path.split('/')[1])
  }
  await page.context().close()
}

async function reading() {
  const page = await open('/', { storage: SEEN })
  ok(await page.title() === 'Blog' && await h1(page, 'Deep dives on the tech that matters now.').count() === 1, 'the tab says Blog')
  await page.keyboard.press('ControlOrMeta+k'); await dialog(page)
  await page.keyboard.type(second.title.toUpperCase().slice(0, 40)); await page.keyboard.press('Enter')
  await h1(page, second.title).waitFor()
  ok(await page.title() === `${second.title} · Blog`, '⌘K finds a post and opens it, and the tab names it')
  await page.locator('#sources a').first().waitFor()
  ok(await page.locator('#sources a').count() === second.sources.length && await page.locator('.takeaways li').count() === second.takeaways.length, 'a post has its key points and every source')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  ok((await saved(page))[0] === second.slug, 'Save keeps a post')
  await page.getByRole('link', { name: 'Saved posts' }).click()
  await h1(page, 'Your library').waitFor()
  ok(await page.title() === 'Saved posts · Blog', 'every page names itself in the tab')
  await page.getByRole('button', { name: /^Remove / }).click()
  ok((await saved(page)).length === 0, 'Remove takes it off the list')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  ok((await saved(page))[0] === second.slug, 'and Undo puts it back')
  await page.keyboard.press('?'); await dialog(page)
  ok(await page.getByRole('dialog', { name: 'Help' }).count() === 1 && await focused(page) === 'Search help', '? opens Help')
  await page.keyboard.type('another device?')
  await page.getByRole('searchbox', { name: 'Search help' }).fill('another device')
  ok(await page.locator('.topic').count() === 1, 'Help can be searched')
  await page.getByRole('button', { name: 'Open Storage' }).click()
  await page.getByRole('region', { name: 'Storage' }).waitFor()
  ok(true, 'and opens what it describes')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Settings', exact: true }).click(); await dialog(page); await page.keyboard.press('Escape')
  ok(await page.getByRole('dialog').count() === 0 && await focused(page) === 'Settings', 'Escape closes Settings and focus returns')
  await page.goto(`${BASE}/nowhere/at-all`)
  await h1(page, "This page isn't here").waitFor()
  ok(true, 'an unknown address says so')
  await page.goto(`${BASE}/latest?q=kubernetes`)
  ok(await page.locator('main li, main section a').count() > 0 && await page.getByText(/\d+ posts\./).count() === 1, 'Latest can be filtered by words')
  await page.goto(`${BASE}/blog/${first.slug}`)
  await page.locator('.prose-blog p').first().waitFor()
  ok(await page.getByRole('button', { name: 'Summarise' }).count() === 0, "AI buttons aren't shown where the browser has no AI")
  await page.context().close()

  const ai = await open(`/blog/${first.slug}`, { ai: true, storage: { ...SEEN, ...settings() } })
  await ai.getByRole('button', { name: 'Summarise' }).click()
  await ai.getByText('Written on your device by AI. Check it before you rely on it.').waitFor()
  await ai.getByRole('button', { name: /^Translate/ }).click()
  await ai.getByText(/Translating into this language isn't available/).waitFor()
  ok(true, "a summary says AI wrote it, and a translator that never answers doesn't hang")
  await settingsAt(ai, 'Features'); await ai.getByRole('switch', { name: /^Hide AI features/ }).check(); await ai.keyboard.press('Escape')
  ok(await ai.getByRole('button', { name: /Summarise|Translate/ }).count() === 0 && await ai.getByText('A made up summary').count() === 0, 'Hide AI features removes every trace')
  await ai.context().close()
}

async function data() {
  const page = await open('/', { storage: { ...settings({ theme: 'sepia', look: 'minimal', textSize: 2 }), ...LIB } })
  ok(await page.evaluate(() => [document.documentElement.dataset.look, document.documentElement.dataset.theme].join()) === 'minimal,sepia', 'look and theme from 2.1.0 are kept')
  ok(await page.getByRole('heading', { name: 'Continue reading' }).count() === 1, 'and so is the reading history')
  const card = page.getByRole('complementary', { name: /^What's new/ })
  ok(await card.count() === 1, "someone coming from 2.1.0 sees what's new")
  await card.getByRole('button', { name: 'See all versions' }).click(); await dialog(page)
  await page.getByRole('region', { name: 'Versions' }).waitFor()
  ok(true, 'and can open every version')
  await page.reload(); await page.getByRole('button', { name: 'Settings', exact: true }).waitFor()
  ok(await card.count() === 0, 'only once')
  await settingsAt(page, 'Storage')
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Back up', exact: true }).click()])
  ok(/^promptuary-blog-backup-\d{4}-\d\d-\d\d\.json$/.test(file.suggestedFilename()) && await page.getByText(/^Last backup: /).count() === 1, 'the backup has a clear name, and its date is remembered')
  const path = await file.path()
  const before = await saved(page)
  await page.getByRole('button', { name: 'Delete saved posts' }).click()
  ok((await saved(page)).length === 0, 'saved posts can be deleted')
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click()
  ok(`${await saved(page)}` === `${before}`, 'and Undo works with Settings still open')

  const other = await open('/', { storage: { [`${K}library`]: JSON.stringify({ saved: [first.slug], history: [] }) } })
  await settingsAt(other, 'Storage')
  await other.locator('input[type=file]').setInputFiles(path)
  await other.locator('.found').waitFor()
  ok((await other.locator('.found').innerText()).includes('2 saved posts') && (await saved(other)).length === 1, 'a backup says what is in it before anything changes')
  await other.getByRole('button', { name: 'Restore', exact: true }).click()
  ok(`${await saved(other)}` === `${[first.slug, ...before]}` && await other.evaluate(() => document.documentElement.dataset.theme) === 'sepia', 'restoring adds the list and brings the settings back')
  await other.getByRole('button', { name: 'Undo', exact: true }).last().click()
  ok(`${await saved(other)}` === first.slug && await other.evaluate(() => document.documentElement.dataset.theme) === 'light', 'a restore can be undone')
  await other.locator('input[type=file]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"app":"promptuary-notes","library":{}}') })
  await other.getByText(/This backup is from another app/).waitFor()
  ok((await saved(other)).length === 1, "another app's backup changes nothing")
  await other.context().close()

  // A second tab
  await page.keyboard.press('Escape')
  const tab = await page.context().newPage()
  await tab.goto(BASE); await settingsAt(tab, 'Appearance')
  await tab.getByRole('radio', { name: 'Nord' }).click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'nord')
  ok(true, 'a theme chosen in another tab shows here at once')
  await tab.getByRole('radio', { name: 'Nord' }).press('ArrowRight')
  ok(await tab.evaluate(() => document.activeElement.textContent) !== 'Nord' && await tab.evaluate(() => document.documentElement.dataset.theme) !== 'nord', 'arrow keys move through the themes')
  await page.context().close()

  const visitor = await open('/', { colorScheme: 'dark' })
  ok(await visitor.evaluate(() => document.documentElement.classList.contains('dark')), 'a first visit follows the device')
  await visitor.emulateMedia({ colorScheme: 'light' })
  await visitor.waitForFunction(() => !document.documentElement.classList.contains('dark'))
  ok(await visitor.getByRole('complementary', { name: /^What's new/ }).count() === 0, "keeps following it, and isn't told what's new")
  await visitor.context().close()
}

async function offline() {
  const page = await open('/', { worker: true, storage: SEEN })
  await page.evaluate(() => navigator.serviceWorker.ready); await page.waitForFunction(() => navigator.serviceWorker.controller)
  await page.goto(`${BASE}/blog/${last.slug}`); await page.locator('.prose-blog p').first().waitFor()
  await page.context().setOffline(true)
  await page.goto(`${BASE}/blog/${first.slug}`); await page.locator('.prose-blog p').first().waitFor()
  await page.getByText(/You're offline/).waitFor()
  ok(true, 'the newest post opens without a connection, and the page says it is offline')
  await page.goto(`${BASE}/blog/${last.slug}`); await page.locator('.prose-blog p').first().waitFor()
  ok(await page.evaluate(() => document.fonts.check('16px "Inter Variable"')) && await page.getByRole('img').evaluateAll((all) => all.every((i) => i.naturalWidth !== 0)), 'so does an older one that was read before, and it looks right')
  await page.goto(`${BASE}/blog/${live.at(-2).slug}`)
  await page.getByText("This post isn't saved on this device").waitFor()
  ok(true, 'one that was never opened says why')
  await page.context().close()
}

// Every theme in every look, with and without high contrast
async function colours(look) {
  const page = await open('/', { storage: { ...settings({ look }), ...LIB, ...SEEN } })
  await page.addScriptTag({ content: AXE })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await dialog(page)
  const themes = await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio').allInnerTexts()
  for (const theme of themes.map((t) => t.trim()).filter((t) => t !== 'System')) {
    await page.getByRole('radio', { name: theme, exact: true }).click()
    for (const hc of [false, true]) {
      await page.evaluate((on) => document.documentElement.classList.toggle('high-contrast', on), hc)
      const bad = await page.evaluate(async () => {
        const run = async (el) => (await window.axe.run(el, { runOnly: ['color-contrast'] })).violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ').slice(-90)} ${n.any[0]?.data?.contrastRatio}`))
        const dialog = document.querySelector('dialog[open]')
        const inside = await run(dialog)
        dialog.close(); const outside = await run(document); dialog.showModal()
        return [...inside, ...outside]
      })
      if (bad.length) problems.push(`${look} ${theme}${hc ? ' high contrast' : ''}: contrast of ${bad.length}: ${bad.slice(0, 3).join(' | ')}`)
    }
  }
  ok(themes.length === 13, `every theme was checked in ${look}`)
  await page.context().close()
}

const jobs = [['reading', reading], ['data', data], ['offline', offline], ...['glass', 'brutal', 'retro', 'minimal'].map((l) => [`colours ${l}`, () => colours(l)])]
const add = (w, h, look, theme, hc = false) => jobs.push([`${w}-${look}-${theme}`, () => looks(w, h, look, theme, hc)])
for (const [look, theme] of [['glass', 'light'], ['brutal', 'dark'], ['retro', 'neon'], ['minimal', 'sepia'], ['glass', 'dark']]) add(1280, 820, look, theme)
add(1280, 820, 'glass', 'light', true); add(1280, 820, 'brutal', 'dark', true)
add(390, 844, 'glass', 'light'); add(390, 844, 'retro', 'dark'); add(320, 640, 'brutal', 'light'); add(768, 900, 'glass', 'solarized'); add(1100, 760, 'retro', 'light'); add(1024, 760, 'glass', 'nord'); add(1440, 900, 'minimal', 'marble')
// Five at a time: more than that starves the pages and waits time out
await Promise.all(Array.from({ length: 5 }, async () => {
  for (let job; (job = jobs.shift());) await job[1]().catch((e) => problems.push(`${job[0]}: ${e.stack.slice(0, 600)}`))
}))
await browser.close(); server.close()
console.log(problems.length ? `\n${[...new Set(problems)].join('\n')}\n\n${problems.length} problem(s)` : '\nALL CHECKS PASSED')
process.exitCode = problems.length ? 1 : 0
