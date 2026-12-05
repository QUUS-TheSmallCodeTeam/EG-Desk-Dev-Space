import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { createMemoByTalkController } from '../overlay/resources/EGDeskMemoByTalk.sys.mjs'
import { createBoardMembershipTalkController } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Round p GATEFIX2: a run restored from local history (localHistory: true) is never watched, so the gate never judges it after a restart.
const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const GUARD = "run.status !== 'completed' && run.localHistory !== true"

test('static: every talk-gate watch site is guarded by localHistory', () => {
  const lines = surface.split('\n').filter(l => /\b\w*[Cc]hat\.watch\(/.test(l) && l.includes("run.status !== 'completed'"))
  assert.equal(lines.length, 8) // MBSEEN adds the MemBrain watch site; MEMSHOW adds the memory-show watch site
  for (const l of lines) assert.ok(l.includes(GUARD), l.trim())
  assert.equal(surface.split("run.status !== 'completed'").length - 1 >= 7, true)
  assert.match(surface, /if \(talkBody && run\.localHistory !== true\) void settingsTalkChat\.ensure\(/)
  assert.match(surface, /if \(chat\.due\(key\) && !chat\.receiptFor\(room, run\.answerId\)\)/)
})

// the surface's per-draw decision as written there
const draw = (c, key, run, ask) => { if (run.status !== 'completed' && run.localHistory !== true) { c.watch(key); return } if (c.due(key)) ask() }

test('behaviour: restored run (inProgress then completed, localHistory) is never due', () => {
  const c = createBoardMembershipTalkController({ fetch: async () => ({ ok: false }) }); let asked = 0
  draw(c, 'r/1', { status: 'inProgress', localHistory: true }, () => { asked += 1 })
  draw(c, 'r/1', { status: 'completed', localHistory: true }, () => { asked += 1 })
  assert.equal(asked, 0); assert.equal(c.due('r/1'), false)
})
test('behaviour: live run (no localHistory) seen running then completed is due once', async () => {
  const c = createBoardMembershipTalkController({ fetch: async () => ({ ok: false }) }); let asked = 0
  draw(c, 'r/2', { status: 'running' }, () => { asked += 1 })
  draw(c, 'r/2', { status: 'completed', localHistory: false }, () => { asked += 1; void c.ensure('r/2', { clientThreadId: 'r' }) })
  draw(c, 'r/2', { status: 'completed' }, () => { asked += 1 })
  assert.equal(asked, 1)
})

test('memo: after a restart a second create for the same run spawns nothing', async () => {
  const posts = []
  const fetch = async (url, init) => {
    const u = String(url)
    if (u.includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    if (u.includes('memo-by-talk-receipts')) return { ok: true, json: async () => ({ receipts: [{ answerId: 'ans1', text: 'made', action: 'create', memoId: 'memo-old' }] }) }
    posts.push(u); return { ok: true, json: async () => ({ status: 'none' }) }
  }
  const c = createMemoByTalkController({ fetch })
  await c.loadReceipts('room')
  const run = { status: 'completed', localHistory: true, runId: 'run1', answerId: 'ans1' }
  // surface memo draw, as written: guard, then due and no stored receipt for this answer
  const ask = r => { if (r.status !== 'completed' && r.localHistory !== true) { c.watch('room/run1'); return } if (c.due('room/run1') && !c.receiptFor('room', r.answerId)) void c.ensure('room/run1', { body: { clientThreadId: 'room' }, texts: [] }) }
  ask({ ...run, status: 'inProgress' }); ask(run)
  // even a window that did watch it: the stored receipt blocks a second create
  c.watch('room/run1'); ask({ ...run, localHistory: undefined })
  await new Promise(r => setTimeout(r, 5))
  assert.equal(posts.length, 0)
})

test('off identity: only the guarded lines differ from base 760342ba', t => {
  let base
  try { base = execGitSyncCached(['show', '760342ba:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('base commit absent') }
  // After the merge the working tree also carries other lanes: GATEFIX's own commit is compared with the base (git show, never the working tree).
  let lane
  try { lane = execGitSyncCached(['show', '23a7fffe:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js'], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return t.skip('lane commit not in this checkout') }
  const a = base.split('\n'), b = lane.split('\n')
  assert.equal(a.length, b.length)
  const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y)
  assert.equal(diff.length, 8) // the 8 talk-gate lines of this lane (the MemBrain propose guard of lane MEMBRAINGATE is checked by its own test)
  for (const [x, y] of diff) assert.ok(y.replace(/ \/\/ a run restored from local history.*$/, '').replace(' && run.localHistory !== true', '').replace(' && !chat.receiptFor(room, run.answerId)', '') === x, y.trim())
})
