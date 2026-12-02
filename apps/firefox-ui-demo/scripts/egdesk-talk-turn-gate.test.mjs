import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createProcedureTalkController } from '../overlay/resources/EGDeskProcedureView.sys.mjs'
import { createBoardBindTalkController } from '../overlay/resources/EGDeskBoardThread.sys.mjs'
import { createBoardMembershipTalkController } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Round o FIXGATE: the procedure and Board bind talk flows judge a turn only if this window saw that run in progress (as the membership flow does).
const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')

// the surface's per-draw decision, as written there: not completed -> watch; completed and due -> ask once
const draw = (c, key, status, ask) => { if (status !== 'completed') c.watch(key); else if (c.due(key)) { const body = ask(); if (body) void c.ensure(key, body); else c.skip(key) } }

const bridgeFetch = (posts) => async (url, init) => {
  if (String(url).includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
  if (String(url).includes('receipts')) return { ok: true, json: async () => ({ receipts: [] }) }
  posts.push(String(url)); return { ok: true, json: async () => ({ status: 'none' }) }
}
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0)) }

const flows = {
  procedure: () => { const posts = []; const c = createProcedureTalkController({ request: async (path, init) => { if (init?.method === 'POST') posts.push(path); return { status: 'none' } } }); return { c, posts } },
  bind: () => { const posts = []; const c = createBoardBindTalkController({ fetch: bridgeFetch(posts) }); return { c, posts } },
  membership: () => { const posts = []; const c = createBoardMembershipTalkController({ fetch: bridgeFetch(posts) }); return { c, posts } },
}

for (const [name, make] of Object.entries(flows)) {
  test(`${name}: restart case: a completed run never seen running sends no request, however often it is drawn`, async () => {
    const { c, posts } = make(); let built = 0
    for (let i = 0; i < 4; i += 1) draw(c, 'room/old', 'completed', () => { built += 1; return { clientThreadId: 'room', turn: { conversationId: 'room', runId: 'old' } } })
    await settle()
    assert.equal(built, 0); assert.equal(posts.length, 0); assert.equal(c.entry('room/old'), null)
    // a direct ensure is refused too
    await c.ensure('room/old', { clientThreadId: 'room', turn: { conversationId: 'room' } }); await settle()
    assert.equal(posts.length, 0)
  })
  test(`${name}: normal case: seen running, then completed, exactly one request, redraws do not repeat it`, async () => {
    const { c, posts } = make()
    const body = () => ({ clientThreadId: 'room', message: 'x', turn: { conversationId: 'room', runId: 'r1' } })
    draw(c, 'room/r1', 'running', body); draw(c, 'room/r1', 'running', body)
    for (let i = 0; i < 4; i += 1) draw(c, 'room/r1', 'completed', body)
    await settle()
    assert.equal(posts.length, 1)
    // an older turn of the same room, found finished later, is still not asked
    draw(c, 'room/r0', 'completed', body); await settle(); assert.equal(posts.length, 1)
  })
  test(`${name}: nothing to ask for a seen turn: skip closes it, no request`, async () => {
    const { c, posts } = make()
    draw(c, 'room/r2', 'running', () => null); draw(c, 'room/r2', 'completed', () => null); draw(c, 'room/r2', 'completed', () => { throw new Error('asked twice') })
    await settle(); assert.equal(posts.length, 0); assert.equal(c.due('room/r2'), false); assert.equal(c.entry('room/r2').status, 'none')
  })
}

test('surface: all three flows use watch / due / skip, and building each request cannot throw out of the render', () => {
  const block = (from, to) => { const a = surface.indexOf(from); const b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b) }
  const bind = block("if (codex.boardBindTalkUi === true && run && BoardThread.isBoardRoom(activeThread))", "if (codex.boardMembershipTalkUi === true")
  const member = block("if (codex.boardMembershipTalkUi === true && run", "if (typeof showByTalkDraw === 'function') showByTalkDraw(")
  const proc = block("if (codex.procedureTalkUi === true && run", "(end of the EGDESK_PROCEDURE_BY_TALK block)")
  for (const [chat, key, text] of [['boardBindTalkChat', 'bindKey', bind], ['boardMembershipTalkChat', 'memberTalkKey', member], ['procedureTalkChat', 'procTalkKey', proc]]) {
    assert.match(text, new RegExp(`if \\(run\\.status !== 'completed' && run\\.localHistory !== true\\) ${chat}\\.watch\\(${key}\\)`), chat)
    assert.match(text, new RegExp(`else if \\(${chat}\\.due\\(${key}\\)\\)`), chat)
    assert.match(text, new RegExp(`${chat}\\.skip\\(${key}\\)`), chat)
    const tryAt = text.indexOf('try {'); const ensureAt = text.indexOf(`${chat}.ensure(`)
    assert.ok(tryAt > 0 && tryAt < ensureAt, `${chat}: request built inside try`)
    assert.match(text, /\} catch \{ [a-zA-Z]+\.skip\(/, chat)
    assert.doesNotMatch(text, new RegExp(`(?<!if \\(\\w+\\) void )${chat}\\.ensure\\([^\\n]*\\n[^\\n]*Request\\(`), chat)
  }
})
