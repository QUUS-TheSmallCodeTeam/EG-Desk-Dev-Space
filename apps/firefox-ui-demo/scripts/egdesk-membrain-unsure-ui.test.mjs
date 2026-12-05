import test from 'node:test'
import assert from 'node:assert/strict'
import { createMembrainController, entryFromPropose, MEMBRAIN_UNSURE_TEXT, placeUnsure, chipView, receiptAlreadyDrawn } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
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
