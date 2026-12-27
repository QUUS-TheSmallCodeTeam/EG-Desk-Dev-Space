// Round m (L209): with every round m flag off, the MemBrain decision path is the round l one (end of round l = 2b6d0efb).
// The base code is taken out of git (`git archive`) into a temp folder and run on the same inputs as the current code:
// the decision requests (questions, choices, input), the proposal / job results, the store graph after a confirm and the
// engine prompts must be the same. Also: the stylesheet before the look's marker, the root class, and the bridge capabilities.
// Fake decision client, fake engine, throwaway stores only. No real model or engine. Git-dependent cases skip only when the test guard blocks git.
import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { pathToFileURL, fileURLToPath } from 'node:url'

export const BASE_COMMIT = '2b6d0efb'
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()

// ---- base checkout ----
let repoRoot = null, baseDir = null, archiveRoot = null, baseError = null
function prepareBase() {
  if (baseError) throw baseError
  if (baseDir) return
  try {
    repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: appDir, encoding: 'utf8' }).trim()
    execFileSync('git', ['cat-file', '-e', BASE_COMMIT + '^{commit}'], { cwd: repoRoot })
    const rel = path.relative(repoRoot, appDir)
    archiveRoot = fs.mkdtempSync(path.join(TMP_ROOT, 'm-off-base.'))
    const archive = execFileSync('git', ['archive', BASE_COMMIT, path.join(rel, 'helper'), path.join(rel, 'overlay')], { cwd: repoRoot, maxBuffer: 1 << 29 })
    execFileSync('tar', ['-x', '-C', archiveRoot], { input: archive })
    baseDir = path.join(archiveRoot, rel)
  } catch (error) { baseError = error; throw error }
}
process.on('exit', () => { try { if (archiveRoot) fs.rmSync(archiveRoot, { recursive: true, force: true }) } catch {} })
const withBase = (title, check) => test(title, t => {
  try { prepareBase() } catch (error) {
    if (error?.code !== 'EGUARD') throw error
    t.skip('git is blocked by the test guard'); return
  }
  return check(t)
})

const load = async dir => ({
  ontology: await import(pathToFileURL(path.join(dir, 'helper/egdesk-membrain-ontology.mjs'))),
  store: await import(pathToFileURL(path.join(dir, 'helper/egdesk-ontology-store.mjs'))),
  graphPath: path.join(dir, 'overlay/resources/ontology/graph.json'),
})

// ---- fake decision client: deterministic, scripted per message, records every request ----
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const hash = text => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)
const firstLine = request => String(request.input).replace(/^Message:\n/, '').split('\n')[0]
const NONE = /^(no listed|none|__none|no |목록에 없음)/i
function pick(q, want, seed) {
  const values = (q.choices ?? []).map(c => c.value)
  if (want === 'none') return values.find(v => NONE.test(v)) ?? values.at(-1)
  if (want === 'first') return values.find(v => !NONE.test(v)) ?? values[0]
  if (want === 'last') return values.at(-1)
  if (typeof want === 'string' && values.includes(want)) return want
  if (Array.isArray(want)) { const hit = want.find(v => values.includes(v)); if (hit) return hit }
  return values[(hash(q.name + seed)) % values.length]
}
function fakeClient(script) {
  const log = []
  return { log, decide: async request => {
    log.push(JSON.parse(JSON.stringify(request)))
    const plan = script[firstLine(request)] ?? {}
    const answers = Object.create(null)
    for (const q of request.questions) {
      const want = plan[q.name] ?? plan.default ?? 'last'
      answers[q.name] = choice(pick(q, want, firstLine(request)), plan.confidence ?? 0.95)
    }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
  } }
}

// Invented messages: facts, plans, new vendors, several vendors, pointing words, mixed sentences, guidelines, general questions.
const MESSAGES = [
  { id: 'fact-ram', text: '맥북 메모리를 32GB로 올렸어.', plan: { plan: 'none', membrain_fact_kind: ['fact', 'changed'], membrain_fact_target: ['RAM', 'MacBook'] } },
  { id: 'plan-done', text: '회사 서버를 서버 랙으로 옮겼어.', plan: { plan: 'first', default: 'first' } },
  { id: 'new-vendor', text: '가나다 상사는 납기가 2주이고 결제는 월말이야.', plan: { membrain_fact_kind: 'fact', membrain_fact_target: 'none', default: 'none' } },
  { id: 'many-vendors', text: '가나다 상사, 라마바 물산, 사아자 철강은 모두 이번 주에 방문했어.', plan: { membrain_fact_kind: 'fact', membrain_fact_target: 'none', default: 'last' } },
  { id: 'pointing', text: '그렇게 알아둬.', plan: { membrain_fact_kind: ['other', 'fact'], default: 'last' } },
  { id: 'pointing-company', text: '이 회사는 담당자가 박 부장이야.', plan: { membrain_fact_kind: 'fact', membrain_fact_target: 'none', default: 'last' } },
  { id: 'mixed', text: '회사 서버를 서버 랙으로 옮겼어. 맥북 메모리는 32GB야. 내일 점심은 뭘 먹을지 모르겠다.', plan: { plan: 'none', membrain_fact_kind: 'other', statement: 'present', subject: '회사 서버', default: 'none' } },
  { id: 'guideline', text: '네 정리를 응대 매뉴얼로 기억해둬.', plan: { membrain_fact_kind: ['other', 'fact'], membrain_fact_target: 'none', default: 'last' } },
  { id: 'general-q', text: '파이썬에서 리스트를 정렬하는 방법이 뭐야?', plan: { default: 'last' } },
  { id: 'create-future', text: '우리 회사 서버를 NAS 한 대로 바꿀 계획이야.', plan: { plan: 'none', membrain_fact_kind: 'other', statement: 'plan', subject: '회사 서버', default: 'none' } },
  { id: 'changed-disk', text: '회사 서버 디스크를 2TB로 바꿨어.', plan: { plan: 'none', membrain_fact_kind: ['changed', 'fact'], membrain_fact_target: ['Disk', 'RAM'], default: 'last' } },
  { id: 'short', text: '응', plan: { default: 'last' } },
  { id: 'low-confidence', text: '메모리 좀 올렸던 것 같아.', plan: { plan: 'first', membrain_fact_kind: 'fact', membrain_fact_target: 'first', confidence: 0.4 } },
]

