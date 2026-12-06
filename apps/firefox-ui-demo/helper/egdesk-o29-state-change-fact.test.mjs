// Round y (O-29, P1-08): physical state/location change facts must not drop to 'uncertain'
// due to prompt/candidate/parsing gaps, while genuinely uncertain utterances stay 'uncertain'
// without false plan completion and flag-off paths stay byte-identical to commit B (c601a2d1).
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { FACT_NONE, planFact } from './egdesk-membrain-facts.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(APP_DIR, '../..')
const BASE_COMMIT = 'c601a2d16b00134bbb8fcd529229401e48c1534f'
const SEED = JSON.parse(readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'))
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const RELOC = '사무실 서버를 2층 서버 랙으로 옮겼어.'
const NEW_RELOC = '테스트 프린터를 3층 복사실로 옮겼어.'
const AMBIG = '사무실 서버를 2층 서버 랙으로 옮길까 고민 중이야.'
const TURN1 = { conversationId: 'o29-c1', runId: 'r1', answerId: 'a1' }
const TURN2 = { conversationId: 'o29-c1', runId: 'r2', answerId: 'a2' }

const choice = (value, confidence = 0.95, extra = []) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [{ value, probability: confidence }, ...extra, ...(extra.length ? [] : [{ value: '__other', probability: Math.max(0, Number((1 - confidence).toFixed(4))) }])],
})

function makeStore(t, graph = SEED) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-o29-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
  store.importGraph(JSON.parse(JSON.stringify(graph)))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return store
}

async function waitJob(m, jobId) {
  for (let i = 0; i < 200 && m.job(jobId)?.status === 'running'; i++) await new Promise(r => setTimeout(r, 5))
  return m.job(jobId)
}

function allOnMem(store, client, extra = {}) {
  return createMembrainOntology({
    enabled: () => true,
    auto: () => true,
    factsEnabled: () => true,
    createEnabled: () => true,
    changeFact: () => true,
    partialStep: () => true,
    completeCheck: () => true,
    newThing: () => true,
    factTargets: () => true,
    factRecent: () => true,
    multiThing: () => true,
    planQuestion: () => true,
    planSummary: () => true,
    replace: () => true,
    subjectDetail: () => true,
    recentContext: () => true,
    split: () => true,
    failLine: () => true,
    unsure: () => true,
    conflict: () => true,
    store: () => store,
    client,
    writeText: async ({ prompt }) => (/short name/i.test(prompt) ? '테스트 프린터' : '서버 상태를 갱신했다.'),
    recentOf: () => ['사무실 서버 메모리를 64GB로 늘렸어.'],
    ...extra,
  })
}

