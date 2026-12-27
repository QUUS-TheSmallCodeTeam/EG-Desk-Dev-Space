import assert from 'node:assert/strict'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { loadEGDeskPortableDependencies } from './egdesk-portable-bundle.mjs'
import { createExportSink, createPortableService } from './egdesk-portable-service.mjs'

const T0 = 1_765_000_000_000

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(async () => { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}) })
  return dir
}

test('hunt-portsvc A5a: createExportSink abort() while publish() awaits close never publishes truncated output', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-a5a-')
  const sink = await createExportSink(dir, 'aborted-race.egdesk')
  sink.writable.write(Buffer.from('partial-truncated-bytes'))

  // Start publish() before writable finishes closing, then abort() concurrently.
  const publishPromise = sink.publish()
  const abortPromise = sink.abort()

  await Promise.all([
    abortPromise,
    assert.rejects(publishPromise, { code: 'PORTABLE_EXPORT_FAILED' }),
  ])
  const entries = await fsp.readdir(dir)
  assert.deepEqual(entries, [], 'no published file or leftover .part file may remain after abort')
})

test('hunt-portsvc A5b: createExportSink rejects concurrent double publish() and writes at most one file', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-a5b-')
  const sink = await createExportSink(dir, 'double-publish.egdesk')
  sink.writable.write(Buffer.from('valid-payload'))

  const p1 = sink.publish()
  const p2 = sink.publish()
  sink.writable.end()

  const results = await Promise.allSettled([p1, p2])
  const fulfilled = results.filter(r => r.status === 'fulfilled')
  const rejected = results.filter(r => r.status === 'rejected')
  assert.equal(fulfilled.length, 1, 'exactly one publish() call may succeed')
  assert.equal(rejected.length, 1, 'second concurrent publish() must reject')
  assert.equal(rejected[0].reason?.code, 'PORTABLE_EXPORT_FAILED')
  const entries = await fsp.readdir(dir)
  assert.deepEqual(entries, ['double-publish.egdesk'])
})

test('hunt-portsvc A6: deeply nested wrapper schemes around file:// are still blanked to about:blank on export', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-a6-')
  const exportDir = path.join(dir, 'exports')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
  t.after(() => desk.close())
  const deps = await loadEGDeskPortableDependencies()

  const deepUri = 'view-source:view-source:view-source:view-source:view-source:file:///var/tmp/local-only-secret.html'
  desk.saveCurrent({
    parentGeneration: null,
    state: {
      version: 1,
      cards: [{
        id: 'b1',
        type: 'browser',
        runtimeState: { uri: deepUri },
        sourceRef: { uri: deepUri },
      }],
    },
  })

  const svc = createPortableService({
    desk, dependencies: deps,
    location: () => ({ directory: exportDir, folder: 'custom' }),
    now: () => T0,
  })
  const exported = await svc.exportBundle({ scope: 'desk', include: { chats: false, profiles: false } })
  const rawBytes = await fsp.readFile(path.join(exportDir, exported.fileName))
  assert.equal(rawBytes.includes('local-only-secret.html'), false, 'deeply wrapped file:// URI must be blanked before export')

  const destDir = await makeTempDir(t, 'egd-portsvc-a6-dest-')
  const destDesk = openDeskStore({ dataDir: destDir, ownerScope: 'dest-owner' })
  t.after(() => destDesk.close())
  const destSvc = createPortableService({
    desk: destDesk, dependencies: deps,
    location: () => ({ directory: exportDir, folder: 'custom' }),
    now: () => T0,
  })
  await destSvc.importBundle({ fileRef: exported.fileRef })
  const importedCard = destDesk.current().state.cards[0]
  assert.equal(importedCard.runtimeState.uri, 'about:blank')
  assert.equal(importedCard.sourceRef.uri, 'about:blank')
})

test('hunt-portsvc A7: exportBundle rejects non-advancing chat conversation cursor instead of looping forever', async t => {
  const dir = await makeTempDir(t, 'egd-portsvc-a7-')
  const exportDir = path.join(dir, 'exports')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test-owner' })
  t.after(() => desk.close())
  const deps = await loadEGDeskPortableDependencies()

  desk.saveCurrent({ parentGeneration: null, state: { version: 1, cards: [] } })

  let calls = 0
  const stuckChatStore = {
    listConversations() {
      calls++
      if (calls > 5) throw new Error('SAFETY_BREAK_INFINITE_LOOP')
      return { threads: [], hasMore: true, nextCursor: 'stuck-cursor' }
    },
    listRuns() { return { runs: [], hasMore: false, nextCursor: null } },
  }

  const svc = createPortableService({
    desk, chat: stuckChatStore, dependencies: deps,
    location: () => ({ directory: exportDir, folder: 'custom' }),
    now: () => T0,
  })

  await assert.rejects(
    svc.exportBundle({ scope: 'desk', include: { chats: true, profiles: false } }),
    error => error?.code === 'CHAT_STORE_CORRUPT' && error?.httpStatus === 500,
  )
  assert.ok(calls <= 2, `must detect repeated cursor immediately (took ${calls} calls)`)
})
