import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { pathToFileURL } from 'node:url'
import { openOntologyDraftLifecycleStore } from '../helper/egdesk-ontology-draft-lifecycle.mjs'

const moduleUrl = pathToFileURL(new URL('../helper/egdesk-ontology-draft-lifecycle.mjs', import.meta.url).pathname).href

function makePrivateDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('concurrent cold-open across worker threads initializes schema once without failing', async t => {
  const dir = makePrivateDir(t, 'egdesk-r1220-cold-open-')
  const workerCount = 6

  for (let trial = 0; trial < 3; trial += 1) {
    const dbPath = path.join(dir, `trial-${trial}.sqlite`)
    const sab = new SharedArrayBuffer(8)
    const sync = new Int32Array(sab)
    const workerSrc = `
      import { workerData } from 'node:worker_threads';
      const { moduleUrl, dbPath, sab, id } = workerData;
      const { openOntologyDraftLifecycleStore } = await import(moduleUrl);
      const sync = new Int32Array(sab);
      Atomics.add(sync, 0, 1);
      while (Atomics.load(sync, 1) === 0) {
        Atomics.wait(sync, 1, 0, 5);
      }
      const store = openOntologyDraftLifecycleStore({ dbPath });
      store.createDraft({
        targetId: 'concept:cold-open',
        statement: 'worker-' + id,
        evidenceRefs: ['source:worker-' + id],
      });
      store.close();
    `
    const workers = Array.from({ length: workerCount }, (_, id) => new Worker(workerSrc, {
      eval: true,
      workerData: { moduleUrl, dbPath, sab, id },
    }))
    const outcomes = workers.map(worker => new Promise(resolve => {
      let error = null
      worker.on('error', err => { error = err })
      worker.on('exit', code => resolve({ code, error }))
    }))

    while (Atomics.load(sync, 0) < workerCount) {
      await new Promise(resolve => setTimeout(resolve, 2))
    }
    Atomics.store(sync, 1, 1)
    Atomics.notify(sync, 1, workerCount)

    const results = await Promise.all(outcomes)
    const failures = results.filter(r => r.code !== 0 || r.error !== null)
    assert.equal(
      failures.length,
      0,
      `trial ${trial} failed concurrent cold-open: ${failures.map(f => f.error?.cause?.message || f.error?.message || f.code).join('; ')}`,
    )

    const verify = openOntologyDraftLifecycleStore({ dbPath, readOnly: true })
    try {
      assert.equal(verify.listDrafts().length, workerCount)
    } finally {
      verify.close()
    }
  }
})

test('validateAndPrepareDbPath rejects symlinked, hardlinked, and non-private -journal sidecars', t => {
  const dir = makePrivateDir(t, 'egdesk-r1220-journal-')

  // 1. Symlinked -journal
  const symDbPath = path.join(dir, 'sym.sqlite')
  const target = path.join(dir, 'outside.txt')
  fs.writeFileSync(target, 'outside', { mode: 0o600 })
  fs.symlinkSync(target, `${symDbPath}-journal`)
  assert.throws(
    () => openOntologyDraftLifecycleStore({ dbPath: symDbPath }),
    err => err.code === 'ONTOLOGY_DRAFT_INVALID_PATH',
  )

  // 2. Non-private (0644) -journal
  if (process.platform !== 'win32') {
    const permDbPath = path.join(dir, 'perm.sqlite')
    fs.writeFileSync(`${permDbPath}-journal`, 'stale', { mode: 0o644 })
    fs.chmodSync(`${permDbPath}-journal`, 0o644)
    assert.throws(
      () => openOntologyDraftLifecycleStore({ dbPath: permDbPath }),
      err => err.code === 'ONTOLOGY_DRAFT_INVALID_PATH',
    )
  }

  // 3. Hardlinked -journal (nlink > 1)
  const linkDbPath = path.join(dir, 'link.sqlite')
  const extraLink = path.join(dir, 'extra-journal-link')
  fs.writeFileSync(`${linkDbPath}-journal`, 'stale', { mode: 0o600 })
  fs.linkSync(`${linkDbPath}-journal`, extraLink)
  assert.throws(
    () => openOntologyDraftLifecycleStore({ dbPath: linkDbPath }),
    err => err.code === 'ONTOLOGY_DRAFT_INVALID_PATH',
  )
})
