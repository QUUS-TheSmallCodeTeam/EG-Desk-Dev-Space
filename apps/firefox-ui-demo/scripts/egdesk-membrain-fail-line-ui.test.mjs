import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import * as memory from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

const root = new URL('../', import.meta.url), surfacePath = 'overlay/JS/eg-desk-surface.uc.js', modulePath = 'overlay/resources/EGDeskMembrainOntology.sys.mjs'
const surface = readFileSync(new URL(surfacePath, root), 'utf8')
function range(s, from, to) {
  const start = s.indexOf(from), end = s.indexOf(to, start); assert.ok(start >= 0 && end > start, from); return s.slice(start, end)
}
const el = (tag, props = {}, ...children) => ({ tag, props, children, dataset: { ...props.data }, get firstChild() { return this.children[0] },
  insertBefore(node, before) { this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node) } })
const key = 'c/r', turn = { conversationId: 'c', runId: 'r', answerId: 'a' }
function windowWith(on, jobStatus = 'failed') {
  const state = { codex: {} }
  const hooks = runInNewContext(range(surface, '// EGD-DESIGN-V9-MBFAIL-JS-BEGIN', '// EGD-DESIGN-V9-MBUNSURE-JS-END') + '\n;({ bridgeMembrainFailLineField, membrainFailLineOn, drawMembrainUnsure })', { state, el })
  Object.assign(state.codex, hooks.bridgeMembrainFailLineField({ capabilities: on ? { membrainFailLine: true } : {} }))
  const calls = [], changes = []
  const c = memory.createMembrainController({ failLineOn: hooks.membrainFailLineOn, sleep: async () => {}, changed: kind => changes.push(kind), fetch: async url => {
    calls.push(url)
    const body = url.startsWith('chrome:') ? { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) } : url.endsWith('/propose') ? { auto: true, jobId: 'j', receiptText: 'record' } : url.endsWith('/jobs/j') ? { status: jobStatus, reasonDetail: 'json' } : { receipts: [] }
    return { ok: true, json: async () => body }
  } })
  return { c, calls, changes, draw: (stack, block, answer) => hooks.drawMembrainUnsure(memory, block, stack, c, key, turn, answer, new Set()) }
}

test('live failed job: exactly one muted status under its answer, no focusable action and no success effect', async () => {
  for (const on of [false, true]) for (const watched of [false, true]) {
    const win = windowWith(on), { c } = win
    if (watched) c.watch(key)
    await c.ensure(key, { message: 'fixture', turn }); assert.equal(c.entry(key).status, on && watched ? 'autoFailed' : 'none')
    assert.equal(memory.chipView(c.entry(key)), null); assert.deepEqual(win.changes, [])
    for (const existing of [false, true]) {
      const answer = el('div'), tail = el('div'), stack = el('div', {}, answer, tail); answer.parentNode = stack; answer.nextSibling = tail
      const other = existing ? memory.placeReceipts(stack, [{ testid: 'other', state: 'recorded', text: 'other' }], { el, after: answer, answerId: 'a' }) : null
      const block = win.draw(stack, other, answer)
      if (!on || !watched) { assert.equal(block, other); assert.equal(stack.children.length, existing ? 3 : 2); continue }
      assert.deepEqual(stack.children, [answer, block, tail]); assert.equal(block.children.length, existing ? 2 : 1)
      assert.deepEqual(block.firstChild.props, { class: 'egd-codex-run-status', role: 'status', data: { testid: 'chat-membrain-fail-line', answerId: 'a', state: 'autoFailed' } })
      assert.equal(block.firstChild.children.length, 1); assert.equal(block.firstChild.firstChild.tag, 'span'); assert.deepEqual(block.firstChild.firstChild.props, {}); assert.deepEqual(block.firstChild.firstChild.children, [memory.MEMBRAIN_FAIL_TEXT.line])
    }
  }
})

test('fresh window restores no failure, does not retry, and successful jobs still draw only their receipt', async () => {
  const live = windowWith(true); live.c.watch(key); await live.c.ensure(key, { message: 'fixture', turn }); assert.equal(live.c.entry(key).status, 'autoFailed')
  const fresh = windowWith(true); await fresh.c.loadReceipts('c'); assert.equal(fresh.c.receiptFor('c', 'a'), null); assert.equal(fresh.c.due(key), false); assert.equal(fresh.draw(el('div'), null, null), null)
  assert.ok(fresh.calls.every(url => !url.endsWith('/propose') && !url.includes('/jobs/')))
  const success = windowWith(true, 'done'); success.c.watch(key); await success.c.ensure(key, { message: 'fixture', turn }); assert.equal(success.c.entry(key).status, 'receipt'); assert.equal(success.draw(el('div'), null, null), null)
  assert.equal((surface.match(/typeof bridgeMembrainFailLineField === 'function' \? bridgeMembrainFailLineField\(bridgeState\)/g) || []).length, 2)
  assert.match(surface, /failLineOn: \(\) => typeof membrainFailLineOn === 'function' && membrainFailLineOn\(\)/)
})

test('flag off: pinned waitAuto and receipt drawing match the base outside the single guarded branches', t => {
  const git = args => execGitSyncCached(args, { cwd: fileURLToPath(root), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20 })
  const base = '38f091d3', lane = '008aa440'
  try { for (const hash of [base, lane]) git(['cat-file', '-e', hash+'^{commit}']) } catch { return t.skip('pinned history unavailable') }
  const at = (hash, file) => git(['show', hash+':./'+file])
  const [old, current] = [base, lane].map(hash => at(hash, modulePath)); const wait = s => range(s, '    async waitAuto(', '    // Flag EGDESK_MEMBRAIN_AUTO: the persisted')
  const guard = "          if (job?.status === 'failed' && !kept && failLineOn() && watched.has(key)) return set(key, { status: 'autoFailed' });\n"
  assert.ok(wait(current).includes(guard)); assert.equal(wait(current).replace(guard, ''), wait(old))
  for (const name of ['placeReceipts', 'placeUnsure', 'chipView']) assert.equal(range(current, 'export function '+name+'(', '\n}'), range(old, 'export function '+name+'(', '\n}'))
  const [before, after] = [base, lane].map(hash => at(hash, surfacePath)); const hook = "    if (typeof drawMembrainFailLine === 'function') block = drawMembrainFailLine(Receipts, block, stack, controller, key, message, after);\n"
  const drawing = s => range(s, '  function drawMembrainUnsure(', '  // EGD-DESIGN-V9-MBUNSURE-JS-END'); assert.ok(drawing(after).includes(hook)); assert.equal(drawing(after).replace(hook, ''), drawing(before))
  const stack = s => range(s, 'const autoReceipt = message.role', '// Flag EGDESK_BOARD_BIND_BY_TALK: the quiet receipt'); assert.equal(stack(after), stack(before))
  assert.match(after, /if \(!membrainFailLineOn\(\) \|\| !controller \|\| !key\) return block;/)
})
