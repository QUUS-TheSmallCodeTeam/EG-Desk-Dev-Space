// Round z (Z-O2): acceptance and off-path byte-identity tests for wiring O-6
// Dream candidateSelection in helper/codex-bridge-server.mjs under the existing
// EGDESK_MEMBRAIN_DREAM flag (internal option on+candidateSelection, default off).
// Runs in-process with fake engine/fetch and throwaway in-memory stores only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createDecisionClient } from './egdesk-decision-client.mjs'
import { createDecisionCallLog, recordDecisionCalls } from './egdesk-decision-call-log.mjs'
import { modeGatedClient } from './egdesk-upper-bundle.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createDream } from './egdesk-membrain-dream.mjs'
import { createDreamCandidateSelector, createDreamGate } from './egdesk-membrain-dream-gate.mjs'
import { committedLabels } from './egdesk-host-compaction.mjs'
import { BRIDGE_COMPOSITION } from './egdesk-real-engine-check.mjs'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs'
import { useVirtualClock } from '../scripts/egdesk-test-scaled-clock.support.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(APP_DIR, '../..')
const BASE_COMMIT = '4380730e1ed217af88d70af73a097f1d4735f06d'
const CANDIDATE_COMMIT = 'a8904e46629d8bf60d4d4e9690ec591460e1d56e'
const BRIDGE_PATH = path.join(HERE, 'codex-bridge-server.mjs')
const BRIDGE_SRC = readFileSync(BRIDGE_PATH, 'utf8')
const SEED = JSON.parse(readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'))
const SUBJECT_ID = 'company-server'
const SYNONYM_TEXT = '오후 세 시에 우리 주력 장비 정기 점검하자'

function extractDreamBlock(source) {
  const start = source.indexOf("const factSplitOn = () => process.env.EGDESK_MEMBRAIN_FACT_SPLIT === 'on'")
  const end = source.indexOf('\nconst membrainOntology =', start)
  assert.ok(start > 0 && end > start, 'Dream wiring block must exist in codex-bridge-server.mjs')
  return source.slice(start, end)
}

function parseDreamPromptPayload(prompt) {
  const idx = prompt.lastIndexOf('\n{"freshIds":')
  assert.ok(idx > 0, 'Dream prompt must contain JSON payload')
  return JSON.parse(prompt.slice(idx + 1))
}

function makeSeededStore(t) {
  const db = openOntologyStore({ dbPath: ':memory:' })
  db.importGraph(structuredClone(SEED))
  t.after(() => db.close())
  return db
}

function wireBridgeDreamBlock({
  source = BRIDGE_SRC,
  env = {},
  decisionProvider = 'gemini',
  decisionMode = 'on',
  apiKey = 'fixture-gemini-key-never-sent',
  fetchImpl,
  store,
  chat,
  callLog = null,
}) {
  const decisionMainClient = createDecisionClient({
    provider: decisionProvider,
    getApiKey: () => apiKey,
    fetchImpl,
  })
  const sandbox = vm.createContext({
    process: { env: { ...env } },
    decisionProvider,
    decisionMainClient,
    decisionCallLog: callLog,
    modeGatedClient,
    recordDecisionCalls,
    bridgeSettings: { decisionContext: { mode: decisionMode } },
    decisionCredentials: { getApiKey: () => apiKey },
    chat,
    createDream,
    createDreamGate,
    createDreamCandidateSelector,
    ensureOntologyStore: () => store,
    committedLabels,
  })
  const block = extractDreamBlock(source)
  vm.runInContext(`${block}\nthis.__dreamOn = dreamOn;`, sandbox)
  return { dreamOn: sandbox.__dreamOn, chat }
}

function makeGeminiFetch({ onRequest, requests }) {
  return async (_url, init) => {
    const body = JSON.parse(init.body)
    requests.push({ raw: init.body, body })
    const qNames = Object.keys(body.questions)
    const answers = Object.create(null)
    const parsedInput = JSON.parse(body.input)
    for (const qName of qNames) {
      answers[qName] = onRequest({ qName, body, input: parsedInput, count: requests.length })
    }
    return Response.json({ answers })
  }
}

test('Z-O2 acceptance 1: EGDESK_MEMBRAIN_DREAM=on+candidateSelection wires O-6 selector into real Dream path', async (t) => {
  useVirtualClock(t)
  const db = makeSeededStore(t)
  const requests = []
  const prompts = []
  const callLog = createDecisionCallLog({ enabled: true })

  const scheduleOp = {
    kind: 'schedule',
    subjectId: SUBJECT_ID,
    label: '정기 점검',
    time: '오후 세 시',
    evidence: [{ turnId: 't1', quote: SYNONYM_TEXT, mood: 'statement' }],
  }

  const chat = {
    runs: new Map(),
    deletedConversations: new Set(),
    dreamText: async (_run, prompt) => {
      prompts.push(prompt)
      return JSON.stringify({ reportedScopes: [], operations: [scheduleOp] })
    },
  }

  const wired = wireBridgeDreamBlock({
    env: { EGDESK_MEMBRAIN_DREAM: 'on+candidateSelection' },
    decisionProvider: 'gemini',
    decisionMode: 'on',
    store: db,
    chat,
    callLog,
    fetchImpl: makeGeminiFetch({
      requests,
      onRequest: ({ qName, input }) => {
        if (qName.startsWith('dream_cand_')) {
          const idx = Number(qName.replace('dream_cand_', '')) - 1
          const cand = input.candidates[idx]
          return { type: 'noul', noul: cand?.title === '회사 서버' ? 0.95 : 0.05 }
        }
        if (qName === 'dream_gate_report') return { type: 'noul', noul: 0.96 }
        if (qName === 'dream_gate_exact') return { type: 'noul', noul: 0.04 }
        return { type: 'noul', noul: 0.5 }
      },
    }),
  })

  assert.equal(wired.dreamOn, true)
  assert.ok(chat.dream && typeof chat.dream.enqueue === 'function')

  await callLog.scope('req-z-o2', async () => {
    chat.dream.enqueue('conv-z-o2', {
      id: 't1',
      text: SYNONYM_TEXT,
      answer: 'assistant private reply must never cross decision boundary',
      answerId: 'a1',
      run: { answerId: 'a1', clientThreadId: 'conv-z-o2' },
    })
    await chat.dream.flush('conv-z-o2')
  })

  // 1st call: batched candidate selection; 2nd: dream_gate_report; 3rd: dream_gate_exact.
  assert.equal(requests.length, 3, 'candidate selection + gate report + gate exact')
  assert.ok(
    Object.keys(requests[0].body.questions).every((k) => k.startsWith('dream_cand_')),
    'first Decision request must be batched candidate selection',
  )
  assert.deepEqual(Object.keys(requests[1].body.questions), ['dream_gate_report'])
  assert.deepEqual(Object.keys(requests[2].body.questions), ['dream_gate_exact'])

  // Candidate selection boundary safety: short titles/structure only, no assistant reply, no IDs, no raw bodies.
  const candWire = requests[0].body.input
  assert.ok(!candWire.includes('assistant private reply'), 'assistant reply must never leave')
  assert.ok(!candWire.includes('snapshot.company_server.present'), 'internal IDs must not leave')
  assert.ok(!candWire.includes('Runtime actors are entities'), 'raw bodies must not leave')
  const candPayload = JSON.parse(candWire)
  assert.ok(candPayload.candidates.some((c) => c.title === '회사 서버' && Array.isArray(c.parts) && c.parts.includes('MacBook')))

  // Gate exact check and Dream writer prompt both receive the selected candidate's snapshots.
  const gateExactInput = JSON.parse(requests[2].body.input)
  assert.ok(gateExactInput.entries.snapshots.some((s) => s.snapshotId === 'company-server@present'))
  assert.equal(prompts.length, 1)
  const writerPayload = parseDreamPromptPayload(prompts[0])
  assert.ok(writerPayload.ontology.snapshots.some((s) => s.snapshotId === 'company-server@present'))
  assert.ok(writerPayload.ontology.snapshots.some((s) => s.snapshotId === 'company-server@future'))

  // Call log recorded all 3 Gemini calls through recordDecisionCalls.
  assert.equal(callLog.callsFor('req-z-o2').length, 3)

  // Schedule committed to real ontology store + gate audited.
  const log = db.changeLog()
  assert.equal(log[0].kind, 'dream_gate')
  assert.equal(log[0].reason, 'not_aligned')
  assert.equal(log.at(-1).kind, 'dream_schedule')
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule' && n.subjectId === SUBJECT_ID).length, 1)
})

test('Z-O2 acceptance 2: real CodexChatRuntime turn completion invokes bridge-wired Dream candidateSelection end-to-end', async (t) => {
  useVirtualClock(t)
  const db = makeSeededStore(t)
  const requests = []
  const dreamPrompts = []

  const scheduleOp = {
    kind: 'schedule',
    subjectId: SUBJECT_ID,
    label: '정기 점검',
    time: '오후 세 시',
    evidence: [{ turnId: '', quote: SYNONYM_TEXT, mood: 'statement' }],
  }

  let threadSeq = 0
  let turnSeq = 0
  let chat = null

  chat = new CodexChatRuntime({
    request: async (method, params) => {
      if (method === 'thread/start') {
        const id = `thread-${++threadSeq}`
        return {
          thread: { id, ...(params?.ephemeral ? { ephemeral: true, path: null } : {}) },
          cwd: params?.cwd ?? '/tmp',
        }
      }
      if (method === 'turn/start') {
        const turnId = `turn-${++turnSeq}`
        const threadId = params.threadId
        if (threadId !== 'thread-1') {
          const promptText = params.input.map((p) => p.text ?? '').join('\n')
          dreamPrompts.push(promptText)
          const parsed = parseDreamPromptPayload(promptText)
          const freshId = parsed.freshIds[0]
          const reply = JSON.stringify({
            reportedScopes: [],
            operations: [{ ...scheduleOp, evidence: [{ turnId: freshId, quote: SYNONYM_TEXT, mood: 'statement' }] }],
          })
          queueMicrotask(() => {
            chat.handleNotification({
              method: 'item/completed',
              params: {
                threadId,
                turnId,
                item: { id: `item-${turnId}`, type: 'agentMessage', text: reply },
              },
            })
            chat.handleNotification({
              method: 'turn/completed',
              params: {
                threadId,
                turn: { id: turnId, status: 'completed', items: [] },
              },
            })
          })
        }
        return { turn: { id: turnId, status: 'inProgress', items: [] } }
      }
      return {}
    },
    respond: () => {},
    emit: () => {},
    emitLegacy: () => {},
    verifyFile: async () => null,
    getOwnerKey: () => 'codex:z-o2',
  })
  chat.setConnection(true)

  wireBridgeDreamBlock({
    env: { EGDESK_MEMBRAIN_DREAM: 'on+candidateSelection' },
    decisionProvider: 'gemini',
    decisionMode: 'on',
    store: db,
    chat,
    fetchImpl: makeGeminiFetch({
      requests,
      onRequest: ({ qName, input }) => {
        if (qName.startsWith('dream_cand_')) {
          const idx = Number(qName.replace('dream_cand_', '')) - 1
          return { type: 'noul', noul: input.candidates[idx]?.title === '회사 서버' ? 0.95 : 0.05 }
        }
        if (qName === 'dream_gate_report') return { type: 'noul', noul: 0.95 }
        return { type: 'noul', noul: 0.05 }
      },
    }),
  })

  const sent = await chat.send({ message: SYNONYM_TEXT, clientThreadId: 'ui-z-o2' })
  const cid = sent.conversationId
  const turnId = sent.runId
  await chat.handleNotification({
    method: 'item/completed',
    params: {
      threadId: cid,
      turnId,
      item: { id: 'item-main-1', type: 'agentMessage', phase: 'final_answer', text: '알겠어요, 확인해 둘게요.' },
    },
  })
  await chat.handleNotification({
    method: 'turn/completed',
    params: {
      threadId: cid,
      turn: { id: turnId, status: 'completed', items: [] },
    },
  })

  await chat.dream.flush(cid)

  assert.equal(requests.length, 3)
  assert.ok(Object.keys(requests[0].body.questions).every((k) => k.startsWith('dream_cand_')))
  assert.ok(!requests[0].body.input.includes('알겠어요, 확인해 둘게요.'))
  assert.equal(dreamPrompts.length, 1)
  const payload = parseDreamPromptPayload(dreamPrompts[0])
  assert.ok(payload.ontology.snapshots.some((s) => s.snapshotId === 'company-server@present'))
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule' && n.subjectId === SUBJECT_ID).length, 1)
})

test('Z-O2 safety: non-gemini provider, mode off, missing key, and malformed flag values fail closed with 0 decision calls', async (t) => {
  useVirtualClock(t)

  // Malformed / off EGDESK_MEMBRAIN_DREAM values must not activate Dream or candidateSelection.
  for (const raw of [undefined, '', 'off', 'candidateSelection', 'on+unknown', 'on+candidateSelection+extra']) {
    const db = makeSeededStore(t)
    const requests = []
    const chat = { runs: new Map(), deletedConversations: new Set(), dreamText: async () => '{"operations":[]}' }
    const env = raw === undefined ? {} : { EGDESK_MEMBRAIN_DREAM: raw }
    const wired = wireBridgeDreamBlock({
      env,
      store: db,
      chat,
      fetchImpl: makeGeminiFetch({ requests, onRequest: () => ({ type: 'noul', noul: 0.99 }) }),
    })
    assert.equal(wired.dreamOn, false, `flag=${String(raw)} must keep dreamOn=false`)
    assert.equal(chat.dream, undefined, `flag=${String(raw)} must not attach chat.dream`)
    assert.equal(requests.length, 0)
  }

  // on+candidateSelection with provider != gemini, decisionMode === 'off', or missing API key -> 0 external calls.
  const blockedConfigs = [
    { label: 'provider=openai', decisionProvider: 'openai', decisionMode: 'on', apiKey: 'fixture-key' },
    { label: 'mode=off', decisionProvider: 'gemini', decisionMode: 'off', apiKey: 'fixture-key' },
    { label: 'apiKey=null', decisionProvider: 'gemini', decisionMode: 'on', apiKey: null },
  ]
  for (const cfg of blockedConfigs) {
    const db = makeSeededStore(t)
    const requests = []
    const prompts = []
    const scheduleOp = {
      kind: 'schedule',
      subjectId: SUBJECT_ID,
      label: '정기 점검',
      time: '오후 세 시',
      evidence: [{ turnId: 't1', quote: SYNONYM_TEXT, mood: 'statement' }],
    }
    const chat = {
      runs: new Map(),
      deletedConversations: new Set(),
      dreamText: async (_run, p) => {
        prompts.push(p)
        return JSON.stringify({ reportedScopes: [], operations: [scheduleOp] })
      },
    }
    wireBridgeDreamBlock({
      env: { EGDESK_MEMBRAIN_DREAM: 'on+candidateSelection' },
      decisionProvider: cfg.decisionProvider,
      decisionMode: cfg.decisionMode,
      apiKey: cfg.apiKey,
      store: db,
      chat,
      fetchImpl: makeGeminiFetch({ requests, onRequest: () => ({ type: 'noul', noul: 0.99 }) }),
    })
    chat.dream.enqueue('conv-blocked', { id: 't1', text: SYNONYM_TEXT, answerId: 'a1' })
    await chat.dream.flush('conv-blocked')
    assert.equal(requests.length, 0, `${cfg.label}: 0 external decision calls`)
    assert.equal(prompts.length, 1, `${cfg.label}: private writer still runs`)
    const payload = parseDreamPromptPayload(prompts[0])
    assert.equal(payload.ontology.snapshots.length, 0, `${cfg.label}: lexical fallback omits zero-overlap synonym`)
    assert.equal(db.changeLog().at(-1).kind, 'dream_rejected')
    assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule').length, 0)
  }
})

test('Z-O2 off-path identity: EGDESK_MEMBRAIN_DREAM=on (default off) matches base commit B byte-for-byte', async (t) => {
  useVirtualClock(t)

  // Always verify in-process that EGDESK_MEMBRAIN_DREAM=on makes 0 candidate-selection calls.
  async function runOffScenario(source) {
    const db = makeSeededStore(t)
    const requests = []
    const prompts = []
    const turnsPlan = [
      {
        id: 't1',
        text: '맥북 서버 메모리는 지금 32GB야',
        answerId: 'a1',
        ops: [
          {
            kind: 'fact',
            subjectId: SUBJECT_ID,
            snapshotId: 'company-server@present',
            timeSlice: 'present',
            occurrenceId: 'present.server.computer.macbook.ram',
            attribute: 'capacity',
            value: '32GB',
            evidence: [{ turnId: 't1', quote: '맥북 서버 메모리는 지금 32GB야', mood: 'statement' }],
          },
        ],
      },
      {
        id: 't2',
        text: SYNONYM_TEXT,
        answerId: 'a2',
        ops: [
          {
            kind: 'schedule',
            subjectId: SUBJECT_ID,
            label: '정기 점검',
            time: '오후 세 시',
            evidence: [{ turnId: 't2', quote: SYNONYM_TEXT, mood: 'statement' }],
          },
        ],
      },
      {
        id: 't3',
        text: '네뷸라 단말 전원은 220V야',
        answerId: 'a3',
        ops: [
          {
            kind: 'world_observation',
            temporalBasis: 'ongoing',
            topic: '네뷸라 단말',
            statement: '네뷸라 단말 전원은 220V야',
            timeSlice: 'present',
            layer: 'physical',
            evidence: [{ turnId: 't3', quote: '네뷸라 단말 전원은 220V야', mood: 'statement' }],
          },
        ],
      },
    ]
    let step = 0
    const chat = {
      runs: new Map(),
      deletedConversations: new Set(),
      dreamText: async (_run, prompt) => {
        prompts.push(prompt)
        return JSON.stringify({ reportedScopes: [], operations: turnsPlan[step++].ops })
      },
    }
    const wired = wireBridgeDreamBlock({
      source,
      env: { EGDESK_MEMBRAIN_DREAM: 'on' },
      decisionProvider: 'gemini',
      decisionMode: 'on',
      store: db,
      chat,
      fetchImpl: makeGeminiFetch({
        requests,
        onRequest: ({ qName }) => ({ type: 'noul', noul: qName === 'dream_gate_report' ? 1 : 0 }),
      }),
    })
    assert.equal(wired.dreamOn, true)
    for (const turn of turnsPlan) {
      chat.dream.enqueue('conv-off', { id: turn.id, text: turn.text, answerId: turn.answerId })
      await chat.dream.flush('conv-off')
    }
    const normalize = (v) =>
      JSON.stringify(v)
        .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/g, 'TIME')
        .replace(/"changeId":"chg-[0-9a-f]{20}"/g, '"changeId":"chg-AUDIT"')
    return {
      prompts,
      gateBodies: requests.map((r) => r.raw),
      questionNames: requests.flatMap((r) => Object.keys(r.body.questions)),
      changeLogJson: normalize(db.changeLog()),
      graphJson: normalize(db.readGraph()),
    }
  }

  const curOut = await runOffScenario(BRIDGE_SRC)
  assert.equal(curOut.prompts.length, 3)
  assert.ok(
    curOut.questionNames.every((q) => q.startsWith('dream_gate_')),
    'EGDESK_MEMBRAIN_DREAM=on must make 0 dream_cand_* calls',
  )

  let baseSrc
  let candSrc
  try {
    baseSrc = execGitSyncCached(['show', `${BASE_COMMIT}:apps/firefox-ui-demo/helper/codex-bridge-server.mjs`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    })
    candSrc = execGitSyncCached(['show', `${CANDIDATE_COMMIT}:apps/firefox-ui-demo/helper/codex-bridge-server.mjs`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    })
  } catch (error) {
    if (error?.code === 'EGUARD') return t.skip('Git subprocess prohibited by guard.mjs; in-process off-path checks passed')
    throw error
  }

  // 1. Source outside the Dream import & wiring lines in Z-O2 candidate commit is byte-identical to base commit B,
  //    and the integrated Dream block in HEAD matches the Z-O2 candidate commit byte-for-byte.
  const normalizeBridge = (src) =>
    src
      .replace(
        "import { createDreamCandidateSelector, createDreamGate } from './egdesk-membrain-dream-gate.mjs'",
        "import { createDreamGate } from './egdesk-membrain-dream-gate.mjs'",
      )
      .replace(
        extractDreamBlock(src),
        '__DREAM_BLOCK__',
      )
  assert.equal(
    Buffer.compare(Buffer.from(normalizeBridge(candSrc), 'utf8'), Buffer.from(normalizeBridge(baseSrc), 'utf8')),
    0,
    'codex-bridge-server.mjs outside Dream import/block in Z-O2 candidate must be byte-identical to base commit B',
  )
  assert.equal(
    Buffer.compare(Buffer.from(extractDreamBlock(BRIDGE_SRC), 'utf8'), Buffer.from(extractDreamBlock(candSrc), 'utf8')),
    0,
    'integrated Dream wiring block in codex-bridge-server.mjs must match Z-O2 candidate byte-for-byte',
  )

  // 2. Runtime behavior with EGDESK_MEMBRAIN_DREAM=on is byte-identical to base commit B.
  const baseOut = await runOffScenario(baseSrc)
  assert.equal(curOut.prompts.length, baseOut.prompts.length)
  for (let i = 0; i < baseOut.prompts.length; i++) {
    assert.equal(
      Buffer.compare(Buffer.from(curOut.prompts[i], 'utf8'), Buffer.from(baseOut.prompts[i], 'utf8')),
      0,
      `prompt #${i} must be byte-identical to base commit B`,
    )
  }
  assert.deepEqual(curOut.gateBodies, baseOut.gateBodies, 'gate wire bodies must be byte-identical to base commit B')
  assert.equal(
    Buffer.compare(Buffer.from(curOut.changeLogJson, 'utf8'), Buffer.from(baseOut.changeLogJson, 'utf8')),
    0,
    'changeLog must be byte-identical to base commit B',
  )
  assert.equal(
    Buffer.compare(Buffer.from(curOut.graphJson, 'utf8'), Buffer.from(baseOut.graphJson, 'utf8')),
    0,
    'ontology graph must be byte-identical to base commit B',
  )
})

