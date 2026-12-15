// 임시 이름(승인 대기): sec-helpers-wave9-1216 Pure-Node security & correctness regression suite.
// Covers all 16 Wave 9 helper modules: disk journal, talk controllers, talk results,
// engine context, decision questions, briefing output schema, HUD routing, board members,
// open proposals, and record confirmation.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, linkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { JOURNAL_RETENTION_DAYS, journalSafeEntry, openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { askBoardOpen, backable, createBoardOpenTalk, openCandidates, openInput } from './egdesk-board-open-talk.mjs'
import { askSettingsIntent, createSettingsTalk, settingsInput, stepEffort } from './egdesk-chat-settings-talk.mjs'
import { createMemoByTalk, memoInput } from './egdesk-memo-by-talk.mjs'
import { askMemoryShow, createMemoryShowTalk, memoryShowConcepts, memoryShowInput } from './egdesk-memory-show-talk.mjs'
import { askMemoryFlow, buildMemoryFlow, createMemoryFlowTalk } from './egdesk-memory-flow-talk.mjs'
import { askRunProjectPick, createRunProjectTalk, runProjectInput } from './egdesk-run-project-talk.mjs'
import { createTalkUndoLayout, talkUndoLayoutInput } from './egdesk-talk-undo-layout.mjs'
import { TALK_RESULTS_FLAG, createTalkResults, talkResultFacts, talkResultsBlock } from './egdesk-talk-results.mjs'
import { emulateSpill, entryUnits, splitEngineContext } from './egdesk-engine-context.mjs'
import { compactText, decisionInput, readChoice, readPredicate, scoreQuestion, sha256Hex, tableOptions, uniqueOptions } from './egdesk-decision-questions.mjs'
import { designOutputSchema, fillOutputSchema, schemaProblems, slotSchema, stripNulls, violation } from './egdesk-briefing-output-schema.mjs'
import { createHudRouting, normalizeHudRouting } from './egdesk-hud-routing.mjs'
import { readBoardMembers, writeBoardMembers } from './egdesk-board-members.mjs'
import { alternatives, proposalCandidates, readRegistration, registrationRequest } from './egdesk-open-proposals.mjs'
import { confirmationAction, judgeConfirmation, noteQuote } from './egdesk-record-confirmation.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'

