// Snapshot both implementations by immutable git object id: never resolve HEAD or a movable ref as a comparator.
// Compares base commit 2dbe92e7 against the pinned implementation commit via `git show` when EGDESK_MEMBRAIN_DREAM_ASK_NEXT
// and EGDESK_AMBIGUITY_HINT are unset or 'off'.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE_COMMIT = '2dbe92e7b9af78553f5bf0bff2b80a715992c0a3'
const DEFAULT_CANDIDATE = 'ddcf0bf4c3ce5839e714a570c40aae45efe7c02e'
const app = 'apps/firefox-ui-demo'
const helper = `${app}/helper`
const cwd = fileURLToPath(new URL('../../..', import.meta.url))
const git = args => execGitSyncCached(args, { cwd, maxBuffer: 64 * 1024 * 1024 })

const CHECKED_FILES = [
  'codex-chat-runtime.mjs',
  'egdesk-membrain-dream.mjs',
  'egdesk-membrain-dream-ask-next.mjs',
  'egdesk-context-setup.mjs',
  'egdesk-decision-candidates.mjs',
  'egdesk-ontology-ambiguity.mjs',
]

function materialize(dir, sha, probeName, probeCode) {
  execFileSync('tar', ['-x', '-C', dir], { input: git(['archive', sha, helper, `${app}/overlay/resources`]) })
  for (const file of CHECKED_FILES) {
    try {
      const blob = git(['show', `${sha}:${helper}/${file}`])
      writeFileSync(path.join(dir, helper, file), blob)
    } catch {
      // File may not exist in base commit (e.g. new egdesk-ontology-ambiguity.mjs).
    }
  }
  const entry = path.join(dir, helper, probeName)
  writeFileSync(entry, probeCode)
  return entry
}

const askNextProbe = `
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createDream } from './egdesk-membrain-dream.mjs'
const wire = [], events = [], legacy = [], audits = [], prompts = [], writes = []
let turns = 0
const chat = new CodexChatRuntime({
  now: () => 123456789,
  respond() {},
  emit: e => events.push(e),
  emitLegacy: e => legacy.push(e),
  request: async (method, params) => {
    wire.push([method, params])
    if (method === 'thread/start') return { thread: { id: 'thread' } }
    if (method === 'turn/start') return { turn: { id: 'turn' + ++turns, status: 'inProgress' } }
    throw Error(method)
  },
})
chat.streamId = 'fixed'
chat.setConnection(true)
const log = []
const store = {
  readGraph: () => ({ nodes: [], snapshots: [], edges: [], membrainLog: log }),
  dreamAudit: (...args) => audits.push(args),
  applyDream(args) {
    writes.push(args)
    const id = 'chg-' + writes.length
    log.push({
      changeId: id,
      kind: 'dream_question',
      about: args.op.about,
      reason: args.op.reason,
      provenance: { conversationId: args.conversationId, answerId: args.turns.at(-1)?.answerId ?? null },
    })
    return { changeId: id }
  },
}
chat.dream = createDream({
  store: () => store,
  ...(chat.dreamAskNext ? { pendingQuestions: chat.dreamAskNext.pending } : {}),
  ...(chat.dreamAskNext ? { onCommitted: (cid, profile, graph, id, _run, resolves) => chat.dreamAskNext.committed(cid, profile, graph, id, resolves) } : {}),
  engine: async (run, prompt) => {
    prompts.push(prompt)
    return JSON.stringify({
      operations: [{ kind: 'question', about: 'bench', reason: 'Which bench?', evidence: [{ mood: 'statement', turnId: run.runId, quote: 'keep' }] }],
    })
  },
})
const send = (id, cid) => chat.send({ message: 'keep ' + id, clientThreadId: 'room', requestId: id, ...(cid ? { conversationId: cid } : {}) })
const note = (method, p) => chat.handleNotification({ method, params: { threadId: 'thread', ...p } }, 'codex')
const r1 = await send('first')
await note('turn/completed', { turn: { id: r1.runId, status: 'completed', items: [] } })
await chat.dream.flush('thread')
const r2 = await send('second', 'thread')
await note('turn/completed', { turn: { id: r2.runId, status: 'completed', items: [] } })
await chat.dream.flush('thread')
process.stdout.write(JSON.stringify({ wire, events, legacy, audits, prompts, writes }))
`

