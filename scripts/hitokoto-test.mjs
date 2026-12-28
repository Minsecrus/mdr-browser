// The quote on the home page: no early repeats, the category of the settings, one line.
// Windows, Node 22.18+, packaged MDR Release build:
// npm install --prefix .matrix-test --no-save --ignore-scripts playwright-core@1.66.1
// node scripts/hitokoto-test.mjs [folder for screenshots]
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_LIBRARY } from '../mdr-ui/src/shared/hitokoto-library.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const { chromium } = createRequire(path.join(root, '.matrix-test/package.json'))('playwright-core')
const executablePath = process.env.MDR_TEST_BROWSER || path.join(root, 'chromium/src/out/Release/chrome.exe')
const profile = mkdtempSync(path.join(os.tmpdir(), 'mdr-hitokoto-'))
const pack = path.join(profile, 'quotes.json')
const pictures = process.argv[2]

const shown = ([text, from]) => `「${text}」— ${from}`
const library = Object.values(BUILTIN_LIBRARY).flat()
assert.equal(new Set(library.map(([text]) => text)).size, library.length, 'a quote is in the library twice')

// Without a network: the online source has to fall back to the library.
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath,
  headless: true,
  args: ['--no-first-run', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'],
})
try {
  const page = ctx.pages()[0]
  // Every quote that can be seen, from the first frame on.
  await page.addInitScript(() => {
    window.seenQuotes = []
    const look = () => {
      const footer = document.querySelector('#home-hitokoto')
      const quote = footer && !footer.hidden && getComputedStyle(footer).opacity > 0.05 && footer.querySelector('.mdr-quote-btn')?.textContent
      if (quote && window.seenQuotes.at(-1) !== quote) window.seenQuotes.push(quote)
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  const openHome = async () => {
    await page.goto('mdr://home/')
    await page.waitForFunction(() => window.seenQuotes.length && !document.querySelector('.is-pending'))
    const seen = await page.evaluate(() => window.seenQuotes.map((quote) => quote.replace(/\s+/g, ' ').trim().replace('」 —', '」—')))
    assert.equal(seen.length, 1, `one quote for each tab, not ${seen}`)
    return seen[0]
  }
  const choose = async (id, value) => {
    await page.goto('mdr://settings/#navigation')
    await page.selectOption(id, value)
    await page.waitForTimeout(150)
  }

  const opened = []
  for (let n = 0; n < 40; n++) opened.push(await openHome())
  assert.equal(new Set(opened).size, opened.length, 'a quote came twice in 40 tabs')
  assert.ok(opened.every((quote) => library.some((entry) => shown(entry) === quote)))

  // The longest quotes stay on one line, in a window of usual size.
  const height = (entry) =>
    page.evaluate(([text, from]) => {
      const [quote, source] = document.querySelectorAll('.mdr-quote-btn > span')
      quote.textContent = `「${text}」`
      source.textContent = `— ${from}`
      const button = quote.parentElement.getBoundingClientRect()
      const footer = document.querySelector('#home-hitokoto').getBoundingClientRect()
      const middle = document.querySelector('.home-shell').getBoundingClientRect()
      return { height: button.height, offCentre: Math.abs(footer.left + footer.right - middle.left - middle.right) / 2 }
    }, entry)
  await page.setViewportSize({ width: 1280, height: 800 })
  const line = (await height(['一', '二'])).height
  for (const entry of library) {
    const size = await height(entry)
    assert.ok(size.height === line && size.offCentre < 1, `${shown(entry)}: ${JSON.stringify(size)}`)
  }
  if (pictures) {
    await height(library.toSorted((a, b) => shown(b).length - shown(a).length)[0])
    await page.screenshot({ path: path.join(pictures, 'longest.png') })
  }

  for (const [source, category] of [['builtin', 'classic'], ['builtin', 'cs'], ['online', 'classic'], ['online', 'cs'], ['online', 'd']]) {
    await choose('#n-hk-src', source)
    await choose('#n-hk-cat', category)
    const quotes = []
    for (let n = 0; n < 5; n++) quotes.push(await openHome())
    assert.equal(new Set(quotes).size, quotes.length, `${source} ${category}`)
    const wanted = BUILTIN_LIBRARY[category].map(shown)
    assert.ok(quotes.every((quote) => wanted.includes(quote)), `${source} ${category}: ${quotes}`)
  }

  // One quote for the day, until the category changes.
  await choose('#n-hk-src', 'builtin')
  await page.click('#n-hk-mode [data-m=daily]')
  await page.waitForSelector('#n-hk-mode [data-m=daily].active')
  for (const category of ['k', 'classic']) {
    await choose('#n-hk-cat', category)
    const quote = await openHome()
    assert.ok(BUILTIN_LIBRARY[category].map(shown).includes(quote), `today's quote is of another category than ${category}: ${quote}`)
    assert.equal(await openHome(), quote)
  }

  // The user's own file: also a plain list of texts, and the new file counts at once.
  const importPack = async (content, message) => {
    await page.goto('mdr://settings/#navigation')
    writeFileSync(pack, JSON.stringify(content))
    await page.setInputFiles('#n-hk-file', pack)
    await page.getByText(message).waitFor()
  }
  await importPack(['第一句', null, 7, ''], '已导入句库 (1)')
  assert.equal(await openHome(), shown(['第一句', 'Local']))
  await importPack({ quotes: [{ hitokoto: '第二句', from: '某处' }] }, '已导入句库 (1)')
  assert.equal(await openHome(), shown(['第二句', '某处']))
  await importPack([{ quote: '?' }], '文件中没有可用的语录')
  assert.equal(await openHome(), shown(['第二句', '某处']))
  console.log(`PASS ${library.length} quotes, no repeats, categories, offline, one line, daily, own file`)
} finally {
  await ctx.close()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