const mkTmp = (t, prefix = 'egd-w9-') => {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const makeChoice = (name, value, confidence = 0.95) => ({
  answers: {
    [name]: {
      type: 'choice',
      choice: value,
      confidence,
      probabilities: [
        { value, probability: confidence },
        { value: '__other', probability: Math.max(0.01, 1 - confidence) },
      ],
    },
  },
})

// ---- Module 1: egdesk-browser-procedure-disk-journal.mjs ----
test('M1 disk-journal: rejects NUL, :memory:, symlink, hardlink, WAL sidecar symlink, corrupt DB, and enforces 0600 perms', t => {
  const dir = mkTmp(t, 'egd-w9-dj-')
  assert.throws(() => openDiskActJournal({ filename: path.join(dir, 'bad\0.sqlite') }), TypeError)
  assert.throws(() => openDiskActJournal({ filename: ':memory:' }), TypeError)
  assert.throws(() => openDiskActJournal({ filename: '   ' }), TypeError)

  const target = path.join(dir, 'outside.txt')
  writeFileSync(target, 'keep')
  const sym = path.join(dir, 'sym.sqlite')
  symlinkSync(target, sym)
  assert.throws(() => openDiskActJournal({ filename: sym }), TypeError)

  const hardSrc = path.join(dir, 'hard-src.sqlite')
  writeFileSync(hardSrc, '')
  const hardDst = path.join(dir, 'hard-dst.sqlite')
  linkSync(hardSrc, hardDst)
  assert.throws(() => openDiskActJournal({ filename: hardDst }), TypeError)

  const walBase = path.join(dir, 'wal-target.sqlite')
  symlinkSync(target, `${walBase}-wal`)
  assert.throws(() => openDiskActJournal({ filename: walBase }), TypeError)

  const corrupt = path.join(dir, 'corrupt.sqlite')
  writeFileSync(corrupt, 'NOT A VALID SQLITE DATABASE AT ALL')
  assert.throws(() => openDiskActJournal({ filename: corrupt }))

  const okPath = path.join(dir, 'ok.sqlite')
  const j = openDiskActJournal({ filename: okPath, retentionDays: NaN, now: () => NaN })
  t.after(() => j.close())
  assert.equal(lstatSync(okPath).mode & 0o777, 0o600)
  assert.equal(JOURNAL_RETENTION_DAYS, 14)
})

test('M1 disk-journal: journalSafeEntry blocks Korean NFD, fullwidth NFKC, Password role case, and input type=password; query/filter safety', t => {
  const mkFill = (label, secret, extraTarget = {}) => ({
    at: 10_000,
    runId: 'r1',
    tool: 'egdesk_browser_fill',
    displaySafe: true,
    text: secret,
    expectedTarget: { role: 'textbox', label, value: secret, ...extraTarget },
    postcondition: { kind: 'target-value', value: secret },
  })
  // Korean NFD "비밀번호" and fullwidth "ｐａｓｓｗｏｒｄ" must NOT leak values
  for (const entry of [
    mkFill('비밀번호'.normalize('NFD'), 'nfd-secret-1'),
    mkFill('ｐａｓｓｗｏｒｄ', 'nfkc-secret-2'),
    mkFill('입력칸', 'role-case-secret-3', { role: 'Password' }),
    mkFill('입력칸', 'type-pw-secret-4', { type: 'PASSWORD' }),
  ]) {
    const safe = journalSafeEntry(entry)
    assert.equal(safe.text, undefined)
    assert.equal(safe.expectedTarget.value, '')
    assert.deepEqual(safe.postcondition, { kind: 'target-value' })
  }

  const dir = mkTmp(t, 'egd-w9-dj2-')
  const clock = 100_000_000_000
  const j = openDiskActJournal({ filename: path.join(dir, 'j.sqlite'), now: () => clock, retentionDays: -5 })
  t.after(() => j.close())
  const ok = mkFill('이름', '하늘')
  j.record('t1', 'c1', { ...ok, runId: 'r1', at: clock })
  j.record('t2', 'c2', { ...ok, runId: 'r2', at: clock })
  // Circular entry and oversized entry do not crash or persist
  const circular = { ...ok, runId: 'r-circ', at: clock }
  circular.self = circular
  j.record('t1', 'c1', circular)
  j.record('t1', 'c1', { ...ok, runId: 'r-big', at: clock, extra: 'x'.repeat(100_000) })
  assert.equal(j.size(), 2)
  // Partial filter by clientThreadId alone must NOT leak other threads
  assert.deepEqual(j.runs({ clientThreadId: 't1' }).map(r => r.runId), ['r1'])
  assert.deepEqual(j.runs({ cardId: 'c2' }).map(r => r.runId), ['r2'])
  // Non-string query parameters must return [] without crashing SQLite binding
  assert.deepEqual(j.lastRun({}, 'c1'), [])
  assert.deepEqual(j.run('t1', {}, 'r1'), [])
  assert.deepEqual(j.lastRunOnCard({}), [])
  assert.deepEqual(j.runs({ clientThreadId: {}, cardId: 'c1' }), [])
  assert.equal(j.runs({ limit: 1.9, days: NaN }).length, 1)
})

// ---- Module 2: egdesk-board-open-talk.mjs ----
test('M2 board-open-talk: null-proto/object title coercion, delimiter collision, open_01, concurrent turn race & thresholds throw', async () => {
  const nullProto = Object.create(null)
  assert.deepEqual(openCandidates([{ id: 'b1', title: nullProto }, { id: 'b2', title: { a: 1 } }, { id: 'b3', title: '물류\u0000Board' }]), [{ id: 'b3', title: '물류 Board' }])
  assert.equal(backable({ last: { boardId: 'b1', prevBoardId: 'b2', turnsSince: 1 }, currentBoardId: 'b1', boards: null }), false)
  assert.equal(typeof openInput({ message: nullProto, boards: null }), 'string')

  const boards = [{ id: 'b1', title: '물류' }, { id: 'b2', title: '배송' }, { id: 'b3', title: '회계' }]
  // Leading-zero option open_01 must not match open_1
  const leadZero = await askBoardOpen({ message: '열어줘', boards, currentBoardId: 'b3', client: { decide: async () => makeChoice('board_open_pick', 'open_01') } })
  assert.equal(leadZero.status, 'none')

  // Delimiter collision: room="a/b", runId="c" vs room="a", runId="b/c"
  let calls = 0
  const talk = createBoardOpenTalk({ enabled: () => true, client: { decide: async () => { calls++; return makeChoice('board_open_pick', 'open_1') } } })
  const rA = await talk.intent({ message: '열어줘', clientThreadId: 'a/b', boards, currentBoardId: 'b3', turn: { runId: 'c' } })
  const rB = await talk.intent({ message: '열어줘', clientThreadId: 'a', boards, currentBoardId: 'b3', turn: { runId: 'b/c' } })
  assert.equal(rA.apply, true)
  assert.equal(rB.apply, true)
  assert.equal(calls, 2)

  // Concurrent turns in same room must not rewind turns or clobber newer last switch
  let resolveFirst, resolveSecond
  const p1 = new Promise(r => { resolveFirst = r })
  const p2 = new Promise(r => { resolveSecond = r })
  let idx = 0
  const raceClient = {
    decide: async () => {
      idx += 1
      if (idx === 1) return p1
      if (idx === 2) return p2
      return makeChoice('board_open_pick', 'back')
    },
  }
  const raceTalk = createBoardOpenTalk({ enabled: () => true, client: raceClient })
  const t1 = raceTalk.intent({ message: '물류 열어', clientThreadId: 'rm', boards, currentBoardId: 'b3', turn: { runId: 'r1' } })
  const t2 = raceTalk.intent({ message: '배송 열어', clientThreadId: 'rm', boards, currentBoardId: 'b3', turn: { runId: 'r2' } })
  resolveSecond(makeChoice('board_open_pick', 'open_2'))
  await t2
  resolveFirst(makeChoice('board_open_pick', 'open_1'))
  await t1
  // Newer turn r2 opened b2 (from b3); stale r1 must NOT have overwritten last with b1!
  const backRes = await raceTalk.intent({ message: '돌아가', clientThreadId: 'rm', boards, currentBoardId: 'b2', turn: { runId: 'r3' } })
  assert.deepEqual(backRes, { status: 'back', boardId: 'b3', apply: true })

  // Throwing thresholds() fails closed and clears in-flight guard for retry
  let failThresh = true
  const threshTalk = createBoardOpenTalk({
    enabled: () => true,
    client: { decide: async () => makeChoice('board_open_pick', 'open_1') },
    thresholds: () => { if (failThresh) throw new Error('boom'); return {} },
  })
  assert.deepEqual(await threshTalk.intent({ message: '열어줘', clientThreadId: 'rm2', boards, currentBoardId: 'b3', turn: { runId: 'r1' } }), { status: 'none' })
  failThresh = false
  assert.equal((await threshTalk.intent({ message: '열어줘', clientThreadId: 'rm2', boards, currentBoardId: 'b3', turn: { runId: 'r1' } })).apply, true)
})

// ---- Module 3: egdesk-chat-settings-talk.mjs ----
test('M3 chat-settings-talk: invalid direction, sparse levels array, delimiter collision, null-proto input & thresholds throw', async () => {
  assert.deepEqual(stepEffort({ levels: ['low', 'medium', 'high'], current: 'medium', direction: 'sideways' }), { effort: null, edge: false })
  assert.deepEqual(stepEffort({ levels: ['low', 'medium', 'high'], current: 'medium', direction: undefined }), { effort: null, edge: false })
  // eslint-disable-next-line no-sparse-arrays
  const sparse = ['low', , 'high']
  assert.deepEqual(stepEffort({ levels: sparse, current: 'low', direction: 'up' }), { effort: null, edge: false })
  const sparseAsk = await askSettingsIntent({ message: '더 꼼꼼하게', engine: 'codex', effort: 'low', levels: sparse, client: { decide: async () => makeChoice('chat_settings_intent', 'more_careful') } })
  assert.deepEqual(sparseAsk, { status: 'none', reason: 'invalid_input' })
  assert.equal(typeof settingsInput({ message: Object.create(null), levels: null }), 'string')

  let calls = 0
  const talk = createSettingsTalk({ enabled: () => true, client: { decide: async () => { calls++; return makeChoice('chat_settings_intent', 'more_careful') } } })
  const base = { message: '더 꼼꼼하게', engine: 'codex', effort: 'medium', levels: ['low', 'medium', 'high'] }
  const a = await talk.intent({ ...base, turn: { conversationId: 'a/b', runId: 'c' } })
  const b = await talk.intent({ ...base, turn: { conversationId: 'a', runId: 'b/c' } })
  assert.equal(a.apply, true)
  assert.equal(b.apply, true)
  assert.equal(calls, 2)

  let failThresh = true
  const tt = createSettingsTalk({
    enabled: () => true,
    client: { decide: async () => makeChoice('chat_settings_intent', 'more_careful') },
    thresholds: () => { if (failThresh) throw new Error('boom'); return {} },
  })
  assert.deepEqual(await tt.intent({ ...base, turn: { conversationId: 'c9', runId: 'r9' } }), { status: 'none' })
  failThresh = false
  assert.equal((await tt.intent({ ...base, turn: { conversationId: 'c9', runId: 'r9' } })).apply, true)
})

// ---- Module 4: egdesk-memo-by-talk.mjs ----
test('M4 memo-by-talk: delimiter collision, malformed store rows, null-proto input & thresholds throw', async () => {
  assert.equal(typeof memoInput({ message: Object.create(null) }), 'string')

  let calls = 0
  const store = { listMemoTalk: () => 'not-an-array', recordMemoTalk: () => ({ inserted: true }) }
  const talk = createMemoByTalk({ enabled: () => true, store, client: { decide: async () => { calls++; return makeChoice('memo_by_talk_intent', 'words') } } })
  const a = await talk.intent({ message: '메모해줘', clientThreadId: 'a/b', memoId: 'm1', turn: { runId: 'c' } })
  const b = await talk.intent({ message: '메모해줘', clientThreadId: 'a', memoId: 'm2', turn: { runId: 'b/c' } })
  assert.equal(a.apply, true)
  assert.equal(b.apply, true)
  assert.equal(calls, 2)

  const nullRowsTalk = createMemoByTalk({
    enabled: () => true,
    store: { listMemoTalk: () => [null], recordMemoTalk: () => ({ inserted: true }) },
    client: { decide: async () => makeChoice('memo_by_talk_intent', 'words') },
  })
  assert.equal((await nullRowsTalk.intent({ message: '메모해줘', clientThreadId: 'dm', memoId: 'm3', turn: { runId: 'r3' } })).apply, true)

  let failThresh = true
  const tt = createMemoByTalk({
    enabled: () => true,
    store: { listMemoTalk: () => [], recordMemoTalk: () => ({ inserted: true }) },
    client: { decide: async () => makeChoice('memo_by_talk_intent', 'words') },
    thresholds: () => { if (failThresh) throw new Error('boom'); return {} },
  })
  assert.deepEqual(await tt.intent({ message: '메모해줘', clientThreadId: 'dm', memoId: 'm4', turn: { runId: 'r4' } }), { status: 'none' })
  failThresh = false
  assert.equal((await tt.intent({ message: '메모해줘', clientThreadId: 'dm', memoId: 'm4', turn: { runId: 'r4' } })).apply, true)
})

// ---- Module 5: egdesk-memory-show-talk.mjs ----
test('M5 memory-show-talk: title coercion, runId validation, delimiter collision, concept_01 & thresholds throw', async () => {
  const nullProto = Object.create(null)
  assert.deepEqual(memoryShowConcepts({ nodes: [{ id: 'c1', label: nullProto }, { id: 'c2', label: { x: 1 } }, { id: 'c3', label: '서버\u0000A' }] }), [{ id: 'c3', title: '서버 A' }])
  assert.equal(typeof memoryShowInput({ message: nullProto, concepts: null }), 'string')

  const g = { nodes: [{ id: 'c1', label: '서버' }] }
  assert.equal((await askMemoryShow({ message: '보여줘', graph: g, client: { decide: async () => makeChoice('memory_show_pick', 'concept_01') } })).status, 'none')

  let calls = 0
  const talk = createMemoryShowTalk({ enabled: () => true, graph: async () => g, client: { decide: async () => { calls++; return makeChoice('memory_show_pick', 'concept_1') } } })
  for (const badRun of ['   ', 'r\0x', 'r'.repeat(513)]) {
    assert.deepEqual(await talk.intent({ message: '보여줘', clientThreadId: 'dm', turn: { runId: badRun } }), { status: 'none', reason: 'invalid_input' })
  }
  assert.equal(calls, 0)
  const a = await talk.intent({ message: '보여줘', clientThreadId: 'a/b', turn: { runId: 'c' } })
  const b = await talk.intent({ message: '보여줘', clientThreadId: 'a', turn: { runId: 'b/c' } })
  assert.equal(a.apply, true)
  assert.equal(b.apply, true)
  assert.equal(calls, 2)
})

// ---- Module 6: egdesk-memory-flow-talk.mjs ----
test('M6 memory-flow-talk: null graph entries, non-finite order, concept_01 & thresholds throw', async () => {
  const weirdGraph = {
    nodes: [null, { id: 'root', label: '서버' }, { id: 'f1', type: 'fact', about: 'root', value: '8GB' }],
    occurrences: [
      null,
      { snapshotId: 's1', refId: 'r1', parentRef: null, conceptId: 'root', label: '서버' },
      { snapshotId: 's1', refId: 'p1', parentRef: 'r1', conceptId: 'cpu', label: 'CPU', order: NaN },
      { snapshotId: 's1', refId: 'p2', parentRef: 'r1', conceptId: 'ram', label: 'RAM', order: 1 },
    ],
    snapshots: [null, { snapshotId: 's1', rootRef: 'r1', timeSlice: 'present', label: '서버' }],
    membrainLog: [null, { at: '2026-12-01', added: [null, { collection: 'nodes', key: Object.create(null) }] }],
  }
  const flow = buildMemoryFlow(weirdGraph, 'root')
  assert.equal(flow.title, '서버')
  assert.equal(flow.snapshots.length, 1)
  assert.equal(flow.snapshots[0].parts.length, 2)

  assert.equal((await askMemoryFlow({ message: '흐름도로', graph: weirdGraph, client: { decide: async () => makeChoice('memory_flow_pick', 'concept_01') } })).status, 'none')

  let failThresh = true
  const tt = createMemoryFlowTalk({
    enabled: () => true,
    graph: async () => weirdGraph,
    client: { decide: async () => makeChoice('memory_flow_pick', 'concept_1') },
    thresholds: () => { if (failThresh) throw new Error('boom'); return {} },
  })
  assert.deepEqual(await tt.intent({ message: '흐름도로', clientThreadId: 'dm', turn: { runId: 'r1' } }), { status: 'none' })
  failThresh = false
  assert.equal((await tt.intent({ message: '흐름도로', clientThreadId: 'dm', turn: { runId: 'r1' } })).status, 'flow')
})

// ---- Module 7: egdesk-run-project-talk.mjs ----
test('M7 run-project-talk: line-separator NAME, whitespace-equivalent ambiguity, conversationId/empty answerId in record & thresholds throw', async t => {
  assert.equal(typeof runProjectInput({ message: Object.create(null), candidates: null }), 'string')
  const client = { decide: async () => makeChoice('run_project_pick', 'project_1') }
  assert.deepEqual(await askRunProjectPick({ message: '실행해줘', candidates: [{ board: 'A\u2028B' }], client }), { status: 'none', reason: 'invalid_input' })
  const amb = await askRunProjectPick({ message: '실행해줘', candidates: [{ board: 'A  B' }, { board: 'A B' }], client })
  assert.equal(amb.status, 'none')
  assert.equal(amb.reason, 'ambiguous_candidate')

  const dataDir = mkTmp(t, 'egd-w9-rp-')
  const store = openChatStore({ dataDir, ownerScope: 'desktop/profile-w9' })
  t.after(() => store.close())
  store.createConversation({ clientThreadId: 'th1', title: 't', createdAt: 1 })
  store.bindNative({ clientThreadId: 'th1', conversationId: 'c1' })

  const talk = createRunProjectTalk({ enabled: () => true, client, store: () => store })
  const picked = await talk.pick({ message: '실행해줘', candidates: [{ board: '물류', project: 'logi' }] })
  assert.equal(picked.status, 'pick')
  assert.deepEqual(talk.record({ pickId: picked.pickId, turn: { conversationId: '   ', runId: 'r1' } }), { status: 'none', reason: 'invalid_input' })
  assert.deepEqual(talk.record({ pickId: picked.pickId, turn: { conversationId: 'c1\0x', runId: 'r1' } }), { status: 'none', reason: 'invalid_input' })
  // Empty answerId '' normalized to null so real chat store records cleanly
  const rec = talk.record({ pickId: picked.pickId, turn: { conversationId: 'c1', runId: 'r1', answerId: '' } })
  assert.equal(rec.status, 'recorded')
  assert.equal(store.listRunProjectTalk('c1')[0].answerId, null)

  const failTalk = createRunProjectTalk({ enabled: () => true, client, thresholds: () => { throw new Error('boom') } })
  assert.deepEqual(await failTalk.pick({ message: '실행해줘', candidates: [{ board: '물류' }] }), { status: 'none' })
})

// ---- Module 8: egdesk-talk-undo-layout.mjs ----
test('M8 talk-undo-layout: runId validation, delimiter collision, null-proto input & thresholds throw', async () => {
  assert.equal(typeof talkUndoLayoutInput({ message: Object.create(null) }), 'string')
  let calls = 0
  const talk = createTalkUndoLayout({ enabled: () => true, client: { decide: async () => { calls++; return makeChoice('talk_undo_layout_intent', 'undo_layout') } } })
  for (const badRun of ['   ', 'r\0x', 'r'.repeat(513)]) {
    assert.deepEqual(await talk.intent({ message: '되돌려줘', clientThreadId: 'dm', canUndo: true, turn: { runId: badRun } }), { status: 'none', reason: 'invalid_input' })
  }
  assert.equal(calls, 0)
  const a = await talk.intent({ message: '되돌려줘', clientThreadId: 'a/b', canUndo: true, turn: { runId: 'c' } })
  const b = await talk.intent({ message: '되돌려줘', clientThreadId: 'a', canUndo: true, turn: { runId: 'b/c' } })
  assert.equal(a.apply, true)
  assert.equal(b.apply, true)
  assert.equal(calls, 2)

  let failThresh = true
  const tt = createTalkUndoLayout({
    enabled: () => true,
    client: { decide: async () => makeChoice('talk_undo_layout_intent', 'undo_layout') },
    thresholds: () => { if (failThresh) throw new Error('boom'); return {} },
  })
  assert.deepEqual(await tt.intent({ message: '되돌려줘', clientThreadId: 'dm', canUndo: true, turn: { runId: 'r9' } }), { status: 'none' })
  failThresh = false
  assert.equal((await tt.intent({ message: '되돌려줘', clientThreadId: 'dm', canUndo: true, turn: { runId: 'r9' } })).apply, true)
})

// ---- Module 9: egdesk-talk-results.mjs ----
test('M9 talk-results: prototype key guard, out-of-range Date ts crash guard & newline/NUL sanitization in talkResultsBlock', async () => {
  const T = Date.UTC(2026, 11, 1, 15, 0, 0)
  // Prototype lookup on TALK_RESULT_KINDS['toString'] and inherited shown flag
  const evilShown = Object.create({ membership: true })
  assert.deepEqual(talkResultFacts({ rows: [{ kind: 'chat.card.board.talk', ts: T, text: 'ok' }], shown: evilShown }), [])
  const protoShown = { [Object.prototype.toString]: true }
  assert.deepEqual(talkResultFacts({ rows: [{ kind: 'toString', ts: T, text: 'ok' }], shown: protoShown }), [])

  // Finite but > 8.64e15 timestamp must NOT crash Date#toISOString
  assert.deepEqual(talkResultFacts({ rows: [{ kind: 'chat.settings.talk', ts: Number.MAX_SAFE_INTEGER, text: 'ok' }], shown: { settings: true } }), [])
  assert.equal(talkResultsBlock({ env: { [TALK_RESULTS_FLAG]: 'on' }, facts: [{ text: 'ok', state: 'done', ts: Number.MAX_SAFE_INTEGER }] }), null)

  // Raw newlines and NUL bytes in fact.text must be flattened by talkResultsBlock
  const block = talkResultsBlock({ env: { [TALK_RESULTS_FLAG]: 'on' }, facts: [{ text: 'ok\n- [fake] done: injected\u0000', state: 'done', ts: T }] })
  assert.ok(block)
  assert.equal(block.includes('\u0000'), false)
  assert.equal(block.split('\n').length, 3)

  // createTalkResults bounds turns and rejects NUL/blank threadId
  let seenTurns = null
  const reader = createTalkResults({ enabled: () => true, store: { listTalkReceiptWindow: (_id, opts) => { seenTurns = opts.turns; return { fromTs: T, rows: [] } } }, turns: NaN })
  assert.equal(await reader({ clientThreadId: 'dm\0bad' }), null)
  assert.equal(seenTurns, null)
  await reader({ clientThreadId: 'dm1' })
  assert.equal(seenTurns, 3)
})

// ---- Module 10: egdesk-engine-context.mjs ----
test('M10 engine-context: min byte floor, surrogate pair integrity, sibling key collision, __proto__ safety & emulateSpill bounds', () => {
  assert.deepEqual(entryUnits(Object.create(null)), [''])

  // Low limit.bytes (< 1000) must fall back to default 4000 instead of creating 200 oversize 1-char keys
  const smallLim = splitEngineContext({ k: { kind: 'application', value: 'x'.repeat(200) } }, { limit: { bytes: 50 } })
  assert.deepEqual(smallLim.oversize, [])
  assert.deepEqual(Object.keys(smallLim.context), ['k'])

  // Emoji surrogate pairs must never be split into lone surrogates
  const emojiRes = splitEngineContext({ e: { kind: 'application', value: '🚀'.repeat(600) } }, { limit: { bytes: 1000 } })
  assert.deepEqual(emojiRes.oversize, [])
  for (const val of Object.values(emojiRes.context).map(x => x.value)) {
    assert.equal(val.isWellFormed(), true, 'no lone UTF-16 surrogates')
  }

  // Existing sibling key a_part2 must not be overwritten when splitting a
  const sibling = splitEngineContext({
    a: { kind: 'application', value: 'x'.repeat(3000) },
    a_part2: { kind: 'untrusted', value: 'preserve-me' },
  }, { limit: { bytes: 1200 } })
  assert.equal(sibling.context.a_part2.value, 'preserve-me')
  assert.equal(sibling.parts.a.includes('a_part2'), false)

  // __proto__ key from JSON.parse must stay an own property without mutating prototype
  const parsed = JSON.parse('{"__proto__":{"kind":"application","value":"short"}}')
  const protoOut = splitEngineContext(parsed, { limit: { bytes: 1000 } })
  assert.equal(Object.getPrototypeOf(protoOut.context), Object.prototype)
  assert.equal(Object.hasOwn(protoOut.context, '__proto__'), true)

  // Single 12,000-byte sentence splitting into >= 10 parts must keep oversize empty
  const manyParts = splitEngineContext({ s: { kind: 'application', value: 'a'.repeat(12_000) } }, { limit: { bytes: 1000 } })
  assert.deepEqual(manyParts.oversize, [])

  // emulateSpill with negative limit or NaN head stays well-formed
  const sp = emulateSpill({ k: { kind: 'application', value: 'x'.repeat(5000) } }, { limit: { bytes: -100 }, head: NaN })
  assert.deepEqual(sp.spilled, ['k'])
  assert.equal(sp.visible.k.includes('NaN'), false)
})

// ---- Module 11: egdesk-decision-questions.mjs ----
test('M11 decision-questions: NaN/Infinity/out-of-range probability & prototype keys in readPredicate/readChoice; coercion guards', () => {
  // Invalid probabilities must read as 'unknown', NEVER 'no' or 'yes'
  for (const badProb of [NaN, Infinity, -0.1, 1.1, '0.9', undefined]) {
    assert.deepEqual(readPredicate({ q: { type: 'predicate', probability: badProb } }, 'q', 0.5), { state: 'unknown', probability: null })
  }
  assert.deepEqual(readPredicate({ q: { type: 'predicate', probability: 0.9 } }, 'q', NaN), { state: 'unknown', probability: null })
  const protoPred = Object.create({ q: { type: 'predicate', probability: 0.99 } })
  assert.deepEqual(readPredicate(protoPred, 'q', 0.5), { state: 'unknown', probability: null })

  // readChoice missing probabilities must not crash; Infinity/out-of-range/proto must be unknown
  assert.equal(readChoice({ q: { type: 'choice', choice: 'a', confidence: 0.9 } }, 'q', { minConfidence: 0.75 }).state, 'unknown')
  assert.equal(readChoice({ q: { type: 'choice', choice: 'a', confidence: Infinity, probabilities: [] } }, 'q', { minConfidence: 0.75 }).state, 'unknown')
  assert.equal(readChoice({ q: { type: 'choice', choice: 'a', confidence: 0.9, probabilities: [{ value: 'a', probability: NaN }] } }, 'q', { minConfidence: 0.75 }).state, 'unknown')
  const protoChoice = Object.create({ q: { type: 'choice', choice: 'a', confidence: 0.99, probabilities: [] } })
  assert.equal(readChoice(protoChoice, 'q', { minConfidence: 0.75 }).state, 'unknown')

  assert.equal(compactText('a'.repeat(500), NaN).length <= 120, true)
  assert.equal(compactText(Object.create(null), 10), '')
  assert.equal(typeof sha256Hex(Object.create(null)), 'string')
  assert.equal(decisionInput(Object.create(null), []), 'Message:\n')
  assert.deepEqual(tableOptions(null), [])
  assert.deepEqual(uniqueOptions(null), [])
  assert.throws(() => scoreQuestion('s', 'i', [{ label: 'only' }]), RangeError)
})

// ---- Module 12: egdesk-briefing-output-schema.mjs ----
test('M12 briefing-output-schema: empty anyOf bypass, empty enum, primitive types, cyclic schema depth, dedup enum & stripNulls null guard', () => {
  // Empty anyOf inside object must NOT pass violation()
  const emptyAnyOfObj = { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { anyOf: [] } } }
  assert.notEqual(violation({ a: 1 }, emptyAnyOfObj), null)
  assert.ok(schemaProblems({ anyOf: [] }).length > 0)
  assert.ok(schemaProblems({ type: 'string', enum: [] }).length > 0)
  assert.ok(schemaProblems({ type: 'object', additionalProperties: false, properties: 'ab', required: ['0', '1'] }).length > 0)

  // boolean / integer / number supported consistently with schemaProblems
  assert.equal(violation(true, { type: 'boolean' }), null)
  assert.equal(violation(42, { type: 'integer' }), null)
  assert.notEqual(violation(3.5, { type: 'integer' }), null)
  assert.equal(violation(3.5, { type: 'number' }), null)
  assert.notEqual(violation(NaN, { type: 'number' }), null)

  // Cyclic schema must terminate cleanly instead of stack overflow
  const cyclic = { type: 'object', additionalProperties: false, required: ['self'], properties: {} }
  cyclic.properties.self = cyclic
  assert.ok(schemaProblems(cyclic).some(msg => msg.includes('depth')))
  assert.match(violation({ self: null }, cyclic), /depth|expected/)

  // Duplicate aliases deduplicated in designOutputSchema; empty materials throws in slotSchema
  const ds = designOutputSchema({ targets: [{ alias: 'T1' }, { alias: 'T1' }], newAllowed: [{ part: 'P1' }, { part: 'P1' }] })
  assert.deepEqual(ds.properties.steps.items.properties.targets.items.enum, ['T1', 'new:P1'])
  assert.throws(() => slotSchema(null, {}), TypeError)
  assert.throws(() => slotSchema({ type: 'material' }, { materials: [] }), TypeError)
  assert.throws(() => fillOutputSchema({ items: 'bad' }), TypeError)

  assert.deepEqual(stripNulls('briefing_fill', null), { title: undefined, items: {} })
  assert.deepEqual(stripNulls('briefing_design', { title: 't', steps: [null] }), { title: 't', steps: [] })
})