// All round l flag combinations that matter, every round m flag false (explicitly, or left out). ROUND_M_FLAGS.md list.
const M_OFF = { newThing: () => false, factTargets: () => false, multiThing: () => false, factRecent: () => false, rememberPrev: () => false, split: () => false, splitBatch: () => false, guide: () => false }
const L_ON = { factsEnabled: () => true, createEnabled: () => true, past: () => true, replace: () => true, recentContext: () => true, completeCheck: () => true, planSummary: () => true,
  planQuestion: () => true, structureQuestion: () => true, subjectDetail: () => true, partialStep: () => true, changeFact: () => true, planTime: () => true }
const CONFIGS = [
  ['ontology only', {}],
  ['facts', { factsEnabled: () => true }],
  ['facts+create', { factsEnabled: () => true, createEnabled: () => true }],
  ['all round l', L_ON],
]

const UUID = /(prop|job|conf)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const norm = value => JSON.parse(JSON.stringify(value ?? null, (_k, v) => (v === undefined ? null : v)).replace(UUID, '$1-ID').replace(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/g, 'TIME').replace(/(changeId|confirmationId)":"[^"]+"/g, '$1":"ID"'))
const turnN = n => ({ conversationId: 'c-off', runId: `r${n}`, answerId: `a${n}` })

// Only these two messages commit a single common fact. Check each side against
// the input and the store's own log before normalizing transaction IDs/times.
const factTargets = new Map([['fact-ram', 'ram'], ['changed-disk', 'disk']])
const factIdByRun = new WeakMap(), issuedIds = new Set()
// Observe the real synchronous return before the caller can change it. Graph
// and log alone can agree on a different, otherwise well-formed identity.
function observeFactWrites(store) {
  const writes = [], apply = store.applyFactNote.bind(store)
  store.applyFactNote = input => {
    const write = { provenance: structuredClone(input.provenance) }
    writes.push(write)
    const issued = apply(input)
    write.issued = structuredClone(issued)
    write.at = store.changeLog().at(-1)?.at
    return issued
  }
  return writes
}

function checkFactWrite(store, seed, graph, job, proposal, message, n, writes) {
  const target = factTargets.get(message.id)
  assert.ok(target, `${message.id}: unexpected fact write`)
  const subject = seed.nodes.find(node => node.id === target)
  assert.ok(subject && [subject, proposal, job].every(item => item.scope == null))
  assert.deepEqual([proposal.title, job.kind, job.status], [subject.label, 'fact', 'done'])
  const log = store.changeLog(), node = graph.nodes.at(-1), edge = graph.edges.at(-1)
  assert.deepEqual(graph, { ...seed, nodeCount: seed.nodes.length + 1, edgeCount: seed.edges.length + 1,
    nodes: [...seed.nodes, node], edges: [...seed.edges, edge], membrainLog: log })
  const label = `${subject.label} · 사실`
  assert.deepEqual(edge, { id: `${node.id}:about:${target}`, source: node.id, target, relation: 'about', declaredBy: null, kind: 'fact' })
  assert.ok(!seed.nodes.some(item => item.id === node.id))
  assert.deepEqual(node, {
    id: node.id, label, type: 'fact', layer: subject.layer, summary: message.text, aliases: [], abbreviations: {},
    path: `ontology/facts/${node.id}.md`, ontologyPath: `facts/${node.id}.md`, relations: {}, relationEdges: [], viewCells: [],
    subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null,
    occurrences: [], referenceEdges: [], wikiLinks: [], body: `# ${label}\n\n${message.text}`, about: target, value: message.text,
  })
  assert.equal(log.length, 1)
  const [{ at, provenance: { confirmationId } }] = log
  assert.equal(writes.length, 1, 'one applyFactNote call per fact job')
  const [write] = writes
  assert.deepEqual(write.issued, { changeId: job.changeId, kind: 'fact_note', aboutConceptId: target, changed: 2, nodeId: node.id })
  assert.deepEqual(log[0].provenance, write.provenance)
  assert.equal(at, write.at)
  assert.equal(new Date(at).toISOString(), at)
  assert.match(job.changeId, /^chg-[0-9a-f]{16}$/)
  assert.match(confirmationId, /^conf-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
  assert.deepEqual(log[0], {
    changeId: job.changeId, at, kind: 'fact_note', subjectId: null, snapshotId: null, aboutConceptId: target,
    provenance: { confirmationId, proposalId: proposal.proposalId, confirmedAt: '2023-11-14T22:13:20.000Z', turn: turnN(n),
      messageHash: createHash('sha256').update(message.text).digest('hex'), source: 'membrain' },
    changes: [], added: [
      { collection: 'nodes', key: node.id, record: node }, { collection: 'edges', key: edge.id, record: edge },
    ],
  })
  return node.id
}

// Identity is the only difference allowed: five live references and their
// seven counterparts in the change log. Never rewrite text or seed rows.
function projectFactIdentity(before, after, target) {
  const refs = id => ({ id, path: `ontology/facts/${id}.md`, ontologyPath: `facts/${id}.md` })
  const link = id => ({ id: `${id}:about:${target}`, source: id })
  const legacyId = factIdByRun.get(before), issuedId = factIdByRun.get(after)
  assert.equal(legacyId, `fact-${target}-사실`)
  assert.match(issuedId, /^fact-[0-9a-f]{32}$/)
  assert.ok(!issuedIds.has(issuedId), 'new fact IDs must not repeat across fresh stores')
  issuedIds.add(issuedId)
  for (const [graph, factId] of [[before.graph, legacyId], [after.graph, issuedId]]) {
    const node = graph.nodes.at(-1), edge = graph.edges.at(-1)
    assert.deepEqual(node, { ...node, ...refs(factId), about: target })
    assert.deepEqual(edge, { ...link(factId), target, relation: 'about', declaredBy: null, kind: 'fact' })
    assert.deepEqual(graph.membrainLog[0].added, [
      { collection: 'nodes', key: factId, record: node }, { collection: 'edges', key: edge.id, record: edge },
    ])
  }
  const graph = structuredClone(after.graph)
  const [n, e] = graph.membrainLog[0].added
  const oldNode = refs(legacyId), oldEdge = link(legacyId)
  Object.assign(graph.nodes.at(-1), oldNode); Object.assign(graph.edges.at(-1), oldEdge)
  n.key = oldNode.id; Object.assign(n.record, oldNode)
  e.key = oldEdge.id; Object.assign(e.record, oldEdge)
  return graph
}

async function runSide(mod, flags, message, n) {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'm-off-run.'))
  const store = mod.store.openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
  const seed = JSON.parse(fs.readFileSync(mod.graphPath, 'utf8'))
  store.importGraph(seed)
  const writes = observeFactWrites(store)
  const client = fakeClient({ [message.text]: message.plan })
  const prompts = []
  const m = mod.ontology.createMembrainOntology({ enabled: () => true, store: () => store, client, now: () => 1_700_000_000_000,
    writeText: async ({ prompt }) => { prompts.push(String(prompt)); return /short name/i.test(prompt) ? '가나다 상사' : '# 회사 서버\n\n새 내용입니다.' },
    prevOf: async () => '앞 답: 가나다 상사는 납기가 2주입니다.', recentOf: async () => ['지난 메시지: 가나다 상사와 통화했어.'], ...flags })
  const out = { proposeA: null, requests: null, job: null, graph: null, prompts: null }
  try {
    const proposed = await m.propose({ message: message.text, turn: turnN(n) })
    out.proposeA = norm(proposed)
    if (proposed?.status === 'proposal') {
      const started = m.confirm({ proposalId: proposed.proposalId, turn: turnN(n) })
      const startedJobId = started.jobId
      assert.equal(started.status, 'running')
      assert.match(startedJobId, /^job-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
      out.job0 = norm(started)
      for (let i = 0; i < 200 && m.job(started.jobId)?.status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 5))
      const job = m.job(started.jobId), graph = store.readGraph()
      assert.equal(job?.jobId, startedJobId, 'completed job must match the started job before normalization')
      if (proposed.kind === 'fact') factIdByRun.set(out, checkFactWrite(store, seed, graph, job, proposed, message, n, writes))
      out.job = norm(job)
      out.graph = norm(graph)
    }
    out.requests = norm(client.log)
    out.prompts = norm(prompts)
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }) }
  return out
}

