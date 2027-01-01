import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { privateTeamDirectory, readPrivateTeamFile } from './team-connection.mjs'

const NAME = 'change.signal'
const LOOK_MS = 2000
const marker = dir => path.join(dir, NAME)

// The marker carries no message, page, sender, or recipient data.
export function signalTeamChange(dir) {
  const file = marker(privateTeamDirectory(dir, true))
  const scratch = file + '.' + randomUUID()
  try {
    fs.writeFileSync(scratch, randomUUID(), { mode: 0o600, flag: 'wx' })
    fs.renameSync(scratch, file)
  } finally { fs.rmSync(scratch, { force: true }) }
}

/** 신호가 바뀌었는지만 가볍게 본다. 신호는 바뀔 때마다 새 파일로 갈린다. 아직 없으면 null이다. */
export function signalStamp(dir) {
  try {
    const { ino, mtimeNs } = fs.statSync(marker(dir), { bigint: true })
    return ino + ':' + mtimeNs
  } catch { return null }
}

export function signalVersion(dir) {
  try { return readPrivateTeamFile(marker(dir), 48).toString() }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return ''
  }
}

// Attach before reading so a commit between reconnect and subscription is visible.
// The system may still drop a change, mostly just after a watcher starts. Look now and then,
// so that one lost event does not hold a wait until somebody writes again.
export function waitTeamSignal(dir, since, { signal, timeoutMs = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    privateTeamDirectory(dir, true)
    const watcher = fs.watch(dir, (_event, file) => { if (!file || file === NAME) read() })
    const timer = timeoutMs === null ? null : setTimeout(() => read(true), timeoutMs)
    const look = setInterval(read, LOOK_MS)
    const abort = () => finish(signal.reason)
    function finish(error, version) {
      watcher.close()
      clearTimeout(timer)
      clearInterval(look)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(version)
    }
    function read(heartbeat = false) {
      try {
        const next = signalVersion(dir)
        if (heartbeat === true || next !== since) finish(null, next)
      } catch (error) { finish(error) }
    }
    watcher.on('error', finish)
    signal?.addEventListener('abort', abort, { once: true })
    read()
  })
}

export async function waitTeamChange(settings, since, signal, localTimeout) {
  if (!settings.url) return waitTeamSignal(settings.dir, since, { signal, timeoutMs: localTimeout })
  const { sendTeamRequest } = await import('./team-transport.mjs')
  const result = await sendTeamRequest({ ...settings, request: { action: 'wait_signal', since }, signal, timeoutMs: 29000 })
  if (!result.ok || typeof result.version !== 'string') throw new Error('공동 판에 다시 연결하는 중이에요')
  return result.version
}