// ---- Module 13: egdesk-hud-routing.mjs ----
test('M13 hud-routing: object query/alias coercion, NaN decisionMs, throwing egressFor & non-finite probability', async () => {
  // Non-string query or alias must be rejected, not coerced to "[object Object]" or bypassing dedup
  assert.equal(normalizeHudRouting({ query: { a: 1 }, candidates: [{ kind: 'ask' }] }), null)
  assert.equal(normalizeHudRouting({ query: 'hi', candidates: [{ kind: 'item', alias: { toString: () => 'I1' }, label: 'A' }, { kind: 'item', alias: { toString: () => 'I1' }, label: 'B' }] }), null)
  assert.equal(normalizeHudRouting({ query: 'hi', candidates: [{ kind: 'item', alias: 'I1', label: 'A', excerpt: { bad: 1 } }] }), null)
  assert.equal(normalizeHudRouting([]), null)

  // Throwing egressFor fails closed as not_allowed
  const throwingGate = createHudRouting({
    client: { decide: async () => ({ answers: {} }) },
    mode: () => 'on',
    enabled: () => true,
    egressFor: () => { throw new Error('gate exploded') },
  })
  assert.deepEqual(await throwingGate.judge({ query: 'hi', candidates: [{ kind: 'ask' }] }), { status: 'not_allowed' })

  // NaN decisionMs falls back cleanly and non-finite probability maps to null
  let seenTimeout = null
  const r = createHudRouting({
    client: {
      decide: async req => {
        seenTimeout = req.timeoutMs
        return { answers: { assistant_request: { type: 'predicate', probability: Infinity } } }
      },
    },
    mode: () => 'on',
    enabled: () => true,
    limits: { decisionMs: NaN },
    egressFor: () => ({ allows: () => true, guardClient: c => c }),
  })
  const out = await r.judge({ query: 'hi', candidates: [{ kind: 'ask' }] })
  assert.equal(seenTimeout, 1500)
  assert.deepEqual(out, { status: 'decided', answers: { assistant_request: null } })
})