// A prompt-sensitive decision model stub: it only chooses 'changed' for a physical relocation
// when the 'changed' option actually describes location/placement/state changes (not only
// numbers/settings) and 'other' does not claim location/state updates as setup/composition;
// and it only picks '회사 서버' confidently over '서버랙' when target instructions/descriptions
// distinguish the moved subject from its destination.
function promptSensitiveRelocClient({ transitionMode = 'uncertain', targetMode = 'prompt', kindMode = 'prompt' } = {}) {
  const calls = []
  return {
    calls,
    decide: async request => {
      calls.push(request)
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') {
          answers[q.name] = choice('none')
        } else if (q.name === 'plan') {
          if (transitionMode === 'none') answers[q.name] = choice('no listed plan')
          else if (transitionMode === 'uncertain') answers[q.name] = choice('회사 서버 · 미래', 0.58, [{ value: 'no listed plan', probability: 0.42 }])
          else answers[q.name] = choice('회사 서버 · 미래')
        } else if (q.name === 'transition_kind') {
          if (transitionMode === 'none') answers[q.name] = choice('none')
          else if (transitionMode === 'partial') answers[q.name] = choice('partial')
          else if (transitionMode === 'completed') answers[q.name] = choice('completed')
          else answers[q.name] = choice('partial', 0.52, [{ value: 'completed', probability: 0.30 }, { value: 'none', probability: 0.18 }])
        } else if (q.name === 'plan_target') {
          const changedDesc = q.choices.find(c => c.value === 'changed')?.description ?? ''
          const coversStateMove = /location|state/i.test(changedDesc)
          answers[q.name] = coversStateMove
            ? choice('changed', 0.90, [{ value: 'none', probability: 0.06 }, { value: 'Same as the plan', probability: 0.04 }])
            : choice('none', 0.62, [{ value: 'changed', probability: 0.22 }, { value: 'Same as the plan', probability: 0.16 }])
        } else if (q.name === 'membrain_fact_kind') {
          if (kindMode === 'split_positive') {
            answers[q.name] = choice('changed', 0.55, [{ value: 'fact', probability: 0.40 }, { value: 'other', probability: 0.05 }])
          } else if (kindMode === 'split_fact_first') {
            answers[q.name] = choice('fact', 0.52, [{ value: 'changed', probability: 0.43 }, { value: 'other', probability: 0.05 }])
          } else {
            const changedDesc = q.choices.find(c => c.value === 'changed')?.description ?? ''
            const otherDesc = q.choices.find(c => c.value === 'other')?.description ?? ''
            const coversMove = /location|placement/i.test(changedDesc) && /state/i.test(changedDesc)
            const otherExcludesMove = !/how a thing is set up(?: or composed)? now or will be \(a state/i.test(otherDesc)
            if (coversMove && otherExcludesMove) {
              answers[q.name] = choice('changed', 0.91, [{ value: 'fact', probability: 0.06 }, { value: 'other', probability: 0.03 }])
            } else {
              answers[q.name] = choice('other', 0.52, [{ value: 'fact', probability: 0.26 }, { value: 'changed', probability: 0.22 }])
            }
          }
        } else if (q.name === 'membrain_fact_target') {
          if (targetMode === 'unlisted') {
            answers[q.name] = choice(FACT_NONE)
          } else {
            const serverOpt = q.choices.find(c => c.value === '회사 서버')
            const hasSubjectGuidance = /location|placement|destination/i.test(q.instructions) && /\bSubject\b/.test(serverOpt?.description ?? '')
            answers[q.name] = hasSubjectGuidance
              ? choice('회사 서버', 0.92, [{ value: '서버랙', probability: 0.05 }, { value: FACT_NONE, probability: 0.03 }])
              : choice('회사 서버', 0.54, [{ value: '서버랙', probability: 0.42 }, { value: FACT_NONE, probability: 0.04 }])
          }
        } else if (q.name === 'membrain_fact_things') {
          answers[q.name] = choice('one')
        } else if (q.name === 'membrain_fact_new_thing') {
          answers[q.name] = choice('real')
        } else if (q.name === 'statement') {
          answers[q.name] = choice('neither')
        } else {
          answers[q.name] = choice(q.choices[0].value)
        }
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  }
}

test('P1-08 (A1): physical relocation prompt and target structure record a state-change fact on 회사 서버 instead of dropping to uncertain', async t => {
  for (const transitionMode of ['uncertain', 'partial', 'none']) {
    const store = makeStore(t)
    const before = store.readGraph()
    const logs = []
    const client = promptSensitiveRelocClient({ transitionMode })
    const m = allOnMem(store, client, { failLog: line => logs.push(line) })
    const out = await m.propose({ message: RELOC, turn: TURN2 })
    assert.equal(out.status, 'proposal', `transitionMode=${transitionMode}: got ${JSON.stringify(out)}`)
    assert.equal(out.kind, 'fact')
    assert.equal(out.title, '회사 서버')
    assert.equal(out.auto, true)
    assert.ok(out.jobId)
    const job = await waitJob(m, out.jobId)
    assert.equal(job?.status, 'done', JSON.stringify(job))
    const after = store.readGraph()
    assert.deepEqual(after.snapshots, before.snapshots, 'must not alter present/future snapshots (no false 미래: 완료)')
    assert.deepEqual(after.occurrences, before.occurrences)
    const factNode = after.nodes.find(n => n.type === 'fact' && n.value === RELOC)
    assert.ok(factNode, 'relocation fact node must be written')
    assert.equal(factNode.about, 'server')
    assert.equal(after.membrainLog.at(-1).kind, 'fact_note')
    assert.deepEqual(logs, [])
  }
})

test('P1-08 (A2): synonymous positive probability split between fact and changed is accepted as a fact rather than dropped to uncertain', async t => {
  for (const [kindMode, expectedKind] of [['split_positive', 'changed'], ['split_fact_first', 'fact']]) {
    const store = makeStore(t)
    const before = store.readGraph()
    const logs = []
    const client = promptSensitiveRelocClient({ transitionMode: 'uncertain', kindMode })
    const m = allOnMem(store, client, { failLog: line => logs.push(line) })
    const out = await m.propose({ message: RELOC, turn: TURN2 })
    assert.equal(out.status, 'proposal', `kindMode=${kindMode}: got ${JSON.stringify(out)}`)
    assert.equal(out.kind, 'fact')
    assert.equal(out.title, '회사 서버')
    assert.equal(out.receipt.kind.state, 'accepted')
    assert.equal(out.receipt.kind.value, expectedKind)
    const job = await waitJob(m, out.jobId)
    assert.equal(job?.status, 'done', JSON.stringify(job))
    const after = store.readGraph()
    assert.deepEqual(after.snapshots, before.snapshots)
    assert.ok(after.nodes.some(n => n.type === 'fact' && n.about === 'server' && n.value === RELOC))
    assert.deepEqual(logs, [])
  }
})

test('P1-08 (A3): if transition initially picks completed, planCompleteTarget disambiguates relocation into a state-change fact without false 미래: 완료', async t => {
  for (const kindMode of ['prompt', 'split_fact_first']) {
    const store = makeStore(t)
    const before = store.readGraph()
    const client = promptSensitiveRelocClient({ transitionMode: 'completed', kindMode })
    const m = allOnMem(store, client)
    const out = await m.propose({ message: RELOC, turn: TURN2 })
    assert.equal(out.status, 'proposal', `kindMode=${kindMode}: got ${JSON.stringify(out)}`)
    assert.equal(out.kind, 'fact')
    assert.equal(out.title, '회사 서버')
    const job = await waitJob(m, out.jobId)
    assert.equal(job?.status, 'done', JSON.stringify(job))
    const after = store.readGraph()
    assert.deepEqual(after.snapshots, before.snapshots, '회사 서버 · 미래 must stay planned')
    assert.ok(after.nodes.some(n => n.type === 'fact' && n.about === 'server' && n.value === RELOC))
  }
})

test('P1-08 (A4): physical relocation of an unlisted thing still flows through new_fact when newThing is on', async t => {
  const store = makeStore(t)
  const before = store.readGraph()
  const client = promptSensitiveRelocClient({ transitionMode: 'none', targetMode: 'unlisted' })
  const m = allOnMem(store, client)
  const out = await m.propose({ message: NEW_RELOC, turn: TURN1 })
  assert.equal(out.status, 'proposal')
  assert.equal(out.kind, 'fact')
  assert.equal(out.newThing, true)
  const factReq = client.calls.find(c => c.questions.some(q => q.name === 'membrain_fact_kind'))
  const changedDesc = factReq.questions.find(q => q.name === 'membrain_fact_kind').choices.find(c => c.value === 'changed').description
  assert.match(changedDesc, /whether listed or not/i)
  const job = await waitJob(m, out.jobId)
  assert.equal(job?.status, 'done', JSON.stringify(job))
  const after = store.readGraph()
  assert.deepEqual(after.snapshots, before.snapshots)
  const printer = after.nodes.find(n => n.label === '테스트 프린터')
  assert.ok(printer)
  assert.ok(after.nodes.some(n => n.type === 'fact' && n.about === printer.id && n.value === NEW_RELOC))
})

test('P1-08 (A5): genuinely uncertain or non-fact utterances still stay uncertain/none with zero writes and no false 미래: 완료', async t => {
  const cases = [
    {
      name: 'probability leaks into other (combined < 0.75)',
      kind: choice('changed', 0.42, [{ value: 'other', probability: 0.38 }, { value: 'fact', probability: 0.20 }]),
      target: choice('회사 서버', 0.92),
    },
    {
      name: 'unseen probability mass keeps combined below threshold',
      kind: { type: 'choice', choice: 'changed', confidence: 0.45, probabilities: [{ value: 'changed', probability: 0.45 }, { value: 'fact', probability: 0.25 }] },
      target: choice('회사 서버', 0.92),
    },
    {
      name: 'other wins clearly (hypothetical/question/component swap)',
      kind: choice('other', 0.91, [{ value: 'changed', probability: 0.05 }, { value: 'fact', probability: 0.04 }]),
      target: choice('회사 서버', 0.92),
    },
    {
      name: 'fact target genuinely split between two candidates',
      kind: choice('changed', 0.91, [{ value: 'fact', probability: 0.06 }, { value: 'other', probability: 0.03 }]),
      target: choice('회사 서버', 0.51, [{ value: '서버랙', probability: 0.46 }, { value: FACT_NONE, probability: 0.03 }]),
    },
  ]
  for (const tc of cases) {
    const store = makeStore(t)
    const before = store.readGraph()
    const logs = []
    const client = {
      decide: async request => {
        const answers = Object.create(null)
        for (const q of request.questions) {
          if (q.name === 'membrain_forbid_intent') answers[q.name] = choice('none')
          else if (q.name === 'plan') answers[q.name] = choice('회사 서버 · 미래', 0.55, [{ value: 'no listed plan', probability: 0.45 }])
          else if (q.name === 'transition_kind') answers[q.name] = choice('partial', 0.50, [{ value: 'none', probability: 0.30 }, { value: 'completed', probability: 0.20 }])
          else if (q.name === 'membrain_fact_kind') answers[q.name] = tc.kind
          else if (q.name === 'membrain_fact_target') answers[q.name] = tc.target
          else if (q.name === 'membrain_fact_things') answers[q.name] = choice('one')
          else if (q.name === 'statement') answers[q.name] = choice('neither')
          else answers[q.name] = choice(q.choices[0].value)
        }
        return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
      },
    }
    const m = allOnMem(store, client, { failLog: line => logs.push(line) })
    const out = await m.propose({ message: AMBIG, turn: TURN2 })
    assert.equal(out.status, 'uncertain', `${tc.name}: expected uncertain, got ${JSON.stringify(out)}`)
    assert.equal(out.proposalId, undefined)
    assert.equal(out.jobId, undefined)
    assert.deepEqual(store.readGraph(), before, `${tc.name}: must write nothing`)
    assert.deepEqual(logs, ['[qa-membrain] {"status":"uncertain","reason":"uncertain"}'])
  }
})

test('P1-08 (A6): off-path byte-identity against base commit B (c601a2d1) when flags are off', async t => {
  try {
    execFileSync('git', ['cat-file', '-e', `${BASE_COMMIT}^{commit}`], { cwd: REPO_ROOT })
  } catch (err) {
    if (err?.code === 'EGUARD') { t.skip('git blocked by guard.mjs (EGUARD)'); return }
    t.skip('base commit not available in this checkout'); return
  }
  const baseTmp = mkdtempSync(path.join(os.tmpdir(), 'egdesk-o29-base-'))
  t.after(() => rmSync(baseTmp, { recursive: true, force: true }))
  const archive = execFileSync('git', ['archive', BASE_COMMIT, 'apps/firefox-ui-demo/helper', 'apps/firefox-ui-demo/overlay'], { cwd: REPO_ROOT, maxBuffer: 1 << 29 })
  execFileSync('tar', ['-x', '-C', baseTmp], { input: archive })
  const baseApp = path.join(baseTmp, 'apps/firefox-ui-demo')
  const baseOnto = await import(pathToFileURL(path.join(baseApp, 'helper/egdesk-membrain-ontology.mjs')))
  const baseFacts = await import(pathToFileURL(path.join(baseApp, 'helper/egdesk-membrain-facts.mjs')))
  const baseStoreMod = await import(pathToFileURL(path.join(baseApp, 'helper/egdesk-ontology-store.mjs')))

  const norm = v => JSON.stringify(v)
    .replace(/(prop|job|conf)-[0-9a-f-]{36}/g, '$1-ID')
    .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/g, 'TIME')
    .replace(/(changeId|confirmationId)":"[^"]+"/g, '$1":"ID"')

  async function runSide(ontoMod, factsMod, storeMod) {
    const out = []
    for (const opts of [
      { enabled: false, factsEnabled: true, changeFact: true, newThing: true, auto: true },
      { enabled: true, factsEnabled: true, changeFact: false, newThing: false, auto: false },
      { enabled: true, factsEnabled: true, changeFact: true, newThing: false, auto: false, partialStep: true, completeCheck: true },
      { enabled: true, factsEnabled: true, changeFact: false, newThing: true, auto: false },
    ]) {
      const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-o29-side-')))
      const store = storeMod.openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
      store.importGraph(JSON.parse(JSON.stringify(SEED)))
      const reqs = []
      const client = {
        decide: async req => {
          reqs.push(req)
          const answers = Object.create(null)
          for (const q of req.questions) {
            if (q.name === 'plan') answers[q.name] = choice('no listed plan')
            else if (q.name === 'transition_kind') answers[q.name] = choice('none')
            else if (q.name === 'membrain_fact_kind') answers[q.name] = choice('changed', 0.55, [{ value: 'fact', probability: 0.40 }, { value: 'other', probability: 0.05 }])
            else if (q.name === 'membrain_fact_target') answers[q.name] = choice('회사 서버')
            else if (q.name === 'statement') answers[q.name] = choice('neither')
            else answers[q.name] = choice(q.choices[0].value)
          }
          return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
        },
      }
      const m = ontoMod.createMembrainOntology({ ...opts, store: () => store, client, writeText: async () => 'x', now: () => 1_700_000_000_000 })
      try {
        const res = await m.propose({ message: RELOC, turn: TURN1 })
        out.push({ opts, res: norm(res), reqs: norm(reqs), graph: norm(store.readGraph()) })
      } finally {
        store.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }
    const directReqs = []
    const directRes = await factsMod.planFact({
      graph: JSON.parse(JSON.stringify(SEED)),
      message: RELOC,
      client: { decide: async req => { directReqs.push(req); return { answers: { membrain_fact_kind: choice('other'), membrain_fact_target: choice('회사 서버') }, usage: USAGE } } },
      changeFact: true,
      focus: true,
    })
    out.push({ direct: true, res: norm(directRes), reqs: norm(directReqs) })
    return out
  }

  const cur = await runSide({ createMembrainOntology }, { planFact }, { openOntologyStore })
  const base = await runSide(baseOnto, baseFacts, baseStoreMod)
  assert.deepEqual(cur, base)
})

test('P1-08 (A7): no keyword/regex decision bypass for relocation or state changes in MemBrain modules', () => {
  const forbidden = /옮겼|옮기|이동했|서버\s*랙|2층|위치\s*변경/
  for (const rel of ['helper/egdesk-membrain-facts.mjs', 'helper/egdesk-membrain-ontology.mjs']) {
    const src = readFileSync(path.join(APP_DIR, rel), 'utf8')
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n')
    assert.doesNotMatch(codeOnly, forbidden, `keyword/regex bypass found in ${rel}`)
  }
})
