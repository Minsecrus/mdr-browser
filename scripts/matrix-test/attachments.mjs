// Pasted files wait above the input and leave in order, pictures show as thumbnails.
// Start serve.mjs first. node scripts/matrix-test/attachments.mjs [folder for screenshots]
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { homeserver, login, password } from './seed.mjs'

const { chromium } = createRequire(path.resolve('.matrix-test/package.json'))('playwright-core')
const executablePath = path.resolve(process.env.MDR_MATRIX_TEST_BROWSER || 'chromium/src/out/Release/chrome.exe')
const pictures = process.argv[2]
const profile = mkdtempSync(path.join(os.tmpdir(), 'mdr-attachments-'))
const zoe = await login('zoe')
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath,
  headless: true,
  viewport: { width: 1120, height: 760 },
  args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
})
// What a player reports when it gives up, for the message of a failed step.
const mediaErrors = []
await ctx.addInitScript(() => {
  const report = ({ target }) => {
    if (target instanceof HTMLMediaElement) console.log(`media error ${target.tagName} ${target.error?.code} ${target.error?.message}`)
  }
  addEventListener('error', report, true)
})
ctx.on('console', (message) => message.text().startsWith('media error') && mediaErrors.push(message.text()))

try {
  const page = ctx.pages()[0]
  page.setDefaultTimeout(12_000)
  const problems = []
  page.on('pageerror', (e) => problems.push(e.message))
  const shoot = (name) => pictures && page.screenshot({ path: path.join(pictures, name + '.png') })
  const room = async (name) => {
    await page.locator('.room', { hasText: name }).click()
    await page.waitForFunction((n) => document.querySelector('.identity')?.innerText.includes(n), name)
  }
  // The same event as Ctrl+V, with generated files.
  const paste = (files, text = '') =>
    page.evaluate(
      async ({ files, text }) => {
        const data = new DataTransfer()
        for (const { name, width, height, hue, body, base64, type: stated = 'text/plain' } of files) {
          if (body || base64) {
            const content = body ?? Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
            data.items.add(new File([content], name, { type: stated }))
            continue
          }
          const canvas = new OffscreenCanvas(width, height)
          const c = canvas.getContext('2d')
          const sky = c.createLinearGradient(0, 0, width, height)
          sky.addColorStop(0, `hsl(${hue} 70% 75%)`)
          sky.addColorStop(1, `hsl(${hue + 60} 60% 35%)`)
          c.fillStyle = sky
          c.fillRect(0, 0, width, height)
          // Noise, so that the file has the size of a photo.
          for (let i = 0; i < width * 12; i++) {
            c.fillStyle = `hsl(${hue + (i % 90)} 60% ${40 + (i % 45)}% / .5)`
            c.fillRect((i * 7919) % width, (i * 104729) % height, 9, 9)
          }
          const type = 'image/' + (name.endsWith('.png') ? 'png' : 'jpeg')
          data.items.add(new File([await canvas.convertToBlob({ type, quality: 0.95 })], name, { type }))
        }
        if (text) data.setData('text/plain', text)
        const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
        document.querySelector('textarea').dispatchEvent(event)
        return event.defaultPrevented
      },
      { files, text },
    )
  const staged = () => page.locator('.staged > div').count()
  const last = (n) =>
    page.locator('.event').evaluateAll(
      (els, n) => els.slice(-n).map((el) => (el.querySelector('.picture') ? 'picture' : (el.querySelector('.file-item b, .message-text')?.textContent ?? ''))),
      n,
    )
  const settled = (n) =>
    page.waitForFunction((n) => [...document.querySelectorAll('.event')].slice(-n).every((el) => el.dataset.id.startsWith('$')), n)
  const shown = (n) =>
    page.waitForFunction(
      (n) => {
        const images = [...document.querySelectorAll('.event .picture img')].slice(-n)
        return images.length === n && images.every((i) => i.complete && i.naturalWidth > 0)
      },
      n,
    )
  const photo = { name: '海边.jpg', width: 3000, height: 2000, hue: 200 }
  const tall = { name: '长图.png', width: 300, height: 900, hue: 20 }
  const list = { name: '清单.txt', body: '一\n二\n' }

  await page.goto('mdr://matrix/')
  await page.click('[data-act=login-way]')
  await page.fill('[name=server]', homeserver)
  await page.fill('[name=user]', 'lin')
  await page.fill('[name=password]', password)
  await page.click('#sign-in [type=submit]')
  await page.waitForFunction(() => document.querySelectorAll('.room').length > 5)

  await room('白昼设计室')
  const before = await page.locator('.event').count()
  assert.equal(await paste([photo, tall]), true)
  assert.equal(await paste([list, { ...tall, name: '不要了.png' }]), true)
  assert.equal(await staged(), 4)
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert.equal(await page.locator('.event').count(), before, 'Nothing is sent yet')
  await page.locator('.staged > div').nth(3).locator('button').click()
  assert.equal(await staged(), 3)
  await room('乔安')
  assert.equal(await staged(), 0)
  await room('白昼设计室')
  assert.equal(await staged(), 3, 'Files belong to the draft of their room')
  await page.fill('textarea', '这几张先看看')
  await shoot('attachments-staged')
  await page.press('textarea', 'Enter')
  assert.equal(await staged(), 0)
  assert.equal(await page.inputValue('textarea'), '')
  assert.deepEqual(await last(4), ['picture', 'picture', '清单.txt', '这几张先看看'], 'Shown at once')
  await settled(4)
  assert.deepEqual(await last(4), ['picture', 'picture', '清单.txt', '这几张先看看'])
  await shown(2)
  const { joined_rooms: rooms } = await zoe('GET', 'joined_rooms')
  for (const id of rooms) {
    const { name } = await zoe('GET', `rooms/${encodeURIComponent(id)}/state/m.room.name`).catch(() => ({}))
    if (name !== '白昼设计室') continue
    // Dendrite can list a new event slightly after it accepted it.
    let sent = []
    const kinds = () => sent.map((c) => c.msgtype).join(' ')
    for (let n = 0; n < 20 && kinds() !== 'm.image m.image m.file m.text'; n++) {
      if (n) await page.waitForTimeout(100)
      const { chunk } = await zoe('GET', `rooms/${encodeURIComponent(id)}/messages?dir=b&limit=4`)
      sent = chunk.reverse().map((e) => e.content)
    }
    assert.equal(kinds(), 'm.image m.image m.file m.text')
    assert.deepEqual([sent[0].info.w, sent[0].info.h], [3000, 2000])
  }
  console.log('PASS · pasted files wait above the input and arrive in order, text last')

  // Copied text from Office comes with a picture. It stays text.
  assert.equal(await paste([tall], '单元格'), false)
  assert.equal(await staged(), 0)

  // Fetch the pictures from the server, plain and encrypted.
  await room('棱镜')
  await paste([photo])
  await page.press('textarea', 'Enter')
  await settled(1)
  await page.reload()
  await page.waitForFunction(() => document.querySelectorAll('.room').length > 5)
  await room('白昼设计室')
  await shown(2)
  await page.waitForTimeout(300)
  await shoot('attachments-thumbnails')
  // Older ones may still wait for the user to scroll there.
  const thumbnail = page.locator('.event .picture').nth((await page.locator('.event .picture').count()) - 2)
  const box = await thumbnail.boundingBox()
  assert.ok(box.width <= 321 && Math.abs(box.width / box.height - 1.5) < 0.02, JSON.stringify(box))
  assert.ok((await thumbnail.locator('img').evaluate((i) => i.naturalWidth)) <= 800, 'Not the original')
  await room('棱镜')
  await shown(1)
  assert.ok((await page.locator('.event .picture img').last().evaluate((i) => i.naturalWidth)) <= 800)
  console.log('PASS · thumbnails come back from the server, plain and encrypted')

  await page.locator('.event .picture .expand').last().click()
  const large = page.locator('.mx-view img')
  await page.waitForFunction(() => document.querySelector('.mx-view img')?.naturalWidth === 3000)
  await page.waitForTimeout(200)
  await shoot('attachments-viewer')
  const fitted = await large.boundingBox()
  assert.ok(fitted.width > box.width * 2 && fitted.x >= 0 && fitted.y >= 0 && fitted.y + fitted.height <= 760)
  await large.click()
  assert.equal(await large.evaluate((i) => i.offsetWidth), 3000)
  await large.click()
  assert.ok((await large.evaluate((i) => i.offsetWidth)) < 1120)
  assert.equal(await page.locator('.mx-view [data-act=save]').isEnabled(), true)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('dialog[open]').count(), 0)
  console.log('PASS · the button enlarges the original, a click shows its full size')

  // The second upload fails. What is left returns to the input, in order.
  await room('白昼设计室')
  const count = await page.locator('.event').count()
  let uploads = 0
  await page.route('**/media/**/upload**', (route) => (route.request().method() === 'POST' && ++uploads > 1 ? route.abort() : route.continue()))
  await paste([tall, list])
  await page.fill('textarea', '发不出去的文字')
  await page.press('textarea', 'Enter')
  await page.waitForFunction(() => document.querySelectorAll('.staged > div').length === 1)
  assert.equal(await page.inputValue('textarea'), '发不出去的文字')
  assert.match(await page.innerText('.staged'), /清单/)
  await settled(1)
  assert.equal(await page.locator('.event').count(), count + 1)
  await page.unroute('**/media/**/upload**')
  await page.press('textarea', 'Enter')
  await settled(3)
  assert.deepEqual(await last(3), ['picture', '清单.txt', '发不出去的文字'])
  console.log('PASS · a failed upload returns the rest, which can be sent again')

  // Files that open inside the chat.
  const binary = (name, type, bytes) => ({ name, type, base64: Buffer.from(bytes).toString('base64') })
  const wav = Buffer.alloc(44 + 32000)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + 32000, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(32000, 40)
  wav.fill(128, 44)
  const text = 'BT /F1 28 Tf 40 700 Td (Hello from a PDF) Tj ET'
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${text.length}>>stream\n${text}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = pdf.length
    pdf += `${i + 1} 0 obj${body}endobj\n`
    return String(at).padStart(10, '0') + ' 00000 n \n'
  })
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF`
  const video = await page.evaluate(async () => {
    const record = async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 180
      const c = canvas.getContext('2d')
      const chunks = []
      const recorder = new MediaRecorder(canvas.captureStream(25), { mimeType: 'video/webm' })
      recorder.ondataavailable = (e) => chunks.push(e.data)
      const paint = setInterval(() => {
        c.fillStyle = `hsl(${Date.now() / 10} 70% 60%)`
        c.fillRect(0, 0, 320, 180)
      }, 40)
      recorder.start()
      await new Promise((done) => setTimeout(done, 4000))
      recorder.stop()
      await new Promise((done) => (recorder.onstop = done))
      clearInterval(paint)
      return new Blob(chunks, { type: 'video/webm' })
    }
    const plays = (blob) =>
      new Promise((done) => {
        const probe = document.createElement('video')
        probe.muted = true
        probe.onerror = () => done(false)
        probe.ontimeupdate = () => probe.currentTime > 0.3 && done(true)
        probe.src = URL.createObjectURL(blob)
        probe.play().catch(() => done(false))
        setTimeout(() => done(false), 8000)
      })
    // A failure of the recording must not look like a failure of the chat.
    for (let attempt = 0; attempt < 3; attempt++) {
      const blob = await record()
      if (!(await plays(blob))) continue
      const bytes = new Uint8Array(await blob.arrayBuffer())
      return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
    }
    throw Error('The browser did not record a playable video')
  })
  const gbk = [0xd6, 0xd0, 0xce, 0xc4, 0xbc, 0xc7, 0xca, 0xc2] // 中文记事
  await room('棱镜')
  await paste([
    binary('记事.txt', 'text/plain', gbk),
    { name: 'data.json', body: '{"b":[1,2],"a":"<img src=x onerror=alert(1)>"}', type: 'application/json' },
    { name: '清单.csv', body: '名称,数量\n"纸, A4",3\n<b>墨</b>,1\n', type: 'text/csv' },
    binary('说明.pdf', 'application/pdf', Buffer.from(pdf, 'latin1')),
    binary('提示音.wav', 'audio/wav', wav),
    { name: '片段.webm', type: 'video/webm', base64: video },
    { name: '图标.svg', body: '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="60"><script>parent.hacked=1</script><rect width="90" height="60" fill="teal"/></svg>', type: 'image/svg+xml' },
    binary('打包.zip', 'application/zip', [80, 75, 5, 6, ...Array(18).fill(0)]),
    binary('坏的.txt', 'text/plain', [1, 0, 2, 0, 3]),
  ])
  await page.press('textarea', 'Enter')
  await settled(9)
  const card = (name) => page.locator('.event', { hasText: name }).last()
  const open = async (name, what) => {
    await card(name).locator('[data-act=expand]').click()
    await card(name).locator('.expanded ' + what).waitFor()
    return card(name).locator('.expanded ' + what)
  }
  assert.equal(await (await open('记事.txt', 'pre')).innerText(), '中文记事')
  assert.match(await (await open('data.json', 'pre')).innerText(), /\n  "b": \[\n/)
  const table = await open('清单.csv', 'table')
  assert.deepEqual(await table.locator('tr').allInnerTexts(), ['名称\t数量', '纸, A4\t3', '<b>墨</b>\t1'])
  await page.waitForTimeout(300)
  await shoot('expanded-text')
  assert.equal(await (await open('图标.svg', 'img')).evaluate((i) => i.naturalWidth), 90)
  assert.equal(await page.evaluate(() => window.hacked), undefined)
  assert.equal(await card('打包.zip').locator('[data-act=expand]').count(), 0)
  assert.equal(await (await open('坏的.txt', '.issue')).innerText(), '这不是文本文件')
  await card('记事.txt').locator('[data-act=expand]').click()
  assert.equal(await card('记事.txt').locator('.expanded').count(), 0)
  console.log('PASS · text, code, tables and drawings open inside the chat')

  const viewer = await open('说明.pdf', 'iframe')
  await page.waitForTimeout(2500)
  const inner = page.frames().map((f) => f.url()).filter((u) => u !== 'mdr://matrix/')
  assert.ok(inner.some((u) => u.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai')), 'PDF viewer: ' + inner)
  await viewer.scrollIntoViewIfNeeded()
  await shoot('expanded-pdf')
  await open('提示音.wav', 'audio')
  const film = await open('片段.webm', 'video')
  await page
    .waitForFunction(() => document.querySelector('.expanded video')?.currentTime > 0.3)
    .catch(async (error) => {
      const says = await card('片段.webm').innerText()
      throw Error(`The video does not play. Media errors: ${mediaErrors.join('; ') || 'none'}. Its message says: ${says}`, { cause: error })
    })
  assert.equal(await page.evaluate(() => document.querySelector('.expanded audio').paused), true, 'One at a time')
  await shoot('expanded-video')
  await page.evaluate(() => {
    const video = document.querySelector('.expanded video')
    window.paused = 0
    video.addEventListener('pause', () => window.paused++)
    document.querySelector('.expanded iframe').addEventListener('load', () => window.paused++)
  })
  // Both a new message and a change of the opened message itself.
  await page.fill('textarea', '边看边聊')
  await page.press('textarea', 'Enter')
  await settled(1)
  await card('片段.webm').hover()
  await card('片段.webm').locator('[data-act=react]').click()
  await page.click('.popup button')
  await card('片段.webm').locator('.reacts').waitFor()
  await page.waitForTimeout(300)
  assert.equal(await page.evaluate(() => window.paused), 0, 'New messages must not interrupt')
  assert.equal(await film.evaluate((v) => v.isConnected && v.currentTime > 0.3), true)
  await room('白昼设计室')
  assert.equal(await page.locator('.expanded').count(), 0)
  console.log('PASS · PDF, audio and video play on while messages arrive, and close with the room')
  assert.deepEqual(problems, [])
} finally {
  await ctx.close()
  await zoe('POST', 'logout', {})
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
