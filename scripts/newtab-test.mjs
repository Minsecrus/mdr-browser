// The new tab page is the home page under its own address, mdr://home/.
// node scripts/newtab-test.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { useOwnDesktop } from './matrix-test/desktop.mjs'

// With real windows: the address bar and the New Tab command belong to them.
useOwnDesktop(75)

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const executablePath = process.env.MDR_TEST_BROWSER || path.join(root, 'chromium/src/out/Release/chrome.exe')
const temp = mkdtempSync(path.join(os.tmpdir(), 'mdr-newtab-'))
const profile = path.join(temp, 'profile')
const home = 'mdr://home/'

const browser = spawn(executablePath, ['--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0'], { stdio: 'ignore' })
const exited = new Promise((done) => browser.once('exit', done))

/** Runs PowerShell on this desktop, with $window set to the browser's window. */
const inWindow = (script) => {
  // The process has more top-level windows than the one with the tabs.
  const find = `Add-Type -Namespace Win -Name Frame -MemberDefinition '
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr value);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, System.Text.StringBuilder name, int size);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    delegate bool EnumProc(IntPtr window, IntPtr value);
    public static IntPtr Of(uint process) {
      IntPtr found = IntPtr.Zero;
      EnumWindows((window, value) => {
        uint owner; GetWindowThreadProcessId(window, out owner);
        var name = new System.Text.StringBuilder(64); GetClassName(window, name, 64);
        if (owner != process || name.ToString() != "Chrome_WidgetWin_1" || !IsWindowVisible(window) || GetWindowTextLength(window) == 0) return true;
        found = window; return false;
      }, IntPtr.Zero);
      return found;
    }'; $window = [Win.Frame]::Of(${browser.pid})`
  const { stdout, stderr } = spawnSync('powershell.exe', ['-NoProfile', '-Command', `${find}; ${script}`], { encoding: 'utf8' })
  assert.equal(stderr.trim(), '')
  return stdout.trim()
}
/** What the address bar shows, and whether it has the keyboard. */
const addressBar = () =>
  JSON.parse(
    inWindow(`Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
      $type = [System.Windows.Automation.AutomationElement]
      $isBar = New-Object System.Windows.Automation.PropertyCondition($type::ClassNameProperty, 'OmniboxViewViews')
      $bar = $type::FromHandle($window).FindFirst('Descendants', $isBar)
      $text = $bar.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
      @{ text = $text; keyboard = $bar.Current.HasKeyboardFocus } | ConvertTo-Json -Compress`),
  )
/** The New Tab command, as a keyboard with such a key sends it. */
const newTab = () =>
  inWindow(`Add-Type -Namespace Win -Name Api -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'
    [void][Win.Api]::PostMessage($window, 0x0319, $window, [IntPtr](29 * 65536))`)

try {
  const portFile = path.join(profile, 'DevToolsActivePort')
  for (let n = 0; n < 150 && !(existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n')); n++) await wait(100)
  const [port, address] = readFileSync(portFile, 'utf8').split('\n')
  const socket = new WebSocket(`ws://127.0.0.1:${port}${address}`)
  await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)))
  const waiting = new Map()
  let serial = 0
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data)
    waiting.get(id)?.(result ?? { error })
    waiting.delete(id)
  }
  const send = (method, params = {}, sessionId) => new Promise((done) => (waiting.set(++serial, done), socket.send(JSON.stringify({ id: serial, method, params, sessionId }))))
  const tabs = async () => (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').map((t) => t.url).sort()
  const until = async (what, wanted) => {
    let seen
    for (let n = 0; n < 60; n++) {
      seen = await tabs()
      if (JSON.stringify(seen) === JSON.stringify(wanted)) return
      await wait(100)
    }
    assert.deepEqual(seen, wanted, what)
  }
  const evaluate = async (targetId, expression) => {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    const answer = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)
    await send('Target.detachFromTarget', { sessionId })
    return answer.result?.value
  }

  await until('the browser starts on the home page', [home])
  assert.deepEqual(addressBar(), { text: '', keyboard: true })
  console.log('PASS · starts on mdr://home/, with an empty address bar that has the keyboard')

  newTab()
  await until('a new tab is the home page', [home, home])
  assert.deepEqual(addressBar(), { text: '', keyboard: true })
  console.log('PASS · a new tab is mdr://home/ too')

  // Any other mdr page can ask for the home page. It gets a tab that is open.
  const { targetId: reader } = await send('Target.createTarget', { url: 'mdr://reader/' })
  await until('the reader opens', [home, home, 'mdr://reader/'])
  const asked = await evaluate(
    reader,
    `new Promise((done) => { const id = 'test' + Math.random(); window.cr = { webUIResponse: (i, ok) => i === id && done(ok) }; chrome.send('mdr.rpc', [id, 'browser.openUrl', { url: '${home}' }]); setTimeout(() => done('timeout'), 3000) })`,
  )
  assert.equal(asked, true)
  await wait(800)
  await until('no further home page opens', [home, home, 'mdr://reader/'])
  assert.equal(await evaluate(reader, 'document.visibilityState'), 'hidden')
  console.log('PASS · opening the home page switches to a tab that already shows it')

  await Promise.race([send('Browser.close'), wait(3000)])
  await Promise.race([exited, wait(10_000)])
  const history = new DatabaseSync(path.join(profile, 'Default', 'History'), { readOnly: true })
  const visited = history.prepare('select url from urls').all().map((row) => row.url)
  history.close()
  assert.deepEqual(visited.filter((url) => url.startsWith(home)), [])
  assert.ok(visited.includes('mdr://reader/'), 'Other pages are visits: ' + visited)
  console.log('PASS · new tabs are not visits in the history')
} finally {
  // With its child processes, which keep files of the profile open.
  spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' })
  await Promise.race([exited, wait(5000)])
  // A profile that cannot be removed must not hide why the test failed.
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  } catch (error) {
    console.error('Left behind:', temp, error.code)
  }
}
process.exit()
