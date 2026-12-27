// A fresh, loopback-only Matrix homeserver for each run. No user profile or
// production account data is used. Run build.ps1 once before starting this.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { seed, password, homeserver, host, users } from './seed.mjs'

const root = fileURLToPath(new URL('../../.matrix-server/', import.meta.url))
const exe = name => join(root, 'bin', name + '.exe')
const cwd = mkdtempSync(join(root, 'run-'))
mkdirSync(join(cwd, 'log'))
const run = (name, args) => execFileSync(exe(name), args, { cwd, windowsHide: true, encoding: 'utf8', stdio: 'pipe' })
// Never seed a process that was already listening.
const checkPort = address => new Promise((resolve, reject) => {
  const probe = createServer()
  probe.once('error', reject)
  probe.listen(Number(new URL(address).port), '127.0.0.1', () => probe.close(resolve))
})
await checkPort(homeserver)
const bridge = process.argv.includes('--bridge') ? await import('./whatsapp.mjs') : null
if (bridge) {
  await checkPort(bridge.address)
  bridge.configure(cwd, run)
}
run('generate-keys', ['--private-key', 'matrix_key.pem'])
const config = run('generate-config', ['--server', host])
  .replaceAll('\r\n', '\n')
  .replace('disable_federation: false', 'disable_federation: true')
  .replace('guests_disabled: false', 'guests_disabled: true')
  .replace('registration_shared_secret: ""', 'registration_shared_secret: ' + randomUUID())
  .replace('rate_limiting:\n    enabled: true', 'rate_limiting:\n    enabled: false')
  .replace(/  key_perspectives:\n[\s\S]*?  prefer_direct_fetch:/, '  key_perspectives: []\n  prefer_direct_fetch:')
  .replace(/  trusted_third_party_id_servers:\n[\s\S]*?  jetstream:/, '  trusted_third_party_id_servers: []\n  jetstream:')
  .replace('config_files: []', bridge ? 'config_files: [registration.yaml]' : 'config_files: []')
for (const expected of ['disable_federation: true', 'registration_disabled: true', 'report_stats:\n    enabled: false', 'guests_disabled: true']) {
  if (!config.includes(expected)) throw Error('Unsafe test server config')
}
writeFileSync(join(cwd, 'dendrite.yaml'), config)
// Set WAL before the Go server opens its connection pool. Otherwise a
// cancelled /sync reader can block room creation in repeated Windows tests.
for (const [, name] of config.matchAll(/connection_string: file:(dendrite_\w+\.db)\s*$/gm)) {
  const database = new DatabaseSync(join(cwd, name))
  try {
    database.exec('PRAGMA journal_mode=WAL')
  } finally {
    database.close()
  }
}
const log = openSync(join(cwd, 'server.log'), 'a')
const server = spawn(exe('dendrite'), ['--http-bind-address', host], { cwd, windowsHide: true, stdio: ['ignore', log, log] })
console.log('Local Dendrite fixture:', cwd, 'PID', server.pid)
process.on('exit', () => server.kill())
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))
server.once('exit', code => {
  if (!server.killed) console.error('Dendrite stopped. Check server.log')
  process.exit(code ?? 1)
})
for (let n = 0; ; n++) {
  if (server.exitCode !== null || n >= 120) throw Error('Dendrite did not start. Check server.log')
  await delay(250)
  if ((await fetch(homeserver + '/_matrix/client/versions', { redirect: 'error' }).catch(() => null))?.ok) break
}
const accounts = Object.keys(users)
if (process.argv.includes('--portals')) accounts.push('portaltest', 'portalpeer')
for (const id of accounts) {
  run('create-account', ['--url', homeserver, '--username', id, '--password', password])
}
await seed()
if (bridge) await bridge.verify(cwd, exe)
console.log('Matrix ready at', homeserver, '· use lin and qiao for an encrypted conversation')
