import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { rmSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { RUN_PROJECT_MAX_CANDIDATES, RUN_PROJECT_NONE, RUN_PROJECT_QUESTION, RUN_PROJECT_TALK_TEXT, askRunProjectPick, createRunProjectTalk, listRunProjectReceipts } from './egdesk-run-project-talk.mjs'
import * as Talk from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

// Flag EGDESK_RUN_PROJECT_BY_TALK (default off). Fake decision client, fake bridge, no real model; made-up names and sentences.
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(appDir, '../..')
const BASE = '63ab6b48'
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = (value, calls = [], confidence) => ({ decide: async req => { calls.push(req); return { answers: { run_project_pick: choice(value, confidence) } } } })
const CANDIDATES = [{ board: '물류 Board', project: 'logistics-app' }, { board: '회계 Board', project: 'ledger' }]
const ask = (over = {}) => ({ message: '이번엔 logistics-app에서 해줘', current: 'EG-Desk Agenda', candidates: CANDIDATES, ...over })

test('1: a named project is picked; the request holds the message and names only (no path, no id)', async () => {
  const calls = []
  const r = await askRunProjectPick({ ...ask(), client: fake('project_1', calls) })
  assert.equal(r.status, 'pick'); assert.equal(r.index, 0); assert.equal(r.name, 'logistics-app')
  assert.equal(r.receiptText, '이 요청은 logistics-app에서 실행합니다'); assert.equal(r.receiptText, RUN_PROJECT_TALK_TEXT.receipt('logistics-app'))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].questions.length, 1); assert.equal(calls[0].questions[0].name, 'run_project_pick')
  assert.deepEqual(calls[0].questions[0].choices.map(c => c.value), ['project_1', 'project_2', 'none'])
  assert.equal(calls[0].input, 'Current Project: EG-Desk Agenda\nOther Projects:\n- project_1: logistics-app (Board: 물류 Board)\n- project_2: ledger (Board: 회계 Board)\n\nMessage:\n이번엔 logistics-app에서 해줘')
  // a candidate carrying anything else (a path, ids) never reaches the request: only board and project names are read
  const more = []
  await askRunProjectPick({ ...ask({ candidates: [{ board: '물류 Board', project: 'logistics-app', displayPath: '/Users/someone/work/logistics-app', boardId: 'board-1', rootId: 'root-1' }] }), client: fake('project_1', more) })
  assert.doesNotMatch(JSON.stringify(more[0]), /\/Users\/|board-1|root-1/)
})

test('2: none, an unsure (ambiguous) answer, a failed call, bad input: no pick', async () => {
  assert.equal((await askRunProjectPick({ ...ask({ message: '회의록 정리해줘' }), client: fake('none') })).status, 'none')
  assert.equal((await askRunProjectPick({ ...ask({ message: '그 프로젝트에서 해줘' }), client: fake('project_2', [], 0.4) })).status, 'uncertain')
  assert.equal((await askRunProjectPick({ ...ask(), client: { decide: async () => { throw new Error('down') } } })).status, 'fallback')
  assert.equal((await askRunProjectPick({ ...ask(), client: null })).status, 'fallback')
  const calls = []
  assert.equal(RUN_PROJECT_MAX_CANDIDATES, 8)
  for (const candidates of [[], Array.from({ length: 9 }, (_, i) => ({ board: `B${i + 1}` })), [{ board: 'a\nb' }], [{ board: '' }]]) assert.equal((await askRunProjectPick({ ...ask({ candidates }), client: fake('project_1', calls) })).status, 'none')
  assert.equal(calls.length, 0)
  // existing 1 to 3 candidates stay unchanged
  const three = []
  await askRunProjectPick({ ...ask({ candidates: [{ board: 'A' }, { board: 'B' }, { board: 'C' }] }), client: fake('none', three) })
  assert.deepEqual(three[0].questions[0].choices.map(c => c.value), ['project_1', 'project_2', 'project_3', 'none'])
  // 5 multi-service candidates pass directly to the decision model and pick cleanly
  const five = []
  const multiService = [
    { board: 'Core Board', project: 'app-core' },
    { board: 'Prod Board', project: 'svc-prod' },
    { board: 'Test Board', project: 'svc-test' },
    { board: 'Test Lite Board', project: 'svc-test-lite' },
    { board: 'Status Board', project: 'status-board' },
  ]
  const pickedFive = await askRunProjectPick({ ...ask({ message: '이번엔 svc-test-lite에서 돌려줘', candidates: multiService }), client: fake('project_4', five) })
  assert.equal(five.length, 1)
  assert.deepEqual(five[0].questions[0].choices.map(c => c.value), ['project_1', 'project_2', 'project_3', 'project_4', 'project_5', 'none'])
  assert.equal(pickedFive.status, 'pick'); assert.equal(pickedFive.index, 3); assert.equal(pickedFive.name, 'svc-test-lite')
  // upper boundary: at most 8 candidates plus none
  const eight = []
  await askRunProjectPick({ ...ask({ candidates: Array.from({ length: 8 }, (_, i) => ({ board: `B${i + 1}` })) }), client: fake('none', eight) })
  assert.deepEqual(eight[0].questions[0].choices.map(c => c.value), ['project_1', 'project_2', 'project_3', 'project_4', 'project_5', 'project_6', 'project_7', 'project_8', 'none'])
})

function storeFor(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-run-project-')
  const open = () => openChatStore({ dataDir, ownerScope: 'desktop/profile-a' })
  let store = open()
  t.after(() => { try { store.close() } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }) })
  return { dataDir, get store() { return store }, reopen() { store.close(); store = open(); return store } }
}
function bindNative(store, clientThreadId, conversationId) {
  store.createConversation({ clientThreadId, title: 't', createdAt: 1 })
  store.bindNative({ clientThreadId, conversationId })
}
const receiptsOf = (store, conversationId) => listRunProjectReceipts({ store, conversationId })
const turn = (over = {}) => ({ conversationId: 'c1', runId: 'r1', answerId: 'a1', ...over })

test('3: bridge side: the receipt of a real pick is kept under its turn, once, the same after a restart; another conversation holds nothing', async t => {
  const h = storeFor(t); bindNative(h.store, 'th1', 'c1'); bindNative(h.store, 'th2', 'c2')
  const calls = [], logged = []
  const talk = createRunProjectTalk({ enabled: () => true, client: fake('project_1', calls), store: () => h.store, log: row => logged.push(row) })
  const picked = await talk.pick(ask())
  assert.equal(picked.status, 'pick'); assert.equal(picked.index, 0); assert.equal(picked.receiptText, '이 요청은 logistics-app에서 실행합니다'); assert.ok(picked.pickId)
  assert.deepEqual(Object.keys(picked).sort(), ['index', 'pickId', 'receiptText', 'status'])
  assert.equal(logged[0].useCase, 'chat.run_project_pick')
  assert.deepEqual(receiptsOf(h.store, 'c1'), []) // nothing is stored before the request became a turn
  assert.deepEqual(talk.record({ pickId: 'made-up', turn: turn() }), { status: 'none', reason: 'invalid_input' }) // no receipt without a real pick
  assert.deepEqual(talk.record({ pickId: picked.pickId, turn: turn() }), { status: 'recorded', text: '이 요청은 logistics-app에서 실행합니다' })
  assert.equal(talk.record({ pickId: picked.pickId, turn: turn({ runId: 'r2', answerId: 'a2' }) }).status, 'none') // one pick, one receipt
  const want = [{ runId: 'r1', answerId: 'a1', text: '이 요청은 logistics-app에서 실행합니다' }]
  assert.deepEqual(receiptsOf(h.store, 'c1'), want); assert.deepEqual(talk.receipts('c1'), want)
  assert.deepEqual(receiptsOf(h.reopen(), 'c1'), want)
  assert.deepEqual(receiptsOf(h.store, 'c2'), []) // the other conversation
  assert.equal(h.store.listSettingsTalk('c1').length, 0) // its own event kind
})

test('4: bridge side: none and unsure answer { status: none } only; flag off asks nothing, writes nothing, lists nothing; user_version stays 5', async t => {
  const h = storeFor(t); bindNative(h.store, 'th1', 'c1')
  const on = value => createRunProjectTalk({ enabled: () => true, client: fake(value, [], value === 'project_2' ? 0.4 : undefined), store: () => h.store })
  assert.deepEqual(await on('none').pick(ask()), { status: 'none' })
  assert.deepEqual(await on('project_2').pick(ask()), { status: 'none' })
  const calls = []
  const off = createRunProjectTalk({ enabled: () => false, client: fake('project_1', calls), store: () => h.store })
  assert.deepEqual(await off.pick(ask()), { status: 'none', reason: 'off' })
  assert.deepEqual(off.record({ pickId: 'x', turn: turn() }), { status: 'none', reason: 'off' })
  assert.equal(calls.length, 0); assert.deepEqual(off.receipts('c1'), []); assert.deepEqual(receiptsOf(h.store, 'c1'), [])
  h.store.close()
  const { DatabaseSync } = await import('node:sqlite')
  const file = fs.readdirSync(h.dataDir, { recursive: true }).map(String).find(name => /\.(sqlite|sqlite3|db)$/.test(name))
  assert.ok(file, 'the chat store file')
  const db = new DatabaseSync(path.join(h.dataDir, file), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE event='chat.project.talk'").get().n, 0)
  } finally { db.close() }
})

