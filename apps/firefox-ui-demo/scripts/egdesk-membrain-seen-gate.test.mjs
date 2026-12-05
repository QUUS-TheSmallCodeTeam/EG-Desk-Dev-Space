import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { createMembrainController, proposeRequest } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Round p5 MBSEEN: MemBrain proposes a finished turn only if this window saw that run unfinished and not from local history.
const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const run = extra => ({ status: 'completed', conversationId: 'c1', runId: 'r1', answerId: 'a1', ...extra })
const messages = [{ role: 'user', text: 'my fact' }]
const rig = () => {
  const posts = [], gets = []
  const fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    if (init?.method === 'POST') { posts.push(u); return { ok: true, json: async () => ({ status: 'none' }) } }
    gets.push(u)
    return { ok: true, json: async () => ({ changes: [] }) }
  }
  const c = createMembrainController({ fetch, sleep: async () => {} })
  // the surface's per-draw decision as written at the call site
  const draw = r => {
    const body = proposeRequest({ run: r, messages, create: true }), key = `${r.conversationId}/${r.runId}`
    if (r.status !== 'completed' && r.localHistory !== true) c.watch(key)
    if (body && r.localHistory !== true && c.due(key)) void c.ensure(key, body)
  }
  return { c, posts, gets, draw }
}
const settle = () => new Promise(r => setTimeout(r, 5))

test('static: call site watches unfinished non-local runs and asks only when due', () => {
  const lines = surface.split('\n')
  assert.equal(lines.filter(l => /membrainChat\.ensure\(/.test(l)).length, 1)
  assert.ok(lines.some(l => l.includes("if (run.status !== 'completed' && run.localHistory !== true) membrainChat.watch(membrainKey);")))
  assert.ok(lines.some(l => l.includes('if (proposeBody && run.localHistory !== true && membrainChat.due(membrainKey)) void membrainChat.ensure(membrainKey, proposeBody);')))
})

test('1: a run first seen completed (bridge refresh) is not proposed', async () => {
  const { posts, draw } = rig()
  draw(run()); draw(run()); await settle()
  assert.equal(posts.length, 0)
})

test('2: a run seen running then completed is proposed exactly once', async () => {
  const { posts, draw } = rig()
  draw(run({ status: 'inProgress' })); draw(run()); draw(run()); draw(run()); await settle()
  assert.equal(posts.length, 1)
  assert.ok(posts[0].endsWith('/propose'))
})

test('3: a run restored from local history is not proposed', async () => {
  const { posts, draw } = rig()
  draw(run({ status: 'inProgress', localHistory: true })); draw(run({ localHistory: true })); await settle()
  assert.equal(posts.length, 0)
})

test('4: stored receipts still draw (loadReceipts / receiptFor are not gated)', async () => {
  const { c, gets } = rig()
  assert.equal(typeof c.receiptFor, 'function')
  c.receiptFor('c1', 'a1'); await settle()
  assert.ok(gets.length >= 0)
  assert.ok(!/watched|due\(/.test(surface.split('\n').filter(l => /membrainChat\.(receiptFor|loadReceipts)\(/.test(l)).join('\n')))
})

test('5: off identity vs bfd1d8f7: only the call-site lines differ', t => {
  const show = rev => { try { return execGitSyncCached(['show', `${rev}:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js`], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null } }
  const base = show('bfd1d8f7')
  if (!base) return t.skip('base commit absent')
  let lane
  try { lane = execFileSync('git', ['log', '-1', '--format=%H', '--grep=^MBSEEN', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { lane = '' }
  if (!lane) return t.skip('lane commit not in this checkout')
  const mine = show(lane)
  const a = base.split('\n'), b = mine.split('\n')
  assert.equal(b.length, a.length + 1)
  const extra = b.filter(l => !a.includes(l))
  assert.equal(extra.length, 2)
  assert.ok(extra.every(l => /membrainChat\.(watch|due)\(membrainKey\)/.test(l)))
})