// ---- Module 14: egdesk-board-members.mjs ----
test('M14 board-members: prototype-inherited body bypass, phantom room half-save, bad httpStatus & topicErasePlan null resilience', t => {
  const dataDir = mkTmp(t, 'egd-w9-bm-')
  const store = openChatStore({ dataDir, ownerScope: 'desktop/profile-w9' })
  t.after(() => store.close())
  const chat = { assertStore: () => store, now: () => 1_800_000_000_000 }

  // Prototype-inherited clientThreadId / members must be rejected
  const protoBody = Object.create({ clientThreadId: 'room-proto', members: [] })
  assert.throws(() => writeBoardMembers(chat, protoBody), err => err.code === 'INVALID_BOARD_MEMBERS' && err.httpStatus === 400)
  assert.equal(store.getConversation('room-proto'), null)

  // Malformed members element on new room must reject BEFORE creating phantom conversation
  assert.throws(() => writeBoardMembers(chat, { clientThreadId: 'phantom-room', members: [null] }), err => err.code === 'INVALID_BOARD_MEMBERS' && err.httpStatus === 400)
  assert.equal(store.getConversation('phantom-room'), null)

  // Non-4xx httpStatus (e.g. 200) must be wrapped as 503 CHAT_STORE_UNAVAILABLE, not leaked
  const weirdChat = {
    assertStore: () => ({
      getConversation() { throw Object.assign(new Error('weird'), { code: 'WEIRD', httpStatus: 200 }) },
      createConversation() {},
      listRoomMembers() {},
      setRoomMembers() {},
    }),
  }
  assert.throws(() => readBoardMembers(weirdChat, 'r1'), err => err.code === 'CHAT_STORE_UNAVAILABLE' && err.httpStatus === 503)

  // topicErasePlan tolerates null entries without skipping erasure
  const prevTopic = process.env.EGDESK_BOARD_TOPIC
  process.env.EGDESK_BOARD_TOPIC = 'on'
  try {
    const erased = []
    const mockChat = {
      eraseBoardTopics: payload => erased.push(payload),
      assertStore: () => ({
        getConversation: () => ({ id: 'r1' }),
        createConversation: () => {},
        getRoomBoard: () => 'board-1',
        listRoomMembers: () => ({ clientThreadId: 'r1', members: [null, { profileId: 'a1' }, { profileId: 'a2' }] }),
        setRoomMembers: () => ({ clientThreadId: 'r1', members: [{ profileId: 'a1' }] }),
      }),
    }
    writeBoardMembers(mockChat, { clientThreadId: 'r1', members: [{ kind: 'agent', profileId: 'a1' }] })
    assert.deepEqual(erased, [{ room: 'r1', boardId: 'board-1', profileIds: ['a2'] }])
  } finally {
    if (prevTopic === undefined) delete process.env.EGDESK_BOARD_TOPIC
    else process.env.EGDESK_BOARD_TOPIC = prevTopic
  }
})