test('5: routes: without the flag (no handler given) the three paths are unknown routes, exactly as before; with it they answer', async () => {
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const call = async (method, pathname, extra, body) => {
    const sent = []
    const req = Readable.from(body ? [Buffer.from(body)] : [])
    Object.assign(req, { method, url: pathname, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token }, socket: { remoteAddress: '127.0.0.1' } })
    const handled = await handleOntologyHttp(req, new URL(pathname, 'http://127.0.0.1:39218'), { binding, store: () => null, runtime: null, send: (status, data) => sent.push({ status, data }), ...extra })
    return { handled, sent }
  }
  const seen = []
  const talk = { pick: async body => { seen.push(['pick', body]); return { status: 'none' } }, record: body => { seen.push(['record', body]); return { status: 'none' } }, receipts: id => { seen.push(['receipts', id]); return [] } }
  const unknown = await call('POST', '/ontology/no-such-route-at-all', {}, '{}')
  assert.notEqual(unknown.sent[0]?.status, 403); assert.notEqual(unknown.sent[0]?.status, 200)
  for (const [method, pathname, body] of [['POST', '/ontology/run-project-pick', '{"message":"m"}'], ['POST', '/ontology/run-project-receipt', '{"pickId":"p"}'], ['GET', '/ontology/run-project-receipts?conversationId=c1', null]]) {
    const off = await call(method, pathname, {}, body)
    assert.deepEqual(off, await call(method, pathname.replace('run-project', 'no-such'), {}, body), `${pathname} is an unknown route without the flag`)
    const on = await call(method, pathname, { runProjectTalk: talk }, body)
    assert.equal(on.sent[0].status, 200)
  }
  assert.deepEqual(seen, [['pick', { message: 'm' }], ['record', { pickId: 'p' }], ['receipts', 'c1']])
})

// ---- screen rules (pure) ----
const connected = (source, title = 'EG-Desk Agenda', projectId = 'p0') => ({ status: 'ready', value: { status: 'connected', source, inheritance: source === 'board' ? { boardId: 'b0' } : null,
  override: source === 'room' ? { projectId } : null, project: { projectId, title, rootId: 'r0', displayPath: '/Users/someone/EG-Desk Agenda', status: 'connected', source } } })
const BOARDS = [{ boardId: 'b0', title: 'Agenda Board' }, { boardId: 'b1', title: '물류 Board' }, { boardId: 'b2', title: '회계 Board' }]

test('6: origin line: Board inheritance or a room default → one line with the name; anything else keeps the chip', () => {
  assert.deepEqual(Talk.runProjectOriginView({ on: true, requestSelected: false, room: connected('board') }), { source: 'board', name: 'EG-Desk Agenda', text: 'EG-Desk Agenda 폴더에서 실행', path: '/Users/someone/EG-Desk Agenda' })
  assert.equal(Talk.runProjectOriginView({ on: true, requestSelected: false, room: connected('room', '고객 응대') }).text, '고객 응대 폴더에서 실행')
  assert.equal(Talk.runProjectOriginView({ on: false, requestSelected: false, room: connected('board') }), null) // flag off
  assert.equal(Talk.runProjectOriginView({ on: true, requestSelected: true, room: connected('board') }), null) // a per-request choice: the chip with its remove button
  for (const room of [null, { status: 'loading', value: null }, { status: 'error', value: null }, { status: 'ready', value: { status: 'none', source: null, project: null } },
    { status: 'ready', value: { status: 'reconnect-required', source: 'board', project: { title: 'X' } } }, { status: 'ready', value: { status: 'unavailable', source: 'room', project: { title: 'X' } } }]) {
    assert.equal(Talk.runProjectOriginView({ on: true, requestSelected: false, room }), null)
  }
})

test('7: when a send is asked: facts only; a blocked or unconfirmed room is never asked (today\'s block stands)', () => {
  const base = { on: true, threadType: 'dm', content: '이번엔 회계 Board에서 해줘', requestSelected: false, requestInvalid: false, room: connected('board'), boards: BOARDS, busy: false, reserved: false }
  const plan = Talk.runProjectAskPlan(base)
  assert.equal(plan.current, 'EG-Desk Agenda'); assert.equal(plan.currentProjectId, 'p0')
  assert.deepEqual(plan.boards, [{ boardId: 'b2', title: '회계 Board' }, { boardId: 'b1', title: '물류 Board' }]) // the room's own Board is left out; a Board named as written comes first
  assert.deepEqual(Talk.runProjectAskPlan({ ...base, content: '회의록 정리해줘' }).boards.map(b => b.boardId), ['b1', 'b2'])
  for (const over of [{ on: false }, { threadType: 'group' }, { content: '  ' }, { requestSelected: true }, { requestInvalid: true }, { busy: true }, { reserved: true }, { boards: [BOARDS[0]] }, { boards: [] },
    { room: null }, { room: { status: 'loading', value: null } }, { room: { status: 'ready', value: { status: 'unavailable', source: 'room' } } }, { room: { status: 'ready', value: { status: 'reconnect-required', source: 'board' } } }]) {
    assert.equal(Talk.runProjectAskPlan({ ...base, ...over }), null, JSON.stringify(over))
  }
  assert.equal(Talk.runProjectAskPlan({ ...base, boards: Array.from({ length: Talk.RUN_PROJECT_READ_MAX + 3 }, (_, i) => ({ boardId: `x${i}`, title: `Board ${i}` })) }).boards.length, Talk.RUN_PROJECT_READ_MAX)
  // candidates: only Boards whose project link was read as connected, not the current project, not the same project twice, at most 8
  const t = (boardId, projectId, title) => ({ boardId, projectId, rootId: `root-${projectId}`, title, displayPath: `/Users/someone/${title}` })
  const many = { currentProjectId: 'p0', boards: ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map(boardId => ({ boardId, title: `T ${boardId}` })) }
  const got = Talk.runProjectCandidates(many, [t('b1', 'p1', 'one'), null, t('b3', 'p0', 'same as current'), t('b4', 'p1', 'one again'), t('b5', 'p5', 'five'), t('b6', 'p6', 'six')])
  assert.deepEqual(got.map(c => [c.board, c.project, c.target.boardId]), [['T b1', 'one', 'b1'], ['T b5', 'five', 'b5'], ['T b6', 'six', 'b6']])
  const tenBoards = Array.from({ length: 10 }, (_, i) => ({ boardId: `m${i + 1}`, title: `M ${i + 1}` }))
  const tenTargets = tenBoards.map((b, i) => t(b.boardId, `pm${i + 1}`, `svc-${i + 1}`))
  const capped = Talk.runProjectCandidates({ currentProjectId: 'p0', boards: tenBoards }, tenTargets)
  assert.equal(capped.length, 8)
  assert.deepEqual(capped.map(c => c.project), ['svc-1', 'svc-2', 'svc-3', 'svc-4', 'svc-5', 'svc-6', 'svc-7', 'svc-8'])
  assert.equal(Talk.RUN_PROJECT_MAX_CANDIDATES, 8)
  assert.equal(Talk.RUN_PROJECT_MAX_CANDIDATES, RUN_PROJECT_MAX_CANDIDATES)
  assert.ok(Talk.RUN_PROJECT_READ_MAX >= Talk.RUN_PROJECT_MAX_CANDIDATES)
})

