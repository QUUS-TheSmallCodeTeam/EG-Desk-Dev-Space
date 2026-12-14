// scripts/egdesk-dev-board.mjs builds the "이지데스크 개발" Board (three dev Cards, the project folder) through paths that already exist:
// bridge HTTP and the window's __egdesk functions. These tests pin what the operator relies on: dry-run reads only, --port is required and the
// live port is refused, the plan names every blocker, the window functions use the Board's own paths (create / View bar menu / close / delete),
// and the checks fail when a Board is missing a Card, a project reference, or when a Card sits in two Boards.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEV_CARD_IDS, DEFAULT_BOARD_ID, DEFAULT_TITLE, LIVE_BRIDGE_PORT, FORBIDDEN_MARIONETTE_PORTS, SOURCE_BOARD_ID,
  parseArgs, deskMemberships, deskAgendaBefore, planApply, formatPlan, checkApplied, checkReverted, formatChecks,
  defaultStateFile, consoleSnippet, windowCallSource, devBoardWindowRead, devBoardWindowApply, devBoardWindowRevert, runApply, runRevert, main,
} from './egdesk-dev-board.mjs'

const [FILES, CHAT, SHARED] = DEV_CARD_IDS
const parse = (...argv) => parseArgs(argv)

// ── arguments ──
test('arguments: the target port is required, dry-run is the default, the defaults are the owner-requested Board', () => {
  const none = parse()
  assert.ok(none.errors.some(error => error.includes('--port')), 'no --port is an error')
  const ok = parse('--port', '39441')
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.apply, false)
  assert.equal(ok.boardId, DEFAULT_BOARD_ID)
  assert.equal(ok.title, DEFAULT_TITLE)
  assert.equal(DEFAULT_TITLE, '이지데스크 개발')
  assert.deepEqual([...DEV_CARD_IDS], ['card-dev-files', 'card-dev-chat', 'widget-dev-shared-model'])
})

test('arguments: the live bridge port is refused without --allow-live, and a bad port, board id, title or project root is named', () => {
  assert.ok(parse('--port', String(LIVE_BRIDGE_PORT)).errors.some(error => error.includes('--allow-live')))
  assert.deepEqual(parse('--port', String(LIVE_BRIDGE_PORT), '--allow-live').errors, [])
  assert.ok(parse('--port', '80').errors.length, 'privileged port')
  assert.ok(parse('--port', 'abc').errors.length, 'non-numeric port')
  assert.ok(parse('--port', '39441', '--board-id', 'bad id!').errors.length, 'board id rule')
  assert.ok(parse('--port', '39441', '--board-id', SOURCE_BOARD_ID).errors.length, 'never the Board the folder is bound to today')
  assert.ok(parse('--port', '39441', '--title', 'x'.repeat(81)).errors.length, 'title limit 80')
  assert.ok(parse('--port', '39441', '--title', 'a\nb').errors.length, 'one line only')
  assert.ok(parse('--port', '39441', '--project-root', 'relative/path').errors.length, 'absolute project root')
  assert.ok(parse('--port', '39441', '--unknown').errors.length, 'unknown flags are errors')
  assert.ok(parse('--port', '39441', '--board-id').errors.length, 'a flag without its value')
})