const ambiguityProbe = `
import { readFileSync } from 'node:fs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { candidatesFromOntologyGraph, prepareTurnContext } from './egdesk-context-setup.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'

// Freeze the runtime deadline clock in this probe process, not the timeout field it produces.
Object.defineProperty(performance, 'now', { value: () => 0 })

const graph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const on = process.env.EGDESK_AMBIGUITY_HINT === 'on'
const decisionRequests = []
const client = {
  async decide(request) {
    decisionRequests.push(request)
    const catalog = request.input.find(m => Array.isArray(m.content))?.content?.[0]?.text ?? ''
    const lines = catalog.replace(/^Catalog:\\n/, '').split('\\n').filter(Boolean)
    const answers = {
      answer_type: { type: 'choice', choice: 'answer', confidence: 0.95, probabilities: [{ value: 'answer', probability: 0.95 }] },
      time_intent: { type: 'choice', choice: 'present', confidence: 0.95, probabilities: [{ value: 'present', probability: 0.95 }] },
    }
    for (const q of request.questions) {
      if (!q.name.startsWith('rel_')) continue
      const line = lines[Number(q.name.slice(4))] ?? ''
      const hit = line.includes('| RAM |') || line.includes('| 회사 서버 · 현재')
      answers[q.name] = { type: 'predicate', probability: hit ? 0.95 : 0.05 }
    }
    return { answers, model: 'fake', latencyMs: 1, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
  },
}
const cands = candidatesFromOntologyGraph(graph, ...(on ? [{ ambiguityHint: true }] : []))
const collected = await collectDecisionCandidates({
  body: { message: '그 서버 메모리는 지금 32GB야.' },
  clientThreadId: 'room-amb',
  ontologyStore: { readGraph: () => graph },
  ...(on ? { ontologyAmbiguityHint: true } : {}),
})
const prepared = await prepareTurnContext({
  message: '그 서버 메모리는 지금 32GB야.',
  candidates: collected.candidates,
  client,
  ...(on ? { ambiguityHint: true } : {}),
})
const wire = [], events = []
const chat = new CodexChatRuntime({
  now: () => 123456789,
  respond() {},
  emit: e => events.push(e),
  request: async (method, params) => {
    wire.push([method, params])
    if (method === 'thread/start') return { thread: { id: 'thread-amb' } }
    if (method === 'turn/start') return { turn: { id: 'turn-amb-1', status: 'inProgress' } }
    throw Error(method)
  },
  decisionContext: {
    mode: () => 'on',
    configured: () => true,
    client,
    ...(on ? { ambiguityHint: () => true } : {}),
    collect: async ({ body, context, memoryEvidenceFor, speech }) => (await collectDecisionCandidates({
      body, memoryEvidenceFor, speech, clientThreadId: context.clientThreadId,
      ontologyStore: { readGraph: () => graph },
      ...(on ? { ontologyAmbiguityHint: true } : {}),
    })).candidates,
  },
})
chat.streamId = 'fixed'
chat.setConnection(true)
await chat.send({ message: '그 서버 메모리는 지금 32GB야.', requestId: 'req-amb', clientThreadId: 'room-amb' })
const stripFn = list => list.map(({ loadText, mayRead, noteSent, ...rest }) => rest)
const cleanPrepared = {
  status: prepared.status,
  answerType: prepared.answerType,
  timeIntent: prepared.timeIntent,
  selected: prepared.selected,
  extraContext: prepared.extraContext,
  receipt: { ...prepared.receipt, latencyMs: 0 },
}
const cleanEvents = events.map(e => ({
  ...e,
  details: e.details?.detail?.latencyMs !== undefined
    ? { ...e.details, detail: { ...e.details.detail, latencyMs: 0 } }
    : e.details,
}))
process.stdout.write(JSON.stringify({
  candidates: stripFn(cands),
  decisionRequests,
  prepared: cleanPrepared,
  wire,
  events: cleanEvents,
}))
`

function resolveCandidate() {
  const sha = process.env.EGDESK_CLARIFY_TEST_COMMIT || DEFAULT_CANDIDATE
  assert.match(sha, /^[a-f0-9]{8,40}$/, 'comparator must be an immutable commit sha, never HEAD or a branch')
  assert.notEqual(sha, BASE_COMMIT)
  assert.notEqual(sha, BASE_COMMIT.slice(0, 8))
  return sha
}

function cleanEnv(extra = {}) {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (k.startsWith('EGDESK_')) delete env[k]
  return { ...env, ...extra }
}

