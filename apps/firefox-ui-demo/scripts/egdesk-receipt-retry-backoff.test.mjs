import test from 'node:test'
import assert from 'node:assert/strict'
import * as Ontology from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
import * as ProcedureView from '../overlay/resources/EGDeskProcedureView.sys.mjs'

// Round o FIXP2-4: the receipt controllers wait 5 s after a failed read before asking again (as createMembrainController does). Fake clock, fake fetch, no model.
const ROW = { runId: 'r1', answerId: 'a1', action: 'add', text: 'R1', state: 'recorded' }
function bridge() {
  const state = { fail: true, receiptCalls: 0 }
  const doFetch = async url => {
    if (String(url).includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    state.receiptCalls += 1
    return state.fail ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => ({ receipts: [ROW] }) }
  }
  return { state, doFetch }
}
const settle = () => new Promise(resolve => setImmediate(resolve))
const MAKERS = {
  'board bind': (opts, c) => Ontology.createBoardBindTalkController({ ...opts }),
  'run project': opts => Ontology.createRunProjectTalkController({ ...opts }),
  'board membership': opts => Ontology.createBoardMembershipTalkController({ ...opts }),
  'chat settings': opts => Ontology.createSettingsTalkController({ ...opts }),
}

for (const [name, make] of Object.entries(MAKERS)) {
  test(`${name}: after a failed read, drawing again asks nothing for 5 s, then once; success is kept`, async () => {
    const { state, doFetch } = bridge()
    let clock = 1000; let draws = 0
    const c = make({ fetch: doFetch, now: () => clock, invalidate: () => { draws += 1 } })
    assert.equal(c.receiptFor('t1', 'a1'), null); await settle()
    assert.equal(state.receiptCalls, 1)
    for (const step of [0, 1000, 2000, 1999]) { clock += step; c.receiptFor('t1', 'a1'); await settle() } // every render inside the wait
    assert.equal(state.receiptCalls, 1, 'no new try inside 5 s')
    clock = 1000 + 4999; c.receiptFor('t1', 'a1'); await settle(); assert.equal(state.receiptCalls, 1, '4999 ms is still inside')
    clock = 1000 + 5000; c.receiptFor('t1', 'a1'); c.receiptFor('t1', 'a1'); await settle()
    assert.equal(state.receiptCalls, 2, 'one try at 5 s, however many renders')
    c.receiptFor('t1', 'a1'); clock += 1000; c.receiptFor('t1', 'a1'); await settle()
    assert.equal(state.receiptCalls, 2, 'the second failure starts a new wait')
    clock += 4000; state.fail = false; c.receiptFor('t1', 'a1'); await settle()
    assert.equal(state.receiptCalls, 3)
    assert.equal(c.receiptFor('t1', 'a1')?.text, 'R1'); assert.equal(draws >= 1, true)
    clock += 60000; c.receiptFor('t1', 'a1'); await settle(); assert.equal(state.receiptCalls, 3, 'a read that worked is not asked again')
  })
}

test('procedure: after a failed read, drawing again asks nothing for 5 s, then once; success is kept', async () => {
  let clock = 5000, calls = 0, fail = true, draws = 0
  const c = ProcedureView.createProcedureTalkController({ now: () => clock, invalidate: () => { draws += 1 }, request: async () => { calls += 1; if (fail) throw new Error('down'); return { receipts: [{ runId: 'r1', answerId: 'a1', text: 'R1' }] } } })
  assert.equal(ProcedureView.RECEIPT_RETRY_MS, 5000); assert.equal(Ontology.RECEIPT_RETRY_MS, 5000)
  c.receiptFor('c1', 'a1'); await settle(); assert.equal(calls, 1)
  for (const step of [0, 1000, 3999]) { clock += step; c.receiptFor('c1', 'a1'); await settle() }
  assert.equal(calls, 1)
  clock = 5000 + 5000; c.receiptFor('c1', 'a1'); c.receiptFor('c1', 'a1'); await settle(); assert.equal(calls, 2)
  clock += 4999; c.receiptFor('c1', 'a1'); await settle(); assert.equal(calls, 2)
  fail = false; clock += 1; c.receiptFor('c1', 'a1'); await settle(); assert.equal(calls, 3)
  assert.equal(c.receiptFor('c1', 'a1')?.text, 'R1'); assert.equal(draws, 1)
  clock += 60000; c.receiptFor('c1', 'a1'); await settle(); assert.equal(calls, 3)
})

test('a clock that reads 0 still counts as a failure time (the wait is not skipped)', async () => {
  const { state, doFetch } = bridge()
  const c = Ontology.createBoardBindTalkController({ fetch: doFetch, now: () => 0 })
  c.receiptFor('t1', 'a1'); await settle(); c.receiptFor('t1', 'a1'); await settle()
  assert.equal(state.receiptCalls, 1)
})
