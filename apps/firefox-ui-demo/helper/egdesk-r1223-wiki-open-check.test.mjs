import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'

const event = key => ({ idempotencyKey: key, kind: 'file', title: key, summary: key, body: 'x'.repeat(2000), sourceRef: `file://r/${key}`, occurredAt: '2026-12-23T00:00:00.000Z' })
const open = dbPath => openAgentWikiStore({ dbPath, agentId: 'agent-a' })
const until = async (ready, what) => {
  for (const end = Date.now() + 20_000; Date.now() < end;) { if (ready()) return; await new Promise(resolve => setTimeout(resolve, 20)) }
  assert.fail(what)
}
const codeOf = action => { try { action(); return null } catch (error) { return error.code } }

// A store over the size that is still checked while it opens.
function largeStore(t, { damaged = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-wiki-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'agent-a.sqlite'), store = open(dbPath)
  store.transaction(() => { for (let i = 0; i < 1500; i++) store.registerEvent(event(`seed-${i}`)) })
  store.close()
  assert.ok(statSync(dbPath).size > 2 * 1024 * 1024)
  if (damaged) {
    const fd = openSync(dbPath, 'r+')
    writeSync(fd, Buffer.alloc(4096, 0xff), 0, 4096, Math.floor(statSync(dbPath).size / 4096 / 2) * 4096)
    closeSync(fd)
  }
  return { dir, dbPath }
}
// Full checks run by this process itself, the ones that stop everything else.
function countChecksHere(t) {
  const seen = [], prepare = DatabaseSync.prototype.prepare
  DatabaseSync.prototype.prepare = function (sql, ...rest) { if (/quick_check/.test(sql)) seen.push(sql); return prepare.call(this, sql, ...rest) }
  t.after(() => { DatabaseSync.prototype.prepare = prepare })
  return seen
}
function useChecker(t, file) {
  const original = process.execPath
  process.execPath = file
  t.after(() => { process.execPath = original })
}
// A checker that never finishes and leaves its process number behind.
function stuckChecker(dir) {
  const file = path.join(dir, 'stuck.sh'), pidFile = path.join(dir, 'pid')
  writeFileSync(file, `#!/bin/sh\necho $$ > '${pidFile}.new'; mv '${pidFile}.new' '${pidFile}'\nexec sleep 60\n`); chmodSync(file, 0o700)
  return { file, pidFile }
}
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

test('the first record in a large store does not wait for the full check', async t => {
  const { dbPath } = largeStore(t), checks = countChecksHere(t), store = open(dbPath)
  t.after(() => store.close())
  assert.equal(store.registerEvent(event('first')).title, 'first')
  assert.deepEqual(checks, [])
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.deepEqual(checks, [], 'the check finished elsewhere')
  assert.equal(store.registerEvent(event('second')).title, 'second')
})

test('a damaged large store is reported and takes no more records once the check has found it', async t => {
  const { dbPath } = largeStore(t, { damaged: true }), store = open(dbPath)
  t.after(() => store.close())
  await until(() => codeOf(() => store.countPages()) === 'AGENT_WIKI_CORRUPT', 'the damage was never reported')
  assert.throws(() => store.registerEvent(event('late')), { code: 'AGENT_WIKI_CORRUPT' })
  assert.throws(() => store.transaction(() => {}), { code: 'AGENT_WIKI_CORRUPT' })
  // Opened again it is checked before anything can be written.
  assert.throws(() => open(dbPath), error => ['AGENT_WIKI_CORRUPT', 'AGENT_WIKI_OPEN_FAILED'].includes(error.code))
})

for (const [name, checker] of [['cannot start', '/nonexistent/checker'], ['ends without an answer', '/usr/bin/false']]) {
  test(`when the checker ${name}, the store is checked here instead`, async t => {
    const good = largeStore(t), bad = largeStore(t, { damaged: true })
    useChecker(t, checker)
    const checks = countChecksHere(t), store = open(good.dbPath), broken = open(bad.dbPath)
    t.after(() => { store.close(); broken.close() })
    await until(() => checks.length === 2, 'no check was made here')
    assert.equal(store.registerEvent(event('after')).title, 'after')
    assert.throws(() => broken.registerEvent(event('after')), error => ['AGENT_WIKI_CORRUPT', 'AGENT_WIKI_OPEN_FAILED'].includes(error.code))
  })
}

test('closing the store ends a check that is still running', async t => {
  const { dir, dbPath } = largeStore(t), { file, pidFile } = stuckChecker(dir)
  useChecker(t, file)
  const store = open(dbPath)
  await until(() => existsSync(pidFile), 'the checker did not start')
  const pid = Number(readFileSync(pidFile, 'utf8'))
  store.close()
  await until(() => !alive(pid), 'the checker outlived the store')
})

test('a check that is still running does not hold the program open', t => {
  const { dir, dbPath } = largeStore(t), { file, pidFile } = stuckChecker(dir)
  const script = `import { openAgentWikiStore } from ${JSON.stringify(new URL('./egdesk-wiki-adapter.mjs', import.meta.url).href)}
    import { existsSync } from 'node:fs'
    process.execPath = ${JSON.stringify(file)}
    openAgentWikiStore({ dbPath: ${JSON.stringify(dbPath)}, agentId: 'agent-a' })
    while (!existsSync(${JSON.stringify(pidFile)})) await new Promise(resolve => setTimeout(resolve, 20))`
  const run = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 })
  if (existsSync(pidFile)) try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL') } catch { /* already gone */ }
  assert.equal(run.status, 0, run.stderr || String(run.signal))
})
