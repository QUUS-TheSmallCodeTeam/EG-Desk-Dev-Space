import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openAgentWikiStore } from '../helper/egdesk-wiki-adapter.mjs'

function makeDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('nested store.transaction rolls back inner writes when inner throws and outer catches', t => {
  const dir = makeDir(t, 'egdesk-r1220-savepoint-')
  const store = openAgentWikiStore({ dbPath: path.join(dir, 'wiki.sqlite'), agentId: 'agent-a' })
  t.after(() => store.close())

  store.transaction(() => {
    store.putPage({ id: 'page/outer', title: 'Outer', body: 'Outer body' })
    assert.throws(() => {
      store.transaction(() => {
        store.putPage({ id: 'page/inner-partial', title: 'Inner', body: 'Inner body' })
        throw new Error('inner failure')
      })
    }, /inner failure/)
    assert.equal(store.inTransaction, true)
  })

  assert.equal(store.inTransaction, false)
  assert.ok(store.getPage('page/outer'))
  assert.equal(store.getPage('page/inner-partial'), null)
})

test('nested forgetWikiEntry rolls back deletion and WAL checkpoint bit when beforeCommit throws and outer catches', t => {
  const dir = makeDir(t, 'egdesk-r1220-savepoint-forget-')
  const store = openAgentWikiStore({ dbPath: path.join(dir, 'wiki.sqlite'), agentId: 'agent-a' })
  t.after(() => store.close())

  store.putPage({ id: 'page/keep', title: 'Keep', body: 'Do not lose me' })
  store.transaction(() => {
    store.putPage({ id: 'page/other', title: 'Other', body: 'Outer sibling' })
    assert.throws(() => {
      store.forgetWikiEntry({ pageId: 'page/keep' }, () => {
        throw new Error('publish failed')
      })
    }, /publish failed/)
  })

  assert.ok(store.getPage('page/keep'))
  assert.ok(store.getPage('page/other'))
})
