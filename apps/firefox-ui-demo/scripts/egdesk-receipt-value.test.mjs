// Round p batch 5 lane RCPTVALUE (philosophy P15, P17; flag EGDESK_RECEIPT_VALUE, capability receiptValue, default off). The MemBrain receipt under an answer adds the
// fact's own value (else its label, cut short) so a person can tell WHAT was recorded; the replace receipt shows the NEW value. Read at receipt time from the change-log row.
// Holds: (1) recordValue: value preferred over label, truncation with the ellipsis, nothing when the line already shows it; (2) the bridge's receipts and finished job carry
// value only with the flag, flag off: no key; (3) the replace line shows the new value; (4) the drawn line is one line "<text> · <value>", no new words, link and actor face
// untouched; (5) capability only while on; (6) flag off identity vs base via git show of the lane commit.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { createMembrainOntology } from '../helper/egdesk-membrain-ontology.mjs'
import { MEMBRAIN_AUTO_TEXT, RECEIPT_VALUE_SHOWN_CHARS, recordSummary, recordValue } from '../helper/egdesk-membrain-auto.mjs'
import { conflictReceiptText } from '../helper/egdesk-membrain-conflict.mjs'
import { RECEIPT_VALUE_MARK, placeReceipts, receiptLines, linkReceipt } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8')
const SAID = '참고로 회사 서버 메모리는 32GB야.'
const fact = (id, label, about, value) => ({ collection: 'nodes', key: id, record: { id, label, type: 'fact', about, ...(value === undefined ? {} : { value }) } })
// like a real automatic record: the stored value is the person's own message (its hash is kept), so the line shows the name tag and not the words
const sha = v => createHash('sha256').update(String(v)).digest('hex')
const rowOf = (value, { label = 'RAM · 사실', conflict } = {}) => ({ kind: 'fact_note', provenance: { auto: true, messageHash: sha(value), judged: { kind: 'fact', thing: 'listed' }, ...(conflict ? { conflict } : {}) }, added: [{ collection: 'nodes', key: 't1', record: { id: 't1', label: 'RAM', type: 'concept_handle' } }, fact('f1', label, 't1', value)] })

test('1: recordValue: the value is preferred over the label; label when no value; cut with the ellipsis; nothing the line already shows', () => {
  assert.equal(recordValue(rowOf(SAID)), SAID)
  assert.equal(recordValue(rowOf(undefined, { label: 'RAM · 사실' })), 'RAM · 사실')
  assert.equal(recordValue(rowOf('   ', { label: '라벨' })), '라벨')
  const long = '가'.repeat(RECEIPT_VALUE_SHOWN_CHARS + 10)
  const cut = recordValue(rowOf(long)); assert.equal(cut.length, RECEIPT_VALUE_SHOWN_CHARS); assert.ok(cut.endsWith('…')); assert.ok(long.startsWith(cut.slice(0, -1)))
  assert.equal(recordValue(rowOf('줄   바꿈\n있음')), '줄 바꿈 있음')
  assert.equal(recordValue(rowOf('RAM · 사실'), { summary: 'RAM · 사실' }), '')
  for (const row of [null, {}, { kind: 'create_plan', added: [fact('f', 'L', 't', 'v')] }, { kind: 'fact_note', added: [] }, { kind: 'fact_note', added: [{ collection: 'nodes', record: { type: 'concept_handle', label: 'x' } }] }]) assert.equal(recordValue(row), '')
})

test('2: replace: the line shows the NEW value (the row\'s own fact), the verb unchanged; the two receipts now differ by value, not only by verb', () => {
  const first = rowOf('참고로 회사 서버 메모리는 32GB야.'), second = rowOf('아니, 회사 서버 메모리는 64GB로 바꿨어.', { conflict: 'replace' })
  const lineOf = row => { const s = recordSummary(row, { hash: sha }), v = recordValue(row, { summary: s }); return { text: conflictReceiptText(row, s) ?? MEMBRAIN_AUTO_TEXT.recorded(s), value: v } }
  const a = receiptLines({ membrain: { state: 'recorded', ...lineOf(first) } })[0].text, b = receiptLines({ membrain: { state: 'recorded', ...lineOf(second) } })[0].text
  assert.equal(a, `기억 지도에 기록했습니다: RAM · 사실${RECEIPT_VALUE_MARK}참고로 회사 서버 메모리는 32GB야.`)
  assert.ok(b.startsWith('새 값으로 바꿔 기록했습니다: RAM · 사실 · ')); assert.ok(b.includes('64GB'))
  assert.equal(b.includes('32GB'), false)
})