let sides = null
const sidesOnce = async () => (sides ??= { base: await load(baseDir), cur: await load(appDir) })

for (const [configName, config] of CONFIGS) {
  for (const [offStyle, offFlags] of [['m flags false', M_OFF], ['m flags left out', {}]]) {
    withBase(`off path (${configName}; ${offStyle}): ${MESSAGES.length} messages give the same requests, proposals, jobs, graph and prompts as ${BASE_COMMIT}`, async () => {
      const { base, cur } = await sidesOnce()
      let proposals = 0, requests = 0; const kinds = new Set(), names = new Set()
      for (const [index, message] of MESSAGES.entries()) {
        const before = await runSide(base, config, message, index)
        const after = await runSide(cur, { ...config, ...offFlags }, message, index)
        assert.deepEqual(after.requests, before.requests, `${message.id}: decision requests`)
        assert.deepEqual(after.proposeA, before.proposeA, `${message.id}: propose result`)
        assert.deepEqual(after.job0, before.job0, `${message.id}: confirm result`)
        assert.deepEqual(after.job, before.job, `${message.id}: job result`)
        if (config.factsEnabled && factTargets.has(message.id)) {
          after.graph = projectFactIdentity(before, after, factTargets.get(message.id))
        }
        assert.deepEqual(after.graph, before.graph, `${message.id}: graph after confirm`)
        assert.deepEqual(after.prompts, before.prompts, `${message.id}: engine prompts`)
        requests += before.requests.length; if (before.proposeA?.status === 'proposal') { proposals += 1; kinds.add(before.proposeA.kind) }
        for (const r of before.requests) for (const q of r.questions) names.add(q.name)
      }
      assert.ok(requests >= MESSAGES.length, `the fakes did reach the decision model (${requests} requests)`)
      if (config === L_ON) { assert.ok(kinds.has('fact') && kinds.has('create'), `fact and create proposals both covered (${[...kinds]})`); assert.ok(names.has('membrain_fact_kind') && names.has('membrain_fact_target'), [...names].join()) }
      if (config.factsEnabled || config.createEnabled) assert.ok(proposals >= 1, `at least one message was proposed in this config (${proposals})`)
    })
  }
}

