import test from 'node:test'
import assert from 'node:assert/strict'
import { createMembrainController, entryFromPropose, MEMBRAIN_FAIL_TEXT, MEMBRAIN_TEXT, MEMBRAIN_UNSURE_TEXT, placeUnsure, chipView, receiptAlreadyDrawn } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
const result = { status: 'uncertain', unsure: { token: 'opaque', value: 'plan' } }, key = 'c/r', req = { message: '회의', turn: { conversationId: 'c', runId: 'r', answerId: 'a' } }
const el = (tag, props, ...children) => ({ tag, props, children, dataset: { ...props?.data }, events: {}, get firstChild() { return this.children[0] || null }, addEventListener(type, cb) { this.events[type] = cb }, appendChild(n) { this.children.push(n) }, insertBefore(n, ref) { this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, n) } })
function setup({ on = true, expired = false, jobFails = false } = {}) {
  const calls = [], changes = [], headers = { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const c = createMembrainController({ unsureOn: () => on, changed: (...x) => changes.push(x), sleep: async () => {}, fetch: async (url, init) => {
    calls.push({ url, init }); const body = url.startsWith('chrome:') ? headers : url.endsWith('propose') ? result : url.endsWith('keep') ? { auto: true, jobId: 'j', receiptText: 'live' } : url.endsWith('jobs/j') ? { status: jobFails ? 'failed' : 'done', receiptText: 'record', receiptValue: 'value' } : { receipts: [] }
    return { ok: !expired || !url.endsWith('/keep'), json: async () => body }
  } }); return { c, calls, changes }
}
test('off and restored answers have no line, allocation, or actionable entry', async () => {
  for (const [on, watch] of [[false, true], [true, false]]) {
    const { c } = setup({ on }); if (watch) c.watch(key); assert.equal(c.due(key), watch); await c.ensure(key, req)
    assert.deepEqual(c.entry(key), { status: 'none' }); assert.equal(chipView(c.entry(key)), null)
    const block = {}; assert.equal(placeUnsure(null, block, { entry: c.entry(key) }), block)
  }
  assert.deepEqual(entryFromPropose(result), { status: 'none' }); assert.deepEqual(entryFromPropose({ status: 'uncertain' }, true), { status: 'none' })
})
test('click, Enter and Space replace only the live line with an ordinary automatic receipt; concurrent action is ignored', async () => {
  for (const input of ['click', 'Enter', ' ']) {
    const { c, calls, changes } = setup(); c.watch(key); await c.ensure(key, req)
    const stack = el('div'), other = el('div'), block = el('div', {}, other); let task
    placeUnsure(stack, block, { el, entry: c.entry(key), keep: () => { task = c.keep(key, 'c') }, answerId: 'a' })
    assert.equal(block.children.length, 2); const [line] = block.children, [words, link] = line.children
    assert.equal(words.children[0], MEMBRAIN_UNSURE_TEXT.line); assert.equal(link.children[0], MEMBRAIN_UNSURE_TEXT.keep); assert.equal(link.props.role, 'link'); assert.equal(link.props.tabindex, '0'); assert.equal(link.props.class, 'egd-codex-receipt-link')
    const event = { key: input, preventDefault() {}, stopPropagation() {} }; link.events[input === 'click' ? 'click' : 'keydown'](event)
    assert.equal(c.entry(key).status, 'running'); assert.equal(receiptAlreadyDrawn(c.entry(key), new Set(['unsure/'+key]), { key }), true); await Promise.all([task, c.keep(key, 'c')])
    const posted = calls.filter(x => x.url.endsWith('/keep')); assert.equal(posted.length, 1); assert.deepEqual(JSON.parse(posted[0].init.body), { token: 'opaque' }); assert.deepEqual(posted[0].init.headers, calls.find(x => x.url.endsWith('/propose')).init.headers)
    assert.deepEqual(c.entry(key), { status: 'receipt', text: 'record', value: 'value' }); assert.deepEqual(changes, [['recorded', { key, conversationId: 'c' }]])
  }
})
test('expired offers and failed jobs both render the existing failure', async () => {
  for (const options of [{ expired: true }, { jobFails: true }]) {
    const { c } = setup(options); c.watch(key); await c.ensure(key, req); await c.keep(key, 'c'); assert.equal(c.entry(key).status, 'failed')
    const stack = el('div'); const block = placeUnsure(stack, null, { el, entry: c.entry(key), dismiss: () => c.dismiss(key) }); assert.equal(block.firstChild.props.role, 'alert'); block.firstChild.children[1].props.onclick(); assert.equal(c.entry(key).status, 'dismissed')
  }
})

/** What the line under the answer says and offers, by its own parts; press(words) presses one of them. */
function lineOf(c) {
  const [line] = placeUnsure(el('div'), null, { el, entry: c.entry(key), keep: () => { line.task = c.keep(key, 'c') }, dismiss: () => c.dismiss(key), answerId: 'a' }).children, [words, ...rest] = line.children
  return { says: words.children[0], offers: rest.map(n => n.children[0]), focusKeys: rest.map(n => n.dataset.focusKey), press: async (name, event) => { rest.find(n => n.children[0] === name).events[event ? 'keydown' : 'click']({ key: event, preventDefault() {}, stopPropagation() {} }); await line.task } }
}
/** answers: what the bridge says to each press in turn: a body, a status that is not 200, or 'away' (no answer at all). */
function pressed(...answers) {
  const sent = [], c = createMembrainController({ unsureOn: () => true, sleep: async () => {}, fetch: async (url, init) => {
    if (url.startsWith('chrome:')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    if (url.includes('/jobs/')) return { ok: true, json: async () => (url.endsWith('good') ? { status: 'done', receiptText: 'record' } : { status: 'failed', retry: url.endsWith('again') }) }
    if (!url.endsWith('/keep')) return { ok: true, json: async () => (url.endsWith('/propose') ? result : { receipts: [] }) }
    sent.push(JSON.parse(init.body).token); const said = answers.shift()
    if (said === 'away') throw new TypeError('network')
    return typeof said === 'number' ? { ok: false, status: said } : { ok: true, json: async () => said }
  } })
  c.watch(key); return { c, sent, start: () => c.ensure(key, req) }
}
const job = jobId => ({ auto: true, jobId, receiptText: 'live' })
test('a record that failed can be pressed again on the same line, and the second press keeps it', async () => {
  for (const first of [job('again'), { status: 'failed', retry: true }, 'away', 400]) {
    const { c, sent, start } = pressed(first, job('good')); await start(); await lineOf(c).press('기록하기')
    const failed = lineOf(c); assert.equal(failed.says, MEMBRAIN_TEXT.failed); assert.deepEqual(failed.offers, ['닫기', '기록하기'], 'the words say to try again, and the line has what to press')
    await failed.press('기록하기', 'Enter'); assert.deepEqual(sent, ['opaque', 'opaque']); assert.deepEqual(c.entry(key), { status: 'receipt', text: 'record' })
  }
})
test('what can no longer be kept does not say to try again: it says so and can be put away', async () => {
  for (const last of [404, 403, 409, { status: 'failed' }, job('over')]) {
    const { c, sent, start } = pressed(last); await start(); await lineOf(c).press('기록하기')
    const failed = lineOf(c); assert.equal(failed.says, MEMBRAIN_FAIL_TEXT.line); assert.doesNotMatch(failed.says, /다시 시도/); assert.deepEqual(failed.offers, ['닫기'])
    assert.equal(chipView(c.entry(key)).text, MEMBRAIN_FAIL_TEXT.line); await c.keep(key, 'c'); assert.equal(sent.length, 1)
  }
  assert.equal(chipView({ status: 'failed' }).text, MEMBRAIN_TEXT.failed, 'a failed confirmation says what it said')
})
test('the keys stay on 기록하기 when the conversation is drawn anew', async () => {
  const { c, start } = pressed({ status: 'failed', retry: true }); await start()
  const [mark] = lineOf(c).focusKeys; assert.ok(mark?.includes('a')); await lineOf(c).press('기록하기', ' '); assert.deepEqual(lineOf(c).focusKeys, [undefined, mark])
})
test('while it is being kept the keys wait on that line, and are on 기록하기 again when it failed; a key still held down does not press it again', async () => {
  const marks = c => { const [line] = placeUnsure(el('div'), null, { el, entry: c.entry(key), keep() {}, answerId: 'a' }).children; return [line, ...line.children].filter(n => n.dataset.focusKey).map(n => [n === line ? 'line' : n.children[0], n.dataset.focusKey, n.props.tabindex]) }
  const { c, sent, start } = pressed('away'); await start(); const [[, mark]] = marks(c)
  const keeping = c.keep(key, 'c'); assert.equal(c.entry(key).status, 'running'); assert.deepEqual(marks(c), [['line', mark, '-1']], 'one place only, and not one that Tab stops at')
  await keeping; assert.deepEqual(marks(c), [['기록하기', mark, '0']])
  const block = placeUnsure(el('div'), null, { el, entry: c.entry(key), keep: () => c.keep(key, 'c'), answerId: 'a' }), link = block.children[0].children.at(-1)
  for (const held of ['Enter', ' ']) link.events.keydown({ key: held, repeat: true, preventDefault() {}, stopPropagation() {} })
  assert.deepEqual([sent.length, c.entry(key).status], [1, 'failed'])
})

import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url'
const appDir = fileURLToPath(new URL('../', import.meta.url))
function at(commit, file) {
  try { return execGitSyncCached(['show', `${commit}:./${file}`], { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20 }) } catch { return null }
}
function slice(source, from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start); assert.ok(start >= 0 && end > start, from); return source.slice(start, end)
}
test('off identity: pinned lane vs base, original entry mapping, drawing and proposal questions', t => {
  const files = ['overlay/resources/EGDeskMembrainOntology.sys.mjs', 'overlay/JS/eg-desk-surface.uc.js', 'helper/egdesk-membrain-ontology.mjs']
  const [before, after] = ['55536602', 'fc4c061e'].map(hash => files.map(file => at(hash, file)))
  if ([...before, ...after].includes(null)) return t.skip('lane or base missing in this checkout')
  const mapping = text => slice(text, 'result?.auto === true && result.jobId', '/** The chip')
  assert.equal(mapping(after[0]), mapping(before[0])); assert.match(after[0], /entryFromPropose = \(result, unsure = false\) => \(unsure === true/)
  const drawing = text => slice(text, 'export function receiptLines(', '\n}\n') + slice(text, 'export function placeReceipts(', '\n}\n')
  assert.equal(drawing(after[0]), drawing(before[0]))
  const surface = text => slice(text, 'const autoReceipt = message.role', '// Flag EGDESK_BOARD_BIND_BY_TALK: the quiet receipt').split('\n').filter(line => !line.includes('typeof drawMembrainUnsure')).join('\n')
  assert.equal(surface(after[1]), surface(before[1])); assert.match(after[1], /if \(!membrainUnsureOn\(\) \|\| !controller \|\| !key\) return block;/)
  const proposeBase = text => slice(text, '  async function proposeBase(', '\n  async function proposeOne(')
  assert.equal(proposeBase(after[2]), proposeBase(before[2])); assert.match(after[2], /auto = false, unsure = false/)
})
