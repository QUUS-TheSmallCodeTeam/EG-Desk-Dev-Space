import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

// Round o FIXP2-1: recordCardBoardTalk / listCardBoardTalk were defined twice with the same body; one definition is left and the behaviour is unchanged.
const here = path.dirname(fileURLToPath(import.meta.url))
const BASE = '216d7ed4'
const source = readFileSync(path.join(here, 'egdesk-chat-store.mjs'), 'utf8')

test('each of the two functions is defined once', () => {
  assert.equal((source.match(/^\s{4}recordCardBoardTalk\(input\) \{/gm) ?? []).length, 1)
  assert.equal((source.match(/^\s{4}listCardBoardTalk\(clientThreadId\) \{/gm) ?? []).length, 1)
})

function scenario(open) {
  const dataDir = createPrivateQaTempDirectory('egdesk-cardboard-once-')
  const store = open({ dataDir, ownerScope: 'desktop/profile-a' })
  try {
    store.createConversation({ clientThreadId: 'dm1', title: 't', createdAt: 1 })
    const out = []
    const rec = (runId, action, ts, over = {}) => store.recordCardBoardTalk({ clientThreadId: 'dm1', runId, answerId: `ans-${runId}`, action, cardId: 'card-1', boardId: action === 'add' ? 'board-1' : null, prevBoardId: action === 'add' ? null : 'board-1', cardTitle: 'Card', text: `text ${runId}`, ts, ...over })
    out.push(store.listCardBoardTalk('dm1'), store.listCardBoardTalk('nowhere'))
    out.push(rec('r1', 'add', 101))
    store.acceptRequest({ clientThreadId: 'dm1', requestId: 'req-1', fingerprint: 'f-1', ts: 200, localMessageId: 'msg-1', message: { id: 'msg-1', text: 'x', role: 'user' } })
    out.push(rec('r1', 'remove', 150, { text: 'changed' }), rec('r2', 'remove', 201), rec('r3', 'undo', 202, { answerId: null }))
    for (const bad of [{ action: 'move' }, { runId: '' }, { cardTitle: 5 }]) { try { rec('r9', 'add', 300, bad); out.push('no-throw') } catch (e) { out.push(e.code ?? e.message) } }
    out.push(store.listCardBoardTalk('dm1'))
    return out
  } finally { try { store.close() } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }) }
}

test('behaviour equals the one before the cleanup (record, repeat of a run, listing with turnsSince, refusals)', async t => {
  const now = scenario(openChatStore)
  assert.equal(now[2].inserted, true); assert.equal(now[3].inserted, false); assert.equal(now[3].action, 'add'); assert.equal(now[3].text, 'text r1')
  assert.deepEqual(now[now.length - 1].map(r => [r.runId, r.turnsSince]), [['r1', 1], ['r2', 0], ['r3', 0]])
  let baseSource
  try { baseSource = execGitSyncCached(['show', `${BASE}:apps/firefox-ui-demo/helper/egdesk-chat-store.mjs`], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('base commit is not in this checkout') }
  const copy = path.join(here, `.base-chat-store-${process.pid}.mjs`)
  writeFileSync(copy, baseSource); t.after(() => rmSync(copy, { force: true }))
  const before = scenario((await import(copy)).openChatStore)
  assert.deepEqual(now, before)
})
