import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import {
  FACT_KINDS,
  FACT_KINDS_CHANGE,
  FACT_KIND_CHANGED_BROAD,
  FACT_KIND_FACT_BROAD,
  FACT_KIND_OTHER_BROAD_LISTED,
  FACT_KIND_OTHER_BROAD_NEW,
  FACT_NONE,
  FACT_NONE_BROAD_RELATION,
  FACT_TARGET_BROAD_RELATION,
  MULTI_THING_BROAD_RELATION,
  MULTI_THING_QUESTION,
  NEW_THING_FACT_KINDS,
  NEW_THING_KINDS,
  NEW_THING_QUESTION,
  multiThingPrompt,
  newThingNamePrompt,
  planFact,
} from './egdesk-membrain-facts.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(APP_DIR, '../..')
const BASE_COMMIT = '67991b3125bb6492a977824c45de5f5716f3acbd'
const SEED = JSON.parse(readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'))
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }],
})
const clone = value => JSON.parse(JSON.stringify(value))
const waitJob = async (m, jobId) => {
  for (let i = 0; i < 200 && m.job(jobId)?.status === 'running'; i++) await new Promise(r => setTimeout(r, 5))
  return m.job(jobId)
}

const OM1 = 'svc-test의 DERIVED_OFFERINGS_FLAG는 코드 고정 설정이라 환경변수가 무시돼.'
const OM2 = 'svc-test-lite는 svc-test 위에 파일 3개만 덮어써서 조립하고 가짜 DB를 써.'
const FP_QUESTION = 'svc-test의 DERIVED_OFFERINGS_FLAG는 환경변수로 바꿀 수 있어?'
const FP_WHATIF = '만약 svc-test-lite가 실제 DB를 쓰면 속도가 빨라질까?'
const FP_GENERAL = '보통 환경변수는 프로세스 시작 시점에 읽혀.'

