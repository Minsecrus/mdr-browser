// Restarts a test on a desktop of its own. Tests with real windows would
// otherwise put them, and their tray icons, in front of the user.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
