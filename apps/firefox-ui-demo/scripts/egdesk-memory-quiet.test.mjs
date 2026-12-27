import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { runInNewContext } from 'node:vm'
import * as memory from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

const root = new URL('../', import.meta.url), file = 'overlay/JS/eg-desk-surface.uc.js'
const source = readFileSync(new URL(file, root), 'utf8')
function slice(s, start, stop) {
  const a = s.indexOf(start), b = s.indexOf(stop, a + start.length)
  assert.ok(a >= 0 && b > a, start); return s.slice(a, b)
}
const section = name => slice(source, `// EGD-DESIGN-V9-${name}-JS-BEGIN`, `// EGD-DESIGN-V9-${name}-JS-END`)
const el = (tag, props = {}, ...children) => ({ tag, props, children, dataset: props.data || {}, get firstChild() { return children[0] },
  appendChild(n) { children.push(n) }, insertBefore(n) { children.unshift(n) }, addEventListener() {} })
const drawSource = slice(source, 'const autoReceipt =', '// Flag EGDESK_BOARD_BIND_BY_TALK: the quiet receipt')
const chipSource = slice(source, 'if (codex.membrainOntologyUi === true && run)', 'if (codex.boardBindTalkUi === true && run')
function fixture(flag, advanced, kind) {
  const prefs = new Map(), calls = []; let redraws = 0
  if (advanced) prefs.set('egdesk.showMemoryRecords', true)
  const state = { codex: { membrainOntologyUi: true, membrainFailLineUi: true, membrainUnsureUi: true, chatSettingsTalkUi: true } }
  const run = { runId: 'r', answerId: 'a', conversationId: 'c', status: 'completed' }, message = { ...run, role: 'assistant' }
  const controller = { entry: () => ({ status: kind, text: 'live' }), receiptFor: (...args) => { calls.push(['receiptFor', ...args]); return kind === 'stored' ? { text: 'replaced', value: 'new' } : null },
    due: () => true, watch: k => calls.push(['watch', k]), ensure: (k, b) => calls.push(['ensure', k, b]) }
  const ctx = { state, codex: state.codex, servicesRef: () => ({ prefs: { getBoolPref: (k,d) => prefs.get(k) ?? d, prefHasUserValue: k => prefs.has(k), clearUserPref: k => prefs.delete(k), setBoolPref: (k,v) => prefs.set(k,v) } }),
    el, run, message, activeThread: { messages: [message] }, messageStack: el('div'), conversation: el('div'), messages: el('div'), messageLine: el('div'), answerFold: null,
    membrainChat: controller, membrainController: () => controller, membrainModule: () => ({ ...memory, proposeRequest: () => ({ turn: run }), chipView: () => ({ text: 'live', buttons: [{ id: 'confirm', label: 'ok' }] }), quietChipView: () => ({ text: 'live', buttons: [{ id: 'confirm', label: 'ok' }] }) }),
    settingsTalkChat: { receiptFor: () => ({ text: 'setting' }) }, membrainLiveDrawn: new Set(), messageRunKey: 'k', lastAnswerOfRun: new Map([['k', 'm']]), runsByKey: new Map([['k', run]]), flag, redraw: () => redraws++ }
  message.id = 'm'
  runInNewContext([section('MEMQUIET'), section('MBFAIL'), section('MBUNSURE'), `Object.assign(codex, bridgeMemoryQuietField({ capabilities: {memoryQuiet: flag} }, redraw)); const quietMemory = memoryQuiet(codex);`].join('\n'), ctx)
  return { ctx, calls, prefs, redraws: () => redraws }
}
for (const [flag, advanced, quiet] of [[true,false,true],[true,true,false],[false,false,false]]) {
  test(`surface: flag=${flag}, advanced=${advanced}: receipts, failure, unsure and live proposal`, () => {
    for (const [kind, id] of [['stored','chat-membrain-receipt'],['receipt','chat-membrain-receipt'],['autoFailed','chat-membrain-fail-line'],['unsure','chat-membrain-unsure']]) {
      const { ctx, calls } = fixture(flag,advanced,kind)
      const block = runInNewContext(drawSource+'\nreceiptBlock', ctx)
      const ids = block.children.map(n => n.dataset.testid)
      assert.ok(ids.includes('chat-settings-talk-receipt')); assert.ok(ids.includes(id), 'a record line stays under its answer in both forms')
      if (kind === 'stored') assert.equal(block.children[0].dataset.receiptValue,'true')
      if (kind === 'unsure') assert.ok(block.firstChild.children.some(n => n.props?.role === 'link'))
      ctx.run.status = 'running'; ctx.membrainLiveDrawn.clear(); runInNewContext(chipSource,ctx)
      assert.deepEqual(calls.map(c => c[0]), ['receiptFor','watch','ensure']); assert.deepEqual(calls[0], ['receiptFor','c','a']); assert.deepEqual(calls[2], ['ensure','c/r',{turn:ctx.run}]); // The question itself is never hidden: quiet, it stands in the log instead of over the input.
      const holder = quiet ? ctx.messages : ctx.conversation; assert.equal(ctx.conversation.children.length + ctx.messages.children.length, 1)
      assert.equal(holder.firstChild.children[1].dataset.testid,'chat-membrain-ontology-confirm')
    }
  })
}
test('advanced control persists only the opted-in boolean, is absent with capability off', () => {
  const f = fixture(true,false,'none'), setting = () => runInNewContext('memoryQuietSetting()[0].firstChild', f.ctx)
  assert.equal(setting().props.checked,false)
  for (const checked of [true,false]) { setting().props.onchange({currentTarget:{checked}}); assert.equal(setting().props.checked,checked); assert.equal(f.prefs.size,Number(checked)) }
  assert.equal(f.redraws(),2); assert.equal(runInNewContext('memoryQuietSetting().length',fixture(false,true,'none').ctx),0)
})
test('actor, evidence header/panel, the used-memory mark and memory-only wait use the common guarded policy; hooks visible', () => {
  assert.match(section('RCPTACTOR'), /if \(typeof memoryQuiet === 'function' && memoryQuiet\(state.codex\)\) return null;[\s\S]*placeReceiptActor/)
  assert.match(source,/!quietMemory && codexBridge.canOpenMemoryEvidence\?\.\(activeThread\)/)
  assert.match(source,/if \(quietMemory\) codexBridge.closeMemoryEvidence\?\.\(body\)/)
  assert.match(source,/codexBridge.readMemoryUsed\?\.\(thread.id, message.answerId\);\s*if \(typeof memoryQuiet === 'function' && memoryQuiet\(state.codex\)\) return false;/)
  // EGDESK_MEMORY_USED_FACTS: that an answer was given something from the memory is said in words also while the memory drawings are quiet
  assert.match(source,/if \(inWords\) memUsedLine\(meta, message, thread\);[\s\S]*?codexBridge.readMemoryUsed\?\./)
  assert.match(section('LONGTASK'),/!\(typeof memoryQuiet === 'function' && memoryQuiet\(codex\)\) && codex\?\.membrainOntologyUi/)
  assert.match(source,/^  function memoryQuiet\(codex\)/m); assert.equal((source.match(/bridgeMemoryQuietField\(bridgeState, emit\)/g)||[]).length,2)
})
test('flag off: pinned lane compared to base outside only its own screen guards', t => {
  const git = args => execGitSyncCached(args, { cwd:root, encoding:'utf8', stdio:['ignore','pipe','ignore'], maxBuffer:32<<20 })
  const base='948bcf63', lane='5bf1dac9'; try { for(const h of [base,lane]) git(['cat-file','-e',`${h}^{commit}`]) } catch { return t.skip('pinned history unavailable') }
  const at = (h,f) => git(['show',`${h}:./${f}`]); const erase = s => s.replace(/^  \/\/ EGD-DESIGN-V9-MEMQUIET-JS-BEGIN[\s\S]*?^  \/\/ EGD-DESIGN-V9-MEMQUIET-JS-END\n\n/m,'').split('\n').filter(l => !/typeof (?:bridgeMemoryQuietField|memoryQuietSetting|syncMemoryQuietSetting) ===|const quietMemory =|if \(quietMemory\) codexBridge.closeMemoryEvidence|if \(typeof memoryQuiet === 'function' && memoryQuiet\(state.codex\)\) return/.test(l)).join('\n').replace('membrain: quietMemory ? null : autoReceipt, talk: talkReceipt, liveMembrain: quietMemory ? null : liveMembrain, liveTalk','membrain: autoReceipt, talk: talkReceipt, liveMembrain, liveTalk').replaceAll('!quietMemory && ','').replaceAll("!(typeof memoryQuiet === 'function' && memoryQuiet(codex)) && ",'')
  assert.equal(erase(at(lane,file)),at(base,file)); for(const f of ['helper/codex-bridge-server.mjs','helper/egdesk-real-engine-check.mjs']) assert.equal(at(lane,f).split('\n').filter(l=>!l.includes('EGDESK_MEMORY_QUIET')).join('\n'),at(base,f))
})
test('what is recorded carries only its undo; a question can be refused and a failure put away', () => {
  const ids = entry => memory.quietChipView(entry)?.buttons.map(b => `${b.id}:${b.label}`) || null
  assert.deepEqual(ids({ status: 'proposal', text: 't' }), ['confirm:확인', 'dismiss:아니요'])
  assert.deepEqual(ids({ status: 'proposal', text: 't', scope: 'agent' }), ['confirm:확인', 'promote:공통으로 올리기', 'dismiss:아니요'])
  assert.deepEqual(ids({ status: 'done', changeId: 'c' }), ['undo:되돌리기']); assert.deepEqual(ids({ status: 'done' }), [])
  assert.deepEqual(ids({ status: 'failed' }), ['dismiss:닫기']); assert.deepEqual(ids({ status: 'receipt', text: 't' }), [])
  for (const status of ['running', 'none', 'dismissed', 'unsure']) assert.equal(memory.quietChipView({ status })?.text, memory.chipView({ status })?.text)
})
test('the one line carries its own undo, only while there is something to undo', () => {
  const line = { ...el('div', { data: { testid: 'chat-membrain-receipt', state: 'recorded' } }) }, block = el('div', {}, line); let undone = 0
  const undo = () => undone++, stored = { state: 'recorded', changeId: 'c1' }
  const button = memory.placeReceiptUndo(block, stored, { el, undo })
  assert.equal(button.children[0], memory.MEMBRAIN_TEXT.undo); button.props.onclick({ stopPropagation() {} }); assert.equal(undone, 1)
  for (const other of [{ state: 'reverted', changeId: 'c1' }, { state: 'question', changeId: 'c1' }, { state: 'recorded' }, null]) assert.equal(memory.placeReceiptUndo(block, other, { el, undo }), null)
  memory.placeReceiptUndo(block, { ...stored, undoFailed: true }, { el, undo }); assert.ok(line.children.some(n => n.props?.role === 'alert'), 'a failed undo says so')
})
test('undo goes by the same revert route, once, and a refusal keeps the record', async () => {
  for (const answer of ['reverted', 'refused']) {
    const calls = []; let state = 'recorded'
    const c = memory.createMembrainController({ fetch: async (url, options = {}) => {
      calls.push(url); let body = { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
      if (url.includes('/receipts?')) body = { receipts: [{ answerId: 'a', state, text: '적어 둔 말', changeId: 'c1' }] }
      if (url.endsWith('/revert')) { assert.equal(options.body, '{"changeId":"c1"}'); if (answer === 'reverted') state = 'reverted'; body = { status: answer } }
      return { ok: true, status: 200, json: async () => body } } })
    await c.loadReceipts('c'); const row = c.receiptFor('c', 'a'); assert.equal(row?.state, 'recorded')
    await Promise.all([c.undoReceipt('c', 'a'), c.undoReceipt('c', 'a')])
    assert.equal(calls.filter(p => p.endsWith('/revert')).length, 1, 'a clumsy double press undoes once')
    assert.equal(c.receiptFor('c', 'a').state, answer === 'reverted' ? 'reverted' : 'recorded'); assert.equal(!!c.receiptFor('c', 'a').undoFailed, answer !== 'reverted')
  }
})
test('EGDESK_MEMORY_QUIET is on unless it is turned off', () => {
  assert.match(readFileSync(new URL('helper/codex-bridge-server.mjs', root), 'utf8'), /isDefaultOnFlag\(process\.env\.EGDESK_MEMORY_QUIET\) \? \{ memoryQuiet: true \} : \{\}/)
})