function promptSensitiveDevFactClient(calls = []) {
  return {
    decide: async request => {
      calls.push(request)
      const firstLine = String(request.input).replace(/^Message:\n/, '').split('\n')[0]
      const isDevFact = firstLine === OM1 || firstLine === OM2
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') {
          answers[q.name] = choice('none')
        } else if (q.name === 'plan') {
          answers[q.name] = choice('no listed plan')
        } else if (q.name === 'transition_kind') {
          answers[q.name] = choice('none')
        } else if (q.name === 'membrain_fact_kind') {
          const factDesc = q.choices.find(c => c.value === 'fact')?.description ?? ''
          const changedDesc = q.choices.find(c => c.value === 'changed')?.description ?? ''
          const otherDesc = q.choices.find(c => c.value === 'other')?.description ?? ''
          const coversDev = /software project, app, service, server, database, or system/i.test(factDesc)
            && /technical configuration, runtime behavior, build or assembly rule/i.test(factDesc)
            && (!changedDesc || /software project, app, service, server, database, or system/i.test(changedDesc))
            && /technical configuration, runtime behavior, build or assembly rule/i.test(otherDesc)
          answers[q.name] = choice(isDevFact && coversDev ? 'fact' : 'other')
        } else if (q.name === 'membrain_fact_target') {
          const noneDesc = q.choices.find(c => c.value === FACT_NONE)?.description ?? ''
          const coversDistinct = /distinct specific software project, app, service, server, database, or system/i.test(q.instructions)
            && /distinct specific project, app, service, server, database, or system/i.test(noneDesc)
          answers[q.name] = coversDistinct
            ? choice(FACT_NONE, 0.94)
            : { type: 'choice', choice: FACT_NONE, confidence: 0.58, probabilities: [{ value: FACT_NONE, probability: 0.58 }, { value: '회사 서버', probability: 0.40 }] }
        } else if (q.name === 'membrain_fact_things') {
          answers[q.name] = choice('one')
        } else if (q.name === 'membrain_fact_new_thing') {
          const realDesc = q.choices.find(c => c.value === 'real')?.description ?? ''
          const coversDev = /software project, app, service, server, database, or system/i.test(q.instructions)
            && /software project, app, service, server, database, or system/i.test(realDesc)
          answers[q.name] = choice(isDevFact && coversDev ? 'real' : 'other')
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

test('Z-MB-DEV-ENTITY-fix: broadFact+newThing prompts cover software projects/services/apps and technical config/build rules without weakening other', async t => {
  for (const [label, msg, expectedName] of [
    ['OM1', OM1, 'svc-test'],
    ['OM2', OM2, 'svc-test-lite'],
  ]) {
    const calls = []
    const planned = await planFact({
      graph: clone(SEED),
      message: msg,
      client: promptSensitiveDevFactClient(calls),
      focus: true,
      newThing: true,
      changeFact: true,
      broadFact: true,
      multiThing: true,
    })
    assert.equal(planned.status, 'new_fact', `${label}: ${JSON.stringify(planned)}`)
    assert.equal(calls.length, 2)
    const kindQ = calls[0].questions.find(q => q.name === 'membrain_fact_kind')
    const targetQ = calls[0].questions.find(q => q.name === 'membrain_fact_target')
    const thingsQ = calls[0].questions.find(q => q.name === 'membrain_fact_things')
    const newThingQ = calls[1].questions.find(q => q.name === 'membrain_fact_new_thing')
    assert.ok(kindQ.choices.find(c => c.value === 'fact').description.includes(FACT_KIND_FACT_BROAD.trim()))
    assert.ok(kindQ.choices.find(c => c.value === 'changed').description.includes(FACT_KIND_CHANGED_BROAD.trim()))
    assert.equal(kindQ.choices.find(c => c.value === 'other').description, FACT_KIND_OTHER_BROAD_NEW)
    assert.ok(targetQ.instructions.includes(FACT_TARGET_BROAD_RELATION.trim()))
    assert.ok(targetQ.choices.find(c => c.value === FACT_NONE).description.includes(FACT_NONE_BROAD_RELATION.trim()))
    assert.ok(thingsQ.instructions.includes(MULTI_THING_QUESTION))
    assert.equal(newThingQ.instructions, NEW_THING_QUESTION)
    assert.equal(newThingQ.choices.find(c => c.value === 'real').description, NEW_THING_KINDS.real)
    assert.equal(newThingQ.choices.find(c => c.value === 'other').description, NEW_THING_KINDS.other)

    // End-to-end record on live flag stack creates the named service entity + fact node
    const dir = realpathSync.native(mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-dev-fact-')))
    const store = openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
    store.importGraph(clone(SEED))
    t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
    const prompts = []
    const m = createMembrainOntology({
      enabled: () => true,
      factsEnabled: () => true,
      createEnabled: () => true,
      auto: () => true,
      conflict: () => true,
      factTargets: () => true,
      newThing: () => true,
      multiThing: () => true,
      changeFact: () => true,
      subjectDetail: () => true,
      store: () => store,
      client: promptSensitiveDevFactClient([]),
      writeText: async ({ prompt }) => { prompts.push(prompt); return expectedName },
    })
    const prop = await m.propose({ message: msg, turn: { conversationId: 'dev-c1', runId: `r-${label}`, answerId: `a-${label}` } })
    assert.equal(prop.status, 'proposal', `${label}: ${JSON.stringify(prop)}`)
    assert.equal(prop.kind, 'fact')
    assert.equal(prop.newThing, true)
    const job = await waitJob(m, prop.jobId)
    assert.equal(job.status, 'done', `${label}: ${JSON.stringify(job)}`)
    assert.match(prompts[0], /software project, app, service, server, database, or system/)
    const g = store.readGraph()
    const entity = g.nodes.find(n => n.label === expectedName)
    assert.ok(entity, `${label}: entity ${expectedName} must exist`)
    const factNode = g.nodes.find(n => n.type === 'fact' && n.about === entity.id && n.value === msg)
    assert.ok(factNode, `${label}: fact node must attach to ${expectedName}`)
  }

  // Naming prompts include software/dev entities
  assert.match(newThingNamePrompt({ message: OM1 }), /software project, app, service, server, database, or system/)
  assert.match(multiThingPrompt({ message: OM2, count: 2 }), /software projects, apps, services, servers, databases, systems/)

  // Strict non-fact boundaries (question, what-if, general knowledge) stay excluded in other descriptions and produce none
  for (const desc of [FACT_KIND_OTHER_BROAD_LISTED, FACT_KIND_OTHER_BROAD_NEW]) {
    assert.match(desc, /question/)
    assert.match(desc, /assumption or what-if/)
    assert.match(desc, /another person or company|someone else/)
  }
  assert.match(NEW_THING_KINDS.other, /general knowledge/)
  assert.match(NEW_THING_KINDS.other, /what-if/)
  for (const fp of [FP_QUESTION, FP_WHATIF, FP_GENERAL]) {
    const r = await planFact({
      graph: clone(SEED),
      message: fp,
      client: promptSensitiveDevFactClient([]),
      focus: true,
      newThing: true,
      changeFact: true,
      broadFact: true,
      multiThing: true,
    })
    assert.equal(r.status, 'none', fp)
  }
})

test('Z-MB-DEV-ENTITY-fix: off-path constants and planFact off-path requests stay byte-identical to base commit', async t => {
  // 1. Direct off-path request byte-identity (broadFact=false vs omitted, newThing=false vs omitted)
  for (const combo of [
    { focus: false },
    { focus: true },
    { changeFact: true },
    { focus: true, changeFact: true },
    { newThing: true },
    { focus: true, newThing: true },
  ]) {
    const omitted = []
    const explicitOff = []
    await planFact({ graph: clone(SEED), message: OM1, client: promptSensitiveDevFactClient(omitted), ...combo })
    await planFact({ graph: clone(SEED), message: OM1, client: promptSensitiveDevFactClient(explicitOff), ...combo, broadFact: false })
    assert.equal(JSON.stringify(omitted), JSON.stringify(explicitOff))
    assert.equal(JSON.stringify(omitted).includes('technical configuration, runtime behavior'), false)
    if (!combo.newThing) {
      assert.equal(JSON.stringify(omitted).includes('software project, app, service'), false)
    }
  }

  // 2. Git-backed byte-identity of untouched base constants (FACT_KINDS, FACT_KINDS_CHANGE, NEW_THING_FACT_KINDS)
  try {
    execFileSync('git', ['cat-file', '-e', `${BASE_COMMIT}^{commit}`], { cwd: REPO_ROOT })
  } catch (err) {
    if (err?.code === 'EGUARD') { t.skip('git blocked by guard.mjs (EGUARD)'); return }
    t.skip('base commit unavailable'); return
  }
  const baseTmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-dev-facts-base-'))
  t.after(() => rmSync(baseTmp, { recursive: true, force: true }))
  const archive = execFileSync('git', ['archive', BASE_COMMIT, 'apps/firefox-ui-demo/helper'], { cwd: REPO_ROOT, maxBuffer: 1 << 29 })
  execFileSync('tar', ['-x', '-C', baseTmp], { input: archive })
  const baseFacts = await import(pathToFileURL(path.join(baseTmp, 'apps/firefox-ui-demo/helper/egdesk-membrain-facts.mjs')))
  assert.deepEqual(FACT_KINDS, baseFacts.FACT_KINDS)
  assert.deepEqual(FACT_KINDS_CHANGE, baseFacts.FACT_KINDS_CHANGE)
  assert.deepEqual(NEW_THING_FACT_KINDS, baseFacts.NEW_THING_FACT_KINDS)
  assert.equal(NEW_THING_KINDS.other, baseFacts.NEW_THING_KINDS.other)

  // Off-path planFact (newThing=false, broadFact=false) sends byte-identical requests to BASE_COMMIT
  for (const opts of [{}, { focus: true }, { changeFact: true }, { focus: true, changeFact: true }]) {
    const curLog = []
    const baseLog = []
    await planFact({ graph: clone(SEED), message: OM1, client: promptSensitiveDevFactClient(curLog), ...opts })
    await baseFacts.planFact({ graph: clone(SEED), message: OM1, client: promptSensitiveDevFactClient(baseLog), ...opts })
    assert.equal(JSON.stringify(curLog), JSON.stringify(baseLog), JSON.stringify(opts))
  }
})

test('Z-MB-DEV-ENTITY-fix: zero keyword or regex decision bypass in membrain facts/create/ontology modules', () => {
  const forbidden = /svc-test|DERIVED_OFFERINGS_FLAG|가짜\s*DB|코드\s*고정|PrimaryDB|스키마\s*분리|물리\s*프로젝트/
  for (const rel of ['helper/egdesk-membrain-facts.mjs', 'helper/egdesk-membrain-create.mjs', 'helper/egdesk-membrain-ontology.mjs']) {
    const src = readFileSync(path.join(APP_DIR, rel), 'utf8')
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n')
    assert.doesNotMatch(codeOnly, forbidden, `keyword/regex bypass found in ${rel}`)
  }
})

test('Z-MB-POSSESSIVE-SUB-fix: possessive subcomponent of listed subject targets owner X with count one while standalone unlisted services stay FACT_NONE', async t => {
  const C2 = '회사 서버의 PrimaryDB는 운영과 테스트가 단일 인스턴스 스키마 분리로 공유돼'
  const C5 = '회사 서버의 PrimaryDB는 운영이랑 테스트가 아예 서로 다른 물리 프로젝트로 분리돼 있어'

  const possessiveSensitiveClient = (calls = []) => ({
    decide: async request => {
      calls.push(request)
      const firstLine = String(request.input).replace(/^Message:\n/, '').split('\n')[0]
      const isPossessiveOwned = firstLine === C2 || firstLine === C5
      const isStandaloneUnlisted = firstLine === OM1 || firstLine === OM2
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.name === 'membrain_forbid_intent') {
          answers[q.name] = choice('none')
        } else if (q.name === 'plan') {
          answers[q.name] = choice('no listed plan')
        } else if (q.name === 'transition_kind') {
          answers[q.name] = choice('none')
        } else if (q.name === 'membrain_fact_kind') {
          answers[q.name] = choice(isPossessiveOwned || isStandaloneUnlisted ? 'fact' : 'other')
        } else if (q.name === 'membrain_fact_target') {
          const noneDesc = q.choices.find(c => c.value === FACT_NONE)?.description ?? ''
          const hasPossessive = /belonging to a listed subject/i.test(q.instructions)
            && /X의 Y/.test(q.instructions)
            && /listed owner subject X itself/i.test(q.instructions)
            && /belonging to a listed subject/i.test(noneDesc)
            && /standalone top-level subject itself/i.test(noneDesc)
          const hasStandalone = /standalone top-level subject itself is an unlisted distinct specific software project/i.test(q.instructions)
            && /standalone top-level subject itself is an unlisted distinct specific project/i.test(noneDesc)
          if (isPossessiveOwned) {
            answers[q.name] = hasPossessive
              ? choice('회사 서버', 0.94)
              : { type: 'choice', choice: '회사 서버', confidence: 0.62, probabilities: [{ value: '회사 서버', probability: 0.62 }, { value: FACT_NONE, probability: 0.36 }] }
          } else if (isStandaloneUnlisted) {
            answers[q.name] = hasStandalone
              ? choice(FACT_NONE, 0.95)
              : { type: 'choice', choice: FACT_NONE, confidence: 0.58, probabilities: [{ value: FACT_NONE, probability: 0.58 }, { value: '회사 서버', probability: 0.40 }] }
          } else {
            answers[q.name] = choice(FACT_NONE)
          }
        } else if (q.name === 'membrain_fact_things') {
          const hasSinglePossessive = /belonging to one listed subject/i.test(q.instructions)
            && /X의 Y/.test(q.instructions)
            && /one single subject X \(count one/i.test(q.instructions)
          answers[q.name] = isPossessiveOwned && !hasSinglePossessive ? choice('two', 0.9) : choice('one', 0.96)
        } else if (q.name === 'membrain_fact_new_thing') {
          answers[q.name] = choice(isStandaloneUnlisted ? 'real' : 'other')
        } else if (q.name === 'statement') {
          answers[q.name] = choice('neither')
        } else {
          answers[q.name] = choice(q.choices[0].value)
        }
      }
      return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
    },
  })

  // 1. Prompt constants carry possessive subcomponent target + single-subject count + standalone top-level none rules
  assert.match(FACT_TARGET_BROAD_RELATION, /"X's database Y" \/ "X의 Y" \/ "the Y of X"/)
  assert.match(FACT_TARGET_BROAD_RELATION, /listed owner subject X itself/)
  assert.match(FACT_TARGET_BROAD_RELATION, /standalone top-level subject itself/)
  assert.match(FACT_NONE_BROAD_RELATION, /"X's database Y" \/ "X의 Y" \/ "the Y of X"/)
  assert.match(FACT_NONE_BROAD_RELATION, /standalone top-level subject itself/)
  assert.match(MULTI_THING_BROAD_RELATION, /"X's database Y" \/ "X의 Y" \/ "the Y of X"/)
  assert.match(MULTI_THING_BROAD_RELATION, /one single subject X \(count one/)

  // 2. C2 and C5 attach directly to listed owner 회사 서버 (count one) when broadFact=true
  for (const [label, msg] of [['C2', C2], ['C5', C5]]) {
    const calls = []
    const planned = await planFact({
      graph: clone(SEED),
      message: msg,
      client: possessiveSensitiveClient(calls),
      focus: true,
      newThing: true,
      changeFact: true,
      broadFact: true,
      multiThing: true,
    })
    assert.equal(planned.status, 'fact', `${label}: ${JSON.stringify(planned)}`)
    assert.deepEqual(planned.fact, { conceptId: 'server', label: '회사 서버' })
    assert.equal(calls.length, 1)
    assert.equal(planned.receipt.things?.value, 'one')
  }

  // 3. Standalone unlisted services (OM1, OM2) still choose FACT_NONE -> new_fact
  for (const [label, msg] of [['OM1', OM1], ['OM2', OM2]]) {
    const planned = await planFact({
      graph: clone(SEED),
      message: msg,
      client: possessiveSensitiveClient([]),
      focus: true,
      newThing: true,
      changeFact: true,
      broadFact: true,
      multiThing: true,
    })
    assert.equal(planned.status, 'new_fact', `${label}: ${JSON.stringify(planned)}`)
  }

  // 4. End-to-end createMembrainOntology attaches C2 onto 회사 서버 without creating a duplicate entity
  const dir = realpathSync.native(mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-possessive-fact-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'o.sqlite') })
  store.importGraph(clone(SEED))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const m = createMembrainOntology({
    enabled: () => true,
    factsEnabled: () => true,
    createEnabled: () => true,
    auto: () => true,
    conflict: () => true,
    factTargets: () => true,
    newThing: () => true,
    multiThing: () => true,
    changeFact: () => true,
    subjectDetail: () => true,
    store: () => store,
    client: possessiveSensitiveClient([]),
    writeText: async () => { throw new Error('must not create new entity for owned subcomponent') },
  })
  const prop = await m.propose({ message: C2, turn: { conversationId: 'poss-c1', runId: 'r-c2', answerId: 'a-c2' } })
  assert.equal(prop.status, 'proposal', JSON.stringify(prop))
  assert.equal(prop.kind, 'fact')
  assert.equal(prop.title, '회사 서버')
  assert.equal(prop.newThing, undefined)
  const job = await waitJob(m, prop.jobId)
  assert.equal(job.status, 'done', JSON.stringify(job))
  const factNode = store.readGraph().nodes.find(n => n.type === 'fact' && n.about === 'server' && n.value === C2)
  assert.ok(factNode, 'C2 fact must attach to server')

  // 5. Off-path (broadFact=false / omitted) stays free of possessive subcomponent wording
  for (const combo of [
    { focus: false },
    { focus: true, changeFact: true },
    { focus: true, newThing: true, multiThing: true },
  ]) {
    const omitted = []
    const explicitOff = []
    await planFact({ graph: clone(SEED), message: C2, client: possessiveSensitiveClient(omitted), ...combo })
    await planFact({ graph: clone(SEED), message: C2, client: possessiveSensitiveClient(explicitOff), ...combo, broadFact: false })
    assert.equal(JSON.stringify(omitted), JSON.stringify(explicitOff))
    assert.equal(JSON.stringify(omitted).includes('X의 Y'), false)
    assert.equal(JSON.stringify(omitted).includes('standalone top-level subject'), false)
  }
})
