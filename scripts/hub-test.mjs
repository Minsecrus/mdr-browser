// The Hub panel follows the layout from mdr://settings/#hub.
// Windows, packaged MDR Release build:
// npm install --prefix .matrix-test --no-save --ignore-scripts playwright-core@1.66.1
// node scripts/hub-test.mjs [folder for screenshots]
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { chromium } = createRequire(path.join(root, '.matrix-test/package.json'))('playwright-core')
const executablePath = process.env.MDR_TEST_BROWSER || path.join(root, 'chromium/src/out/Release/chrome.exe')
const profile = mkdtempSync(path.join(os.tmpdir(), 'mdr-hub-'))
const pictures = process.argv[2]
const ctx = await chromium.launchPersistentContext(profile, { executablePath, headless: true, args: ['--no-first-run'] })

try {
  const settings = ctx.pages()[0]
  const shoot = (page, name) => pictures && page.screenshot({ path: path.join(pictures, name + '.png') })
  const zone = (id) => settings.locator(`[data-hub-zone=${id}] [data-hub-id]`).evaluateAll((els) => els.map((el) => el.dataset.hubId))
  const openHub = async () => {
    const page = await ctx.newPage()
    await page.setViewportSize({ width: 376, height: 900 })
    await page.goto('mdr://overlay/?mode=hub')
    await page.waitForSelector('.hub-cell')
    return page
  }
  const tiles = (page) => page.locator('.hub-cell').evaluateAll((els) => els.map((el) => el.dataset.actionId))

  await settings.setViewportSize({ width: 1100, height: 1000 })
  await settings.goto('mdr://settings/#hub')
  await settings.waitForSelector('[data-hub-id]')
  await shoot(settings, 'layout-default')
  const defaults = await zone('panel')
  assert.ok(defaults.length > 12 && defaults.includes('matrix') && defaults.includes('focus'))
  let hub = await openHub()
  assert.deepEqual(await tiles(hub), defaults)
  await shoot(hub, 'hub-default')
  await hub.close()
  console.log('PASS · default layout, more than 12 tiles')

  // Buttons, for keyboard and touch.
  await settings.click('[data-hub-id=capture]')
  await settings.click('[data-hub-to=more]')
  assert.equal((await zone('more')).at(-1), 'capture')
  await settings.click('[data-hub-step="-1"]')
  assert.equal((await zone('more')).at(-2), 'capture')
  // A pointer drag, from hidden to the first place of the panel.
  await settings.dragAndDrop('[data-hub-id=proxy]', '[data-hub-zone=panel] [data-hub-id]:first-child', { targetPosition: { x: 8, y: 30 } })
  assert.equal((await zone('panel'))[0], 'proxy')
  // "More tools" cannot leave the panel.
  await settings.dragAndDrop('[data-hub-id=more]', '[data-hub-zone=hidden]')
  assert.ok((await zone('panel')).includes('more'))
  await settings.reload()
  await settings.waitForSelector('[data-hub-id]')
  assert.equal((await zone('panel'))[0], 'proxy')
  console.log('PASS · tiles move with buttons and by dragging, and stay there')

  hub = await openHub()
  assert.equal((await tiles(hub))[0], 'proxy')
  assert.ok(!(await tiles(hub)).includes('capture'))
  await hub.click('[data-trigger=more]')
  await hub.waitForSelector('.hub-drawer.is-open [data-variant-id=capture]')
  await hub.waitForTimeout(500)
  await shoot(hub, 'hub-more')
  await hub.click('[data-variant-id=capture]')
  await hub.waitForSelector('[data-variant-id=timelapse]')
  await hub.waitForTimeout(500)
  await shoot(hub, 'hub-nested')
  await hub.keyboard.press('Escape')
  await hub.waitForSelector('[data-variant-id=capture]')
  await hub.click('[data-trigger=audio]')
  assert.equal(await hub.locator('.hub-drawer.is-open').count(), 1)
  await hub.close()
  console.log('PASS · tiles with options also work inside "More tools"')

  // No limit: everything in the panel. The empty "More tools" disappears.
  for (const from of ['more', 'hidden']) {
    for (const id of await zone(from)) {
      await settings.click(`[data-hub-id=${id}]`)
      await settings.click('[data-hub-to=panel]')
    }
  }
  await shoot(settings, 'layout-all')
  hub = await openHub()
  const all = await tiles(hub)
  const shown = (await zone('panel')).filter((id) => id !== 'more' && id !== 'shareToMatrix')
  assert.deepEqual(all, shown)
  assert.ok(all.length > 20)
  await hub.click(`[data-trigger=${all.at(-1) === 'capture' ? 'capture' : 'inspect'}]`)
  await hub.waitForTimeout(500)
  await shoot(hub, 'hub-all')
  await hub.close()
  await settings.click('#hub-reset')
  assert.deepEqual(await zone('panel'), defaults)
  console.log('PASS · all ' + all.length + ' tiles fit in the panel, reset restores the default')
} finally {
  await ctx.close()
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
