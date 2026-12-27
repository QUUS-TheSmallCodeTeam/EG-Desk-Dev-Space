import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

test('mapOwnPaths strips trailing slash on run.ownFolder to avoid double slashes', () => {
  const chat = new CodexChatRuntime({ request: async () => ({}), respond: () => {} })
  chat.threads.set('conv-1', { id: 'conv-1', cwd: '/tmp/eng-trailing' })
  const run = { conversationId: 'conv-1', ownTools: true, ownFolder: '/real/project/' }

  assert.equal(
    chat.mapOwnPaths(run, 'edited /tmp/eng-trailing/src/app.js and /tmp/eng-trailing'),
    'edited /real/project/src/app.js and /real/project',
  )
})

test('mapOwnPaths does not double-map when engine symlink realpath is a prefix of run.ownFolder', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'egd-r1220-mappaths-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const realEngine = join(base, 'engine-real')
  const projectUnderReal = join(realEngine, 'project')
  const symlinkEngine = join(base, 'engine-link')
  mkdirSync(projectUnderReal, { recursive: true })
  symlinkSync(realEngine, symlinkEngine)

  const chat = new CodexChatRuntime({ request: async () => ({}), respond: () => {} })
  chat.threads.set('conv-2', { id: 'conv-2', cwd: symlinkEngine })
  const run = { conversationId: 'conv-2', ownTools: true, ownFolder: projectUnderReal }

  assert.equal(
    chat.mapOwnPaths(run, `edited ${symlinkEngine}/app.js`),
    `edited ${projectUnderReal}/app.js`,
    'symlink prefix must be replaced once, not re-matched by realpath prefix',
  )
})

test('F7a: mapOwnPaths leaves an already-real target path intact when realpath(engine) is a parent of run.ownFolder', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'egd-r1220-mappaths-f7a-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const realEngine = join(base, 'engine-real')
  const projectUnderReal = join(realEngine, 'project')
  const symlinkEngine = join(base, 'engine-link')
  mkdirSync(projectUnderReal, { recursive: true })
  symlinkSync(realEngine, symlinkEngine)

  const chat = new CodexChatRuntime({ request: async () => ({}), respond: () => {} })
  chat.threads.set('conv-3', { id: 'conv-3', cwd: symlinkEngine })
  const run = { conversationId: 'conv-3', ownTools: true, ownFolder: projectUnderReal }

  assert.equal(
    chat.mapOwnPaths(run, `already real ${projectUnderReal}/app.js and engine ${symlinkEngine}/b.js`),
    `already real ${projectUnderReal}/app.js and engine ${projectUnderReal}/b.js`,
  )
})

test('F7b: mapOwnPaths does not emit leading double slash when run.ownFolder is root /', () => {
  const chat = new CodexChatRuntime({ request: async () => ({}), respond: () => {} })
  chat.threads.set('conv-4', { id: 'conv-4', cwd: '/tmp/eng-root' })
  const run = { conversationId: 'conv-4', ownTools: true, ownFolder: '/' }

  assert.equal(
    chat.mapOwnPaths(run, 'edited /tmp/eng-root/src/app.js and /tmp/eng-root'),
    'edited /src/app.js and /',
  )
})
