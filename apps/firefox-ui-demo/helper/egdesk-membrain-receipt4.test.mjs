import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chipView, createMembrainController, placeReceipts, receiptAlreadyDrawn, receiptLines, storedReceiptKey } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Round n (lane RCPT4): a receipt drawn in the block under its own answer is not drawn a second time at the end of the conversation.
// Made-up names; fake DOM, fake fetch. The draw below runs the same calls in the same order as the surface (block first, end chip after).
const fakeEl = (tag, attrs = {}, ...children) => { const node = { tag, attrs, children: [], parentNode: null }; for (const c of children) if (c) { if (typeof c === 'object') c.parentNode = node; node.children.push(c) } return node }
const stackOf = kids => { const stack = { children: [...kids], firstChild: kids[0] || null, insertBefore(node, before) { const i = before ? this.children.indexOf(before) : -1; node.parentNode = this; if (i < 0) this.children.push(node); else this.children.splice(i, 0, node) } }; kids.forEach((k, i) => { k.parentNode = stack; Object.defineProperty(k, 'nextSibling', { get: () => stack.children[stack.children.indexOf(k) + 1] || null }) }); return stack }
const RECORDED = '온톨로지에 기록했어요: 가나 기어 · 사실'
const REVERTED = '방금 기록을 되돌렸어요'

// one draw: { stored, entry, hasAnswer } → { under: texts in the block, end: the end chip or null }
function draw({ stored = null, entry = null, hasAnswer = true, conversationId = 'c1', runId = 'r1', answerId = 'a1' } = {}) {
  const drawn = new Set()
  const key = `${conversationId}/${runId}`
  let under = []
  if (hasAnswer) {
    const bubble = fakeEl('div')
    const stack = stackOf([bubble])
    const autoReceipt = stored
    const liveMembrain = !autoReceipt && entry?.status === 'receipt' ? entry : null
    const lines = receiptLines({ membrain: autoReceipt, liveMembrain })
    const block = placeReceipts(stack, lines, { el: fakeEl, after: bubble, answerId })
    if (block && liveMembrain) drawn.add(`membrain/${key}`)
    if (block && autoReceipt?.text) drawn.add(storedReceiptKey(conversationId, answerId))
    under = lines.map(line => line.text)
  }
  const end = receiptAlreadyDrawn(entry, drawn, { key, conversationId, answerId }) ? null : chipView(entry)
  return { under, end }
}

test('1: AUTO on, the stored receipt is under the answer → no chip at the end (the window\'s own entry says the same words)', () => {
  const out = draw({ stored: { state: 'recorded', text: RECORDED }, entry: { status: 'receipt', text: RECORDED } })
  assert.deepEqual(out.under, [RECORDED])
  assert.equal(out.end, null)
})

test('2: AUTO on, the receipt just made is drawn live in the block (the bridge list has not arrived) → no chip at the end', () => {
  const out = draw({ stored: null, entry: { status: 'receipt', text: RECORDED } })
  assert.deepEqual(out.under, [RECORDED])
  assert.equal(out.end, null)
})

test('3: a receipt with no row under an answer (the cancelling message\'s "reverted" line, a turn without an answer bubble) stays at the end', () => {
  const out = draw({ entry: { status: 'receipt', text: REVERTED }, hasAnswer: false })
  assert.deepEqual(out.under, [])
  assert.deepEqual(out.end, { text: REVERTED, tone: 'done', buttons: [] })
  // another answer's stored receipt in the same draw does not hide it
  const drawn = new Set([storedReceiptKey('c1', 'a0'), 'membrain/c1/r0'])
  assert.equal(receiptAlreadyDrawn({ status: 'receipt', text: REVERTED }, drawn, { key: 'c1/r1', conversationId: 'c1', answerId: 'a1' }), false)
})

test('4: AUTO off (confirm chip flow): every entry gives exactly chipView, whatever the set holds', () => {
  const all = new Set([storedReceiptKey('c1', 'a1'), 'membrain/c1/r1'])
  for (const entry of [null, { status: 'none' }, { status: 'proposal', proposalId: 'p', text: 'Q' }, { status: 'proposal', proposalId: 'p', text: 'Q', scope: 'agent' }, { status: 'running' }, { status: 'auto', jobId: 'j', text: 'x' },
    { status: 'done', changeId: 'ch' }, { status: 'done', doneText: 'D' }, { status: 'failed' }]) {
    assert.equal(receiptAlreadyDrawn(entry, all, { key: 'c1/r1', conversationId: 'c1', answerId: 'a1' }), false, JSON.stringify(entry))
    assert.deepEqual(draw({ entry }).end, chipView(entry))
  }
  // missing pieces never hide
  assert.equal(receiptAlreadyDrawn({ status: 'receipt', text: 'x' }, null, { key: 'c1/r1' }), false)
  assert.equal(receiptAlreadyDrawn({ status: 'receipt', text: 'x' }, all, {}), false)
  assert.equal(receiptAlreadyDrawn({ status: 'receipt', text: 'x' }, all, { conversationId: 'c1' }), false)
})

test('5: AUTO off: the bridge has no receipts route (404) → receiptFor is null, so no stored key is ever added', async () => {
  let calls = 0
  const controller = createMembrainController({ fetch: async () => { calls++; return { ok: false, status: 404, json: async () => ({}) } }, sleep: async () => {} })
  assert.equal(controller.receiptFor('c1', 'a1'), null)
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve))
  assert.equal(controller.receiptFor('c1', 'a1'), null)
  assert.equal(calls, 1, 'asked once, never again')
  assert.deepEqual(draw({ stored: controller.receiptFor('c1', 'a1'), entry: { status: 'proposal', proposalId: 'p', text: 'Q' } }).end, chipView({ status: 'proposal', proposalId: 'p', text: 'Q' }))
})

test('6: the surface: the never-set capability is gone; the block marks the stored line; the end chip asks what this draw placed', () => {
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.doesNotMatch(surface, /codex\.membrainAutoUi/, 'no read of a value nothing sets')
  const at = text => { const i = surface.indexOf(text); assert.ok(i > 0, text); return i }
  assert.equal(surface.split('membrainLiveDrawn.add(Receipts.storedReceiptKey(message.conversationId, message.answerId))').length, 2)
  assert.match(surface, /if \(receiptBlock && autoReceipt\?\.text && typeof membrainLiveDrawn !== 'undefined'\) membrainLiveDrawn\.add\(/)
  assert.match(surface, /const chip = Membrain\.receiptAlreadyDrawn\(chipEntry, membrainLiveDrawn, \{ key: membrainKey, conversationId: run\.conversationId, answerId: run\.answerId \}\) \? null : quietMemory \? Membrain\.quietChipView\(chipEntry\) : Membrain\.chipView\(chipEntry\);/)
  // order inside one draw: reset → block marks → end chip reads
  assert.ok(at('membrainLiveDrawn = new Set();') < at('membrainLiveDrawn.add(Receipts.storedReceiptKey('))
  assert.ok(at('membrainLiveDrawn.add(Receipts.storedReceiptKey(') < at('Membrain.receiptAlreadyDrawn(chipEntry, membrainLiveDrawn'))
  // no new bridge capability
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(bridge, /membrainAuto:/)
})