// ---- the surface's own code, cut out and run with plain stand-ins ----
const surfacePath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js')
const surface = fs.readFileSync(surfacePath, 'utf8')
// Without git (the full gate's environment) the base commit cannot be read: the comparisons with it are skipped with this reason, the rest of the file runs.
let baseSurface = null, baseSkip = false
try { baseSurface = execGitSyncCached(['show', `${BASE}:${path.relative(repoRoot, surfacePath)}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) }
catch (error) { baseSkip = `base commit ${BASE} cannot be read with git here (${error.code || error.status || 'failed'}): the comparison with the base surface is skipped` }
function block(text, head) {
  const start = text.indexOf(head)
  assert.ok(start >= 0, `found: ${head}`)
  assert.equal(text.indexOf(head, start + 1), -1, `once: ${head}`)
  let depth = 0, i = text.indexOf('{', start + head.length - 1)
  for (; i < text.length; i++) { if (text[i] === '{') depth++; else if (text[i] === '}' && --depth === 0) break }
  return text.slice(start, i + 1)
}
const el = (tag, attrs = {}, ...children) => ({ tag, attrs: { ...attrs, onclick: attrs?.onclick ? 'fn' : undefined }, children: children.flat().filter(child => child != null) })
function projectControl(text, { runProjectTalkUi, room, target = null }) {
  const source = block(text, '  function buildChatRequestProjectControl(thread, bridge) {')
  const state = { codex: { runProjectTalkUi } }
  const ChatState = { clientThreadBinding: thread => thread.id }
  const make = new Function('el', 'state', 'ChatState', 'chatRequestProjectSelection', 'chatRoomProjectState', 'chatProjectDraftActions', 'openChatRequestProjectPanel', 'runProjectTalkModule',
    `${source}\nreturn buildChatRequestProjectControl;`)
  const build = make(el, state, ChatState, () => ({ target, invalid: false, display: target }), () => room, new Map(), () => {}, () => Talk)
  return build({ id: 'th1' }, { ensureRoomProjectDefault() {}, clearRequestProjectTarget() {} })
}
const testids = node => [node.attrs?.data?.testid, ...(node.children || []).filter(child => typeof child === 'object').flatMap(testids)].filter(Boolean)

test('8: screen: with an inherited project the chip and its panel button are gone and one origin line stands; off draws exactly what the base draws', { skip: baseSkip }, () => {
  const on = projectControl(surface, { runProjectTalkUi: true, room: connected('board') })
  assert.deepEqual(testids(on), ['chat-project-origin'])
  assert.equal(on.attrs.data.source, 'board'); assert.equal(on.attrs.role, 'status'); assert.equal(on.attrs.title, '/Users/someone/EG-Desk Agenda')
  assert.deepEqual(on.children, [{ tag: 'span', attrs: { onclick: undefined }, children: ['EG-Desk Agenda 폴더에서 실행'] }])
  assert.doesNotMatch(JSON.stringify(on), /button/)
  // not decided: today's chip (and so the panel) stays, also with the flag on
  const none = { status: 'ready', value: { status: 'none', source: null, project: null } }
  const unavailable = { status: 'ready', value: { status: 'unavailable', source: 'room', project: null } }
  const picked = { boardId: 'b1', projectId: 'p1', rootId: 'r1', title: 'logistics-app', displayPath: '/Users/someone/logistics-app' }
  // Z-C5b D2/D3 Option A localized Board 상속 -> 보드 상속 in buildChatRequestProjectControl since BASE.
  const baseControlBlock = block(baseSurface, '  function buildChatRequestProjectControl(thread, bridge) {')
  assert.ok(baseControlBlock.includes("source === 'board' ? 'Board 상속'"))
  const expectedBaseSurface = baseSurface.replace(baseControlBlock, baseControlBlock.replace("source === 'board' ? 'Board 상속'", "source === 'board' ? '보드 상속'"))
  for (const [room, target] of [[none, null], [unavailable, null], [{ status: 'loading', value: null }, null], [connected('board'), picked]]) {
    assert.deepEqual(projectControl(surface, { runProjectTalkUi: true, room, target }), projectControl(expectedBaseSurface, { runProjectTalkUi: undefined, room, target }))
    assert.ok(testids(projectControl(surface, { runProjectTalkUi: true, room, target })).includes('chat-project-open'))
  }
  // flag off (no capability): the same tree as the base commit's code for every state
  for (const room of [connected('board'), connected('room'), none, unavailable, null]) {
    for (const flag of [undefined, false]) assert.deepEqual(projectControl(surface, { runProjectTalkUi: flag, room }), projectControl(expectedBaseSurface, { runProjectTalkUi: undefined, room }))
  }
})

// bf7f98de / 7a2f4d30: approved Antigravity parity edits to sendMessage (follow-up
// engine routing, authorName label, and omitting Codex contextCapabilities/contextResolution).
function beforeAntigravitySend(send) {
  const edits = [
    [58,
      `          : ['codex', 'claude'].includes(activeThread?.engineId) ? activeThread.engineId`,
      `          : ['codex', 'claude', 'antigravity'].includes(activeThread?.engineId) ? activeThread.engineId`],
    [357,
      `            authorName: authorProfile ? authorProfile.name : engineId === 'claude' ? 'Claude' : 'Codex', ...(authorProfile?.avatar ? { authorAvatar: authorProfile.avatar } : {}) }, state.codex.authStatus, engineId,`,
      `            authorName: authorProfile ? authorProfile.name : engineId === 'claude' ? 'Claude' : engineId === 'antigravity' ? (ChatState.ANTIGRAVITY_UI_TEXT?.label || 'Antigravity') : 'Codex', ...(authorProfile?.avatar ? { authorAvatar: authorProfile.avatar } : {}) }, state.codex.authStatus, engineId,`],
    [390,
      `          runtimeConfig.contextCapabilities = engineId === 'claude' ? (inputReferences.length || token.claudePublishOnly === true ? (claudeBrowserPlan.live ? { ...token.claudeContextCapabilities, reader: false } : token.claudeContextCapabilities) : null)`,
      `          runtimeConfig.contextCapabilities = engineId === 'antigravity' ? null
            : engineId === 'claude' ? (inputReferences.length || token.claudePublishOnly === true ? (claudeBrowserPlan.live ? { ...token.claudeContextCapabilities, reader: false } : token.claudeContextCapabilities) : null)`],
    [394,
      `          runtimeConfig.contextResolution = engineId === 'claude' ? null : ChatState.contextResolutionForSend(state.contextSuggest?.byThread?.[activeThread.id], selectedInputs,`,
      `          runtimeConfig.contextResolution = (engineId === 'claude' || engineId === 'antigravity') ? null : ChatState.contextResolutionForSend(state.contextSuggest?.byThread?.[activeThread.id], selectedInputs,`],
  ]
  for (const [line, , approved] of edits) {
    assert.equal(send.split(approved).length - 1, 1, `bf7f98de: sendMessage line ${line} must appear once`)
  }
  const lines = send.split('\n')
  for (const [line, original, approved] of edits.reverse()) {
    const start = line - 1, size = approved.split('\n').length
    assert.equal(lines.slice(start, start + size).join('\n'), approved, `bf7f98de: sendMessage line ${line}`)
    lines.splice(start, size, ...original.split('\n'))
  }
  return lines.join('\n')
}

// errcid9 (baa60e01): approved first-ordinary-send CID isolation edits to sendMessage.
function beforeErrCidSend(send) {
  send = beforeAntigravitySend(send)
  const edits = [
    [22,
      `        let briefingProof = null, stopBoardWatch = null;`,
      `        let briefingProof = null, stopBoardWatch = null, priorCids = null;`],
    [153,
      `        let submittedDraft;`,
      `        // Only a first send can recover a CID from a failure. An account switch
        // or room replacement while it waits must not free a previously owned CID.
        if (!activeThread.conversationId) {
          priorCids = new Set(state.codex.threads.flatMap(thread => [thread.conversationId, thread.retainedNativeBinding?.conversationId]));
          priorCids.clientThreadId = sendBinding;
          // Hold only a reference for a load already in progress. Later pages
          // feed this send directly, including loads that start after it.
          if (state.codex.loadingHistoryCids) priorCids.loading = [...state.codex.loadingHistoryCids];
          // Non-enumerable, scoped to preparation through settlement, never persisted.
          if (!state.codex.pendingFirstSendCids) {
            Object.defineProperty(state.codex, 'pendingFirstSendCids', { value: new Set(), configurable: true });
          }
          state.codex.pendingFirstSendCids.add(priorCids);
        }
        let submittedDraft;`],
    [348,
      `        const registerPending = () => {`,
      `        let submittedRequest = null, boardPlan = null, roomsAtPost = null;
        const registerPending = () => {`],
    [359,
      `          appendMessageToThread(activeThread.id, createCodexMessage('user', content, 'submitting', {`,
      `          submittedRequest = protocol.requests[requestId];
          appendMessageToThread(activeThread.id, createCodexMessage('user', content, 'submitting', {`],
    [429,
      `          let boardPlan = null, boardRecipients = [];`,
      `          let boardRecipients = [];`],
    [459,
      `          const pendingSend = boardPlan`,
      `          // Preparation may have admitted a neighbor since entry. The surface
          // replaces room records; retain only the list of references for a
          // first ordinary send, never copy messages or scan protocol history here.
          if (priorCids && !boardPlan && !restorePersistent && state.codex.threads.length > 1) roomsAtPost = state.codex.threads.slice();
          const pendingSend = boardPlan`],
    [526,
      `            error.accepted = result.accepted;`,
      `            error.requestId = result.requestId;
            error.clientThreadId = result.clientThreadId;
            error.accepted = result.accepted;`],
    [541,
      `          if (restorePersistent && ChatState.persistentEventAccepted(protocol, request, activeThread)) {`,
      `          if (request !== submittedRequest || request.requestId !== requestId || request.clientThreadId !== sendBinding || request.localThreadId !== activeThread.id) {
            return { requestId, accepted: false, status: 'unconfirmed' };
          }
          if (restorePersistent && ChatState.persistentEventAccepted(protocol, request, activeThread)) {`],
    [570,
      `          // u5: only the 409 (a native thread that has no Browser tools) is "made before the tools"; the 503 (the engine's tool contract is not verified) keeps the runtime's own message`,
      `          // A late HTTP error cannot change an already settled turn or the next selection.
          if (request.runId) {
            clearAcceptedClaudeDraft(); clearBoardSubmittedDraft();
            return { requestId, accepted: request.status === 'accepted', status: request.status };
          }
          if (request.status === 'failed' || request.status === 'reconciled') return { requestId, accepted: false, status: request.status };
          // u5: only the 409 (a native thread that has no Browser tools) is "made before the tools"; the 503 (the engine's tool contract is not verified) keeps the runtime's own message`],
    [611,
      `          // A failed or mismatched one-shot response is not a native binding.
          if (error.conversationId && !restorePersistent) {
            request.conversationId = error.conversationId;
            updateThreadById(activeThread.id, thread => ({ ...thread, conversationId: error.conversationId, ...ChatState.nativeBindingForRun(thread, { conversationId: error.conversationId, accountKey: request.accountKey }) }));
          }
          // An event can prove acceptance before a failed/late HTTP response arrives.
          if (request.runId) { clearAcceptedClaudeDraft(); clearBoardSubmittedDraft(); }`,
      `          // A first ordinary send can learn its own CID even if turn/start failed.
          // A failure cannot move an existing binding or import a Board member's CID.
          const room = getCodexThreadById(state.codex, activeThread.id);
          const cid = error.conversationId;
          const occupies = other => other.conversationId === cid || other.retainedNativeBinding?.conversationId === cid;
          // A neighbor may have been accepted and deleted entirely during the
          // POST. Its request or run still identifies the original local/wire pair.
          const foreign = record => record?.conversationId === cid && (
            (record.localThreadId != null && record.localThreadId !== room.id) ||
            (record.clientThreadId != null && record.clientThreadId !== sendBinding));
          if (!restorePersistent && !boardPlan && typeof cid === 'string' && cid.trim()
              && !activeThread.conversationId && !request.conversationId && room && !room.conversationId && !ChatState.nativeBindingHeld(room)
              && (error.requestId == null || error.requestId === requestId) && (error.clientThreadId == null || error.clientThreadId === sendBinding)
              && priorCids && !priorCids.has(cid)
              && !priorCids.loading?.some(load => load.has(cid) && load.get(cid) !== sendBinding)
              && !roomsAtPost?.some(occupies) && !state.codex.threads.some(occupies)
              && !Object.values(protocol.requests).some(foreign) && !Object.values(protocol.runs).some(foreign)) {
            request.conversationId = cid;
            updateThreadById(activeThread.id, thread => ({ ...thread, conversationId: cid, ...ChatState.nativeBindingForRun(thread, { conversationId: cid, accountKey: request.accountKey }) }));
          }`],
    [660,
      `        } finally { stopBoardWatch?.(); briefingProof?.dispose(); editedDraftWatch?.release(); sendOwnerWatch?.release(); }`,
      `        } finally {
          if (priorCids && state.codex.pendingFirstSendCids?.delete(priorCids)) {
            if (!state.codex.pendingFirstSendCids.size) delete state.codex.pendingFirstSendCids;
          }
          stopBoardWatch?.(); briefingProof?.dispose(); editedDraftWatch?.release(); sendOwnerWatch?.release();
        }`],
  ]
  const lines = send.split('\n')
  for (const [line, original, approved] of edits.reverse()) {
    const start = line - 1, size = approved.split('\n').length
    assert.equal(lines.slice(start, start + size).join('\n'), approved, `errcid9: sendMessage line ${line}`)
    lines.splice(start, size, ...original.split('\n'))
  }
  return lines.join('\n')
}

// 88b16b34: the ten approved persistent-mode edits to sendMessage, relative
// to 8259bfc3 (identical here to b13d75e3). Each row is a 1-based method
// line in the approved version, the exact original and its exact replacement.
// One context line on either side pins insertions as well as replacements.
// No new git dependency: the old BASE comparison below checks the result.
function beforePersistentSend(send) {
  send = beforeErrCidSend(send)
  const edits = [
    [142,
      `            || (activeThread.conversationId && !ChatState.canResumeNativeThread(activeThread, state.codex.authStatus, state.codex))) return;
        let submittedDraft;`,
      `            || (activeThread.conversationId && !ChatState.canResumeNativeThread(activeThread, state.codex.authStatus, state.codex))) return;
        // A selected mode belongs to one manual composer send, never a retry,
        // memo, Board fan-out, or an earlier press still preparing its inputs.
        const persistentSendCurrent = () => {
          const current = getCodexThreadById(state.codex, activeThread.id);
          if ((Object.hasOwn(options, 'initialPersistentPick') && options.initialPersistentPick !== activeThread.persistentPick)
              || current?.persistentPick !== activeThread.persistentPick) return false;
          const view = ChatState.chatModelView(current, { ...state.codex, engineId });
          return !view.blocked && (!view.persistent || !!owner && !reservation && !groupSend);
        };
        if (!persistentSendCurrent()) return reportBoardBlock(ChatState.PERSISTENT_RESELECT);
        let submittedDraft;`],
    [332,
      `        if (briefingProof && !briefingProof.current()) { failBriefingSend(); return; }
        const registerPending = () => {`,
      `        if (briefingProof && !briefingProof.current()) { failBriefingSend(); return; }
        if (!persistentSendCurrent()) { epochScope.finish(token); return reportBoardBlock(ChatState.PERSISTENT_RESELECT); }
        const registerPending = () => {`],
    [357,
      `        if (!briefingProof && !submittedBoard) { registerPending(); emit(); }
        let receiptWatch = null, responseRoutingMismatch = false;
        try {`,
      `        if (!briefingProof && !submittedBoard) { registerPending(); emit(); }
        let receiptWatch = null, responseRoutingMismatch = false, restorePersistent = null;
        try {`],
    [366,
      `          const modelFields = ChatState.chatModelSendFields(sendingThread, ChatState.chatModelView(sendingThread, {
            engineId, engines: state.codex.engines, auth: state.codex.authStatus, engineConfiguration: state.codex.engineConfiguration }));
          runtimeConfig.model = modelFields.model;`,
      `          const modelFields = ChatState.chatModelSendFields(sendingThread, ChatState.chatModelView(sendingThread, {
            engineId, engines: state.codex.engines, auth: state.codex.authStatus, connected: state.codex.connected, engineConfiguration: state.codex.engineConfiguration,
            profileEngines: state.codex.profileEngines, chatProtocol: state.codex.chatProtocol }));
          runtimeConfig.model = modelFields.model;`],
    [434,
      `          if (typeof postScreenSnapshot === 'function') postScreenSnapshot('turn');
          const pendingSend = boardPlan`,
      `          if (typeof postScreenSnapshot === 'function') postScreenSnapshot('turn');
          const beforeDispatch = getCodexThreadById(state.codex, activeThread.id);
          const currentSelection = persistentSendCurrent() && ChatState.persistentRuntimeMatches(beforeDispatch, runtimeConfig, state.codex);
          if (currentSelection && chatRequest.effort === 'persistent') {
            restorePersistent = ChatState.consumePersistent(beforeDispatch, state.codex, protocol.requests[requestId]);
          }
          if (!currentSelection || (chatRequest.effort === 'persistent' && !restorePersistent)) {
            throw Object.assign(new Error(ChatState.PERSISTENT_RESELECT), { accepted: false, code: 'PERSISTENT_RESELECT' });
          }
          const pendingSend = boardPlan`],
    [491,
      `            syncProtocolRun(run);
            return { requestId, accepted: run.requestId === requestId && protocol.requests[requestId]?.status === 'accepted' };
          } else {`,
      `            syncProtocolRun(run);
            const accepted = run.requestId === requestId && protocol.requests[requestId]?.status === 'accepted';
            if (accepted && activeThread.persistentPick) {
              if (restorePersistent) restorePersistent(getCodexThreadById(state.codex, activeThread.id));
              else updateThreadById(activeThread.id, thread => thread.persistentPick === activeThread.persistentPick
                ? { ...thread, persistentPick: null } : thread);
            }
            return { requestId, accepted };
          } else {`],
    [518,
      `          }
          if (responseRoutingMismatch) {`,
      `          }
          if (restorePersistent && ChatState.persistentEventAccepted(protocol, request, activeThread)) {
            restorePersistent(getCodexThreadById(state.codex, activeThread.id));
            clearBoardSubmittedDraft();
            return { requestId, accepted: true, status: 'accepted' };
          }
          if (responseRoutingMismatch) {`],
    [558,
      `          if (profileText) error.message = profileText;
          // A refused model or effort returns the room's choice to the default.
          const modelReset = ChatState.chatModelRejectionReset(error.code);
          if (modelReset) updateThreadById(activeThread.id, thread => ({ ...thread, ...modelReset }));
          // CTX-03: a refused suggestion choice says why in Korean; an expired list is`,
      `          if (profileText) error.message = profileText;
          // A refused persistent request (or its explicit ordinary reset) never retries a default.
          const modelReset = ChatState.chatModelRejectionReset(error.code);
          if (activeThread.persistentPick) {
            ChatState.invalidatePersistentPick(activeThread);
            if (modelReset || error.code === 'ACCOUNT_CHANGED') error.message = ChatState.PERSISTENT_RESELECT;
          } else if (modelReset) updateThreadById(activeThread.id, thread => thread.persistentPick ? thread : { ...thread, ...modelReset });
          // CTX-03: a refused suggestion choice says why in Korean; an expired list is`],
    [579,
      `          if (error.code === 'RESOLUTION_EXPIRED') expireContextSuggestions(activeThread.id);
          if (error.conversationId) {
            request.conversationId = error.conversationId;`,
      `          if (error.code === 'RESOLUTION_EXPIRED') expireContextSuggestions(activeThread.id);
          // A failed or mismatched one-shot response is not a native binding.
          if (error.conversationId && !restorePersistent) {
            request.conversationId = error.conversationId;`],
    [611,
      `          return { requestId, accepted: request.status === 'accepted' && !!request.runId, status: request.status };
        } finally { receiptWatch?.dispose(); epochScope.finish(token); if (epochScope.valid(token)) emit(); }
        } finally { stopBoardWatch?.(); briefingProof?.dispose(); editedDraftWatch?.release(); sendOwnerWatch?.release(); }`,
      `          return { requestId, accepted: request.status === 'accepted' && !!request.runId, status: request.status };
        } finally {
          if (restorePersistent) ChatState.finishPersistentPost(protocol.requests[requestId]);
          receiptWatch?.dispose(); epochScope.finish(token); if (epochScope.valid(token)) emit();
        }
        } finally { stopBoardWatch?.(); briefingProof?.dispose(); editedDraftWatch?.release(); sendOwnerWatch?.release(); }`],
  ]
  const lines = send.split('\n')
  // Work backwards so replacing a later edit cannot shift an earlier one.
  for (const [line, original, approved] of edits.reverse()) {
    const start = line - 1, size = approved.split('\n').length
    assert.equal(lines.slice(start, start + size).join('\n'), approved, `88b16b34: sendMessage line ${line}`)
    lines.splice(start, size, ...original.split('\n'))
  }
  return lines.join('\n')
}

test('9: screen: the send block is the base commit\'s code, byte for byte; sendMessage only gained its registered guarded lines', { skip: baseSkip }, () => {
  assert.equal(block(surface, '  function chatRoomProjectSendBlock(thread) {'), block(baseSurface, '  function chatRoomProjectSendBlock(thread) {'))
  // Z-C5b D2/D3 Option A localized fallback 'Board' -> '보드' in chatRequestProjectCandidates since BASE.
  const candBlock = block(surface, '  function chatRequestProjectCandidates() {')
  const baseCandBlock = block(baseSurface, '  function chatRequestProjectCandidates() {')
  assert.equal(candBlock, baseCandBlock.replaceAll("|| 'Board'", "|| '보드'"))
  const guard = "        if (state.codex.runProjectTalkUi === true && options.runProjectTalkDone !== true && typeof this?.runProjectTalkSend === 'function') return this.runProjectTalkSend(options);\n"
  // S10 decides once from the submitted draft, then strips native-only fields before dispatch.
  const plan = "        if (engineId === 'antigravity' && antigravityLiveDraft(selectedInputs, submittedDraft.briefingInputs.length)) token.antigravityLiveSend = true;\n", finish = "          if (token.antigravityLiveSend === true) omitAntigravityLiveContext(chatRequest);\n"
  const send = block(surface, '      async sendMessage(options = {}) {')
  assert.ok(send.includes("        const selectedInputs = submittedDraft.inputSources;\n" + plan))
  assert.ok(send.includes(finish + "          receiptWatch = createAcceptedReceiptWatch(activeThread.id"))
  // Z-C5b D2/D3 Option A localized four error strings in sendMessage since BASE.
  const copyPairs = [
    ['선택한 Browser 조작 권한이 만료됐습니다. 현재 Browser에서 다시 선택해 주세요.', '선택한 브라우저 조작 권한이 만료됐습니다. 현재 브라우저에서 다시 선택해 주세요.'],
    ['선택한 Browser 연결이 바뀌었습니다. Browser를 다시 선택한 뒤 전송해 주세요.', '선택한 브라우저 연결이 바뀌었습니다. 브라우저를 다시 선택한 뒤 전송해 주세요.'],
    ['이 대화는 Browser 조작 도구가 등록되기 전에 만들어졌습니다. 기존 기록과 초안은 유지됩니다. 새 Chat을 만든 뒤 Browser에서 이번 실행의 조작 대상을 다시 선택해 주세요.', '이 대화는 브라우저 조작 도구가 등록되기 전에 만들어졌습니다. 기존 기록과 초안은 유지됩니다. 새 대화를 만든 뒤 브라우저에서 이번 실행의 조작 대상을 다시 선택해 주세요.'],
    ['실행 프로젝트 연결이 바뀌었거나 사용할 수 없습니다. 프로젝트 상세에서 Board와 전체 위치를 다시 확인하세요. 자동으로 다른 폴더에서 실행하지 않습니다.', '실행 프로젝트 연결이 바뀌었거나 사용할 수 없습니다. 프로젝트 상세에서 보드와 전체 위치를 다시 확인하세요. 자동으로 다른 폴더에서 실행하지 않습니다.'],
  ]
  let expectedSend = block(baseSurface, '      async sendMessage(options = {}) {')
  for (const [oldCopy, newCopy] of copyPairs) {
    assert.ok(send.includes(newCopy), newCopy)
    assert.ok(expectedSend.includes(oldCopy), oldCopy)
    expectedSend = expectedSend.replace(oldCopy, newCopy)
  }
  assert.ok(send.startsWith('      async sendMessage(options = {}) {\n' + guard))
  assert.equal(beforePersistentSend(send).replace(guard, '').replace(plan, '').replace(finish, ''), expectedSend)
  assert.equal(surface.split('실행 프로젝트 확인 필요').length, baseSurface.split('실행 프로젝트 확인 필요').length)
  // the new screen state is read only behind the capability
  assert.equal(surface.split('runProjectTalkUi === true').length - 1, 4); assert.equal(baseSurface.includes('runProjectTalk'), false)
})

// The send wrapper itself, with a fake bridge behind the real controller.
function sendWorld({ answer = { status: 'none' }, boards = BOARDS, projects = { b1: ['p1', 'logistics-app'], b2: ['p2', 'ledger'] }, room = connected('board'), block = null } = {}) {
  const threads = { th1: { id: 'th1', type: 'dm', requestProjectTarget: null }, th2: { id: 'th2', type: 'dm', requestProjectTarget: null } }
  const state = { codex: { activeThreadId: 'th1', threadDraftRevisions: {}, threadDrafts: { th1: '이번엔 logistics-app에서 해줘', th2: '다른 방 초안' }, activityRoomGeneration: 0 } }
  const log = { asked: [], recorded: [], sends: [], reads: [], released: 0 }
  const fetchFake = async (url, init) => {
    const text = String(url)
    if (text.startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    if (text.endsWith('/ontology/run-project-pick')) { log.asked.push(JSON.parse(init.body)); const out = typeof answer === 'function' ? await answer(state, threads) : answer; return { ok: true, json: async () => out } }
    if (text.endsWith('/ontology/run-project-receipt')) { log.recorded.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ status: 'recorded' }) } }
    return { ok: true, json: async () => ({ status: 'ok', receipts: [] }) }
  }
  const controller = Talk.createRunProjectTalkController({ fetch: fetchFake })
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const ChatState = { clientThreadBinding: thread => thread?.id, requestProjectTargetsMatch: same }
  const method = (() => {
    const head = '      async runProjectTalkSend(options = {}) {'
    const start = surface.indexOf(head); assert.ok(start > 0)
    let depth = 0, i = surface.indexOf('{', start + head.length - 1)
    for (; i < surface.length; i++) { if (surface[i] === '{') depth++; else if (surface[i] === '}' && --depth === 0) break }
    return surface.slice(start, i + 1)
  })()
  const make = new Function('state', 'ChatState', 'getActiveCodexThread', 'getCodexThreadById', 'getCodexThreadDraft', 'chatRequestProjectSelection', 'chatRoomProjectState', 'chatRequestProjectCandidates',
    'threadBusy', 'chatRoomProjectSendBlock', 'memoAskSendReservations', 'runProjectTalkModule', 'runProjectTalkController', `return ({ ${method} });`)
  const bridge = make(state, ChatState, s => threads[s.activeThreadId], (s, id) => threads[id], (s, id) => s.threadDrafts[id] || '', thread => ({ target: thread.requestProjectTarget, invalid: false }),
    () => room, () => boards, () => false, () => block, new Map(), () => Talk, () => controller)
  Object.assign(bridge, {
    async readRequestProject(boardId) { log.reads.push(boardId); const found = projects[boardId]; if (!found) throw new Error('not connected'); return { boardId, projectId: found[0], rootId: `root-${found[0]}`, title: found[1], displayPath: `/Users/someone/${found[1]}` } },
    setRequestProjectTarget(threadId, target) { threads[threadId] = { ...threads[threadId], requestProjectTarget: target }; state.codex.threadDraftRevisions[threadId] = (state.codex.threadDraftRevisions[threadId] || 0) + 1; return true },
    captureManualSendOwner(threadId) { return { threadId, binding: threadId, roomGeneration: 0, current: () => true, release: () => { log.released++ } } },
    async sendMessage(options) {
      const thread = threads[state.codex.activeThreadId]
      log.sends.push({ threadId: thread.id, target: thread.requestProjectTarget, done: options.runProjectTalkDone, owner: !!options.manualOwner })
      if (block) return undefined // today's block: nothing is sent
      threads[thread.id] = { ...thread, requestProjectTarget: null }
      return { requestId: `req-${log.sends.length}`, accepted: true }
    },
  })
  return { bridge, threads, state, log, controller }
}

test('10: saying "do this one in project Y" sets that request\'s run project for this conversation only, sends, and leaves a receipt under the answer', async () => {
  const w = sendWorld({ answer: { status: 'pick', index: 0, pickId: 'pick-1', receiptText: '이 요청은 logistics-app에서 실행합니다' } })
  const result = await w.bridge.runProjectTalkSend({ manualOwner: { threadId: 'th1', binding: 'th1', roomGeneration: 0, current: () => true } })
  assert.deepEqual(result, { requestId: 'req-1', accepted: true })
  assert.deepEqual(w.log.reads, ['b1', 'b2']) // the room's own Board b0 is not a candidate
  assert.deepEqual(w.log.asked, [{ message: '이번엔 logistics-app에서 해줘', current: 'EG-Desk Agenda', candidates: [{ board: '물류 Board', project: 'logistics-app' }, { board: '회계 Board', project: 'ledger' }] }])
  assert.doesNotMatch(JSON.stringify(w.log.asked), /\/Users\/|root-|"b1"|"p1"/) // names only leave the screen
  assert.equal(w.log.sends.length, 1)
  assert.deepEqual(w.log.sends[0], { threadId: 'th1', target: { boardId: 'b1', projectId: 'p1', rootId: 'root-p1', title: 'logistics-app', displayPath: '/Users/someone/logistics-app' }, done: true, owner: true })
  assert.equal(w.threads.th2.requestProjectTarget, null) // the other conversation
  assert.equal(w.log.released, 1)
  assert.deepEqual(w.controller.liveFor('req-1'), { pickId: 'pick-1', text: '이 요청은 logistics-app에서 실행합니다', recorded: false })
  assert.equal(w.controller.liveFor('req-9'), null); assert.equal(w.controller.held('th1'), null)
  // once the request is a turn with an answer the receipt is recorded once, with that turn's ids
  await w.controller.record('req-1', { conversationId: 'c1', runId: 'r1', answerId: 'a1' }); await w.controller.record('req-1', { conversationId: 'c1', runId: 'r1', answerId: 'a1' })
  assert.deepEqual(w.log.recorded, [{ pickId: 'pick-1', turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } }])
})

test('11: none, unsure or a failed question: the message is sent as it is, in the project it had; no receipt', async () => {
  for (const answer of [{ status: 'none' }, { status: 'pick', index: 7, pickId: 'x', receiptText: 'y' }, () => { throw new Error('bridge down') }]) {
    const w = sendWorld({ answer })
    const result = await w.bridge.runProjectTalkSend({})
    assert.deepEqual(result, { requestId: 'req-1', accepted: true })
    assert.deepEqual(w.log.sends, [{ threadId: 'th1', target: null, done: true, owner: false }])
    assert.equal(w.log.asked.length, 1); assert.equal(w.controller.liveFor('req-1'), null); assert.equal(w.threads.th1.requestProjectTarget, null)
  }
})

test('12: a room whose project cannot be confirmed stays blocked: it is not asked, nothing is set, the send meets today\'s block', async () => {
  const unavailable = { status: 'ready', value: { status: 'unavailable', source: 'room', project: null } }
  for (const world of [{ room: unavailable, block: 'blocked' }, { room: { status: 'loading', value: null }, block: 'blocked' }, { room: connected('board'), block: 'blocked' }]) {
    const w = sendWorld({ ...world, answer: { status: 'pick', index: 0, pickId: 'pick-1', receiptText: 'x' } })
    assert.equal(await w.bridge.runProjectTalkSend({}), undefined)
    assert.equal(w.log.asked.length, 0); assert.equal(w.log.reads.length, 0)
    assert.deepEqual(w.log.sends, [{ threadId: 'th1', target: null, done: true, owner: false }]) // handed to sendMessage, which refuses as before
    assert.equal(w.threads.th1.requestProjectTarget, null)
  }
})

test('13: no other connected project, a draft that moved while the question was open, a second press: nothing is changed', async () => {
  const lonely = sendWorld({ projects: {} })
  await lonely.bridge.runProjectTalkSend({})
  assert.equal(lonely.log.asked.length, 0); assert.equal(lonely.log.sends.length, 1)
  const moved = sendWorld({ answer: (state) => { state.codex.threadDrafts.th1 = '고쳐 쓴 초안'; return { status: 'pick', index: 0, pickId: 'pick-1', receiptText: 'x' } } })
  assert.equal(await moved.bridge.runProjectTalkSend({}), undefined)
  assert.equal(moved.log.sends.length, 0); assert.equal(moved.threads.th1.requestProjectTarget, null); assert.equal(moved.controller.asking('th1'), false)
  const left = sendWorld({ answer: (state) => { state.codex.activeThreadId = 'th2'; return { status: 'pick', index: 0, pickId: 'pick-1', receiptText: 'x' } } })
  assert.equal(await left.bridge.runProjectTalkSend({}), undefined)
  assert.equal(left.log.sends.length, 0); assert.equal(left.threads.th1.requestProjectTarget, null); assert.equal(left.threads.th2.requestProjectTarget, null)
  let release
  const slow = sendWorld({ answer: () => new Promise(resolve => { release = () => resolve({ status: 'none' }) }) })
  const first = slow.bridge.runProjectTalkSend({})
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(await slow.bridge.runProjectTalkSend({}), undefined) // the second press while the question is open
  release(); await first
  assert.equal(slow.log.asked.length, 1); assert.equal(slow.log.sends.length, 1)
})

test('14: a pick the person removed before sending leaves no receipt; a pick whose send was not accepted waits with its draft', async () => {
  const w = sendWorld({ answer: { status: 'pick', index: 1, pickId: 'pick-2', receiptText: '이 요청은 ledger에서 실행합니다' } })
  w.bridge.sendMessage = async options => { w.log.sends.push({ target: w.threads.th1.requestProjectTarget, done: options.runProjectTalkDone }); return undefined } // refused before anything was sent
  await w.bridge.runProjectTalkSend({})
  assert.equal(w.threads.th1.requestProjectTarget.projectId, 'p2'); assert.equal(w.controller.held('th1').pickId, 'pick-2')
  // the same draft sent again: not asked twice, the receipt follows the accepted request
  w.bridge.sendMessage = async () => { w.threads.th1 = { ...w.threads.th1, requestProjectTarget: null }; return { requestId: 'req-2', accepted: true } }
  await w.bridge.runProjectTalkSend({})
  assert.equal(w.log.asked.length, 1); assert.equal(w.controller.liveFor('req-2').text, '이 요청은 ledger에서 실행합니다')
  // removed by the person: forgotten
  let asked = 0
  const r = sendWorld({ answer: () => (asked++ ? { status: 'none' } : { status: 'pick', index: 0, pickId: 'pick-3', receiptText: 'x' }) })
  r.bridge.sendMessage = async () => undefined
  await r.bridge.runProjectTalkSend({})
  r.threads.th1 = { ...r.threads.th1, requestProjectTarget: null }; r.state.codex.threadDrafts.th1 = '회의록 정리해줘'
  r.bridge.sendMessage = async () => ({ requestId: 'req-3', accepted: true })
  await r.bridge.runProjectTalkSend({})
  assert.equal(r.controller.held('th1'), null); assert.equal(r.controller.liveFor('req-3'), null); assert.equal(asked, 2)
})

test('15: declared: the egress line, the real-engine list and the capability spread name the flag', () => {
  const read = rel => fs.readFileSync(path.join(appDir, rel), 'utf8')
  assert.match(read('helper/egdesk-decision-egress.mjs'), /'egdesk-run-project-talk\.mjs': \['run_text: [^\n]*no paths/)
  assert.match(read('helper/egdesk-real-engine-check.mjs'), /'EGDESK_RUN_PROJECT_BY_TALK', \/\/ round n/)
  assert.match(read('helper/codex-bridge-server.mjs'), /\.\.\.\(runProjectTalk && decisionUsable\(\) \? \{ runProjectTalk: true \} : \{\}\),/)
  assert.match(read('helper/codex-bridge-server.mjs'), /const runProjectTalk = process\.env\.EGDESK_RUN_PROJECT_BY_TALK === 'on'\n  \? createRunProjectTalk\(/)
  // one place for the sentences: the helper re-exports the screen module's constant; no em dash
  assert.equal(RUN_PROJECT_TALK_TEXT, Talk.RUN_PROJECT_TALK_TEXT)
  for (const text of [RUN_PROJECT_TALK_TEXT.origin('가'), RUN_PROJECT_TALK_TEXT.receipt('가')]) assert.doesNotMatch(text, /\u2014/)
  if (baseSurface != null) assert.equal(surface.split('폴더에서 실행').length, baseSurface.split('폴더에서 실행').length)
  assert.equal(surface.includes('에서 실행합니다'), false)
})

// ---- lane PROJ2: the press shows at once as a request on its way (existing screen states only) ----
function cut(text, from, to) {
  const a = text.indexOf(from); assert.ok(a >= 0, `found: ${from}`); assert.equal(text.indexOf(from, a + 1), -1, `once: ${from}`)
  const b = text.indexOf(to, a + from.length); assert.ok(b > a, `end: ${to}`)
  return text.slice(a, b + to.length)
}
// The status line's three statements and the composer's block line, cut from the surface and run with plain stand-ins.
function statusLine(text, { asking, requests = [], run = null }) {
  const source = cut(text, '        const pending = threadRequests.find(', ': codexRunLabel(run);')
  const args = ['threadRequests', 'activeThread', 'run', 'codex', 'bindingHeld', 'codexRunLabel']
  const values = [requests, { id: 'th1' }, run, { chatProtocol: {} }, false, r => (r ? '응답 중' : '준비됨')]
  if (asking !== undefined) { args.push('runProjectTalkAsking'); values.push(id => asking === true && id === 'th1') }
  return new Function(...args, `${source}\nreturn { status, statusText, pending: pending ? pending.status : null };`)(...values)
}
function sendBlocked(text, { asking, isSending = false, replyNow = false }) {
  const source = cut(text, '              const sendingBlocked = ', '&& !replyNow;')
  const args = ['codex', 'replyNow', 'activeThread'], values = [{ isSending }, replyNow, { id: 'th1' }]
  if (asking !== undefined) { args.push('runProjectTalkAsking'); values.push(id => asking === true && id === 'th1') }
  return !!new Function(...args, `${source}\nreturn sendingBlocked;`)(...values)
}
const askingFact = chat => new Function('runProjectTalkChat', `${cut(surface, '  function runProjectTalkAsking(threadId) {', '\n')}\nreturn runProjectTalkAsking;`)(chat)

test('16: on: right after the press (before the judgment) the room shows the existing "being sent" state; after the judgment exactly one send and the state is gone', async () => {
  let release
  const w = sendWorld({ answer: () => new Promise(resolve => { release = () => resolve({ status: 'pick', index: 0, pickId: 'pick-1', receiptText: '이 요청은 logistics-app에서 실행합니다' }) }) })
  const frames = []
  const asking = askingFact(w.controller)
  w.bridge.redrawForRunProjectTalk = () => { frames.push({ asking: asking('th1'), line: statusLine(surface, { asking: asking('th1') }), blocked: sendBlocked(surface, { asking: asking('th1') }), sends: w.log.sends.length }) }
  assert.equal(asking('th1'), false)
  const first = w.bridge.runProjectTalkSend({})
  // synchronously after the press: nothing was read or asked yet, and the screen was already drawn again as 'being sent'
  assert.equal(w.log.asked.length, 0); assert.equal(w.log.sends.length, 0)
  assert.deepEqual(frames, [{ asking: true, line: { status: 'submitting', statusText: '요청 보내는 중', pending: 'submitting' }, blocked: true, sends: 0 }])
  assert.equal(asking('th2'), false) // the other room is not marked
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(await w.bridge.runProjectTalkSend({}), undefined) // a second press joins nothing new: one question, and the composer says why (the existing block)
  assert.equal(w.log.asked.length, 1); assert.equal(w.log.sends.length, 0)
  release(); assert.deepEqual(await first, { requestId: 'req-1', accepted: true })
  assert.equal(w.log.asked.length, 1); assert.equal(w.log.sends.length, 1); assert.equal(w.log.sends[0].target.projectId, 'p1')
  assert.equal(frames.length, 2) // one redraw when the question opened, one when it closed (before the send draws its own bubble)
  assert.deepEqual(frames[1], { asking: false, line: { status: 'ready', statusText: '준비됨', pending: null }, blocked: false, sends: 0 })
  assert.equal(asking('th1'), false)
  // no question (nothing to name): no 'being sent' frame of this flow at all, the send is the ordinary one
  const lonely = sendWorld({ projects: {} }); const lonelyFrames = []
  lonely.bridge.redrawForRunProjectTalk = () => lonelyFrames.push(lonely.controller.asking('th1'))
  await lonely.bridge.runProjectTalkSend({})
  assert.deepEqual(lonelyFrames, [true, false]); assert.equal(lonely.log.asked.length, 0); assert.equal(lonely.log.sends.length, 1)
  const blocked = sendWorld({ room: { status: 'loading', value: null }, block: 'blocked' }); const blockedFrames = []
  blocked.bridge.redrawForRunProjectTalk = () => blockedFrames.push(1)
  await blocked.bridge.runProjectTalkSend({}); assert.deepEqual(blockedFrames, []) // not asked: nothing claims 'being sent'
})

test('17: a failed, refused or timed-out judgment: one send in the project the room had, and the "being sent" state ends', async () => {
  const refused = async () => { throw new Error('bridge down') }
  for (const answer of [{ status: 'none' }, { status: 'none', reason: 'timeout' }, { status: 'error' }, refused]) {
    const w = sendWorld({ answer }); const frames = []
    w.bridge.redrawForRunProjectTalk = () => frames.push(w.controller.asking('th1'))
    assert.deepEqual(await w.bridge.runProjectTalkSend({}), { requestId: 'req-1', accepted: true })
    assert.deepEqual(w.log.sends, [{ threadId: 'th1', target: null, done: true, owner: false }])
    assert.deepEqual(frames, [true, false]); assert.equal(w.log.asked.length, 1); assert.equal(w.threads.th1.requestProjectTarget, null)
  }
  // the bridge answers with an HTTP failure after its own time limit
  const w = sendWorld({})
  const realPick = w.controller.pick.bind(w.controller); let picks = 0
  w.controller.pick = async input => { picks++; await realPick(input); return null }
  await w.bridge.runProjectTalkSend({}); assert.equal(picks, 1); assert.equal(w.log.sends.length, 1); assert.equal(w.log.sends[0].target, null)
})

test('18: the draft or the room moved while the judgment was open: nothing is sent and the person is told with the existing lines', async () => {
  // the real notice method, with the surface's own helpers as stand-ins
  const noticeWorld = w => {
    const shown = []
    const method = block(surface, '      runProjectTalkUnsent(threadId, binding) {')
    const make = new Function('state', 'ChatState', 'getCodexThreadById', 'showMemoManualSendNotice', 'runProjectTalkModule', 'updateThreadById', 'emit', `return ({ ${method} });`)
    const part = make(w.state, { clientThreadBinding: thread => thread?.id }, (s, id) => w.threads[id], (thread, kind) => shown.push([thread.id, kind]), () => Talk,
      (id, change) => { w.threads[id] = change(w.threads[id]) }, () => shown.push(['emit']))
    w.bridge.runProjectTalkUnsent = part.runProjectTalkUnsent
    return shown
  }
  const pick = { status: 'pick', index: 0, pickId: 'pick-1', receiptText: 'x' }
  const moved = sendWorld({ answer: state => { state.codex.threadDrafts.th1 = '고쳐 쓴 초안'; return pick } })
  const movedShown = noticeWorld(moved)
  assert.equal(await moved.bridge.runProjectTalkSend({}), undefined)
  assert.equal(moved.log.sends.length, 0); assert.equal(moved.threads.th1.requestProjectTarget, null); assert.equal(moved.controller.asking('th1'), false)
  assert.deepEqual(movedShown, [['th1', 'draft-edited']]) // the existing 'input changed' line, in the room in front
  assert.equal(moved.threads.th1.sendError, undefined); assert.equal(moved.state.codex.threadDrafts.th1, '고쳐 쓴 초안')
  assert.equal(surface.split("data: { testid: 'chat-edited-draft-notice' },\n        }, '입력이 바뀌어 확인 중이던 요청은 보내지 않았습니다. 내용을 확인한 뒤 직접 다시 보내세요.'));").length, 2) // that line's words are the base's
  // the person set this request's project by hand meanwhile: the same line, nothing replaced
  const chosen = sendWorld({ answer: (state, threads) => { threads.th1 = { ...threads.th1, requestProjectTarget: { boardId: 'b2', projectId: 'p2' } }; return pick } })
  const chosenShown = noticeWorld(chosen)
  assert.equal(await chosen.bridge.runProjectTalkSend({}), undefined)
  assert.equal(chosen.log.sends.length, 0); assert.deepEqual(chosen.threads.th1.requestProjectTarget, { boardId: 'b2', projectId: 'p2' }); assert.deepEqual(chosenShown, [['th1', 'draft-edited']])
  // the person left the room: its draft stays, one line waits there, the room in front is untouched
  const left = sendWorld({ answer: state => { state.codex.activeThreadId = 'th2'; return pick } })
  const leftShown = noticeWorld(left)
  assert.equal(await left.bridge.runProjectTalkSend({}), undefined)
  assert.equal(left.log.sends.length, 0); assert.equal(left.threads.th1.requestProjectTarget, null); assert.equal(left.threads.th2.requestProjectTarget, null)
  assert.equal(left.threads.th1.sendError, Talk.RUN_PROJECT_TALK_TEXT.unsent); assert.equal(left.threads.th2.sendError, undefined); assert.deepEqual(leftShown, [['emit']])
  assert.equal(left.state.codex.threadDrafts.th1, '이번엔 logistics-app에서 해줘')
  // the room is gone: nothing to say, nothing thrown
  const gone = sendWorld({ answer: (state, threads) => { delete threads.th1; return pick } })
  const goneShown = noticeWorld(gone)
  assert.equal(await gone.bridge.runProjectTalkSend({}), undefined); assert.equal(gone.log.sends.length, 0); assert.deepEqual(goneShown, [])
  // the draft moved while the folders were still being read: the same
  const early = sendWorld({ answer: pick }); const earlyShown = noticeWorld(early)
  const read = early.bridge.readRequestProject
  early.bridge.readRequestProject = async boardId => { early.state.codex.threadDrafts.th1 = '읽는 사이 바뀜'; return read(boardId) }
  assert.equal(await early.bridge.runProjectTalkSend({}), undefined)
  assert.equal(early.log.asked.length, 0); assert.equal(early.log.sends.length, 0); assert.deepEqual(earlyShown, [['th1', 'draft-edited']])
  // a pick that was sent says nothing of the kind
  const fine = sendWorld({ answer: { ...pick, receiptText: '이 요청은 logistics-app에서 실행합니다' } }); const fineShown = noticeWorld(fine)
  await fine.bridge.runProjectTalkSend({}); assert.equal(fine.log.sends.length, 1); assert.deepEqual(fineShown, [])
})

test('19: off: the status line and the composer block give exactly what the base gives; the new words live in the one constant', { skip: baseSkip }, () => {
  const baseStatus = ({ requests = [], run = null }) => {
    const source = cut(baseSurface, '        const pending = threadRequests.find(', ': codexRunLabel(run);')
    return new Function('threadRequests', 'activeThread', 'run', 'codex', 'bindingHeld', 'codexRunLabel', `${source}\nreturn { status, statusText, pending: pending ? pending.status : null };`)(
      requests, { id: 'th1' }, run, { chatProtocol: {} }, false, r => (r ? '응답 중' : '준비됨'))
  }
  const baseBlocked = ({ isSending = false, replyNow = false }) => !!new Function('codex', 'replyNow', `${cut(baseSurface, '              const sendingBlocked = ', '&& !replyNow;')}\nreturn sendingBlocked;`)({ isSending }, replyNow)
  for (const requests of [[], [{ status: 'submitting' }], [{ status: 'unconfirmed' }], [{ status: 'accepted' }]]) for (const run of [null, { status: 'running' }]) {
    // no controller (flag off: runProjectTalkChat stays null), and a harness that cuts the fragment without the module function
    for (const asking of [false, undefined]) assert.deepEqual(statusLine(surface, { asking, requests, run }), baseStatus({ requests, run }))
  }
  for (const isSending of [false, true]) for (const replyNow of [false, true]) for (const asking of [false, undefined]) assert.equal(sendBlocked(surface, { asking, isSending, replyNow }), baseBlocked({ isSending, replyNow }))
  assert.equal(askingFact(null)('th1'), false); assert.equal(askingFact({ asking() { throw new Error('x') } })('th1'), false)
  // an open reply of the working run still sends at once (the question is not asked for a busy room either)
  assert.equal(sendBlocked(surface, { asking: true, replyNow: true }), false)
  // a real request state wins over the question's stand-in
  assert.deepEqual(statusLine(surface, { asking: true, requests: [{ status: 'unconfirmed' }] }), { status: 'unconfirmed', statusText: '접수 상태 확인 필요', pending: 'unconfirmed' })
  // words: nothing new in the surface; one new sentence in the constant
  for (const words of ['요청 보내는 중', '요청을 보내는 중입니다.', '입력이 바뀌어 확인 중이던 요청은 보내지 않았습니다.']) assert.equal(surface.split(words).length, baseSurface.split(words).length)
  assert.deepEqual(Object.keys(Talk.RUN_PROJECT_TALK_TEXT), ['origin', 'receipt', 'unsent'])
  assert.equal(Talk.RUN_PROJECT_TALK_TEXT.unsent, '확인하던 요청은 보내지 않았습니다. 초안은 그대로입니다.'); assert.doesNotMatch(Talk.RUN_PROJECT_TALK_TEXT.unsent, /\u2014/)
  assert.equal(surface.includes('확인하던 요청은'), false)
})

test('20: question and option descriptions explicitly exclude Board/card UI actions and clarify (Board: ...) context while keeping model-only routing', async () => {
  const answerNoneAt = RUN_PROJECT_QUESTION.indexOf('Answer none when')
  assert.ok(answerNoneAt >= 0, 'Answer none when clause present')
  const answerNoneClause = RUN_PROJECT_QUESTION.slice(answerNoneAt)
  for (const exclusion of [
    'putting, moving, or removing a card in a Board',
    'opening or switching a Board',
    'connecting or disconnecting a conversation to a Board',
    'undoing card layout, showing a card, or saving a memo',
  ]) {
    assert.ok(answerNoneClause.includes(exclusion), `RUN_PROJECT_QUESTION Answer none clause excludes: ${exclusion}`)
  }
  assert.ok(RUN_PROJECT_QUESTION.includes('(Board: ...)'), 'RUN_PROJECT_QUESTION clarifies (Board: ...) label context')
  assert.match(RUN_PROJECT_QUESTION, /mentioning a Board name alone does not mean a request to change the execution project/)

  const crossTalkCandidates = [{ board: '기본 보드', project: '프론트엔드 앱' }, { board: '물류 보드', project: '결제 API' }]
  const calls = []
  const uiAction = await askRunProjectPick({
    message: '이 카드 물류 보드에 넣어줘',
    current: 'EG-Desk Agenda',
    candidates: crossTalkCandidates,
    client: fake(RUN_PROJECT_NONE, calls),
  })
  assert.equal(uiAction.status, 'none')
  assert.equal(calls.length, 1, 'decision model is still asked directly with no keyword/regex short-circuit')
  const sentQuestion = calls[0].questions[0]
  assert.equal(sentQuestion.instructions, RUN_PROJECT_QUESTION)
  const projectChoice = sentQuestion.choices.find(c => c.value === 'project_2')
  const noneChoice = sentQuestion.choices.find(c => c.value === RUN_PROJECT_NONE)
  assert.ok(projectChoice?.description.includes('결제 API (Board: 물류 보드)'))
  assert.ok(projectChoice?.description.includes('not a Board or card UI action'))
  for (const exclusion of [
    'putting, moving, or removing a card in a Board',
    'opening or switching a Board',
    'connecting or disconnecting a conversation to a Board',
    'undoing card layout, showing a card, or saving a memo',
  ]) {
    assert.ok(noneChoice?.description.includes(exclusion), `none choice description excludes: ${exclusion}`)
  }

  const pickCalls = []
  const realSwitch = await askRunProjectPick({
    message: '물류 보드 프로젝트에서 돌려줘',
    current: 'EG-Desk Agenda',
    candidates: crossTalkCandidates,
    client: fake('project_2', pickCalls),
  })
  assert.equal(realSwitch.status, 'pick')
  assert.equal(realSwitch.index, 1)
  assert.equal(realSwitch.name, '결제 API')
  assert.equal(pickCalls.length, 1)
})

test('21: screen controller accepts 5 multi-service candidates and rejects more than 8 without calling the bridge', async () => {
  const posted = []
  const controller = Talk.createRunProjectTalkController({
    fetch: async (url, init) => {
      const text = String(url)
      if (text.startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
      posted.push(JSON.parse(init.body))
      return { ok: true, json: async () => ({ status: 'pick', index: 3, pickId: 'pick-5', receiptText: '이 요청은 svc-test-lite에서 실행합니다' }) }
    },
  })
  const five = [
    { board: 'Core Board', project: 'app-core' },
    { board: 'Prod Board', project: 'svc-prod' },
    { board: 'Test Board', project: 'svc-test' },
    { board: 'Test Lite Board', project: 'svc-test-lite' },
    { board: 'Status Board', project: 'status-board' },
  ]
  const picked = await controller.pick({ message: 'svc-test-lite에서 실행해줘', current: 'EG-Desk Agenda', candidates: five })
  assert.deepEqual(picked, { index: 3, pickId: 'pick-5', text: '이 요청은 svc-test-lite에서 실행합니다' })
  assert.equal(posted.length, 1)
  assert.equal(posted[0].candidates.length, 5)
  const tooMany = Array.from({ length: 9 }, (_, i) => ({ board: `B${i + 1}`, project: `p${i + 1}` }))
  assert.equal(await controller.pick({ message: 'p1에서 실행해줘', current: 'EG-Desk Agenda', candidates: tooMany }), null)
  assert.equal(posted.length, 1)
})

test('22: question and none choice explicitly exclude explanation/question/comparison/structure requests without over-suppressing execution requests', async () => {
  const answerNoneAt = RUN_PROJECT_QUESTION.indexOf('Answer none when')
  assert.ok(answerNoneAt >= 0)
  const answerNoneClause = RUN_PROJECT_QUESTION.slice(answerNoneAt)
  assert.match(RUN_PROJECT_QUESTION, /running or starting a task, command, app, or server for that project/)
  assert.match(answerNoneClause, /explain, ask questions about, compare, or describe how a project builds, works, or is structured/)
  assert.match(answerNoneClause, /must always answer none unless the person explicitly asks to run or execute a task, command, app, or server in that project/)

  const five = [
    { board: 'Core Board', project: 'app-core' },
    { board: 'Prod Board', project: 'svc-prod' },
    { board: 'Test Board', project: 'svc-test' },
    { board: 'Test Lite Board', project: 'svc-test-lite' },
    { board: 'Status Board', project: 'status-board' },
  ]
  const explainCalls = []
  const explain = await askRunProjectPick({
    message: 'status-board가 정확히 어떤 방식으로 빌드되는지 설명해줘',
    current: 'EG-Desk Agenda',
    candidates: five,
    client: fake(RUN_PROJECT_NONE, explainCalls),
  })
  assert.equal(explain.status, 'none')
  assert.equal(explainCalls.length, 1, 'decision model is called directly with no keyword/regex short-circuit')
  const sentQuestion = explainCalls[0].questions[0]
  assert.equal(sentQuestion.instructions, RUN_PROJECT_QUESTION)
  const noneChoice = sentQuestion.choices.find(c => c.value === RUN_PROJECT_NONE)
  assert.match(noneChoice?.description || '', /explain, answer questions about, compare, or describe how a project builds, works, or is structured/)
  assert.match(noneChoice?.description || '', /without explicitly asking to run or execute a task, command, app, or server in that project/)

  for (const [message, value, index, name] of [
    ['status-board 로컬 서버 띄워줘', 'project_5', 4, 'status-board'],
    ['svc-test-lite 서버 실행해줘', 'project_4', 3, 'svc-test-lite'],
    ['app-core 앱 실행해줘', 'project_1', 0, 'app-core'],
  ]) {
    const pickCalls = []
    const picked = await askRunProjectPick({ message, current: 'EG-Desk Agenda', candidates: five, client: fake(value, pickCalls) })
    assert.equal(pickCalls.length, 1)
    assert.deepEqual([picked.status, picked.index, picked.name], ['pick', index, name])
  }
})

test('23: Z-DM-HARDEN-B P2: abort/client/timeout guards, duplicate candidateLabel ambiguity guard, prompt exclusions, and choice/input boundaries', async t => {
  // Prompt hardening invariants: negations/staying in Current Project, quoted examples, multiple projects at once
  assert.match(RUN_PROJECT_QUESTION, /negations asking not to use a listed project or to stay in the Current Project/)
  assert.match(RUN_PROJECT_QUESTION, /quoted example or wording question/)
  assert.match(RUN_PROJECT_QUESTION, /asks to run in multiple listed projects at once/)

  for (const message of [
    'logistics-app 말고 지금 프로젝트에서 실행해줘',
    'logistics-app이랑 ledger 둘 다 서버 띄워줘',
    "'logistics-app에서 실행해줘'라고 말하면 어떻게 돼?",
  ]) {
    const calls = []
    const r = await askRunProjectPick({ ...ask({ message }), client: fake(RUN_PROJECT_NONE, calls) })
    assert.equal(calls.length, 1, 'decision model is called directly with no keyword/regex bypass')
    const noneChoice = calls[0].questions[0].choices.find(c => c.value === RUN_PROJECT_NONE)
    assert.match(noneChoice?.description || '', /negations asking not to use a listed project or to stay in the Current Project/)
    assert.match(noneChoice?.description || '', /quoted examples/)
    assert.match(noneChoice?.description || '', /requests asking to run in multiple listed projects at once/)
    assert.equal(r.status, 'none')
  }

  // Pre-aborted signal, mid-flight abort, non-function client.decide, and timeoutMs forwarding
  const ac = new AbortController(); ac.abort()
  const abortCalls = []
  assert.deepEqual(await askRunProjectPick({ ...ask(), signal: ac.signal, client: fake('project_1', abortCalls) }), { status: 'fallback', reason: 'aborted' })
  assert.equal(abortCalls.length, 0)
  const midAc = new AbortController()
  assert.deepEqual(await askRunProjectPick({ ...ask(), signal: midAc.signal, client: { decide: async () => { midAc.abort(); throw new Error('aborted') } } }), { status: 'fallback', reason: 'aborted' })
  assert.deepEqual(await askRunProjectPick({ ...ask(), client: {} }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await askRunProjectPick({ ...ask(), client: { decide: 42 } }), { status: 'fallback', reason: 'not_configured' })

  const directCalls = []
  await askRunProjectPick({ ...ask(), timeoutMs: 2222, client: fake('none', directCalls) })
  assert.equal(directCalls[0].timeoutMs, 2222)
  const h = storeFor(t)
  const talkDefaultCalls = []
  await createRunProjectTalk({ enabled: () => true, client: fake('none', talkDefaultCalls), store: () => h.store }).pick(ask())
  assert.equal(talkDefaultCalls[0].timeoutMs, 4000)
  const talkCustomCalls = []
  await createRunProjectTalk({ enabled: () => true, client: fake('none', talkCustomCalls), store: () => h.store, timeoutMs: 3100 }).pick(ask())
  assert.equal(talkCustomCalls[0].timeoutMs, 3100)

  // Duplicate candidateLabel ambiguity guard (including case/equivalent board-only vs project==board)
  const dupCandidates = [
    { board: '물류 보드', project: 'app' },
    { board: '물류 보드', project: 'APP' },
    { board: '회계 보드', project: 'ledger' },
  ]
  const dupPick = await askRunProjectPick({ ...ask({ candidates: dupCandidates }), client: fake('project_1') })
  assert.equal(dupPick.status, 'none'); assert.equal(dupPick.reason, 'ambiguous_candidate')
  const dupSameForm = await askRunProjectPick({ ...ask({ candidates: [{ board: 'app', project: null }, { board: 'app', project: 'app' }] }), client: fake('project_2') })
  assert.equal(dupSameForm.status, 'none'); assert.equal(dupSameForm.reason, 'ambiguous_candidate')
  const uniquePick = await askRunProjectPick({ ...ask({ candidates: dupCandidates }), client: fake('project_3') })
  assert.deepEqual([uniquePick.status, uniquePick.index, uniquePick.name], ['pick', 2, 'ledger'])
  const bridgeDup = await createRunProjectTalk({ enabled: () => true, client: fake('project_1'), store: () => h.store }).pick(ask({ candidates: dupCandidates }))
  assert.deepEqual(bridgeDup, { status: 'none' })

  // Input boundaries: message (empty, non-string, 4000 vs 4001) & current (empty, newline, 121 chars)
  for (const bad of [{ message: '   ' }, { message: null }, { message: 123 }, { message: '가'.repeat(4001) }, { current: '' }, { current: 'a\nb' }, { current: 'a'.repeat(121) }]) {
    const calls = []
    assert.deepEqual(await askRunProjectPick({ ...ask(bad), client: fake('project_1', calls) }), { status: 'none', reason: 'invalid_input' }, JSON.stringify(bad))
    assert.equal(calls.length, 0)
  }
  assert.equal((await askRunProjectPick({ ...ask({ message: '가'.repeat(4000) }), client: fake('none') })).status, 'none')

  // readChoice boundaries: narrow margin, exact tie, refusal, missing, out-of-range project_9, custom thresholds
  const withAnswer = answer => ({ decide: async () => ({ answers: { run_project_pick: answer } }) })
  const narrow = { type: 'choice', choice: 'project_1', confidence: 0.80, probabilities: [{ value: 'project_1', probability: 0.80 }, { value: 'none', probability: 0.70 }] }
  const tie = { type: 'choice', choice: 'project_1', confidence: 0.50, probabilities: [{ value: 'project_1', probability: 0.50 }, { value: 'none', probability: 0.50 }] }
  assert.equal((await askRunProjectPick({ ...ask(), client: withAnswer(narrow) })).status, 'uncertain')
  assert.equal((await askRunProjectPick({ ...ask(), client: withAnswer(tie) })).status, 'uncertain')
  assert.equal((await askRunProjectPick({ ...ask(), client: withAnswer({ type: 'refusal' }) })).status, 'uncertain')
  assert.equal((await askRunProjectPick({ ...ask(), client: { decide: async () => ({ answers: {} }) } })).status, 'uncertain')
  assert.equal((await askRunProjectPick({ ...ask(), client: fake('project_9') })).status, 'none')
  assert.equal((await askRunProjectPick({ ...ask(), client: withAnswer(narrow), thresholds: { choice: 0.75, margin: 0.05 } })).status, 'pick')
})