// ---- Module 15: egdesk-open-proposals.mjs ----
test('M15 open-proposals: Korean NFD question/alternation, out-of-range/proto answers, NaN at TTL & null-proto safety', () => {
  // Korean NFD question ending and alternation must match
  const nfdQ = '이 순서대로 실행해도 될까요.'.normalize('NFD')
  assert.equal(proposalCandidates(nfdQ).sentences.length, 1)
  const nfdAlt = '배포는 A안 아니면 B안으로 갈까요?'.normalize('NFD')
  assert.equal(alternatives(nfdAlt).length, 2)

  // Null-proto input must not crash
  assert.deepEqual(proposalCandidates(Object.create(null)), { sentences: [], steps: [], paragraph: null })
  assert.deepEqual(registrationRequest({ request: 'x', candidates: null, questionOf: () => ({}) }).questions, [])

  // Out-of-range probability (> 1) and prototype-inherited answers must NOT register items
  const candidates = proposalCandidates('실행해도 될까요?')
  assert.deepEqual(readRegistration({ candidates, answers: { pq_0: { type: 'predicate', probability: 99 } } }), [])
  const protoAns = Object.create({ pq_0: { type: 'predicate', probability: 0.95 } })
  assert.deepEqual(readRegistration({ candidates, answers: protoAns }), [])

  // NaN / Infinity at must normalize to 0 so TTL aging works
  const reg = readRegistration({ candidates, answers: { pq_0: { type: 'predicate', probability: 0.95 } }, at: NaN })
  assert.equal(reg.length, 1)
  assert.equal(reg[0].at, 0)
})