test('Z-O2 static guards: zero new EGDESK_* flags, zero UI/capability/copy additions, hygiene clean', () => {
  const flags = new Set([...BRIDGE_SRC.matchAll(/process\.env\.(EGDESK_[A-Z0-9_]+)/g)].map((m) => m[1]))
  const covered = new Set([...BRIDGE_COMPOSITION.flags, ...BRIDGE_COMPOSITION.notReproduced.flags])
  for (const flag of flags) {
    assert.ok(covered.has(flag), `unexpected unregistered flag in codex-bridge-server.mjs: ${flag}`)
  }
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_MEMBRAIN_DREAM'))

  // Zero new UI capability or copy in codex-bridge-server.mjs.
  const dreamBlock = extractDreamBlock(BRIDGE_SRC)
  assert.doesNotMatch(dreamBlock, /[가-힣]/, 'no user-facing Korean copy in Dream wiring block')
  assert.doesNotMatch(dreamBlock, /\u2014/, 'no em dash in Dream wiring block')
  const homePrefix = '/' + 'Users/'
  assert.ok(!dreamBlock.includes(homePrefix), 'no personal home path in Dream wiring block')
  const capStart = BRIDGE_SRC.indexOf('capabilities: {')
  assert.ok(capStart > 0)
  const capSlice = BRIDGE_SRC.slice(capStart, capStart + 6000)
  assert.ok(!capSlice.includes('candidateSelection'), 'internal option must not add a UI capability')
})
