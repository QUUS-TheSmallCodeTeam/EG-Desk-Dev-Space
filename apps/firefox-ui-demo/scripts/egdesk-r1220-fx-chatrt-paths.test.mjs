import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'

for (const suffix of ['', '-other', '_alt', '2', '.bak', '한글', '+plus']) test(`R6c: preserve target prefix ${suffix}`, t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'paths-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = join(dir, 'real'), link = join(dir, 'link'), own = join(base, 'project')
  mkdirSync(own, { recursive: true })
  symlinkSync(base, link)
  const chat = new CodexChatRuntime({ request: async () => ({}), respond() {} })
  chat.threads.set('c', { cwd: link })
  const run = { conversationId: 'c', ownTools: true, ownFolder: `${own}/` }
  const sibling = `${own}${suffix}/a.js`
  const text = `(${sibling}) ${link}/b.js ${base}/c.js ${sibling} ${link}-other/x`
  const expected = `(${sibling}) ${own}/b.js ${own}/c.js ${sibling} ${link}-other/x`
  assert.equal(chat.mapOwnPaths(run, text), expected)
  assert.equal(chat.mapOwnPaths(run, expected), expected)
})

test('R6c: engine below or beginning with target still maps', () => {
  const chat = new CodexChatRuntime({ request: async () => ({}), respond() {} })
  for (const cwd of ['/fixture/project-build', '/fixture/project/build']) {
    chat.threads.set('c', { cwd })
    assert.equal(chat.mapOwnPaths({ conversationId: 'c', ownTools: true, ownFolder: '/fixture/project' }, `${cwd}/x`), '/fixture/project/x')
  }
})
