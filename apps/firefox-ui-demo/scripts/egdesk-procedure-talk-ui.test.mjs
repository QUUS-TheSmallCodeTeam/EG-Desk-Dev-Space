// Flag EGDESK_PROCEDURE_BY_TALK (capability procedureByTalk, default off): the surface's wiring, read as text (no window).
// Everything the flag adds on the screen sits behind codex.procedureTalkUi === true (or talkRest, which is false without it), draws with existing classes only (no new CSS),
// and with the flag's lines taken out the surface script is byte for byte the base one (the commit before this lane).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url'

const BASE_COMMIT = '7259d591' // merge into int/n: the base is int/n right before this lane was merged (the other round n lanes changed the same file), was 63ab6b48
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const js = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
const slice = (from, to) => js.slice(js.indexOf(from), js.indexOf(to, js.indexOf(from)))

test('state: the capability needs browserProcedures too; no key is added while it is absent; both state updates carry it', () => {
  assert.match(js, /function bridgeProcedureTalkField\(bridgeState\) \{\n    const on = ProcedureView\.procedureTalkEnabled\(bridgeState\);\n    return on \|\| state\.codex\?\.procedureTalkUi !== undefined \? \{ procedureTalkUi: on \} : \{\};\n  \} \/\//)
  assert.equal(js.split('...bridgeProcedureTalkField(bridgeState),').length - 1, 2)
})

test('panel: "편집" and the step list of a new save rest behind "고급"; talkRest is false without the capability', () => {
  const panel = slice('function renderProcedurePanel()', 'function renderCodexActivityPanel()')
  assert.match(panel, /const talkRest = state\.codex\?\.procedureTalkUi === true && ui\.advanced !== true;/)
  assert.ok(panel.indexOf('const talkRest') < panel.indexOf('talkRest ?'), 'declared before it is read (no TDZ)')
  assert.match(panel, /talkRest \? null : el\('button', \{ type: 'button', class: 'egd-proc-btn', data: \{ testid: 'procedure-edit' \}/)
  assert.match(panel, /talkRest && ui\.isNew \? null : el\('ol', \{ class: 'egd-proc-steps' \}/)
  assert.equal(panel.split("testid: 'procedure-advanced'").length - 1, 2)
  assert.equal(panel.split('ProcedureView.TALK_COPY.advanced)').length - 1, 2, 'the word comes from the one copy object')
  assert.doesNotMatch(panel, /'고급'/)
})

test('chat: the asker, the receipt and the question are drawn only with the capability, with existing classes, after their values are declared', () => {
  const block = slice("if (codex.procedureTalkUi === true && run && typeof procedureTalkChat !== 'undefined') {", '// CHAT-06 Await: the task list line sits right under the run state.')
  assert.ok(block.length > 200)
  assert.match(block, /codexBridge\.procedureTalkRequest\(path, init\)/)
  assert.match(block, /testid: 'chat-procedure-talk-receipt'/); assert.match(block, /testid: 'chat-procedure-talk-ask'/)
  assert.doesNotMatch(block.split("procTalkEntry?.status === 'receipt'")[1].split('\n')[0], /el\('button'/, 'a receipt has no button')
  for (const cls of block.match(/class: '([^']+)'/g)) assert.match(cls, /egd-codex-run-status|egd-codex-chip/)
  assert.doesNotMatch(block, /[가-힣]/, 'no person-facing word is written here')
  assert.ok(js.indexOf('let procedureTalkChat = null;') < js.indexOf('procedureTalkChat.receiptFor(message.conversationId'))
  assert.match(js, /procedureTalkRequest\(path, options\) \{ return state\.codex\.procedureTalkUi === true && typeof path === 'string' && path\.startsWith\('\/v1\/procedures\/talk'\) \? fetchJson\(path, options\) : Promise\.reject\(new Error\('off'\)\); \},/)
})

// Round n (Main): later default-off lanes keep changing this same file, so the byte check is made on the lane's own screen commit against the lane's base
// (static: it proves the lane added only gated lines when it was made). Off behaviour of the merged tree is covered by the other tests here and the gate.
const LANE_COMMIT = '92c14904', LANE_BASE = '63ab6b48'
test('off: with the lane\'s lines taken out the surface script is the base script, and the stylesheet is untouched', t => {
  let base, baseCss, root, laneJs, laneCss
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: appDir, encoding: 'utf8' }).trim()
    const rel = path.relative(root, appDir)
    const show = (commit, file) => execGitSyncCached(['show', `${commit}:${rel}/${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
    base = show(LANE_BASE, 'overlay/JS/eg-desk-surface.uc.js'); baseCss = show(LANE_BASE, 'overlay/CSS/eg-desk-surface.uc.css')
    laneJs = show(LANE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'); laneCss = show(LANE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
  } catch { t.skip('git or the lane commits are not available'); return }
  const js = laneJs
  // 12-01: the lines of a later default-off lane on the same file (EGDESK_BOARD_MEMBERSHIP_BY_TALK, every line of it carries one of these names) are taken out first;
  // helper/egdesk-board-membership-talk.test.mjs proves that lane's own off identity against its base.
  const laterLane = /EGDESK_BOARD_MEMBERSHIP_BY_TALK|[bB]oardMembershipTalk|memberTalk|membershipTalk/
  const jsLines = js.split('\n').filter(line => !laterLane.test(line))
  const added = jsLines.filter(line => /[pP]rocedureTalk|procTalk|talkRest|procReceipt|EGDESK_PROCEDURE_BY_TALK|TALK_COPY|Without the capability no key is added|Removing a confirmed step \(submit, payment, delete\)/.test(line))
  // the four lines that were changed in place (a condition put in front) are compared with the condition taken out
  const undo = line => line.replace('talkRest ? null : el(', 'el(').replace('talkRest && ui.isNew ? null : el(', 'el(')
  const kept = jsLines.filter(line => !added.includes(line) || /^\s+talkRest (&& ui\.isNew )?\? null : el\('(button|div|ol)'/.test(line)).map(undo)
  const cancel = "onclick: () => (ui.isNew ? close() : void bridge.procedureOpenList()) }, C.cancel)"
  const now = kept.join('\n').replace(`${cancel},`, `${cancel}));`)
  assert.equal(now, base)
  assert.equal(laneCss, baseCss)
})
