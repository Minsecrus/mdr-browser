// Restarts a test on a desktop of its own. Tests with real windows would
// otherwise put them, and their tray icons, in front of the user.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const log = process.env.MDR_TEST_TRAY_LOG

export function useOwnDesktop(seconds = 90) {
  if (log) return
  const temp = mkdtempSync(path.join(os.tmpdir(), 'mdr-desktop-'))
  const trayLog = path.join(temp, 'tray.log')
  const script = fileURLToPath(new URL('desktop.ps1', import.meta.url))
  const command = process.argv.map((arg) => `"${arg}"`).join(' ')
  const { status } = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-TrayLog', trayLog, '-TimeoutSeconds', String(seconds)],
    { stdio: 'inherit', env: { ...process.env, MDR_TEST_TRAY_LOG: trayLog, MDR_TEST_COMMAND: command } },
  )
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
  process.exit(status ?? 1)
}

/**
 * The browser to start on that desktop. Started from the build folder, its
 * network process keeps crashing there: Windows then fails to load ole32.dll.
 * From a folder with only the program files, as after installation, it runs.
 */
export function ownBrowser(executable) {
  const build = path.dirname(executable)
  if (!existsSync(path.join(build, 'args.gn'))) return executable
  // Links, so on the same drive.
  const copy = mkdtempSync(path.join(build, '../mdr-test-browser-'))
  process.on('exit', () => rmSync(copy, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  for (const { name } of readdirSync(build, { withFileTypes: true })) {
    if (/^(chrome\.exe|mdr_assets\.zip|(v8_context_snapshot|snapshot_blob)\.bin|(chrome|d3d|dxc|vk_sw|vulkan).*\.dll|.+\.(pak|dat|manifest)|vk_swiftshader_icd\.json)$/.test(name))
      linkSync(path.join(build, name), path.join(copy, name))
    else if (/^(locales|MEIPreload|IwaKeyDistribution|mihomo)$/i.test(name))
      cpSync(path.join(build, name), path.join(copy, name), { recursive: true })
  }
  return path.join(copy, 'chrome.exe')
}

function history(pid) {
  if (!existsSync(log)) return [[]]
  // Every complete line ends in \n. The last one may still be being written.
  const lines = readFileSync(log, 'utf8').split('\n').slice(0, -1)
  return lines.map((line) => JSON.parse(line).filter((icon) => icon.pid === pid))
}

/** Current tray icons of a browser process: { pid, hwnd, id, tip }. */
export const trayIcons = (pid) => history(pid).at(-1) ?? []

/** The most icons that it ever showed at once. */
export const mostTrayIcons = (pid) => Math.max(0, ...history(pid).map((icons) => icons.length))

/** A left click on the icon, as Windows reports it. */
export function clickTrayIcon({ hwnd, id }) {
  const type = `Add-Type -Namespace Win -Name Api -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'`
  const post = `[void][Win.Api]::PostMessage([IntPtr]${hwnd}, 0x8001, [IntPtr]0, [IntPtr]${id * 65536 + 0x400})`
  spawnSync('powershell.exe', ['-NoProfile', '-Command', `${type}; ${post}`], { stdio: 'inherit' })
}