withBase('off path: a round m flag that is not exactly true (function returning "on", 1, undefined) is still off', async () => {
  const { base, cur } = await sidesOnce()
  const message = MESSAGES.find(item => item.id === 'new-vendor')
  const before = await runSide(base, L_ON, message, 1)
  for (const value of ['on', 1, undefined, null, 'true']) {
    const flags = Object.fromEntries(Object.keys(M_OFF).map(key => [key, () => value]))
    const after = await runSide(cur, { ...L_ON, ...flags }, message, 1)
    assert.deepEqual(after.requests, before.requests, `value ${String(value)}`)
    assert.deepEqual(after.proposeA, before.proposeA, `value ${String(value)}`)
  }
})

withBase('off path sanity: turning NEW_THING on does change the new-vendor request (the cross test can tell the difference)', async () => {
  const { base, cur } = await sidesOnce()
  const message = MESSAGES.find(item => item.id === 'new-vendor')
  const before = await runSide(base, { ...L_ON }, message, 1)
  const after = await runSide(cur, { ...L_ON, newThing: () => true }, message, 1)
  assert.notDeepEqual(after.requests, before.requests)
})

// ---- screen: stylesheet and root class ----
withBase('screen off: the stylesheet before the look marker is byte-identical to the base', () => {
  const rel = path.relative(repoRoot, path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'))
  const baseCss = execGitSyncCached(['show', `${BASE_COMMIT}:${rel}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 }).replace(/\r\n/g, '\n')
  const curCss = fs.readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n')
  const begin = curCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====')
  assert.ok(begin > 0)
  // 12-01 round n: flagged CSS outside the look sits in whole-line marked blocks `/* EGD-FLAG-BEGIN EGDESK_NAME */` ... `/* EGD-FLAG-END EGDESK_NAME */`.
  // With those blocks removed (and blank-line runs folded), everything before the look is the base stylesheet.
  const pre = curCss.slice(0, begin)
  const names = [...pre.matchAll(/^\/\* EGD-FLAG-BEGIN (\S+) \*\/$/gm)].map(m => m[1])
  for (const name of names) assert.match(name, /^EGDESK_[A-Z0-9_]+$/, 'a flag block names its EGDESK_ flag')
  assert.equal([...pre.matchAll(/^\/\* EGD-FLAG-END (\S+) \*\/$/gm)].length, names.length, 'every flag block is closed')
  const stripped = pre.replace(/^\/\* EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) \*\/\n[\s\S]*?^\/\* EGD-FLAG-END \1 \*\/\n?/gm, '')
  const undoDrawerBlur = text => text
    .replace(
      '.egd-frosted {\n' +
      '  background: var(--egd-frosted-bg);\n' +
      '  backdrop-filter: none;\n' +
      '  -webkit-backdrop-filter: none;\n' +
      '  border: var(--egd-frosted-border);\n' +
      '  box-shadow: var(--egd-frosted-shadow);\n' +
      '}\n\n' +
      '/* Apply drawer/frosted backdrop blur only while open (no blur when hidden or closing). */\n' +
      '.egd-frosted:where(:not(.egd-hud-hidden, .egd-closing, [hidden], [aria-hidden="true"], [data-closing="true"])) {\n' +
      '  backdrop-filter: blur(16px) saturate(160%);\n' +
      '  -webkit-backdrop-filter: blur(16px) saturate(160%);\n' +
      '}',
      '.egd-frosted {\n' +
      '  background: var(--egd-frosted-bg);\n' +
      '  backdrop-filter: blur(16px) saturate(160%);\n' +
      '  -webkit-backdrop-filter: blur(16px) saturate(160%);\n' +
      '  border: var(--egd-frosted-border);\n' +
      '  box-shadow: var(--egd-frosted-shadow);\n' +
      '}',
    )
    .replace(
      '.egd-hud-hidden {\n' +
      '  transform: translateX(calc(100% + 20px));\n' +
      '  opacity: 0;\n' +
      '  pointer-events: none;\n' +
      '  backdrop-filter: none;\n' +
      '  -webkit-backdrop-filter: none;\n' +
      '}',
      '.egd-hud-hidden {\n' +
      '  transform: translateX(calc(100% + 20px));\n' +
      '  opacity: 0;\n' +
      '  pointer-events: none;\n' +
      '}',
    )
  const fold = text => text.replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '')
  assert.equal(fold(undoDrawerBlur(stripped)), fold(baseCss), 'everything before the marker, flag blocks and Z-C3 drawer blur aside, is the base stylesheet')
  assert.doesNotMatch(stripped, /egd-design-virtual|egdv-/)
})

// User decision 12-01 16:00: the look is the default. Neither pref nor capability: on. Off only for pref false or capability false.
test('screen: default on (12-01); explicit pref false or capability false is off and leaves the root untouched', async () => {
  const { watchDesignVirtual, designVirtualOn, DESIGN_VIRTUAL_CLASS } = await import(pathToFileURL(path.join(appDir, 'overlay/resources/EGDeskDesignVirtual.sys.mjs')))
  for (const prefs of [undefined, { getBoolPref: (_n, d) => d }, { getBoolPref: () => { throw new Error('x') } }]) {
    assert.equal(designVirtualOn(prefs, undefined), true)
    assert.equal(designVirtualOn(prefs, false), false)
    assert.equal(designVirtualOn(prefs, true), true)
  }
  assert.equal(designVirtualOn({ getBoolPref: () => false }, undefined), false)
  assert.equal(designVirtualOn({ getBoolPref: () => false }, true), false)
  assert.equal(designVirtualOn({ getBoolPref: () => true }, false), true)
  const touched = []
  const root = { classList: { add: c => touched.push(['add', c]), remove: c => touched.push(['remove', c]), contains: () => false } }
  const stop = watchDesignVirtual({ prefs: { getBoolPref: () => false }, rootEl: root })
  stop.setCapability(true); stop.setCapability(undefined); stop.setCapability(false)
  assert.deepEqual(touched, [])
  assert.equal(DESIGN_VIRTUAL_CLASS, 'egd-design-virtual')
})

// ---- bridge: capabilities ----
const capabilityBlock = text => {
  const start = text.indexOf('capabilities: {\n        auth:')
  assert.ok(start > 0)
  let depth = 0, i = text.indexOf('{', start)
  const from = i
  for (; i < text.length; i++) { if (text[i] === '{') depth++; else if (text[i] === '}' && --depth === 0) break }
  return text.slice(from, i + 1)
}
withBase('bridge: every capability key added after the base sits behind its own condition (the new keys are absent when the flags are off)', () => {
  const rel = path.relative(repoRoot, path.join(appDir, 'helper/codex-bridge-server.mjs'))
  const baseText = execGitSyncCached(['show', `${BASE_COMMIT}:${rel}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 28 })
  const curText = fs.readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8')
  const baseLines = new Set(capabilityBlock(baseText).split('\n').map(line => line.trim()))
  const added = capabilityBlock(curText).split('\n').map(line => line.trim()).filter(line => line && !baseLines.has(line))
  const code = added.filter(line => !line.startsWith('//'))
  assert.ok(code.length >= 2, `new capability lines found (${code.length})`)
  // 12-01: designVirtual reports false for 'off', true for 'on', and no key when unset (screen defaults on).
  const lookLine = /^\.\.\.\(process\.env\.EGDESK_DESIGN_VIRTUAL === 'off' \? \{ designVirtual: false \} : process\.env\.EGDESK_DESIGN_VIRTUAL === 'on' \? \{ designVirtual: true \} : \{\}\),?$/
  // Lane GAP: designArrangeGap is a key that carries a number (screen pixels); its condition is the flag's own parser, null (no key) unless the flag is 'on' or 16~48.
  const gapLine = /^\.\.\.\(parseArrangeGapFlag\(process\.env\.EGDESK_DESIGN_ARRANGE_GAP\) \? \{ designArrangeGap: parseArrangeGapFlag\(process\.env\.EGDESK_DESIGN_ARRANGE_GAP\) \} : \{\}\),?$/
  // Lane GRIP50 (임시 이름): lowZoomGripHybridThreshold carries a finite zoom threshold in 0.05..0.99; omitted (default 0.405 unchanged) unless set to a valid decimal.
  const gripThresholdLine = /^\.\.\.\(parseLowZoomGripHybridThreshold\(process\.env\.EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD\) \? \{ lowZoomGripHybridThreshold: parseLowZoomGripHybridThreshold\(process\.env\.EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD\) \} : \{\}\),?$/
  // D1 (W1..W5), D2 (W6, S11), D3 (W9, W10, W14, W15), D4a performance, Z-C2 (E7a), Z-DESIGN-B4, Z-DESIGN-V3, Z-DESIGN-V4, Z-FLAG-W1, Z-FLAG-W2, and Z-FLAG-W3 default-on keys use isDefaultOnFlag(process.env.EGDESK_...) and omit their key when opted out (=off/0/false/no/disabled).
  const defaultOnLine = /^\.\.\.\(isDefaultOnFlag\(process\.env\.(EGDESK_[A-Z0-9_]+)\)(?: && isDefaultOnFlag\(process\.env\.EGDESK_[A-Z0-9_]+\))? \? \{ ([A-Za-z]+): true \} : \{\}\),?$/
  assert.equal(code.filter(line => gapLine.test(line)).length, 1)
  assert.equal(code.filter(line => gripThresholdLine.test(line)).length, 1)
  for (const line of code) if (!lookLine.test(line) && !gapLine.test(line) && !gripThresholdLine.test(line)) assert.match(line, /^\.\.\.\(.+\? \{ [A-Za-z]+: true \} : \{\}\),?$/, `conditional spread only: ${line}`)
  assert.ok(code.some(line => lookLine.test(line)))
  const defaultOnKeys = code.filter(line => defaultOnLine.test(line)).map(line => line.match(defaultOnLine)[2]).sort()
  assert.deepEqual(defaultOnKeys, ['accentRoleDiscipline', 'agentOnsitePresence', 'ambientDeskChrome', 'boardChatRestore', 'boardOpenIcon', 'boardSwitcherCalm', 'calmContentSurface', 'cameraFocusZoom', 'canvasAnswerBriefing', 'cardChromeLayer', 'chatFirstComposer', 'chatHeaderSingleLine', 'deskAutosaveNotice', 'deskObjectPhysics', 'deskRevealTransition', 'firstRunCalmOnboarding', 'focusViewQuietChrome', 'idleQuietPolling', 'jumpBack', 'longWaitLine', 'memoryQuiet', 'memorySourceLink', 'memoryUsedMark', 'menuInView', 'multiAgentConflict', 'ontologyHumanMap', 'ontologyLint', 'ontologyLogLink', 'ontologySince', 'ontologyWorldLoop', 'perfBoardScale', 'perfCameraBatch', 'perfDrawerReuse', 'perfZoomComposite', 'progressiveDisclosure', 'quietSuggestRetry', 'receiptCardJump', 'reopenClosed', 'sideDock', 'spawnBack', 'stateTokenUnification', 'typeScaleInteger', 'unifiedDebugDrawer', 'visualBrief', 'zoomContentLandmarks', 'zoomRailCardClearance', 'zoomTileAndRailCraft'])
  assert.deepEqual(code.filter(line => !lookLine.test(line) && !gapLine.test(line) && !gripThresholdLine.test(line)).map(line => line.match(/\{ ([A-Za-z]+): true \}/)[1]).sort(), ['accentRoleDiscipline', 'agentChatList', 'agentMultiSearch', 'agentOnsitePresence', 'agentProjects', 'agentReminders', 'agentSidePlace', 'ambientDeskChrome', 'boardBindByTalk', 'boardChatRestore', 'boardMembershipByTalk', 'boardMultiCollab', 'boardOpenByTalk', 'boardOpenIcon', 'boardSwitcherCalm', 'browserBackgroundLive', 'browserProcedureAuto', 'calmContentSurface', 'cameraFocusZoom', 'canvasAnswerBriefing', 'cardChromeActiveBarHead', 'cardChromeLayer', 'cardChromeLookOff', 'cardChromeOcclusionCache', 'cardChromePartialSync', 'cardChromePill', 'cardChromeSubbar', 'cardChromeTopClamp', 'cardChromeTranslate', 'cardEdgeScreenPx', 'chatFirstComposer', 'chatHeaderSingleLine', 'chatPictures', 'chatSettingsTalk', 'chromeCornerHandleOutset', 'chromeFocusTab', 'chromeLayerPill', 'chromeOccludedBarDim', 'decisionGeminiTier', 'designDeskCodeWrap', 'designDeskWideTableClip', 'designHeaderOne', 'designLooseGrid', 'designQuietEmpty', 'deskAuthoringPlus', 'deskAutosaveNotice', 'deskObjectPhysics', 'deskRevealTransition', 'engineWaitStatus', 'firstRunCalmOnboarding', 'focusHideBoardLabel', 'focusLookOff', 'focusViewQuietChrome', 'idleQuietPolling', 'jumpBack', 'longWaitLine', 'lowZoomGripHybrid', 'membrainConflict', 'membrainFactSplit', 'membrainFailLine', 'membrainUnsure', 'memoAskByTalk', 'memoByTalk', 'memoryFlowByTalk', 'memoryQuiet', 'memoryShowByTalk', 'memorySourceLink', 'memoryUpkeep', 'memoryUsedFacts', 'memoryUsedMark', 'menuInView', 'multiAgentConflict', 'multimodalDocs', 'ontologyHumanMap', 'ontologyLint', 'ontologyLogLink', 'ontologySince', 'ontologyWorldLoop', 'perfAsyncStartupProbe', 'perfBoardScale', 'perfCameraBatch', 'perfDrawerReuse', 'perfSettleDefer', 'perfZoomComposite', 'placeObjectOntology', 'planSingleApproval', 'procedureByTalk', 'progressiveDisclosure', 'quickbarHideAtZoomOne', 'quickbarHideWhenChromeBar', 'quietSuggestRetry', 'receiptCardJump', 'receiptValue', 'recordingTimeline', 'reopenClosed', 'runProjectTalk', 'screenMap', 'screenRecording', 'scrollRailCameraDefer', 'showByTalk', 'sideDock', 'spawnBack', 'stateTokenUnification', 'talkResultsToEngine', 'talkUndoLayout', 'tileTitleSeparator', 'trackpadThreeFingerScroll', 'typeScaleInteger', 'unifiedDebugDrawer', 'visualBrief', 'wheelByInput', 'widgetTitleEditButton', 'widgetTitleNameBox', 'zoomContentLandmarks', 'zoomRailCardClearance', 'zoomTileAndRailCraft']) // Lane N4FIX2 (임시 이름) switches widgetTitleEditButton (default off), Lane N3OPT-D (임시 이름) switches lowZoomGripHybrid (default off), Lane N6CORNER (임시 이름) switches chromeCornerHandleOutset (default off), Lane GRIP50 (임시 이름) switches lowZoomGripHybridThreshold (numeric, unset -> default 0.405), Lane QBARN2 (임시 이름) switches quickbarHideWhenChromeBar (default off), Lane D5C (임시 이름) switches designDeskWideTableClip (default off), Lane BACKBARDIM (임시 이름) switches chromeOccludedBarDim (default off), Lane ACTIVEBAR (임시 이름, 결정 16번 대안 (나)) switches cardChromeActiveBarHead (default off), Lane P7CHROME-D (임시 이름) switches cardChromePill (default off), Lane P7CHROME-E (임시 이름) switches chromeLayerPill (default off), Lane WIDGETC (임시 이름) switches widgetTitleNameBox (default off), Lane FOCUSLABEL (임시 이름) switches focusHideBoardLabel and tileTitleSeparator (both default off), Lane WHEEL3F (임시 이름) switches trackpadThreeFingerScroll (default off). D1 switches W1..W5, D2 switches W6 + S11, D3 switches W9 + W10 + W14 + W15, D4a switches four performance keys, Z-C2 switches deskAutosaveNotice, Z-DESIGN-B4 switches accentRoleDiscipline + boardOpenIcon + calmContentSurface + typeScaleInteger, Z-DESIGN-V3 switches chatHeaderSingleLine, Z-DESIGN-V4 switches menuInView, Z-FLAG-W1 switches 11 ergonomics/memory/perf keys, Z-FLAG-W2 switches 4 visual-verified UX keys (W12, W13, W16, zoomRailCardClearance), Z-FLAG-W3 switches W7 + ontologyLogLink + boardChatRestore + W11, and Visual Brief v2 + Side-Dock default-on keys opt out with =off/0/false/no/disabled; Lane P1 switches cardChromeLayer and Lane P2F switches cameraFocusZoom (both 임시 이름, default on, opt out =off/0/false/no/disabled), Lane P6a switches screenRecording and Lane P6c/TLFIX switches recordingTimeline (both default off); all other conditional keys remain default off.
})

test('bridge: Z-DESIGN-B4, Z-DESIGN-V3, Z-DESIGN-V4, Z-FLAG-W1, Z-FLAG-W2, and Z-FLAG-W3 promoted flags default on and omit capability key on explicit opt-out (=off/0/false/no/disabled)', () => {
  const curText = fs.readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8')
  const helperDecl = curText.match(/^const isDefaultOnFlag = .+$/m)?.[0]
  assert.ok(helperDecl, 'isDefaultOnFlag declaration must exist')
  const promoted = [
    ['EGDESK_BOARD_OPEN_ICON', 'boardOpenIcon'],
    ['EGDESK_TYPE_SCALE_INTEGER', 'typeScaleInteger'],
    ['EGDESK_CALM_CONTENT_SURFACE', 'calmContentSurface'],
    ['EGDESK_ACCENT_ROLE_DISCIPLINE', 'accentRoleDiscipline'],
    ['EGDESK_CHAT_HEADER_SINGLE_LINE', 'chatHeaderSingleLine'],
    ['EGDESK_MENU_IN_VIEW', 'menuInView'],
    ['EGDESK_REOPEN_CLOSED', 'reopenClosed'],
    ['EGDESK_JUMP_BACK', 'jumpBack'],
    ['EGDESK_SPAWN_BACK', 'spawnBack'],
    ['EGDESK_RECEIPT_CARD_JUMP', 'receiptCardJump'],
    ['EGDESK_QUIET_SUGGEST_RETRY', 'quietSuggestRetry'],
    ['EGDESK_MULTI_AGENT_CONFLICT', 'multiAgentConflict'],
    ['EGDESK_LONG_WAIT_LINE', 'longWaitLine'],
    ['EGDESK_MEMORY_QUIET', 'memoryQuiet'],
    ['EGDESK_MEMORY_USED_MARK', 'memoryUsedMark'],
    ['EGDESK_MEMORY_SOURCE_LINK', 'memorySourceLink'],
    ['EGDESK_ONTOLOGY_SINCE', 'ontologySince'],
    ['EGDESK_PERF_BOARD_SCALE', 'perfBoardScale'],
    ['EGDESK_BOARD_SWITCHER_CALM', 'boardSwitcherCalm'],
    ['EGDESK_ZOOM_RAIL_CARD_CLEARANCE', 'zoomRailCardClearance'],
    ['EGDESK_FIRST_RUN_CALM_ONBOARDING', 'firstRunCalmOnboarding'],
    ['EGDESK_CHAT_FIRST_COMPOSER', 'chatFirstComposer'],
    ['EGDESK_ONTOLOGY_WORLD_LOOP', 'ontologyWorldLoop'],
    ['EGDESK_ONTOLOGY_LOG_LINK', 'ontologyLogLink'],
    ['EGDESK_BOARD_CHAT_RESTORE', 'boardChatRestore'],
    ['EGDESK_UNIFIED_DEBUG_DRAWER', 'unifiedDebugDrawer'],
    ['EGDESK_ONTOLOGY_LINT', 'ontologyLint'],
    ['EGDESK_VISUAL_BRIEF', 'visualBrief'],
    ['EGDESK_SIDE_DOCK', 'sideDock'],
    ['EGDESK_CARD_CHROME_LAYER', 'cardChromeLayer'],
    ['EGDESK_CAMERA_FOCUS_ZOOM', 'cameraFocusZoom'], // Lane P2F (임시 이름): default on, opt out =off/0/false/no/disabled
  ]
  for (const [flag, cap] of promoted) {
    const line = curText.split('\n').map(l => l.trim()).find(l => l.startsWith('...(') && l.includes(`process.env.${flag}`) && l.includes(`{ ${cap}: true }`))
    assert.ok(line, `capability spread for ${flag} -> ${cap}`)
    const evalCap = env => new Function('process', `${helperDecl}; return { ${line.replace(/,$/, '')} };`)({ env })
    for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
      const env = onVal === undefined ? {} : { [flag]: onVal }
      assert.deepEqual(evalCap(env), { [cap]: true }, `${flag}=${String(onVal)} enables ${cap}`)
    }
    for (const offVal of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', ' NO ', 'Disabled', ' off ', ' 0 ', ' false ', ' disabled ']) {
      const caps = evalCap({ [flag]: offVal })
      assert.deepEqual(caps, {}, `${flag}=${offVal} omits ${cap}`)
      assert.equal(Object.hasOwn(caps, cap), false, `${flag}=${offVal} leaves ${cap} absent`)
    }
  }
})