// ---- the real path (a real store in a temp directory) ----
const seed = () => JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
function conceptsOnly() {
  const g = seed(); const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id)); const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []; g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = value => ({ type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }, { value: '__other', probability: 0.02 }] })
const client = { decide: async request => { const answers = Object.create(null); for (const q of request.questions) { const values = q.choices.map(c => c.value)
  answers[q.name] = q.name === 'membrain_fact_kind' ? choice('fact') : q.name === 'membrain_fact_target' ? choice('목록에 없음') : q.name === 'membrain_fact_new_thing' ? choice('real') : q.name === 'membrain_fact_things' ? choice('one') : q.name === 'membrain_guide' ? choice('other') : q.name === 'statement' ? choice('neither') : choice(values.find(v => v === 'no listed plan') ?? values[0]) }
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } }
function fixture(t, receiptValue) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-receipt-value-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') }); store.importGraph(conceptsOnly())
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const m = createMembrainOntology({ enabled: () => true, factsEnabled: () => true, newThing: () => true, auto: () => true, ...(receiptValue === undefined ? {} : { receiptValue: () => receiptValue }), store: () => store, client, writeText: async () => 'RAM' })
  return { m, store }
}
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job') }
const turn = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }

test('3: bridge: value only with the flag (job and receipts route); flag off or absent: no key, text and detail exactly as before; a reverted record has none', async t => {
  const on = fixture(t, true)
  const job = await waitJob(on.m, (await on.m.propose({ message: SAID, turn })).jobId)
  assert.equal(job.status, 'done'); assert.equal(job.receiptValue, SAID)
  const [row] = (await on.m.receipts({ conversationId: 'c1' })).receipts
  assert.equal(row.value, SAID); assert.ok(row.target); assert.ok(row.detail.includes(SAID))
  on.store.revertChange(row.changeId, { provenance: { source: 't' } })
  const [undone] = (await on.m.receipts({ conversationId: 'c1' })).receipts; assert.equal(undone.state, 'reverted'); assert.equal('value' in undone, false)
  const withFlag = { text: row.text, detail: row.detail }
  for (const flag of [false, undefined]) {
    const off = fixture(t, flag)
    const j = await waitJob(off.m, (await off.m.propose({ message: SAID, turn })).jobId)
    const [r] = (await off.m.receipts({ conversationId: 'c1' })).receipts
    assert.equal('receiptValue' in j, false); assert.equal('value' in r, false)
    assert.equal(r.text, withFlag.text); assert.equal(r.detail, withFlag.detail)
  }
})

test('4: the drawn line: one line "<text> · <value>"; absent value = the exact old line; the link, the title and the actor face are untouched', () => {
  const el = (tag, props = {}, ...children) => ({ tag, props, children })
  const stack = () => ({ firstChild: null, insertBefore(node) { node.parentNode = this } })
  const stored = { state: 'recorded', text: '온톨로지에 기록했어요: RAM · 사실', changeId: 'c', detail: `RAM: ${SAID}` }
  assert.deepEqual(receiptLines({ membrain: stored }), [{ testid: 'chat-membrain-receipt', text: stored.text, state: 'recorded', detail: stored.detail }])
  const [line] = receiptLines({ membrain: { ...stored, value: SAID } })
  assert.equal(line.text, `${stored.text}${RECEIPT_VALUE_MARK}${SAID}`); assert.equal(line.text.includes('\n'), false); assert.equal(line.detail, stored.detail)
  assert.equal(RECEIPT_VALUE_MARK, ' · ')
  assert.equal(receiptLines({ liveMembrain: { status: 'receipt', text: 'T', value: 'V' } })[0].text, 'T · V')
  // no new words: every character added to the line is the stored text, the line's own separator and the fact's own value
  assert.equal(line.text.replace(stored.text, '').replace(RECEIPT_VALUE_MARK, '').replace(SAID, ''), '')
  const block = placeReceipts(stack(), [line], { el, answerId: 'a1' })
  assert.equal(block.children[0].props.title, stored.detail); assert.equal(block.children[0].children[0].children[0], line.text)
  assert.equal(typeof linkReceipt, 'function')
})

test('5: capability receiptValue is listed only while the flag is on; off-path list and the real engine check name the flag', () => {
  const bridge = read('helper/codex-bridge-server.mjs')
  const caps = bridge.split('\n').filter(l => l.includes('receiptValue: true'))
  assert.equal(caps.length, 1); assert.match(caps[0].trim(), /^\.\.\.\(process\.env\.EGDESK_RECEIPT_VALUE === 'on' \? \{ receiptValue: true \} : \{\}\),$/)
  assert.equal(bridge.split('EGDESK_RECEIPT_VALUE').length - 1, 3)
  assert.match(read('helper/egdesk-real-engine-check.mjs'), /'EGDESK_RECEIPT_VALUE',/)
  assert.equal(/EGDESK_RECEIPT_VALUE/.test(read('overlay/JS/eg-desk-surface.uc.js')), false)
})