// ── facts / plan (pure) ──
const deskFacts = ({ owners = {}, missing = [], active = 'agenda-default', activeProjection = null, projections = null } = {}) => {
  const cards = DEV_CARD_IDS.filter(id => !missing.includes(id)).map(id => ({ id, type: id === FILES ? 'file' : id === CHAT ? 'chat' : 'widget' }))
  const grouped = projections || {}
  if (!projections) {
    for (const [cardId, owner] of Object.entries(owners)) {
      grouped[owner.projectionId] ||= { id: owner.projectionId, boardId: owner.boardId, title: owner.title, members: [] }
      grouped[owner.projectionId].members.push({ viewId: cardId })
    }
  }
  return { generation: 7, cardCount: cards.length, shapeCount: 0, state: { cards, desk: { activeAgendaId: active }, boardProjections: { projections: grouped, activeProjectionId: activeProjection } } }
}
const baseFacts = (over = {}) => ({
  port: 39441, reachable: true, errors: [], health: { ok: true, deskStorageReady: true }, memberIds: [...DEV_CARD_IDS],
  boards: [{ boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda', headRevision: 1 }], desk: deskFacts(),
  source: { head: { body: { agenda: { project: { projectId: 'p-1', title: 'EG-Desk-Dev-Space' }, memberCardIds: [] } } } }, target: null, ...over })
const options = (over = {}) => ({ ...parse('--port', '39441'), memberIds: [...DEV_CARD_IDS], ...over })

test('deskMemberships / deskAgendaBefore: which Board each Card sits in and which Board was current, read from the bridge Desk snapshot', () => {
  const desk = deskFacts({ owners: { [FILES]: { projectionId: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda' }, [CHAT]: { projectionId: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda' } }, activeProjection: 'egd-board-3' })
  const rows = deskMemberships(desk)
  assert.deepEqual(rows.map(row => [row.id, row.present, row.boardId]), [[FILES, true, SOURCE_BOARD_ID], [CHAT, true, SOURCE_BOARD_ID], [SHARED, true, null]])
  assert.deepEqual(deskAgendaBefore(desk), { activeAgendaId: 'agenda-default', closed: false, projectionBoardId: SOURCE_BOARD_ID })
  assert.deepEqual(deskAgendaBefore(null), { activeAgendaId: null, closed: false, projectionBoardId: null })
  assert.deepEqual(deskMemberships(deskFacts({ missing: [SHARED] })).map(row => row.present), [true, true, false])
})

test('plan: a reachable bridge with the three Cards has no blockers, and with --project-root the steps start with the folder, then create, save, verify', () => {
  const plan = planApply(baseFacts(), options({ projectRoot: '/work/EG-Desk-Dev-Space' }))
  assert.deepEqual(plan.blockers, [])
  assert.deepEqual(plan.steps.map(step => step.kind), ['bridge-write', 'window', 'window', 'window', 'verify'])
  assert.match(plan.steps[0].text, /projects\/attach/)
  assert.match(plan.steps[1].text, /__egdesk\.agenda\.create\(\{agendaId: 'egdesk-dev', title: '이지데스크 개발'/)
  assert.ok(plan.lines.some(line => line.includes('개발 카드 3/3장')))
  const noRoot = planApply(baseFacts(), options())
  assert.deepEqual(noRoot.steps.map(step => step.kind), ['bridge-write', 'window', 'window', 'verify'])
  assert.match(noRoot.steps[0].text, /건너뜁니다/)
})

test('plan: each way the run cannot start is a named blocker (bridge down, store not ready, no Desk, Card missing)', () => {
  assert.equal(planApply({ port: 39441, reachable: false, errors: ['x'], boards: [] }, options()).blockers[0].code, 'BRIDGE_UNREACHABLE')
  assert.ok(planApply(baseFacts({ health: { ok: true, deskStorageReady: false } }), options()).blockers.some(item => item.code === 'DESK_STORE_NOT_READY'))
  assert.ok(planApply(baseFacts({ desk: { generation: null, state: {} } }), options()).blockers.some(item => item.code === 'DESK_EMPTY'))
  const missing = planApply(baseFacts({ desk: deskFacts({ missing: [CHAT] }) }), options())
  assert.deepEqual(missing.blockers.map(item => item.code), ['CARD_MISSING'])
  assert.match(missing.blockers[0].text, /card-dev-chat/)
  assert.ok(planApply(baseFacts({ errors: ['GET /v1/boards 실패 (500)'] }), options()).blockers.some(item => item.code === 'BRIDGE_READ_FAILED'))
})

test('plan: Cards sitting in another open Board, an existing Board id and an already applied Board are warnings that say what will happen', () => {
  const moving = planApply(baseFacts({ desk: deskFacts({ owners: { [FILES]: { projectionId: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda' } } }) }), options())
  assert.ok(moving.warnings.some(item => item.code === 'MOVES_FROM_OTHER_BOARD' && item.text.includes('D-V1')))
  const owners = Object.fromEntries(DEV_CARD_IDS.map(id => [id, { projectionId: 'egd-board-5', boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE }]))
  const exists = baseFacts({ boards: [{ boardId: SOURCE_BOARD_ID, title: 'a', headRevision: 1 }, { boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, headRevision: 2 }], desk: deskFacts({ owners }) })
  assert.ok(planApply(exists, options()).warnings.some(item => item.code === 'ALREADY_APPLIED'))
  const elsewhere = baseFacts({ boards: exists.boards })
  assert.ok(planApply(elsewhere, options()).warnings.some(item => item.code === 'BOARD_ID_EXISTS'))
  assert.ok(planApply(baseFacts({ source: null }), options()).warnings.some(item => item.code === 'SOURCE_BOARD_MISSING'))
  assert.ok(planApply(baseFacts({ source: { head: { body: { agenda: {} } } } }), options()).warnings.some(item => item.code === 'SOURCE_PROJECT_UNKNOWN'))
})

test('plan: without a Marionette port the window is not read, and the plan says so (the window step checks the Cards and the Board id itself)', () => {
  const pasted = planApply(baseFacts(), options())
  assert.ok(pasted.warnings.some(item => item.code === 'WINDOW_NOT_READ' && item.text.includes('아무것도 만들지 않고 멈춥니다')))
  assert.ok(!planApply(baseFacts(), options({ marionettePort: 28941 }), { before: DEV_CARD_IDS.map(id => ({ id, present: true, boardId: null })), exists: false, alreadyApplied: false }).warnings.some(item => item.code === 'WINDOW_NOT_READ'))
})

test('plan: window facts block the run when a Card is missing in the window or the Board id is already used there', () => {
  const window = { before: DEV_CARD_IDS.map(id => ({ id, present: id !== SHARED, boardId: null })), exists: true, alreadyApplied: false }
  const plan = planApply(baseFacts(), options(), window)
  assert.deepEqual(plan.blockers.map(item => item.code).sort(), ['WINDOW_BOARD_ID_IN_USE', 'WINDOW_CARD_MISSING'])
})

test('dry-run text: says dry-run, never APPLY, names the port, and ends with the revert command', () => {
  const opts = options({ projectRoot: '/work/x' })
  const text = formatPlan({ mode: 'dry-run', options: opts, plan: planApply(baseFacts(), opts) })
  assert.match(text, /모드: dry-run \(쓰기 없음\) · 대상 브리지 127\.0\.0\.1:39441/)
  assert.doesNotMatch(text, /APPLY \(쓰기 실행\)/)
  assert.match(text, /되돌리기: node (revert-dev-board\.mjs|egdesk-dev-board\.mjs --revert) --port 39441 --apply/)
  assert.match(text, /결과: dry-run 완료 — 아무것도 쓰지 않았습니다/)
  const blocked = planApply(baseFacts({ desk: deskFacts({ missing: [FILES] }) }), opts)
  assert.match(formatPlan({ mode: 'dry-run', options: opts, plan: blocked }), /막힘이 있어 --apply 를 붙여도 실행되지 않습니다/)
  assert.match(formatPlan({ mode: 'apply', options: opts, plan: planApply(baseFacts(), opts) }), /APPLY \(쓰기 실행\)/)
})

// ── checks (pure) ──
const appliedFacts = ({ members = DEV_CARD_IDS, project = { projectId: 'p-1', title: 'wt' }, duplicate = false, cards = null } = {}) => {
  const projections = { 'egd-board-5': { id: 'egd-board-5', boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, members: DEV_CARD_IDS.map(viewId => ({ viewId })) } }
  if (duplicate) projections['egd-board-3'] = { id: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'a', members: [{ viewId: FILES }] }
  return baseFacts({
    boards: [{ boardId: SOURCE_BOARD_ID, title: 'a', headRevision: 1 }, { boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, headRevision: 2 }],
    desk: deskFacts({ projections }),
    target: { head: { body: { agenda: { id: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, memberCardIds: [...members], ...(project ? { project } : {}) },
      cards: cards || [{ id: FILES, type: 'file' }, { id: CHAT, type: 'chat' }, { id: SHARED, type: 'widget' }].filter(card => members.includes(card.id)) } } } })
}
const opened = (over = {}) => ({ source: 'board', project: { status: 'connected', projectId: 'p-1', scripts: [1, 2, 3, 4, 5], ...over } })

test('applied checks: all pass when the Board is listed with the three Cards, the project reference, the folder connected and one owner per Card', () => {
  const checks = checkApplied({ facts: appliedFacts(), options: options(), projectId: 'p-1', expectScripts: 5, openedProject: opened(), sourceOpened: opened() })
  assert.equal(checks.length, 8)
  assert.ok(checks.every(check => check.ok), formatChecks(checks))
})

test('applied checks: each failure is caught (missing Card, no project reference, folder not connected, script count, source binding lost, a Card in two Boards)', () => {
  const run = (facts, extra = {}) => checkApplied({ facts, options: options(), projectId: 'p-1', expectScripts: 5, openedProject: opened(), sourceOpened: opened(), ...extra })
  const failing = checks => checks.filter(check => !check.ok).map(check => check.name)
  assert.ok(failing(run(appliedFacts({ members: [FILES, CHAT] }))).includes('보드 본문의 구성 카드 3장'))
  assert.ok(failing(run(appliedFacts({ project: null }))).includes('보드 본문의 프로젝트 참조'))
  assert.ok(failing(run(appliedFacts(), { openedProject: opened({ status: 'reconnect-required' }) })).includes('프로젝트 연결(projects/open)'))
  assert.ok(failing(run(appliedFacts(), { openedProject: opened({ scripts: [1] }) })).includes('스크립트 수가 기존 보드와 같음'))
  assert.ok(failing(run(appliedFacts(), { sourceOpened: { source: 'board', project: { status: 'connected', projectId: 'other' } } })).some(name => name.includes('프로젝트 연결은 그대로')))
  assert.ok(failing(run(appliedFacts({ duplicate: true }))).some(name => name.includes('한 보드에만')))
  assert.ok(failing(run(baseFacts())).includes('보드 목록에 새 보드'))
})

test('reverted checks: pass when the Board is gone, the Cards sit where they did, the folder is detached; fail when any of that is not true', () => {
  const before = [{ id: FILES, boardId: SOURCE_BOARD_ID }, { id: CHAT, boardId: SOURCE_BOARD_ID }, { id: SHARED, boardId: SOURCE_BOARD_ID }]
  const owners = Object.fromEntries(DEV_CARD_IDS.map(id => [id, { projectionId: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'a' }]))
  const facts = baseFacts({ desk: deskFacts({ owners }), boards: [{ boardId: SOURCE_BOARD_ID, title: 'a', headRevision: 1 }, { boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, headRevision: 2 }] })
  const good = checkReverted({ facts, options: options(), before, projectAfter: { project: null }, sourceOpened: opened(), projectId: 'p-1', previousActiveAgendaId: SOURCE_BOARD_ID, windowActiveAgendaId: SOURCE_BOARD_ID })
  assert.ok(good.every(check => check.ok), formatChecks(good))
  const failing = checks => checks.filter(check => !check.ok).map(check => check.name)
  const stillOpen = baseFacts({ desk: deskFacts({ owners: Object.fromEntries(DEV_CARD_IDS.map(id => [id, { projectionId: 'egd-board-5', boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE }])) }) })
  assert.ok(failing(checkReverted({ facts: stillOpen, options: options(), before, projectAfter: { project: null }, sourceOpened: opened(), projectId: 'p-1' })).includes('Desk 에 새 보드의 열린 영역이 없음'))
  assert.ok(failing(checkReverted({ facts, options: options(), before, projectAfter: { project: { projectId: 'p-1' } }, sourceOpened: opened(), projectId: 'p-1' })).includes('새 보드의 프로젝트 연결 해제'))
  assert.ok(failing(checkReverted({ facts, options: options(), before, projectAfter: { project: null }, sourceOpened: opened(), projectId: 'p-1', previousActiveAgendaId: SOURCE_BOARD_ID, windowActiveAgendaId: DEFAULT_BOARD_ID })).includes('현재 보드가 실행 전과 같음'))
  const moved = baseFacts({ desk: deskFacts({ owners: { ...owners, [CHAT]: { projectionId: 'egd-board-9', boardId: 'other', title: 'o' } } }) })
  assert.ok(failing(checkReverted({ facts: moved, options: options(), before, projectAfter: { project: null }, sourceOpened: opened(), projectId: 'p-1' })).includes('카드 소속이 실행 전과 같음'))
})

// ── window functions against a fake window that behaves like the Board code ──
function fakeWindow({ owner = null, naturalProject = null, naturalAfterMs = 30, activeAgendaId = SOURCE_BOARD_ID, missing = [], existing = [] } = {}) {
  let counter = 3
  const saved = [], persisted = [], deleted = [], closed = []
  const boards = [{ id: SOURCE_BOARD_ID, title: 'EG-Desk Agenda', count: 3 }, ...existing]
  const projections = {}
  const views = new Map()
  const doc = { activeElement: null, menu: null, getElementById: id => views.get(id) || null, querySelector(selector) {
    if (selector === '.egd-board-menu-view') return doc.menu
    const select = /^\[data-testid="board-select"\]\[data-projection-id="(.+)"\]$/.exec(selector)
    return select && projections[select[1]] ? { click() { win.__egdesk.state.boards.activeProjectionId = select[1] } } : null
  } }
  if (owner) projections[owner.id] = { id: owner.id, boardId: owner.boardId, title: owner.title, members: [], project: null }
  const moveCard = (id, toProjection) => {
    const view = views.get(id)
    const from = view.dataset.projectionId && projections[view.dataset.projectionId]
    if (from) from.members = from.members.filter(member => member.viewId !== id)
    if (toProjection) { projections[toProjection].members.push({ viewId: id }); view.dataset.projectionId = toProjection } else delete view.dataset.projectionId
  }
  for (const id of DEV_CARD_IDS) {
    if (missing.includes(id)) continue
    views.set(id, { dataset: owner ? { projectionId: owner.id } : {}, querySelector: selector => selector === '[data-testid="window-board-menu"]'
      ? { click() {
          doc.menu = { querySelector(wanted) {
            const move = /^\[data-action="move"\]\[data-projection-id="(.+)"\]$/.exec(wanted)
            if (move && projections[move[1]]) return { click() { moveCard(id, move[1]) } }
            if (wanted === '[data-action="remove"]') return { click() { moveCard(id, null) } }
            return null
          } }
        } } : null })
    if (owner) projections[owner.id].members.push({ viewId: id })
  }
  const win = { document: doc, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
    __egdesk: { state: { boards: { projections, activeProjectionId: owner ? owner.id : null }, agenda: { activeAgendaId, activeTitle: 'EG-Desk Agenda' } },
      agenda: {
        list: () => boards.map(item => ({ ...item })), readStore: () => ({ activeAgendaId, meta: {} }),
        create({ agendaId, title, memberIds }) {
          counter += 2
          const id = `egd-board-${counter}`
          projections[id] = { id, boardId: agendaId, title, members: [], project: null, dirty: false }
          for (const memberId of memberIds) moveCard(memberId, id)
          boards.push({ id: agendaId, title, count: memberIds.length })
          win.__egdesk.state.agenda.activeAgendaId = agendaId
          if (naturalProject) setTimeout(() => { if (projections[id]) { projections[id].project = naturalProject; projections[id].dirty = true } }, naturalAfterMs)
          return { cards: memberIds.map(memberId => ({ id: memberId })) }
        },
        delete: async (id, opts) => { if (!opts || opts.confirmed !== true) return false; deleted.push(id); boards.splice(boards.findIndex(item => item.id === id), 1); return true },
        markOpened: id => { win.__egdesk.state.agenda.activeAgendaId = id; return true }, markClosed: () => true,
      },
      boards: {
        save: id => { saved.push(id); if (projections[id]) projections[id].dirty = false; return true },
        close: async (id, opts) => { if (projections[id].members.length && !(opts && opts.force)) return false; closed.push(id); delete projections[id]; return true },
      },
      deskSession: { persist: opts => { persisted.push(opts) } } } }
  return { win, saved, persisted, deleted, closed, projections, views }
}
const applyParams = (over = {}) => ({ boardId: DEFAULT_BOARD_ID, title: DEFAULT_TITLE, memberIds: [...DEV_CARD_IDS], waitProjectMs: 400, project: { projectId: 'p-1', title: 'wt' }, ...over })

test('window apply: creates the Board with __egdesk.agenda.create, keeps the window\'s own project adoption, saves it and persists the Desk explicitly', async () => {
  const fake = fakeWindow({ naturalProject: { projectId: 'p-1', title: 'wt' } })
  const result = await devBoardWindowApply(applyParams(), { win: fake.win })
  assert.equal(result.code, 'APPLIED')
  assert.deepEqual(result.members.sort(), [...DEV_CARD_IDS].sort())
  assert.equal(result.projectAdopted, 'window')
  assert.deepEqual(result.project, { projectId: 'p-1', title: 'wt' })
  assert.equal(result.savedAfterProject, true, 'the Board is saved again once the reference is on it')
  assert.deepEqual(fake.persisted, [{ reason: 'explicit' }])
  assert.equal(Object.values(fake.projections).filter(item => item.boardId === DEFAULT_BOARD_ID).length, 1)
})

test('window apply: when the window does not adopt the folder by itself (same Board id read earlier this session) the verified reference from the bridge is written and the Board saved', async () => {
  const fake = fakeWindow()
  const result = await devBoardWindowApply(applyParams({ waitProjectMs: 40 }), { win: fake.win })
  assert.equal(result.code, 'APPLIED')
  assert.equal(result.projectAdopted, 'fallback')
  assert.deepEqual(result.project, { projectId: 'p-1', title: 'wt' })
  assert.equal(result.savedAfterProject, true)
  const noReference = await devBoardWindowApply(applyParams({ waitProjectMs: 40, project: null }), { win: fakeWindow().win })
  assert.equal(noReference.project, null, 'nothing is written when the operator gave no project folder')
  assert.equal(noReference.projectAdopted, null)
})

test('window apply: a Card that sat in another open Board leaves that Board\'s saved copy too, and the previous owner is recorded for the revert', async () => {
  const fake = fakeWindow({ owner: { id: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda' }, naturalProject: { projectId: 'p-1', title: 'wt' } })
  const result = await devBoardWindowApply(applyParams(), { win: fake.win })
  assert.equal(result.code, 'APPLIED')
  assert.deepEqual(result.before.map(item => item.boardId), [SOURCE_BOARD_ID, SOURCE_BOARD_ID, SOURCE_BOARD_ID])
  assert.deepEqual(result.savedPrevious, [{ projectionId: 'egd-board-3', boardId: SOURCE_BOARD_ID, saved: true }])
  assert.ok(fake.saved.includes('egd-board-3'))
  assert.equal(result.agendaBefore.activeAgendaId, SOURCE_BOARD_ID)
  assert.equal(result.agendaBefore.projectionBoardId, SOURCE_BOARD_ID)
  assert.equal(fake.projections['egd-board-3'].members.length, 0)
})

test('window apply: refuses without writing when a Card is missing or the Board id is taken; an already applied Board is a no-op', async () => {
  const missing = fakeWindow({ missing: [CHAT] })
  const refused = await devBoardWindowApply(applyParams(), { win: missing.win })
  assert.deepEqual([refused.ok, refused.code, refused.missing], [false, 'CARD_MISSING', [CHAT]])
  assert.equal(Object.keys(missing.projections).length, 0)
  const taken = fakeWindow({ existing: [{ id: DEFAULT_BOARD_ID, title: 'x', count: 0 }] })
  assert.equal((await devBoardWindowApply(applyParams(), { win: taken.win })).code, 'BOARD_ID_IN_USE')
  const fake = fakeWindow({ naturalProject: { projectId: 'p-1', title: 'wt' } })
  await devBoardWindowApply(applyParams(), { win: fake.win })
  const again = await devBoardWindowApply(applyParams(), { win: fake.win })
  assert.deepEqual([again.ok, again.code], [true, 'ALREADY_APPLIED'])
  assert.equal(Object.values(fake.projections).filter(item => item.boardId === DEFAULT_BOARD_ID).length, 1, 'no second Board')
})

test('window read: reports the owner of each Card, whether the Board id is already used and which Board is current, without changing anything', async () => {
  const fake = fakeWindow({ owner: { id: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda' } })
  const facts = await devBoardWindowRead({ boardId: DEFAULT_BOARD_ID, memberIds: [...DEV_CARD_IDS] }, { win: fake.win })
  assert.deepEqual(facts.before.map(item => [item.id, item.boardId]), DEV_CARD_IDS.map(id => [id, SOURCE_BOARD_ID]))
  assert.deepEqual([facts.exists, facts.alreadyApplied], [false, false])
  assert.equal(facts.agenda.activeAgendaId, SOURCE_BOARD_ID)
  assert.equal(facts.agenda.projectionBoardId, SOURCE_BOARD_ID)
  assert.deepEqual([fake.saved, fake.persisted, fake.deleted, fake.closed], [[], [], [], []])
  await assert.rejects(devBoardWindowRead({ boardId: 'x', memberIds: [] }, { win: { document: {} } }), /window\.__egdesk/)
})

test('window revert: Cards go back through the View bar menu (to their old Board, or out), the old Board is saved, the empty new Board is closed and trashed, the previous Board is current again', async () => {
  const fake = fakeWindow({ owner: { id: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda' }, naturalProject: { projectId: 'p-1', title: 'wt' } })
  const applied = await devBoardWindowApply(applyParams(), { win: fake.win })
  assert.equal(applied.code, 'APPLIED')
  const params = { boardId: DEFAULT_BOARD_ID, restore: DEV_CARD_IDS.map(id => ({ id, boardId: SOURCE_BOARD_ID })), previousActive: { id: SOURCE_BOARD_ID, closed: false, projectionBoardId: SOURCE_BOARD_ID } }
  const result = await devBoardWindowRevert(params, { win: fake.win })
  assert.equal(result.ok, true)
  assert.deepEqual(result.log.map(item => item.result), DEV_CARD_IDS.map(() => `moved-to:${SOURCE_BOARD_ID}`))
  assert.deepEqual(result.savedRestored, [{ projectionId: 'egd-board-3', boardId: SOURCE_BOARD_ID, saved: true }])
  assert.equal(result.trashed, true)
  assert.equal(result.boardStillOpen, false)
  assert.equal(result.boardStillListed, false)
  assert.equal(result.activeAgendaId, SOURCE_BOARD_ID)
  assert.deepEqual(result.after.map(item => item.boardId), DEV_CARD_IDS.map(() => SOURCE_BOARD_ID))
  assert.equal(fake.win.__egdesk.state.boards.activeProjectionId, 'egd-board-3', 'the selected Board region is restored by pressing its own title button')
  assert.deepEqual(fake.persisted.at(-1), { reason: 'explicit' })
  assert.ok(fake.deleted.includes(DEFAULT_BOARD_ID))
})

test('window revert: Cards that had no Board are taken out of the new Board and the Board is still closed and trashed', async () => {
  const fake = fakeWindow({ naturalProject: { projectId: 'p-1', title: 'wt' } })
  await devBoardWindowApply(applyParams(), { win: fake.win })
  const result = await devBoardWindowRevert({ boardId: DEFAULT_BOARD_ID, restore: DEV_CARD_IDS.map(id => ({ id, boardId: null })), previousActive: { id: SOURCE_BOARD_ID, closed: false, projectionBoardId: null } }, { win: fake.win })
  assert.equal(result.ok, true)
  assert.deepEqual(result.log.map(item => item.result), ['removed', 'removed', 'removed'])
  assert.deepEqual(result.savedRestored, [])
  assert.equal(result.trashed, true)
  assert.deepEqual(result.after.map(item => item.projectionId), [null, null, null])
})

test('window revert: a Card that is not in the new Board is left alone and a Board that still has members is not closed', async () => {
  const fake = fakeWindow({ owner: { id: 'egd-board-3', boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda' } })
  const result = await devBoardWindowRevert({ boardId: DEFAULT_BOARD_ID, restore: [{ id: FILES, boardId: null }], previousActive: null }, { win: fake.win })
  assert.equal(result.log[0].result, 'not-a-member')
  assert.deepEqual(fake.deleted, [])
  assert.deepEqual(fake.closed, [])
})

// ── what is sent to the window ──
test('console snippet: one self-contained expression that carries the parameters, prints a tagged result, and parses as a script', () => {
  const snippet = consoleSnippet(devBoardWindowApply, applyParams())
  assert.match(snippet, /EGDESK_DEV_BOARD_RESULT/)
  assert.match(snippet, /EGDESK_DEV_BOARD_ERROR/)
  assert.ok(snippet.includes('"boardId":"egdesk-dev"'))
  assert.ok(snippet.includes(JSON.stringify(DEFAULT_TITLE)))
  assert.doesNotMatch(snippet, /\b(import|require)\s*\(/, 'nothing the console cannot resolve')
  assert.doesNotThrow(() => new Function(`return ${snippet.replace(/;$/, '')}`))
  assert.equal(windowCallSource(devBoardWindowRead, { a: 1 }).endsWith('({"a":1})'), true)
  for (const fn of [devBoardWindowRead, devBoardWindowApply, devBoardWindowRevert]) assert.doesNotMatch(fn.toString(), /\b(fetch|XMLHttpRequest)\b/, 'window functions never talk to the bridge themselves')
})

// ── runners against a fake bridge: dry-run reads only ──
async function withFakeBridge(handler, body) {
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      requests.push(`${req.method} ${req.url}`)
      const reply = handler(req.method, req.url, raw)
      res.writeHead(reply.status || 200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(reply.body))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try { return await body(server.address().port, requests) } finally { await new Promise(resolve => server.close(resolve)) }
}
const bridgeHandler = (method, url) => {
  if (url === '/health') return { body: { ok: true, deskStorageReady: true } }
  if (url === '/v1/boards') return { body: { boards: [{ boardId: SOURCE_BOARD_ID, title: 'EG-Desk Agenda', headRevision: 1 }] } }
  if (url === '/v1/desk/current') return { body: { generation: 4, cardCount: 3, shapeCount: 0, ...deskFacts() } }
  if (url === `/v1/boards/${SOURCE_BOARD_ID}`) return { body: { head: { body: { agenda: { project: { projectId: 'p-1', title: 'EG-Desk-Dev-Space' } } } } } }
  return { status: 404, body: { ok: false } }
}

test('dry-run against a bridge: only GET requests, exit code 0, nothing written; the revert dry-run is read-only too', async () => {
  await withFakeBridge(bridgeHandler, async (port, requests) => {
    const lines = []
    const outcome = await runApply({ ...parseArgs(['--port', String(port), '--project-root', '/work/x']), apply: false }, line => lines.push(line))
    assert.equal(outcome.exitCode, 0)
    assert.ok(requests.length >= 4)
    assert.ok(requests.every(request => request.startsWith('GET ')), `only reads: ${requests.join(' | ')}`)
    assert.match(lines.join('\n'), /dry-run 완료 — 아무것도 쓰지 않았습니다/)
    const before = requests.length
    const revert = await runRevert({ ...parseArgs(['--port', String(port)]), apply: false, revert: true, stateFile: '/nonexistent/none.json' }, line => lines.push(line))
    assert.equal(revert.exitCode, 0)
    assert.ok(requests.slice(before).every(request => request.startsWith('GET ')))
    assert.match(lines.join('\n'), /실행 전 기록\(\/nonexistent\/none\.json\)이 없습니다/)
  })
})

test('apply stops before any write when the plan has a blocker (a Card is missing on the bridge)', async () => {
  await withFakeBridge((method, url) => url === '/v1/desk/current' ? { body: { generation: 4, ...deskFacts({ missing: [SHARED] }) } } : bridgeHandler(method, url), async (port, requests) => {
    const lines = []
    const outcome = await runApply({ ...parseArgs(['--port', String(port)]), apply: true }, line => lines.push(line))
    assert.equal(outcome.exitCode, 1)
    assert.ok(requests.every(request => request.startsWith('GET ')), 'no write was sent')
    assert.match(lines.join('\n'), /막힘이 있어 쓰지 않았습니다/)
  })
})

test('main: exit code 2 for a bad invocation, nothing is contacted for the live port, and --help prints the usage', async () => {
  const errors = [], logs = []
  const original = { error: console.error, log: console.log }
  console.error = (...args) => errors.push(args.join(' ')); console.log = (...args) => logs.push(args.join(' '))
  try {
    assert.equal(await main([]), 2)
    assert.equal(await main(['--port', String(LIVE_BRIDGE_PORT)]), 2)
    assert.equal(await main(['--help']), 0)
  } finally { console.error = original.error; console.log = original.log }
  assert.ok(errors.some(text => text.includes('--port')))
  assert.ok(errors.some(text => text.includes('--allow-live')))
  assert.ok(logs.some(text => text.includes('사용법')))
})

// ── safety guards (P4F / R2-L1) ──
test('marionette guard: refused on live targets (--port 39218 or --allow-live), forbidden ports, and without --allow-marionette', async () => {
  assert.ok(parse('--port', String(LIVE_BRIDGE_PORT), '--marionette-port', '28941').errors.some(error => error.includes('--marionette-port')))
  assert.ok(parse('--port', String(LIVE_BRIDGE_PORT), '--allow-live', '--marionette-port', '28941').errors.some(error => error.includes('라이브 대상')))
  assert.ok(parse('--port', String(LIVE_BRIDGE_PORT), '--allow-live', '--marionette-port', '28941', '--allow-marionette').errors.some(error => error.includes('라이브 대상')))
  assert.ok(parse('--port', '39441', '--allow-live', '--marionette-port', '28941', '--allow-marionette').errors.some(error => error.includes('라이브 대상')))
  assert.ok(parse('--port', '39441', '--marionette-port', '28941').errors.some(error => error.includes('--allow-marionette')))
  for (const forbidden of FORBIDDEN_MARIONETTE_PORTS) {
    assert.ok(parse('--port', '39441', '--marionette-port', String(forbidden), '--allow-marionette').errors.some(error => error.includes('허용되지 않는 포트')), `forbidden port ${forbidden}`)
  }
  assert.ok(parse('--port', '39441', '--marionette-port', '39441', '--allow-marionette').errors.some(error => error.includes('허용되지 않는 포트')))
  const allowed = parse('--port', '39441', '--marionette-port', '28941', '--allow-marionette')
  assert.deepEqual(allowed.errors, [])
  assert.equal(allowed.marionettePort, 28941)
  assert.equal(allowed.allowMarionette, true)

  const errors = []
  const origError = console.error
  console.error = (...args) => errors.push(args.join(' '))
  try {
    assert.equal(await main(['--port', String(LIVE_BRIDGE_PORT), '--allow-live', '--marionette-port', '28941', '--allow-marionette']), 2)
  } finally { console.error = origError }
  assert.ok(errors.some(text => text.includes('라이브 대상')))

  const lines = []
  const blockedApply = await runApply({ ...parse('--port', '39441'), marionettePort: 28941 }, line => lines.push(line))
  assert.equal(blockedApply.exitCode, 1)
  const blockedLiveRevert = await runRevert({ ...parse('--port', String(LIVE_BRIDGE_PORT), '--allow-live'), marionettePort: 28941, allowMarionette: true, revert: true }, line => lines.push(line))
  assert.equal(blockedLiveRevert.exitCode, 1)
  assert.ok(lines.some(line => line.includes('--allow-marionette')))
  assert.ok(lines.some(line => line.includes('라이브 대상')))
})

test('window revert: refuses to trash a closed Board with the same id unless allowDeleteClosed is explicitly true', async () => {
  const fake = fakeWindow({ existing: [{ id: DEFAULT_BOARD_ID, title: '기존 닫힌 보드', count: 1 }] })
  const blocked = await devBoardWindowRevert({ boardId: DEFAULT_BOARD_ID, restore: DEV_CARD_IDS.map(id => ({ id, boardId: null })), previousActive: null }, { win: fake.win })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.trashed, null)
  assert.equal(blocked.boardStillListed, true)
  assert.deepEqual(fake.deleted, [])
  assert.ok(blocked.log.some(entry => entry.result === 'closed-board-not-deleted-without-state'))

  const allowed = await devBoardWindowRevert({ boardId: DEFAULT_BOARD_ID, restore: DEV_CARD_IDS.map(id => ({ id, boardId: null })), previousActive: null, allowDeleteClosed: true }, { win: fake.win })
  assert.equal(allowed.ok, true)
  assert.equal(allowed.trashed, true)
  assert.equal(allowed.boardStillListed, false)
  assert.deepEqual(fake.deleted, [DEFAULT_BOARD_ID])
})

test('runRevert: stops without deleting or detaching when the state file is missing unless --force-without-state is passed', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-dev-board-test-'))
  const missingState = path.join(tmpDir, 'missing-state.json')
  try {
    const parsedForce = parse('--port', '39441', '--revert', '--apply', '--force-without-state')
    assert.deepEqual(parsedForce.errors, [])
    assert.equal(parsedForce.forceWithoutState, true)

    await withFakeBridge((method, url, raw) => {
      if (method === 'POST' && url === '/v1/files/projects/detach') return { body: { ok: true, result: { detached: true } } }
      if (method === 'POST' && url === '/v1/files/projects/open') {
        const parsed = raw ? JSON.parse(raw) : {}
        return parsed.boardId === SOURCE_BOARD_ID
          ? { body: { ok: true, result: { source: 'board', project: { status: 'connected', projectId: 'p-1' } } } }
          : { body: { ok: true, result: { project: null } } }
      }
      return bridgeHandler(method, url)
    }, async (port, requests) => {
      const lines = []
      const blocked = await runRevert({ ...parse('--port', String(port), '--revert', '--apply', '--state-file', missingState) }, line => lines.push(line))
      assert.equal(blocked.exitCode, 1)
      assert.equal(blocked.blocked, 'STATE_FILE_MISSING')
      assert.ok(requests.every(request => request.startsWith('GET ')), `must stay read-only without state: ${requests.join(' | ')}`)
      assert.equal(fs.existsSync(path.join(tmpDir, 'window-revert-snippet.js')), false, 'must not write revert snippet when blocked')
      assert.match(lines.join('\n'), /--force-without-state/)

      const origLog = console.log
      console.log = () => {}
      let forced
      try {
        forced = await runRevert({ ...parse('--port', String(port), '--revert', '--apply', '--state-file', missingState, '--force-without-state', '--wait-seconds', '5') }, () => {})
      } finally { console.log = origLog }
      assert.equal(forced.exitCode, 0)
      assert.ok(requests.includes('POST /v1/files/projects/detach'), 'detach runs only when --force-without-state is explicitly set')
      assert.equal(fs.existsSync(path.join(tmpDir, 'window-revert-snippet.js')), true)
    })
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }) }
})

test('state directory: defaultStateFile() writes under scripts/state/ which is ignored by .gitignore', () => {
  const statePath = defaultStateFile({ port: 39441, boardId: DEFAULT_BOARD_ID })
  const scriptsDir = path.dirname(fileURLToPath(import.meta.url))
  const appRoot = path.dirname(scriptsDir)
  const repoRoot = path.resolve(appRoot, '..', '..')
  assert.equal(path.dirname(statePath), path.join(scriptsDir, 'state'))
  const ignoreRules = [
    path.join(repoRoot, '.gitignore'),
    path.join(appRoot, '.gitignore'),
    path.join(scriptsDir, '.gitignore'),
  ].filter(file => fs.existsSync(file)).flatMap(file =>
    fs.readFileSync(file, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#')).map(rule => ({ file, rule }))
  )
  assert.ok(
    ignoreRules.some(({ file, rule }) =>
      (file === path.join(repoRoot, '.gitignore') && /^\/?apps\/firefox-ui-demo\/scripts\/state\/?$/.test(rule))
      || (file === path.join(appRoot, '.gitignore') && /^\/?scripts\/state\/?$/.test(rule))
      || (file === path.join(scriptsDir, '.gitignore') && /^\/?state\/?$/.test(rule))
    ),
    'scripts/state/ must be ignored in .gitignore so state files and console snippets are never tracked'
  )
})

// ── P4FIX negative/positive controls & 02-dev-board.sh compatibility (R2-L1) ──
test('P4FIX marionette guard negative/positive controls: blocked runs make zero HTTP requests, and 02-dev-board.sh live Browser Console args pass', async () => {
  assert.ok(parse('--port', '39441', '--marionette-port', '80', '--allow-marionette').errors.some(error => error.includes('--marionette-port')))
  assert.ok(parse('--port', '39441', '--marionette-port', 'abc', '--allow-marionette').errors.some(error => error.includes('--marionette-port')))

  const kitLiveApply = parse('--port', String(LIVE_BRIDGE_PORT), '--board-id', DEFAULT_BOARD_ID, '--title', DEFAULT_TITLE, '--state-file', '/tmp/39218-egdesk-dev.json', '--wait-seconds', '180', '--allow-live', '--project-root', '/work/repo')
  assert.deepEqual(kitLiveApply.errors, [])
  assert.equal(kitLiveApply.allowLive, true)
  assert.equal(kitLiveApply.marionettePort, null)

  const kitLiveRevert = parse('--revert', '--port', String(LIVE_BRIDGE_PORT), '--board-id', DEFAULT_BOARD_ID, '--title', DEFAULT_TITLE, '--state-file', '/tmp/39218-egdesk-dev.json', '--wait-seconds', '180', '--allow-live')
  assert.deepEqual(kitLiveRevert.errors, [])
  assert.equal(kitLiveRevert.revert, true)
  assert.equal(kitLiveRevert.allowLive, true)
  assert.equal(kitLiveRevert.marionettePort, null)

  await withFakeBridge(bridgeHandler, async (port, requests) => {
    const lines = []
    const liveApplyBlocked = await runApply({ ...parse('--port', String(port), '--allow-live'), marionettePort: 28941, allowMarionette: true }, line => lines.push(line))
    assert.equal(liveApplyBlocked.exitCode, 1)
    assert.deepEqual(requests, [], 'blocked live+marionette apply must not contact the bridge')

    const liveRevertBlocked = await runRevert({ ...parse('--port', String(port), '--allow-live'), marionettePort: 28941, allowMarionette: true, revert: true }, line => lines.push(line))
    assert.equal(liveRevertBlocked.exitCode, 1)
    assert.deepEqual(requests, [], 'blocked live+marionette revert must not contact the bridge')

    const missingFlagBlocked = await runApply({ ...parse('--port', String(port)), marionettePort: 28941 }, line => lines.push(line))
    assert.equal(missingFlagBlocked.exitCode, 1)
    assert.deepEqual(requests, [], 'blocked marionette apply without --allow-marionette must not contact the bridge')
    assert.ok(lines.some(line => line.includes('라이브 대상')))
    assert.ok(lines.some(line => line.includes('--allow-marionette')))
  })
})

test('P4FIX revert state guard negative/positive controls: corrupted or schema-invalid state blocks writes, while a valid state file reverts without --force-without-state', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-dev-board-p4fix-'))
  const corruptState = path.join(tmpDir, 'corrupt-state.json')
  const schemaInvalidState = path.join(tmpDir, 'no-before-state.json')
  const validState = path.join(tmpDir, 'valid-state.json')
  fs.writeFileSync(corruptState, '{not-json')
  fs.writeFileSync(schemaInvalidState, JSON.stringify({ savedAt: '2026-12-15T00:00:00.000Z' }))
  fs.writeFileSync(validState, JSON.stringify({
    savedAt: '2026-12-15T00:00:00.000Z',
    port: 39441,
    boardId: DEFAULT_BOARD_ID,
    before: DEV_CARD_IDS.map(id => ({ id, boardId: null })),
  }))
  try {
    await withFakeBridge((method, url, raw) => {
      if (method === 'POST' && url === '/v1/files/projects/detach') return { body: { ok: true, result: { detached: true } } }
      if (method === 'POST' && url === '/v1/files/projects/open') {
        const parsed = raw ? JSON.parse(raw) : {}
        return parsed.boardId === SOURCE_BOARD_ID
          ? { body: { ok: true, result: { source: 'board', project: { status: 'connected', projectId: 'p-1' } } } }
          : { body: { ok: true, result: { project: null } } }
      }
      return bridgeHandler(method, url)
    }, async (port, requests) => {
      for (const badState of [corruptState, schemaInvalidState]) {
        const startCount = requests.length
        const lines = []
        const blocked = await runRevert({ ...parse('--port', String(port), '--revert', '--apply', '--state-file', badState) }, line => lines.push(line))
        assert.equal(blocked.exitCode, 1)
        assert.equal(blocked.blocked, 'STATE_FILE_MISSING')
        assert.ok(requests.slice(startCount).every(request => request.startsWith('GET ')), `must stay read-only for invalid state (${badState})`)
        assert.equal(fs.existsSync(path.join(tmpDir, 'window-revert-snippet.js')), false, 'must not write revert snippet for invalid state')
        assert.match(lines.join('\n'), /실행 전 기록.*없어 아무것도 지우지 않고 멈췄습니다/)
      }

      const dryBadLines = []
      const dryBadStart = requests.length
      const dryBad = await runRevert({ ...parse('--port', String(port), '--revert', '--state-file', corruptState) }, line => dryBadLines.push(line))
      assert.equal(dryBad.exitCode, 0)
      assert.ok(requests.slice(dryBadStart).every(request => request.startsWith('GET ')))
      assert.match(dryBadLines.join('\n'), /--apply 를 붙여도 아무것도 지우지 않고 멈춥니다/)

      const dryGoodLines = []
      const dryGoodStart = requests.length
      const dryGood = await runRevert({ ...parse('--port', String(port), '--revert', '--state-file', validState) }, line => dryGoodLines.push(line))
      assert.equal(dryGood.exitCode, 0)
      assert.ok(requests.slice(dryGoodStart).every(request => request.startsWith('GET ')))
      assert.match(dryGoodLines.join('\n'), /실행 전 기록:/)
      assert.match(dryGoodLines.join('\n'), /실행하려면 --apply 를 붙이세요/)
      assert.doesNotMatch(dryGoodLines.join('\n'), /막힘:/)

      const origLog = console.log
      console.log = () => {}
      let applied
      try {
        applied = await runRevert({ ...parse('--port', String(port), '--revert', '--apply', '--state-file', validState, '--wait-seconds', '5') }, () => {})
      } finally { console.log = origLog }
      assert.equal(applied.exitCode, 0)
      assert.ok(requests.includes('POST /v1/files/projects/detach'), 'valid state file reverts without needing --force-without-state')
      const snippetPath = path.join(tmpDir, 'window-revert-snippet.js')
      assert.equal(fs.existsSync(snippetPath), true)
      assert.match(fs.readFileSync(snippetPath, 'utf8'), /"allowDeleteClosed":true/)
    })
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }) }
})

test('P4FIX gitignore negative/positive controls: git check-ignore ignores scripts/state/ files and does not ignore scripts/egdesk-dev-board.mjs', () => {
  const scriptsDir = path.dirname(fileURLToPath(import.meta.url))
  const repoRoot = path.resolve(scriptsDir, '..', '..', '..')
  const ignoredOut = execFileSync('git', ['-C', repoRoot, 'check-ignore', '-v', 'apps/firefox-ui-demo/scripts/state/39441-egdesk-dev.json', 'apps/firefox-ui-demo/scripts/state/window-apply-snippet.js'], { encoding: 'utf8' })
  assert.match(ignoredOut, /\.gitignore:\d+:\/apps\/firefox-ui-demo\/scripts\/state\/\tapps\/firefox-ui-demo\/scripts\/state\/39441-egdesk-dev\.json/)
  assert.match(ignoredOut, /\.gitignore:\d+:\/apps\/firefox-ui-demo\/scripts\/state\/\tapps\/firefox-ui-demo\/scripts\/state\/window-apply-snippet\.js/)

  let notIgnoredStatus = 0
  try {
    execFileSync('git', ['-C', repoRoot, 'check-ignore', 'apps/firefox-ui-demo/scripts/egdesk-dev-board.mjs'], { encoding: 'utf8', stdio: 'pipe' })
  } catch (error) {
    notIgnoredStatus = error.status
  }
  assert.equal(notIgnoredStatus, 1, 'tracked script apps/firefox-ui-demo/scripts/egdesk-dev-board.mjs must NOT be ignored by .gitignore')
})
