import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { openDeskStore } from '../helper/egdesk-desk-store.mjs'

const DESK_STORE_PATH = fileURLToPath(new URL('../helper/egdesk-desk-store.mjs', import.meta.url))

test('concurrent current() and generations() never observe empty desk or STORE_CORRUPT during autosave merge', async t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-r1220-hunt-ds-conc-')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))

  const store = openDeskStore({ dataDir, ownerScope: 'concurrent-read-v1', autosaveMergeMs: 60_000 })
  t.after(() => store.close())

  const makeState = i => ({
    version: 1,
    savedAt: Date.now(),
    chat: {
      threads: [{
        id: 'thread-a',
        messages: [{ id: `m-${i}`, role: 'user', text: `msg-${i}-${'x'.repeat(160)}` }],
      }],
    },
    cards: [{ id: `c-${i}` }],
  })

  let gen = store.saveCurrent({ state: makeState(0), parentGeneration: null }).generation

  const workerCode = `
    import { workerData, parentPort } from 'node:worker_threads'
    import { pathToFileURL } from 'node:url'
    const { openDeskStore } = await import(pathToFileURL(workerData.modPath).href)
    const reader = openDeskStore({ dataDir: workerData.dir, ownerScope: 'concurrent-read-v1', autosaveMergeMs: 60_000 })
    let ok = 0, empty = 0, corrupt = 0, inconsistent = 0, errors = []
    const deadline = Date.now() + 900
    while (Date.now() < deadline) {
      try {
        const cur = reader.current()
        if (cur.generation === null || cur.state === null) {
          empty++
        } else {
          const list = reader.generations({ limit: 5 })
          if (list.head === null || list.generations.length === 0 || list.generations[0].generation !== list.head) {
            inconsistent++
          } else {
            ok++
          }
        }
      } catch (err) {
        if (err?.code === 'STORE_CORRUPT') corrupt++
        else errors.push(err?.code || err?.message || String(err))
      }
    }
    reader.close()
    parentPort.postMessage({ ok, empty, corrupt, inconsistent, errors: errors.slice(0, 5) })
  `

  const worker = new Worker(workerCode, {
    eval: true,
    workerData: { dir: dataDir, modPath: DESK_STORE_PATH },
  })
  const finished = new Promise((resolve, reject) => {
    worker.on('message', resolve)
    worker.on('error', reject)
  })

  const deadline = Date.now() + 900
  let i = 1
  while (Date.now() < deadline) {
    gen = store.saveCurrent({ state: makeState(i++), parentGeneration: gen }).generation
  }

  const result = await finished
  assert.ok(result.ok > 0, `expected concurrent reads to succeed, got ${JSON.stringify(result)}`)
  assert.equal(result.empty, 0, `current() returned empty desk during autosave merge: ${JSON.stringify(result)}`)
  assert.equal(result.corrupt, 0, `current() threw false STORE_CORRUPT during autosave merge: ${JSON.stringify(result)}`)
  assert.equal(result.inconsistent, 0, `generations() returned inconsistent head/list: ${JSON.stringify(result)}`)
  assert.deepEqual(result.errors, [])
})