test('bridge: the conditions are false with the flags unset (EGDESK_SCREEN_MAP); EGDESK_DESIGN_VIRTUAL unset adds no key (screen defaults on)', async () => {
  const saved = { map: process.env.EGDESK_SCREEN_MAP, look: process.env.EGDESK_DESIGN_VIRTUAL }
  delete process.env.EGDESK_SCREEN_MAP; delete process.env.EGDESK_DESIGN_VIRTUAL
  try {
    const { createScreenSnapshotStore } = await import(pathToFileURL(path.join(appDir, 'helper/egdesk-screen-snapshot.mjs')))
    assert.equal(createScreenSnapshotStore().enabled(), false)
    for (const value of ['', 'off', '1', 'true', 'ON']) { process.env.EGDESK_SCREEN_MAP = value; assert.equal(createScreenSnapshotStore().enabled(), false, `value ${value}`) }
    assert.equal(process.env.EGDESK_DESIGN_VIRTUAL === 'on', false)
    // Lane P6a (screenRecording): strictly gated on EGDESK_SCREEN_RECORDING === 'on' (default off).
    const bridgeText = fs.readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8')
    const recLine = bridgeText.split('\n').map(l => l.trim()).find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_SCREEN_RECORDING') && l.includes('{ screenRecording: true }'))
    assert.ok(recLine, 'capability spread for EGDESK_SCREEN_RECORDING -> screenRecording')
    const evalRec = env => new Function('process', `return { ${recLine.replace(/,$/, '')} };`)({ env })
    assert.deepEqual(evalRec({}), {}, 'EGDESK_SCREEN_RECORDING unset omits screenRecording')
    for (const offVal of ['', 'off', '0', 'false', '1', 'true', 'ON']) {
      assert.deepEqual(evalRec({ EGDESK_SCREEN_RECORDING: offVal }), {}, `EGDESK_SCREEN_RECORDING=${offVal} omits screenRecording`)
    }
    assert.deepEqual(evalRec({ EGDESK_SCREEN_RECORDING: 'on' }), { screenRecording: true }, 'EGDESK_SCREEN_RECORDING=on enables screenRecording')
    // Lane P6c/TLFIX (recordingTimeline): strictly gated on BOTH EGDESK_SCREEN_RECORDING === 'on' AND EGDESK_RECORDING_TIMELINE === 'on' (default off).
    const tlLine = bridgeText.split('\n').map(l => l.trim()).find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_RECORDING_TIMELINE') && l.includes('{ recordingTimeline: true }'))
    assert.ok(tlLine, 'capability spread for EGDESK_SCREEN_RECORDING && EGDESK_RECORDING_TIMELINE -> recordingTimeline')
    const evalTl = env => new Function('process', `return { ${tlLine.replace(/,$/, '')} };`)({ env })
    assert.deepEqual(evalTl({}), {}, 'unset env omits recordingTimeline')
    assert.deepEqual(evalTl({ EGDESK_SCREEN_RECORDING: 'on' }), {}, 'master only omits recordingTimeline')
    assert.deepEqual(evalTl({ EGDESK_RECORDING_TIMELINE: 'on' }), {}, 'timeline only without master omits recordingTimeline')
    for (const offVal of ['', 'off', '0', 'false', '1', 'true', 'ON']) {
      assert.deepEqual(evalTl({ EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: offVal }), {}, `EGDESK_RECORDING_TIMELINE=${offVal} omits recordingTimeline`)
      assert.deepEqual(evalTl({ EGDESK_SCREEN_RECORDING: offVal, EGDESK_RECORDING_TIMELINE: 'on' }), {}, `EGDESK_SCREEN_RECORDING=${offVal} omits recordingTimeline`)
    }
    assert.deepEqual(evalTl({ EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' }), { recordingTimeline: true }, 'both flags on enables recordingTimeline')
    // browserBackgroundLive: strictly gated on EGDESK_BROWSER_BACKGROUND_LIVE === 'on' (default off).
    const liveLine = bridgeText.split('\n').map(l => l.trim()).find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_BROWSER_BACKGROUND_LIVE') && l.includes('{ browserBackgroundLive: true }'))
    assert.ok(liveLine, 'capability spread for EGDESK_BROWSER_BACKGROUND_LIVE -> browserBackgroundLive')
    const evalLive = env => new Function('process', `return { ${liveLine.replace(/,$/, '')} };`)({ env })
    assert.deepEqual(evalLive({}), {}, 'EGDESK_BROWSER_BACKGROUND_LIVE unset omits browserBackgroundLive')
    for (const offVal of ['', 'off', '0', 'false', '1', 'true', 'ON']) {
      assert.deepEqual(evalLive({ EGDESK_BROWSER_BACKGROUND_LIVE: offVal }), {}, `EGDESK_BROWSER_BACKGROUND_LIVE=${offVal} omits browserBackgroundLive`)
    }
    assert.deepEqual(evalLive({ EGDESK_BROWSER_BACKGROUND_LIVE: 'on' }), { browserBackgroundLive: true }, 'EGDESK_BROWSER_BACKGROUND_LIVE=on enables browserBackgroundLive')
    // Top 4 (deskAuthoringPlus): strictly gated on EGDESK_DESK_AUTHORING_PLUS === 'on' (default off).
    const authorLine = bridgeText.split('\n').map(l => l.trim()).find(l => l.startsWith('...(') && l.includes('process.env.EGDESK_DESK_AUTHORING_PLUS') && l.includes('{ deskAuthoringPlus: true }'))
    assert.ok(authorLine, 'capability spread for EGDESK_DESK_AUTHORING_PLUS -> deskAuthoringPlus')
    const evalAuthor = env => new Function('process', `return { ${authorLine.replace(/,$/, '')} };`)({ env })
    assert.deepEqual(evalAuthor({}), {}, 'EGDESK_DESK_AUTHORING_PLUS unset omits deskAuthoringPlus')
    for (const offVal of ['', 'off', '0', 'false', '1', 'true', 'ON']) {
      assert.deepEqual(evalAuthor({ EGDESK_DESK_AUTHORING_PLUS: offVal }), {}, `EGDESK_DESK_AUTHORING_PLUS=${offVal} omits deskAuthoringPlus`)
    }
    assert.deepEqual(evalAuthor({ EGDESK_DESK_AUTHORING_PLUS: 'on' }), { deskAuthoringPlus: true }, 'EGDESK_DESK_AUTHORING_PLUS=on enables deskAuthoringPlus')
  } finally {
    if (saved.map === undefined) delete process.env.EGDESK_SCREEN_MAP; else process.env.EGDESK_SCREEN_MAP = saved.map
    if (saved.look === undefined) delete process.env.EGDESK_DESIGN_VIRTUAL; else process.env.EGDESK_DESIGN_VIRTUAL = saved.look
  }
})
