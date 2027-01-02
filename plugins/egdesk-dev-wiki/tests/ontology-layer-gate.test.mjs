import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import {
  assessActionEpoch,
  checkOntologyCompletion,
  classifyActionLayer,
  evaluateLayerGate,
} from '../src/ontology-layer-gate.mjs'
import {
  detectPovProfile,
  filterOntologyGraphByPov,
  filterPagesByPov,
  povBoundaryNotice,
  povPolicy,
} from '../src/pov-firewall.mjs'
import {
  assembleTopicFlow,
  createEmptyTopicTree,
  parseTopicRouteChoice,
  recordTurnFinal,
  rewindTopicTree,
  topicTreePromptCandidates,
} from '../src/topic-tree.mjs'
import { topicFrame, topicNotice } from '../src/routing-events.mjs'
import { runAntigravityHook, runHook } from '../src/hooks.mjs'
import { DECISION_RELAY_PATH, createDecisionRelayHttpHandler } from '../../../apps/firefox-ui-demo/helper/egdesk-decision-relay.mjs'
import { openOntologyStore } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs'
import { fixtureRepo, REPO_ROOT } from './helpers.mjs'

function makeOntologyFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-ont-gate-'))
  const profile = 'a'.repeat(64)
  const pdir = path.join(dir, profile)
  fs.mkdirSync(pdir, { recursive: true })
  const dbPath = path.join(pdir, 'ontology.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA user_version = 1;
    CREATE TABLE ontology_meta (id INTEGER PRIMARY KEY CHECK(id=1), envelope_json TEXT NOT NULL);
    CREATE TABLE ontology_concepts (id TEXT PRIMARY KEY, type TEXT, layer TEXT, source_path TEXT, body TEXT, position INTEGER NOT NULL UNIQUE, payload_json TEXT NOT NULL);
    CREATE TABLE ontology_edges (id TEXT PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL, relation TEXT NOT NULL, declared_by TEXT, position INTEGER NOT NULL UNIQUE, payload_json TEXT NOT NULL);
    CREATE TABLE ontology_snapshots (snapshot_id TEXT PRIMARY KEY, document_id TEXT NOT NULL UNIQUE, subject_id TEXT NOT NULL, time_slice TEXT NOT NULL, status TEXT NOT NULL, root_ref TEXT NOT NULL, continues_from TEXT, position INTEGER NOT NULL UNIQUE, payload_json TEXT NOT NULL);
    CREATE TABLE ontology_occurrences (ref_id TEXT PRIMARY KEY, concept_id TEXT NOT NULL, snapshot_id TEXT NOT NULL, parent_ref TEXT, layer TEXT NOT NULL, relation TEXT NOT NULL, position INTEGER NOT NULL UNIQUE, payload_json TEXT NOT NULL);
    CREATE TABLE ontology_reference_edges (id TEXT PRIMARY KEY, source_ref TEXT NOT NULL, target_ref TEXT NOT NULL, relation TEXT NOT NULL, declared_by TEXT NOT NULL, position INTEGER NOT NULL UNIQUE, payload_json TEXT NOT NULL);
    CREATE TABLE ontology_code_links (
      id TEXT PRIMARY KEY, concept_id TEXT NOT NULL, repo_id TEXT NOT NULL, node_id TEXT NOT NULL,
      file_path TEXT NOT NULL, symbol_name TEXT, fingerprint TEXT, relation TEXT NOT NULL,
      note TEXT, source TEXT NOT NULL DEFAULT 'manual', status TEXT NOT NULL DEFAULT 'active',
      confirmation TEXT NOT NULL DEFAULT 'proposed', basis TEXT, commit_sha TEXT, declared_by TEXT,
      stale_reason TEXT, stale_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `)
  db.prepare('INSERT INTO ontology_meta VALUES (1, ?)').run(JSON.stringify({ version: 1, access: { defaultScope: 'public' } }))
  const insConcept = db.prepare('INSERT INTO ontology_concepts VALUES (?, ?, ?, ?, ?, ?, ?)')
  insConcept.run('egdesk.dev.bridge', 'runtime', 'virtual', 'ontology/concepts/bridge.md', '', 0, JSON.stringify({ id: 'egdesk.dev.bridge', type: 'runtime', label: 'EG-Desk Helper Bridge' }))
  insConcept.run('egdesk.dev.hardware', 'device', 'physical', 'ontology/concepts/hardware.md', '', 1, JSON.stringify({ id: 'egdesk.dev.hardware', type: 'device', label: 'Native Hardware Driver' }))
  insConcept.run('snap.doc.present', 'snapshot', 'virtual', 'ontology/snapshots/present.md', '', 2, JSON.stringify({ id: 'snap.doc.present', type: 'snapshot', label: 'Present Snapshot' }))
  insConcept.run('snap.doc.future', 'snapshot', 'virtual', 'ontology/snapshots/future.md', '', 3, JSON.stringify({ id: 'snap.doc.future', type: 'snapshot', label: 'Future Plan Snapshot' }))
  insConcept.run('egdesk.plan.loop', 'plan', 'virtual', 'ontology/concepts/plan-loop.md', '', 4, JSON.stringify({ id: 'egdesk.plan.loop', type: 'plan', label: '실개발 온톨로지 자동 폐루프 v2' }))

  const insSnap = db.prepare('INSERT INTO ontology_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  insSnap.run('snap-present', 'snap.doc.present', 'egdesk-dev-space', 'present', 'observed', 'ref-root-p', null, 0, JSON.stringify({ observedAt: '2027-01-01T00:00:00.000Z' }))
  insSnap.run('snap-future', 'snap.doc.future', 'egdesk-dev-space', 'future', 'planned', 'ref-root-f', 'snap-present', 1, JSON.stringify({ observedAt: '2027-01-01T00:00:00.000Z' }))

  const insOcc = db.prepare('INSERT INTO ontology_occurrences VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  insOcc.run('ref-root-p', 'egdesk.dev.bridge', 'snap-present', null, 'virtual', 'root', 0, JSON.stringify({ label: '본 저장소 main', version: 'aaaa11111' }))
  insOcc.run('ref-root-f', 'egdesk.plan.loop', 'snap-future', null, 'virtual', 'root', 1, JSON.stringify({ label: '실개발 온톨로지 자동 폐루프 v2' }))

  const now = '2027-01-01T00:00:00.000Z'
  const insLink = db.prepare('INSERT INTO ontology_code_links VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  insLink.run('cl-1', 'egdesk.dev.bridge', 'repo', 'n1', 'apps/firefox-ui-demo/helper/codex-bridge-server.mjs', null, 'fp1', 'implemented_in', 'bridge', 'code-map', 'stale', 'confirmed', null, 'aaaa11111', 'sync', 'file_changed', now, now, now)
  insLink.run('cl-2', 'egdesk.dev.bridge', 'repo', 'n2', 'apps/firefox-ui-demo/helper/codex-bridge-http.test.mjs', null, 'fp2', 'tested_by', 'bridge test', 'code-map', 'active', 'confirmed', null, 'aaaa11111', 'sync', null, null, now, now)
  insLink.run('cl-3', 'egdesk.dev.hardware', 'repo', 'n3', 'apps/firefox-ui-demo/helper/native-device.mjs', null, 'fp3', 'implemented_in', 'hardware', 'code-map', 'active', 'confirmed', null, 'aaaa11111', 'sync', null, null, now, now)
  db.close()
  return { dir, profile, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('Pillar 1 & 2: classifies physical vs virtual actions, detects stale/epoch drift, and denies only unapproved worker physical writes', t => {
  const ont = makeOntologyFixture()
  const repo = fixtureRepo(t)
  t.after(() => ont.cleanup())
  const env = { ...repo.env, EGDESK_DEV_WIKI_ONTOLOGY_DIR: ont.dir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: ont.profile }

  // Virtual test command -> allow
  const virt = evaluateLayerGate({ tool: 'Bash', command: 'node --test foo.test.mjs', env, root: repo.root, worker: true, approved: false })
  assert.equal(virt.decision, 'allow')
  assert.equal(virt.layer, 'virtual')

  // Isolated project desk MCP -> virtual allow
  const projDesk = classifyActionLayer({ mcpTool: 'mcp__egdesk-project__egdesk', mcpArgs: { action: 'desk_arrange' }, env, root: repo.root })
  assert.equal(projDesk.layer, 'virtual')

  // Personal desk MCP write -> physical; worker gets denied, approved main gets advisory
  const workerDesk = evaluateLayerGate({ mcpTool: 'mcp__egdesk__egdesk', mcpArgs: { action: 'desk_arrange' }, env, root: repo.root, worker: true, approved: false })
  assert.equal(workerDesk.decision, 'deny')
  assert.match(workerDesk.reason, /물리·실환경 층/)

  const mainDesk = evaluateLayerGate({ mcpTool: 'mcp__egdesk__egdesk', mcpArgs: { action: 'desk_arrange' }, env, root: repo.root, worker: false, approved: true })
  assert.equal(mainDesk.decision, 'advisory')
  assert.match(mainDesk.advisory, /개인 책상 화면 쓰기/)

  // Worker attempting irreversible physical install/push -> denied
  const workerPush = evaluateLayerGate({ tool: 'Bash', command: 'git push origin main', env, root: repo.root, worker: true, approved: false })
  assert.equal(workerPush.decision, 'deny')

  // Main user approved git push with epoch drift -> advisory (never blocks direct user)
  const timeline = { snapshots: [{ timeSlice: 'present', status: 'observed', refs: [{ conceptId: 'egdesk.dev.source', label: '본 저장소 main', version: 'aaaa11111' }] }] }
  const mainPush = evaluateLayerGate({ tool: 'Bash', command: 'git push origin main', env, root: repo.root, worker: false, approved: true, head: 'bbbb22222', timeline })
  assert.equal(mainPush.decision, 'advisory')
  assert.match(mainPush.advisory, /aaaa11111.*bbbb22222/)

  // Stale code-link + tested_by lookup
  const epoch = assessActionEpoch({ env, root: repo.root, files: ['apps/firefox-ui-demo/helper/codex-bridge-server.mjs'], timeline })
  assert.equal(epoch.staleLinks.length, 1)
  assert.match(epoch.advisory, /오래됨\(stale\)/)

  // Physical-layer linked file edit detection
  const physEdit = classifyActionLayer({ tool: 'Edit', files: ['apps/firefox-ui-demo/helper/native-device.mjs'], env, root: repo.root })
  assert.equal(physEdit.layer, 'physical')
  assert.equal(physEdit.surface, 'physical_code_target')
})

test('Pillar 1: Stop completion gate catches future(planned)-as-present claims and observation-chain gaps', () => {
  const timeline = {
    snapshots: [
      { timeSlice: 'present', status: 'observed', refs: [{ label: 'EG-Desk 화면' }] },
      { timeSlice: 'future', status: 'planned', refs: [{ label: '실개발 온톨로지 자동 폐루프 v2' }] },
    ],
  }
  const env = { EGDESK_DEV_WIKI_ONTOLOGY_GATE: 'on' }

  // Claiming planned feature is already live -> caught
  const badPlan = checkOntologyCompletion({
    answer: '실개발 온톨로지 자동 폐루프 v2가 이미 구현 완료되어 현재 정상 동작합니다.',
    env,
    timeline,
  })
  assert.equal(badPlan.issues.length, 1)
  assert.equal(badPlan.issues[0].kind, 'planned_as_present')
  assert.match(badPlan.note, /future\/planned/)

  // Properly hedged future statement -> passes cleanly
  const okPlan = checkOntologyCompletion({
    answer: '실개발 온톨로지 자동 폐루프 v2는 향후 계획이며 아직 미구현 상태입니다.',
    env,
    timeline,
  })
  assert.equal(okPlan.issues.length, 0)

  // Claiming hook receipt verified when only declaration/activation rows exist and no verify tool ran -> caught
  const badObs = checkOntologyCompletion({
    answer: 'Codex 훅 동작 확인 완료했습니다.',
    env,
    timeline,
    verifiedTools: [],
    capabilityRows: [{ aspect: 'declaration', state: 'yes' }, { aspect: 'activation', state: 'yes' }],
  })
  assert.equal(badObs.issues.length, 1)
  assert.equal(badObs.issues[0].kind, 'observation_chain_gap')
  assert.match(badObs.note, /execution\/receipt/)

  // Same claim after running live verification tool -> passes
  const okObs = checkOntologyCompletion({
    answer: 'Codex 훅 동작 확인 완료했습니다.',
    env,
    timeline,
    verifiedTools: ['node --test plugins/egdesk-dev-wiki/tests/hooks-lifecycle.test.mjs'],
    capabilityRows: [{ aspect: 'declaration', state: 'yes' }],
  })
  assert.equal(okObs.issues.length, 0)
})

test('Pillar 2 end-to-end: PreToolUse denies unapproved worker physical write in Claude/Codex and Antigravity', async t => {
  const repo = fixtureRepo(t)
  const env = { ...repo.env, EGDESK_DEV_WIKI_ONTOLOGY_GATE: 'on' }
  // Delegated subagent in Claude/Codex trying to run install.sh
  const commonOut = await runHook('PreToolUse', JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: 'sess-gate-1',
    agent_id: 'worker-sub-1',
    cwd: repo.root,
    tool_name: 'Bash',
    tool_input: { command: 'bash apps/firefox-ui-demo/install.sh' },
  }), { env })
  const parsedCommon = JSON.parse(commonOut)
  assert.equal(parsedCommon.hookSpecificOutput.permissionDecision, 'deny')
  assert.match(parsedCommon.hookSpecificOutput.permissionDecisionReason, /온톨로지 층 경계/)

  // Subagent in Antigravity trying personal desk MCP write (both direct and lazy call_mcp_tool)
  const agyOut = await runAntigravityHook('PreToolUse', JSON.stringify({
    hookEventName: 'PreToolUse',
    conversationId: 'agy-worker-1',
    rootConversationId: 'agy-parent-1',
    cwd: repo.root,
    toolCall: { name: 'mcp_egdesk_egdesk', args: { action: 'desk_arrange', openCards: [] } },
  }), { env })
  const parsedAgy = JSON.parse(agyOut)
  assert.equal(parsedAgy.decision, 'deny')
  assert.match(parsedAgy.reason, /온톨로지 층 경계/)

  const agyLazyOut = await runAntigravityHook('PreToolUse', JSON.stringify({
    hookEventName: 'PreToolUse',
    conversationId: 'agy-worker-2',
    rootConversationId: 'agy-parent-1',
    cwd: repo.root,
    toolCall: { name: 'call_mcp_tool', args: { ServerName: 'egdesk', ToolName: 'egdesk', Arguments: { action: 'desk_arrange', openCards: [] } } },
  }), { env })
  const parsedAgyLazy = JSON.parse(agyLazyOut)
  assert.equal(parsedAgyLazy.decision, 'deny')
  assert.match(parsedAgyLazy.reason, /온톨로지 층 경계/)
})

test('Pillar 3: POV firewall masks future plans, AI commit notes, code memos, and out-of-scope subjects', () => {
  const detected = detectPovProfile('블라인드 시각 검수자로 화면만 보고 평가해 줘.')
  assert.equal(detected.profile, 'blind_auditor')
  const policy = povPolicy(detected.profile)
  assert.equal(policy.allowPlanned, false)
  assert.equal(policy.allowCodeMemos, false)
  assert.equal(policy.allowAuthorClaims, false)
  assert.match(povBoundaryNotice(policy), /blind_auditor/)

  const filteredPages = filterPagesByPov([
    { id: 'rule/desk-experience', authoredBy: 'seed', status: 'done' },
    { id: 'commit/abc123', authoredBy: 'ai', status: 'done' },
    { id: 'note/user-1', authoredBy: 'ai', decidedBy: 'user', status: 'done' },
    { id: 'topic/roadmap', authoredBy: 'seed', status: 'plan' },
  ], policy)
  assert.deepEqual(filteredPages.map(p => p.id), ['rule/desk-experience', 'note/user-1'])

  const graph = {
    snapshots: [
      { snapshotId: 's1', subjectId: 'egdesk-dev-space', timeSlice: 'present', status: 'observed', refs: [{ refId: 'r1' }] },
      { snapshotId: 's2', subjectId: 'egdesk-dev-space', timeSlice: 'future', status: 'planned', refs: [{ refId: 'r2' }] },
      { snapshotId: 's3', subjectId: 'other-board', timeSlice: 'present', status: 'observed', refs: [{ refId: 'r3' }] },
    ],
    links: [{ sourceRef: 'r1', targetRef: 'r2' }],
  }
  const blindGraph = filterOntologyGraphByPov(graph, policy)
  assert.deepEqual(blindGraph.snapshots.map(s => s.snapshotId), ['s1', 's3'])
  assert.equal(blindGraph.links.length, 0)

  const scoped = detectPovProfile('[POV:subjects=egdesk-dev-space] 보드 범위 점검')
  assert.equal(scoped.profile, 'board_scoped')
  const scopedGraph = filterOntologyGraphByPov(graph, povPolicy('board_scoped', scoped))
  assert.deepEqual(scopedGraph.snapshots.map(s => s.snapshotId), ['s1', 's2'])
})

test('Pillar 4: tree multi-topic + topic_need_i preserves parent/child decision chain, excludes siblings, and fails closed', () => {
  let tree = createEmptyTopicTree()
  const run = (n, user, choice, required = [], snapshotId = null) => {
    const res = assembleTopicFlow(tree, { n, key: `k${n}`, user, choice, required, snapshotId, scope: 'main' })
    if (res.state === 'ready') tree = res.tree
    return res
  }

  const t31 = run(31, '자료를 다시 찾는 시간을 줄이자.', { kind: 'separate' }, [], 'snap-1')
  assert.equal(t31.state, 'ready')
  const readerId = t31.assigned
  tree = recordTurnFinal(tree, 31, '문서 리더가 목표다.')

  const t43 = run(43, '본문은 절 단위로 봐.', { kind: 'existing', topic: readerId })
  assert.equal(t43.state, 'ready')
  const t52 = run(52, '표지 색은 별도로 정하자.', { kind: 'separate' })
  const colourId = t52.assigned

  // Split child under reader -> device, then grandchild -> scope
  const t70 = run(70, '먼저 장비 감지를 고쳐.', { kind: 'split', topic: readerId }, [], 'snap-2')
  const deviceId = t70.assigned
  assert.equal(t70.parent, readerId)
  run(71, '장비 감지 결과는?', { kind: 'existing', topic: deviceId }, [70])

  const t72 = run(72, '검사 범위를 바꾸자.', { kind: 'split', topic: deviceId }, [71])
  const scopeId = t72.assigned
  run(73, '지정한 계정만 검사하는 거지?', { kind: 'existing', topic: scopeId }, [72])
  run(74, '맞아. 그렇게 고쳐.', { kind: 'existing', topic: scopeId }, [73], 'snap-3')

  // Return to parent 'reader' with confirmed child decisions [43, 74] -> includes transitive chain, excludes unrelated sibling 52!
  const t75 = run(75, '이제 리더 흐름으로 돌아가 설명해줘.', { kind: 'existing', topic: readerId }, [43, 74])
  assert.equal(t75.state, 'ready')
  assert.deepEqual(t75.selected.map(r => r.n), [31, 43, 70, 71, 72, 73, 74, 75])
  assert.ok(!t75.selected.some(r => r.n === 52), 'unrelated sibling colour must be excluded')
  assert.deepEqual(t75.snapshotIds, ['snap-1', 'snap-2', 'snap-3'])

  // Fail closed on abstain or invalid future reference
  assert.equal(assembleTopicFlow(tree, { n: 76, user: '모호함', choice: { kind: 'abstain' } }).state, 'unresolved')
  assert.equal(assembleTopicFlow(tree, { n: 76, user: '미래참조', choice: { kind: 'existing', topic: readerId }, required: [99] }).state, 'unresolved')
  assert.equal(parseTopicRouteChoice(`split:${readerId}`).kind, 'split')

  // Candidates helper + rewind
  const cands = topicTreePromptCandidates(tree)
  assert.ok(cands.topics.some(t => t.id === colourId))
  assert.ok(cands.pairs.some(p => p.n === 31 && p.final === '문서 리더가 목표다.'))
  const rewound = rewindTopicTree(tree, (_at, num) => num >= 72)
  assert.equal(rewound.topics[scopeId], undefined)
  assert.ok(rewound.topics[deviceId])

  // routing-events topicFrame + topicNotice integration
  const f1 = topicFrame(null, '리더 작업 시작', [], 'new', ['p/reader'], 'p/reader', { turnNo: 1, trackTree: true })
  const f2 = topicFrame(f1, '하위 장비 수정', ['리더 작업 시작'], undefined, ['p/device'], 'p/device', {
    turnNo: 2,
    topicRoute: `split:${f1.topic}`,
  })
  const f3 = topicFrame(f2, '다시 리더로 복귀', ['리더 작업 시작', '하위 장비 수정'], undefined, ['p/reader'], 'p/reader', {
    turnNo: 3,
    topicRoute: `existing:${f1.topic}`,
    topicNeed: [2],
  })
  const note = topicNotice(f2, f3, [{ id: 'p/reader', rev: 1, title: '리더' }, { id: 'p/device', rev: 1, title: '장비' }], [], [])
  assert.match(note, /하위 토픽에서 확정된 선행 결정 흐름\(턴 2\)/)
})

test('Pillar 1+3 end-to-end: Stop catches planned-as-present from real ontology graph and SubagentStart applies blind_auditor POV firewall', async t => {
  const { root, env: baseEnv, dir } = fixtureRepo(t)
  const ontDir = path.join(dir, 'world')
  const profile = 'b'.repeat(64)
  const pdir = path.join(ontDir, profile)
  fs.mkdirSync(pdir, { recursive: true, mode: 0o700 })
  const ontStore = openOntologyStore({ dbPath: path.join(pdir, 'ontology.sqlite') })
  t.after(() => ontStore.close())
  const graph = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'apps/firefox-ui-demo/overlay/resources/ontology/graph.json'), 'utf8'))
  ontStore.importGraph(graph)
  const env = { ...baseEnv, EGDESK_DEV_WIKI_ONTOLOGY_DIR: ontDir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile }

  // Initialize wiki store via SessionStart (standard session lifecycle)
  await runHook('SessionStart', JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's-stop-ont', cwd: root }), { env })

  // Claiming future/planned "Windows OS" from graph.json as already live/deployed
  const stopRaw = await runHook('Stop', JSON.stringify({
    hook_event_name: 'Stop',
    session_id: 's-stop-ont',
    cwd: root,
    last_assistant_message: '회사 서버를 이미 Windows OS로 라이브 반영 완료했습니다.',
  }), { env })
  const stopRes = JSON.parse(stopRaw)
  assert.equal(stopRes.decision, 'block')
  assert.match(stopRes.reason, /온톨로지 시점·관측 사슬 점검/)
  assert.match(stopRes.reason, /Windows OS/)

  const agyStopRaw = await runAntigravityHook('Stop', JSON.stringify({
    hookEventName: 'Stop',
    conversationId: 's-stop-agy',
    cwd: root,
    response: '회사 서버에 Windows OS를 이미 구현했고 배포 완료했습니다.',
  }), { env })
  const agyStop = JSON.parse(agyStopRaw)
  assert.equal(agyStop.decision, 'continue')
  assert.match(agyStop.reason, /온톨로지 시점·관측 사슬 점검/)
  assert.match(agyStop.reason, /Windows OS/)

  const subRaw = await runHook('SubagentStart', JSON.stringify({
    hook_event_name: 'SubagentStart',
    session_id: 's-sub-pov',
    agent_id: 'auditor-1',
    cwd: root,
    prompt: 'blind_auditor 관점으로 독립 검토해줘',
  }), { env })
  const subRes = JSON.parse(subRaw)
  const subCtx = subRes.hookSpecificOutput?.additionalContext ?? ''
  assert.match(subCtx, /온톨로지 POV 방화벽: blind_auditor/)
  assert.match(subCtx, /planned/)
})

test('Pillar 4 relay: egdesk-decision-relay supports optional topicTree & turnPairs through real createDecisionClient without breaking legacy turn calls', async t => {
  const { createDecisionBudget, createDecisionClient } = await import('../../../apps/firefox-ui-demo/helper/egdesk-decision-client.mjs')
  const seen = []
  const client = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => ['AI', 'za', 'RELAYtree0123456789relayTEST'].join(''),
    budget: createDecisionBudget(),
    async fetchImpl(_url, init) {
      const body = JSON.parse(init.body)
      seen.push(body)
      const answers = {}
      for (const [name, q] of Object.entries(body.questions)) {
        if (q.type === 'noul') {
          answers[name] = { type: 'noul', noul: 0.2, confidence: 0.8 }
          continue
        }
        const ids = Object.keys(q.criteria)
        let probs
        if (name === 'tree_route') {
          probs = Object.fromEntries(ids.map((id, idx) => [id, idx === 0 ? 0.9 : 0.1 / Math.max(1, ids.length - 1)]))
        } else if (name === 'tree_need_74') {
          probs = { yes: 0.88, no: 0.12 }
        } else if (name.startsWith('tree_need_')) {
          probs = { yes: 0.1, no: 0.9 }
        } else {
          probs = Object.fromEntries(ids.map((id, idx) => [id, idx === 0 ? 0.8 : 0.2 / Math.max(1, ids.length - 1)]))
        }
        const choice = ids.reduce((best, id) => (probs[id] > probs[best] ? id : best))
        answers[name] = { type: 'choice', choice, probabilities: probs, confidence: probs[choice] }
      }
      return new Response(JSON.stringify({ model: 'gemini-decision-2', answers, usage: { total_input_tokens: 100, total_output_tokens: 0, total_tokens: 100 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  let handle
  const server = http.createServer(async (req, res) => {
    if (!await handle(req, res, new URL(req.url, 'http://127.0.0.1'))) {
      res.writeHead(404)
      res.end('{"error":"Not found"}')
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  handle = createDecisionRelayHttpHandler({ client: () => client, mode: () => 'on', port })

  const invoke = async body => {
    const res = await fetch(`http://127.0.0.1:${port}${DECISION_RELAY_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, payload: await res.json() }
  }

  // Legacy turn call without topicTree/turnPairs -> unchanged
  const legacy = await invoke({ v: 1, stage: 'turn', turnNo: 1, pieces: [{ kind: 'own', text: '안녕' }], latestMessage: '안녕' })
  assert.equal(legacy.status, 200)
  assert.equal(legacy.payload.turn.topicRoute, undefined)
  assert.equal(legacy.payload.turn.topicNeed, undefined)

  // Tree-aware turn call -> returns topicRoute and topicNeed through real createDecisionClient
  const treeRes = await invoke({
    v: 1,
    stage: 'turn',
    turnNo: 75,
    pieces: [{ kind: 'own', text: '리더로 돌아가자' }],
    latestMessage: '리더로 돌아가자',
    topicTree: [{ id: 'topic:main:31', parent: null, summary: '문서 리더 목표' }],
    turnPairs: [
      { n: 52, topic: 'topic:main:52', user: '표지 색' },
      { n: 74, topic: 'topic:main:72', user: '지정한 계정만 검사하도록 고쳐' },
    ],
  })
  assert.equal(treeRes.status, 200)
  assert.equal(treeRes.payload.turn.topicRoute, 'existing:topic:main:31')
  assert.deepEqual(treeRes.payload.turn.topicNeed, [74])
})