// ---- Module 16: egdesk-record-confirmation.mjs ----
test('M16 record-confirmation: out-of-range/proto confirmation bypass, client/abort/message bounds & noteQuote safety', async () => {
  // Prototype-inherited state in confirmationAction must NOT promote
  const pYes = Object.create({ state: 'yes' })
  const pNo = Object.create({ state: 'no' })
  assert.deepEqual(confirmationAction(pYes, pYes, pNo), { action: 'keep', reason: 'undecided' })

  // noteQuote must not crash on null or leak Object.prototype.toString
  assert.equal(noteQuote(null).includes('unknown'), true)
  assert.equal(noteQuote({ title: 'T', status: 'toString' }).includes('native code'), false)

  const rec = [{ title: '배포 일정', status: 'done' }]
  // Non-function client.decide -> not_configured
  assert.equal((await judgeConfirmation({ message: '응', previousAnswer: '적어 둘게요.', records: rec, client: {} })).reason, 'not_configured')

  // Pre-aborted signal -> aborted with 0 client calls
  const ac = new AbortController(); ac.abort()
  let abortCalls = 0
  const aborted = await judgeConfirmation({ message: '응', previousAnswer: '적어 둘게요.', records: rec, client: { decide: async () => { abortCalls++; return { answers: {} } } }, signal: ac.signal })
  assert.equal(aborted.reason, 'aborted')
  assert.equal(abortCalls, 0)

  // Out-of-range probabilities (99 / -5) must NEVER promote
  const oor = await judgeConfirmation({
    message: '응',
    previousAnswer: '적어 둘게요.',
    records: rec,
    client: {
      decide: async () => ({
        answers: {
          rc_stated_0: { type: 'predicate', probability: 99 },
          rc_confirms_0: { type: 'predicate', probability: 99 },
          rc_rejects_0: { type: 'predicate', probability: -5 },
        },
      }),
    },
  })
  assert.equal(oor.verdicts[0].action, 'keep')

  // Prototype-inherited answers must NEVER promote
  const protoAnswers = Object.create({
    rc_stated_0: { type: 'predicate', probability: 0.99 },
    rc_confirms_0: { type: 'predicate', probability: 0.99 },
    rc_rejects_0: { type: 'predicate', probability: 0.01 },
  })
  const protoRes = await judgeConfirmation({ message: '응', previousAnswer: '적어 둘게요.', records: rec, client: { decide: async () => ({ answers: protoAnswers }) } })
  assert.equal(protoRes.verdicts[0].action, 'keep')

  // Null decide() return must not crash; long message must be bounded; NaN timeoutMs must normalize
  let seenReq = null
  const nullRes = await judgeConfirmation({
    message: '가'.repeat(10_000),
    previousAnswer: '적어 둘게요.',
    records: rec,
    timeoutMs: NaN,
    client: { decide: async req => { seenReq = req; return null } },
  })
  assert.equal(nullRes.status, 'ready')
  assert.equal(nullRes.verdicts[0].action, 'keep')
  assert.equal(seenReq.timeoutMs, 2000)
  assert.ok(seenReq.input.at(-1).content.length <= 4100)
})
