// The CS sandbox: right numbers, inputs from links, one frame for all experiments.
// Windows, Node 22.18+, packaged MDR Release build:
// npm install --prefix .matrix-test --no-save --ignore-scripts playwright-core@1.66.1
// node scripts/lab-test.mjs [folder for screenshots]
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { chromium } = createRequire(path.join(root, '.matrix-test/package.json'))('playwright-core')
const executablePath = process.env.MDR_TEST_BROWSER || path.join(root, 'chromium/src/out/Release/chrome.exe')
const profile = mkdtempSync(path.join(os.tmpdir(), 'mdr-lab-'))
const pictures = process.argv[2]
const ctx = await chromium.launchPersistentContext(profile, { executablePath, headless: true, args: ['--no-first-run'] })

try {
  const page = ctx.pages()[0]
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(`${page.url()}: ${error}`))
  const open = async (query) => {
    await page.goto('mdr://lab/?' + query)
    await page.waitForSelector('.lab-tab[aria-selected=true]')
    await page.waitForTimeout(60)
  }
  const tab = () => page.locator('.lab-tab[aria-selected=true]').innerText()
  const fact = (name) => page.locator('.lab-fact', { has: page.locator('dt', { hasText: name }) }).locator('dd').first().innerText()
  const value = () => page.getByLabel('数值').inputValue()

  // Integers, of each width, from links and from the buttons.
  await open('module=bits&sub=int')
  for (const [width, unsigned] of [['32', '4294967254'], ['16', '65494'], ['8', '214']]) {
    await page.getByRole('radio', { name: width, exact: true }).click()
    assert.deepEqual([await fact('有符号'), await fact('无符号')], ['−42', unsigned], width)
  }
  for (const [input, signed, hex] of [['0xDEADBEEF', '−559038737', '0xDEADBEEF'], ['5', '5', '0x00000005'], ['-42', '−42', '0xFFFFFFD6']]) {
    await open('module=bits&sub=int&input=' + input)
    assert.deepEqual([await fact('有符号'), await fact('十六进制')], [signed, hex])
  }
  await open('module=bits&sub=int&input=5')
  await page.getByRole('button', { name: '按位取反' }).click()
  await page.getByRole('button', { name: '加 1' }).click()
  assert.equal(await value(), '-5')
  await page.locator('.lab-bitcell').first().click()
  assert.equal(await value(), '2147483643')

  // Floating point.
  await open('module=bits&sub=ieee&input=0.1%2B0.2')
  assert.equal(await value(), '0.30000000000000004')
  const as = async (format, number) => {
    await page.getByLabel('格式').selectOption(format)
    await page.getByLabel('数值').fill(number)
    await page.getByLabel('数值').press('Enter')
    return [await value(), await fact('十六进制')]
  }
  assert.deepEqual(await as('fp16', '1.9999'), ['2', '0x4000'])
  assert.deepEqual(await as('fp16', '65519'), ['65504', '0x7BFF'])
  assert.deepEqual(await as('fp16', '6e-8'), ['5.960464477539063e-8', '0x0001'])
  assert.deepEqual(await as('fp32', '0.1'), ['0.10000000149011612', '0x3DCCCCCD'])
  assert.deepEqual(await as('fp32', '-inf'), ['-Infinity', '0xFF800000'])
  assert.deepEqual(await as('bf16', '1'), ['1', '0x3F80'])

  // A struct from a link, and the order that wastes least.
  await open('module=bits&sub=struct&input=' + encodeURIComponent('char, int, char, double'))
  assert.equal(await fact('结构体大小'), '24 字节')
  await page.getByRole('button', { name: '从大到小排列' }).click()
  assert.equal(await fact('结构体大小'), '16 字节')
  await page.getByText('取消对齐').click()
  assert.equal(await fact('填充浪费'), '0 字节')

  // One result of each module that was wrong before.
  const link = (module, sub, input) => open(new URLSearchParams({ module, sub, input }).toString())
  await link('compiler', 'regex', '(a|b)*a(a|b)(a|b)(a|b)(a|b)(a|b)')
  assert.deepEqual((await page.getByRole('radio').allInnerTexts()).slice(1).map((text) => text.match(/\d+/)[0]), ['65', '64'])
  await link('db', 'sql', "SELECT * FROM students WHERE dept = 'CS'")
  const read = page.locator('.lab-fact', { hasText: '读了 students' })
  await read.waitFor()
  assert.match(await read.innerText(), /40 \/ 40 行/)
  assert.equal(await fact('符合条件'), '7 行')
  await link('net', 'cidr', '10.0.0.0/31')
  assert.match(await fact('主机部分'), /^2 /)
  await link('dsa', 'aux', '7, 2, 9, 4, 1, 8')
  assert.equal(await fact('最小的数'), '1')
  await link('arch', 'os', '')
  assert.equal(await page.getByRole('row', { name: /平均/ }).innerText().then((text) => text.split(/\s+/).at(-1)), '11.50')

  // Programs that run in the page.
  await open('module=runner')
  for (const [language, output] of [['js', '91'], ['ts', '5'], ['sql', '显示器'], ['riscv', '55']]) {
    await page.getByLabel('语言').selectOption(language)
    await page.getByRole('button', { name: '运行', exact: true }).click()
    await page.locator('.lab-stage').getByText(output).first().waitFor()
  }

  // The address follows the tab, also without a mouse.
  await open('module=net')
  await page.getByRole('tab', { name: 'DNS 解析' }).click()
  await page.reload()
  assert.equal(await tab(), 'DNS 解析')
  await page.locator('.lab-tab[aria-selected=true]').press('ArrowLeft')
  assert.equal(await tab(), '路由匹配')
  assert.ok(page.url().includes('sub=lpm'), page.url())
  console.log('PASS · numbers, inputs from links, address')

  // A topic of the roadmap opens its own experiment, or offers none. Also after
  // the graph was saved, with the inputs of earlier versions.
  await page.setViewportSize({ width: 2500, height: 1100 })
  const topic = async (id) => {
    await page.goto('mdr://roadmap/')
    await page.locator(`[data-node-id=${id}]`).click()
    await page.locator('.rm-insp-title').waitFor()
    return page.locator('[data-insp=open-lab]')
  }
  const lands = async (id, title) => {
    const button = await topic(id)
    const [opened] = await Promise.all([ctx.waitForEvent('page'), button.click()])
    await opened.waitForSelector('.lab-tab[aria-selected=true]')
    assert.equal(await opened.locator('.lab-tab[aria-selected=true]').innerText(), title, id)
    if (id.startsWith('db-')) assert.equal(await opened.locator('.lab-status.is-bad').count(), 0, id)
    await opened.close()
  }
  for (const [id, title] of [['dsa-heap', '堆、Trie、并查集'], ['net-bgp', '路由匹配'], ['db-btree', 'SQL 与索引'], ['db-sql', 'SQL 与索引'], ['sec-pubkey', '密钥交换']]) await lands(id, title)
  assert.equal(await (await topic('net-tls')).count(), 0)
  assert.equal(await page.locator('.rm-node-meta', { hasText: '有实验' }).count(), 38)
  await (await topic('dsa-heap')).waitFor()
  await page.locator('[data-set-status=learning]').click()
  await page.waitForTimeout(300)
  await lands('dsa-heap', '堆、Trie、并查集')
  console.log('PASS · roadmap')

  // Each experiment has the same frame, and fits into a narrow window.
  const count = { modules: 0, tabs: 0 }
  await open('module=bits')
  const modules = await page.locator('.lab-rail-btn').count()
  for (let m = 0; m < modules; m++) {
    count.modules++
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('.lab-rail-btn').nth(m).click()
    const tabs = await page.locator('.lab-tab').count()
    for (let n = 0; n < tabs; n++) {
      count.tabs++
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.locator('.lab-tab').nth(n).click()
      await page.waitForTimeout(120)
      const name = await tab()
      const frame = await page.evaluate(() => [document.querySelector('.lab-tabs').getBoundingClientRect().top, document.querySelector('.lab-tab[aria-selected=true]').title.length > 10])
      assert.deepEqual(frame, [52, true], name)
      const english = await page.evaluate(() =>
        [...document.querySelectorAll('.lab-workspace *')]
          .filter((e) => !e.closest('.cm-editor, textarea, pre'))
          .flatMap((e) => [e.title, e.placeholder, e.ariaLabel, ...[...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data)])
          .filter((text) => /[a-z]{2,} [a-z]{2,} [a-z]{2,}/i.test(text ?? '') && !/[\u4e00-\u9fff]|[A-Z]{4,} /.test(text)),
      )
      assert.deepEqual(english, [], name)
      if (pictures) await page.screenshot({ path: path.join(pictures, `${m}-${n}.png`) })
      await page.setViewportSize({ width: 420, height: 800 })
      await page.waitForTimeout(60)
      const wide = await page.evaluate(() => {
        const stage = document.querySelector('.lab-stage')
        return stage.scrollWidth - stage.clientWidth
      })
      assert.ok(wide <= 0, `${name}: ${wide}px too wide`)
      if (pictures) await page.screenshot({ path: path.join(pictures, `narrow-${m}-${n}.png`) })
    }
  }
  assert.deepEqual(count, { modules: 10, tabs: 36 })
  assert.deepEqual(errors, [])
  console.log('PASS · 36 experiments in one frame, wide and narrow')
} finally {
  await ctx.close()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