// ---- flag off: the lane commit equals base 772f5aab outside the lane's own lines (git show, never the working tree) ----
const BASE = '772f5aab', LANE = 'lane/p5-rcptvalue'
const show = (ref, rel) => { try { return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 }) } catch { return null } }
const has = ref => { try { execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: ROOT, stdio: 'ignore' }); return true } catch { return false } }
const INSERTED = {
  'helper/egdesk-membrain-ontology.mjs': [' recordValue,', ', receiptValue = false', /^.*lane RCPTVALUE \(EGDESK_RECEIPT_VALUE.*\n/m, /^      let shownValue = '' \/\/ lane RCPTVALUE\n/m, /; if \(receiptValueOn\(\) && !row\.revertedAt\) shownValue = recordValue\(row, \{ summary: line \}\)/, /, \.\.\.\(shownValue \? \{ receiptValue: shownValue \} : \{\}\)/, /, \.\.\.\(shownValue \? \{ value: shownValue \} : \{\}\)/, /, \.\.\.\(job\.receiptValue \? \{ receiptValue: job\.receiptValue \} : \{\}\)/, /^      const shownValue = receiptValueOn.*\n/m],
  'helper/codex-bridge-server.mjs': [", receiptValue: () => process.env.EGDESK_RECEIPT_VALUE === 'on'", /^        \/\/ Flag EGDESK_RECEIPT_VALUE.*\n.*receiptValue: true.*\n/m],
  'helper/egdesk-real-engine-check.mjs': [/^           'EGDESK_RECEIPT_VALUE'.*\n/m],
  'helper/egdesk-membrain-auto.mjs': [/\/\/ Lane RCPTVALUE \(flag[\s\S]*?\n}\n\n(?=\/\*\* The record as the decision model reads it)/],
  'overlay/resources/EGDeskMembrainOntology.sys.mjs': [/\nexport const RECEIPT_VALUE_MARK.*/, /, \.\.\.\(typeof row\.value === 'string' && row\.value \? \{ value: row\.value \} : \{\}\)/, /, \.\.\.\(typeof job\.receiptValue === 'string' && job\.receiptValue \? \{ value: job\.receiptValue \} : \{\}\)/, /^  \/\/ lane RCPTVALUE \(flag EGDESK_RECEIPT_VALUE\).*\n/m],
}
test('6: flag off identity: the lane commit minus its own inserted pieces is the base file (git show of both commits)', t => {
  if (!has(BASE) || !has(LANE)) return t.skip('base or lane commit not in this checkout')
  for (const [rel, pieces] of Object.entries(INSERTED)) {
    let lane = show(LANE, rel); const base = show(BASE, rel)
    assert.ok(lane && base, rel)
    for (const piece of pieces) { assert.ok(typeof piece === 'string' ? lane.includes(piece) : piece.test(lane), `${rel}: ${String(piece).slice(0, 50)}`); lane = lane.replace(piece, '') }
    // the one rewritten expression in the client line builder: the text field is plain found.text without a value
    if (rel.endsWith('EGDeskMembrainOntology.sys.mjs')) lane = lane.replace("text: typeof found.value === 'string' && found.value ? found.text + RECEIPT_VALUE_MARK + found.value : found.text,", 'text: found.text,')
    assert.equal(lane, base, `${rel} differs from base outside the lane's own lines`)
  }
  assert.equal(show(LANE, 'overlay/JS/eg-desk-surface.uc.js'), show(BASE, 'overlay/JS/eg-desk-surface.uc.js'))
  assert.equal(show(LANE, 'overlay/CSS/eg-desk-surface.uc.css'), show(BASE, 'overlay/CSS/eg-desk-surface.uc.css'))
})

test('7: hygiene: the lane\'s added text has no em dash and no home path', () => {
  for (const rel of ['helper/egdesk-membrain-auto.mjs', 'overlay/resources/EGDeskMembrainOntology.sys.mjs', 'scripts/egdesk-receipt-value.test.mjs']) {
    const added = read(rel).split('\n').filter(l => /RCPTVALUE|RECEIPT_VALUE|recordValue|receiptValue/.test(l))
    for (const l of added) { assert.equal(l.includes('\u2014') && !/doesNotMatch/.test(l), false); assert.equal(l.includes('/Users/' + 'minsoocha'), false) }
  }
})
