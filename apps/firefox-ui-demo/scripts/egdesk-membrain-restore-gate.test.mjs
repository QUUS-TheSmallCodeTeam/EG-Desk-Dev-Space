import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { createMembrainController, proposeRequest } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Round p MEMBRAINGATE: a run restored from local history (inProgress then completed, localHistory: true) never asks MemBrain to propose or record again.
// Stored receipts (receiptFor, a GET of stored change-log rows) are not a new request and keep drawing.
const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')

test('static: the only propose request site is guarded by localHistory', () => {
  const sites = surface.split('\n').filter(l => /membrainChat\.ensure\(/.test(l))
  assert.equal(sites.length, 1)
  assert.ok(sites[0].includes('if (proposeBody && run.localHistory !== true && membrainChat.due(membrainKey)) void membrainChat.ensure(membrainKey, proposeBody);'))
  // other controller calls on the chat are user clicks (confirm, undo, dismiss) or read stored receipts (receiptFor, loadReceipts)
  assert.equal(surface.split('\n').filter(l => /membrainChat\.(propose|record|waitAuto)\(/.test(l)).length, 0)
})

const run = extra => ({ status: 'completed', conversationId: 'c1', runId: 'r1', answerId: 'a1', ...extra })
const messages = [{ role: 'user', text: 'my fact' }]
// the surface's per-draw decision as written there
const draw = (c, r) => { const body = proposeRequest({ run: r, messages, create: true }); const key = `${r.conversationId}/${r.runId}`; if (r.status !== 'completed' && r.localHistory !== true) c.watch(key); if (body && r.localHistory !== true && c.due(key)) void c.ensure(`${r.conversationId}/${r.runId}`, body) }

test('behaviour: restored run sends no request; live run sends one', async () => {
  const posts = []
  const fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    if (init?.method === 'POST') posts.push(u)
    return { ok: true, json: async () => ({ status: 'none' }) }
  }
  const c = createMembrainController({ fetch, sleep: async () => {} })
  draw(c, run({ status: 'inProgress', localHistory: true })); draw(c, run({ localHistory: true }))
  await new Promise(r => setTimeout(r, 5))
  assert.equal(posts.length, 0)
  draw(c, run({ runId: 'r2', answerId: 'a2', status: 'inProgress' })); draw(c, run({ runId: 'r2', answerId: 'a2' })); draw(c, run({ runId: 'r2', answerId: 'a2' }))
  await new Promise(r => setTimeout(r, 5))
  assert.equal(posts.length, 1)
  assert.ok(posts[0].endsWith('/propose'))
})

test('off identity: only the guarded line differs from base d22e5323', t => {
  let base
  try { base = execGitSyncCached(['show', 'd22e5323:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('base commit absent') }
  // After the merge the working tree also carries other lanes: this lane's own commit is compared with the base (git show, never the working tree).
  let lane
  try { lane = execGitSyncCached(['show', '47646476:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('lane commit not in this checkout') }
  const a = base.split('\n'), b = lane.split('\n')
  assert.equal(a.length, b.length)
  const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y)
  assert.equal(diff.length, 1)
  assert.equal(diff[0][1].replace(' && run.localHistory !== true', '').replace(/ \/\/ a run restored.*$/, ''), diff[0][0])
})