test('ASK_NEXT unset/off: RPC wire, public events, DREAM prompts and stored writes match 2dbe92e7 byte-for-byte', t => {
  const candidate = resolveCandidate()
  const root = mkdtempSync(path.join(tmpdir(), 'clarify-ask-off-'))
  try {
    const entries = [BASE_COMMIT, candidate].map(sha => {
      const dir = path.join(root, sha)
      mkdirSync(dir)
      return materialize(dir, sha, 'probe-ask.mjs', askNextProbe)
    })
    for (const flag of [undefined, 'off']) {
      const env = cleanEnv({ EGDESK_MEMBRAIN_DREAM: 'on', ...(flag ? { EGDESK_MEMBRAIN_DREAM_ASK_NEXT: flag } : {}) })
      const [a, b] = entries.map(file => execFileSync(process.execPath, [file], { env }))
      assert.equal(b.toString(), a.toString(), `ASK_NEXT=${String(flag)} must be byte-identical to 2dbe92e7`)
      const out = JSON.parse(b)
      assert.equal(out.writes.length, 2)
      assert.equal(out.wire.filter(([m]) => m === 'turn/start').length, 2)
    }
  } catch (error) {
    if (error.code === 'EGUARD') return t.skip('Required subprocess prohibited by the process-free gate')
    throw error
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('EGDESK_AMBIGUITY_HINT unset/off: candidates, Decision requests, context packet and wire bytes match 2dbe92e7 byte-for-byte', t => {
  const candidate = resolveCandidate()
  const root = mkdtempSync(path.join(tmpdir(), 'clarify-amb-off-'))
  try {
    const entries = [BASE_COMMIT, candidate].map(sha => {
      const dir = path.join(root, sha)
      mkdirSync(dir)
      return materialize(dir, sha, 'probe-amb.mjs', ambiguityProbe)
    })
    for (const flag of [undefined, 'off']) {
      const env = cleanEnv(flag ? { EGDESK_AMBIGUITY_HINT: flag } : {})
      const [a, b] = entries.map(file => execFileSync(process.execPath, [file], { env }))
      assert.equal(b.toString(), a.toString(), `EGDESK_AMBIGUITY_HINT=${String(flag)} must be byte-identical to 2dbe92e7`)
      const out = JSON.parse(b)
      assert.ok(out.prepared.selected.length >= 2)
      assert.equal(out.wire.filter(([m]) => m === 'turn/start').length, 1)
    }
  } catch (error) {
    if (error.code === 'EGUARD') return t.skip('Required subprocess prohibited by the process-free gate')
    throw error
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sanity: enabling EGDESK_AMBIGUITY_HINT and EGDESK_MEMBRAIN_DREAM_ASK_NEXT on candidate produces the expected differences', t => {
  const candidate = resolveCandidate()
  const root = mkdtempSync(path.join(tmpdir(), 'clarify-on-check-'))
  try {
    const dirBase = path.join(root, 'base'), dirCand = path.join(root, 'cand')
    mkdirSync(dirBase); mkdirSync(dirCand)
    const ambBase = materialize(dirBase, BASE_COMMIT, 'probe-amb.mjs', ambiguityProbe)
    const ambCand = materialize(dirCand, candidate, 'probe-amb.mjs', ambiguityProbe)
    const ambOffOut = execFileSync(process.execPath, [ambBase], { env: cleanEnv() }).toString()
    const ambOnOut = execFileSync(process.execPath, [ambCand], { env: cleanEnv({ EGDESK_AMBIGUITY_HINT: 'on' }) }).toString()
    assert.notEqual(ambOnOut, ambOffOut)
    assert.match(ambOnOut, /Ontology ambiguity note/)

    const askBase = materialize(dirBase, BASE_COMMIT, 'probe-ask.mjs', askNextProbe)
    const askCand = materialize(dirCand, candidate, 'probe-ask.mjs', askNextProbe)
    const askBaseOn = execFileSync(process.execPath, [askBase], { env: cleanEnv({ EGDESK_MEMBRAIN_DREAM: 'on', EGDESK_MEMBRAIN_DREAM_ASK_NEXT: 'on' }) }).toString()
    const askCandOn = execFileSync(process.execPath, [askCand], { env: cleanEnv({ EGDESK_MEMBRAIN_DREAM: 'on', EGDESK_MEMBRAIN_DREAM_ASK_NEXT: 'on' }) }).toString()
    assert.notEqual(askCandOn, askBaseOn)
    assert.match(askCandOn, /Never substitute a declarative statement/)
  } catch (error) {
    if (error.code === 'EGUARD') return t.skip('Required subprocess prohibited by the process-free gate')
    throw error
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
