import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main, parseArgs, buildClient } from './egdesk-membrain-batch.mjs'
import { MEMBRAIN_FLAG_OPTIONS, MEMBRAIN_FLAGS_NOT_MODELED, BATCH_CLIENT_FLAGS, appLabel, graphChange, judgeAgainstLabel, membrainOptionsFromFlags, normalizeFlagName, openWorkingStore, parseFlagFile, parseFlagWords, readLabels, readTurns, recordingClient, repoRootOf, assertOutsideRepos } from '../helper/egdesk-membrain-batch.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const tmp = t => { const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-membrain-batch-test-'))); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir }
const USAGE = { inputTokens: 1, cachedTokens: 0, outputTokens: 1, totalTokens: 2 }
// a scripted client: the plan question picks the open plan, the kind question 'completed', everything else the first choice
const fakeClient = (script = {}) => {
  const calls = []
  return { calls, decide: async request => {
    calls.push(request)
    const answers = {}
    for (const q of request.questions) {
      const sentence = String(request.input ?? '').includes('메모리') && !Object.keys(script).length ? NOT_A_PLAN : script
      const value = sentence[q.name] ?? (q.name === 'plan' ? (q.choices.find(c => c.value.includes('미래'))?.value ?? q.choices[0].value) : q.name === 'transition_kind' ? 'completed' : q.choices[0].value)
      answers[q.name] = { type: 'choice', choice: value, confidence: 0.95, probabilities: [{ value, probability: 0.95 }] }
    }
    return { answers, model: 'fake', usage: USAGE }
  } }
}
var NOT_A_PLAN = { plan: 'no listed plan', transition_kind: 'none' }
const writeTurns = (dir, rows) => { const file = path.join(dir, 'turns.jsonl'); fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); return file }
const TURNS = [
  { id: 'r1', user: { text: '회사 서버를 서버 랙으로 옮겼어' }, prev: { text: '이전 말' }, source: { file: 'conv-a.jsonl' }, at: '2026-06-28T12:25:38.390Z' },
  { id: 'r2', text: '서버 랙에 메모리 64GB를 달았어' },
]
const run = async (argv, opts = {}) => { const out = [], err = []; const code = await main(argv, { print: l => out.push(l), printError: l => err.push(l), cwd: os.tmpdir(), ...opts }); return { code, out, err } }
const rowsOf = dir => fs.readFileSync(path.join(dir, 'results.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)

test('flags: words, env file, names, options built like the bridge, drift against the bridge source', () => {
  assert.deepEqual(parseFlagWords('CREATE=on,FACTS=on,EGDESK_MEMBRAIN_PAST=off'), { EGDESK_MEMBRAIN_CREATE: 'on', EGDESK_MEMBRAIN_FACTS: 'on', EGDESK_MEMBRAIN_PAST: 'off' })
  assert.equal(normalizeFlagName('decision_fallback'), 'EGDESK_DECISION_FALLBACK')
  assert.throws(() => parseFlagWords('CREAT=on'), /unknown flag/)
  assert.deepEqual(parseFlagFile('# c\nEGDESK_MEMBRAIN_CREATE=on\nexport EGDESK_MEMBRAIN_FACTS="on"\nGEMINI_API_KEY=abcdefghijklmnop\nOTHER=1\n'), { EGDESK_MEMBRAIN_CREATE: 'on', EGDESK_MEMBRAIN_FACTS: 'on' })
  const { options } = membrainOptionsFromFlags({ EGDESK_MEMBRAIN_CREATE: 'on' })
  assert.equal(options.enabled(), true); assert.equal(options.createEnabled(), true); assert.equal(options.factsEnabled(), false)
  assert.equal(membrainOptionsFromFlags({ EGDESK_MEMBRAIN_ONTOLOGY: 'off' }).options.enabled(), false)
  // every EGDESK_MEMBRAIN_* / ontology flag the bridge reads is known here
  const bridge = fs.readFileSync(path.join(HERE, '../helper/codex-bridge-server.mjs'), 'utf8')
  const known = new Set([...Object.keys(MEMBRAIN_FLAG_OPTIONS), ...MEMBRAIN_FLAGS_NOT_MODELED, ...BATCH_CLIENT_FLAGS])
  const named = [...new Set(bridge.match(/EGDESK_MEMBRAIN_[A-Z_]+|EGDESK_ONTOLOGY_(?:AGENT_SCOPE|WINDOW_LOG)/g))]
  assert.deepEqual(named.filter(name => !known.has(name)), [])
})

test('turns and labels: both input shapes, ids, columns', () => {
  const turns = readTurns(fs.readFileSync(writeTurns(os.tmpdir(), TURNS), 'utf8'))
  assert.deepEqual(turns.map(t => [t.id, t.text, t.conversation]), [['r1', '회사 서버를 서버 랙으로 옮겼어', 'conv-a.jsonl'], ['r2', '서버 랙에 메모리 64GB를 달았어', null]])
  assert.throws(() => readTurns('{"id":"x"}'), /no user.text/)
  assert.throws(() => readTurns('{"id":"x","text":"a"}\n{"id":"x","text":"b"}'), /duplicate/)
  const labels = readLabels('{"id":"r1","label":"complete","subject":"회사 서버"}\n{"id":"r2","A":{"label":"fact"},"B":{"label":"none"}}\n')
  assert.deepEqual([...labels.entries()], [['r1', { label: 'complete', subject: '회사 서버' }], ['r2', { label: 'fact', subject: null }]])
  assert.equal(readLabels('{"id":"r2","A":{"label":"fact"},"B":{"label":"none"}}', { column: 'B' }).get('r2').label, 'none')
  assert.equal(appLabel({ status: 'proposal', kind: 'create', receipt: { statement: { value: 'plan' } } }), 'create:plan')
  assert.deepEqual(judgeAgainstLabel({ label: 'complete', title: '회사 서버 · 미래' }, { label: '완료', subject: '회사 서버' }), { label: 'right', subject: 'right', verdict: 'right' })
  assert.equal(judgeAgainstLabel({ label: 'complete', title: '다른 것' }, { label: 'complete', subject: '회사 서버' }).verdict, 'wrong')
  assert.equal(judgeAgainstLabel({ label: 'none' }, { label: 'none', subject: null }).verdict, 'right')
})

test('single: every turn on the unchanged start graph; chips verbatim; results and summary written', async t => {
  const dir = tmp(t), out = path.join(dir, 'out')
  const client = fakeClient()
  const { code } = await run(['--turns', writeTurns(dir, TURNS), '--seed', 'full', '--flags', 'FACTS=on', '--out', out], { clientOverride: client })
  assert.equal(code, 0)
  const rows = rowsOf(out)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].label, 'complete'); assert.equal(rows[0].status, 'proposal'); assert.match(rows[0].confirmText, /^"회사 서버 · 미래"를 현재 상태로 올릴까요\?/)
  assert.ok(rows.every(row => row.startUnchanged === true && !('graphChange' in row)))
  assert.equal(rows[1].label, 'fact')
  assert.match(rows[0].calls[0].answers.join(';'), /plan:회사 서버 · 미래 0\.95/)
  const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8')
  assert.match(summary, /\| r1 \| 회사 서버를 서버 랙으로 옮겼어 \| "회사 서버 · 미래"를 현재 상태로/)
  assert.match(summary, /켠 플래그: MEMBRAIN_ONTOLOGY, MEMBRAIN_FACTS/)
})

test('single with no fact flag: a non-plan sentence is "제안 없음"; flag off changes the result (FACTS)', async t => {
  const dir = tmp(t), out = path.join(dir, 'out')
  await run(['--turns', writeTurns(dir, [TURNS[1]]), '--seed', 'full', '--out', out], { clientOverride: fakeClient(NOT_A_PLAN) })
  const [row] = rowsOf(out)
  assert.equal(row.label, 'none'); assert.equal(row.status, 'none')
  assert.match(fs.readFileSync(path.join(out, 'summary.md'), 'utf8'), /제안 없음/)
})

test('replay: confirms through the app apply path into a temp copy and records the graph change; apply none leaves it', async t => {
  const dir = tmp(t)
  const turns = writeTurns(dir, [TURNS[0]])
  const outAll = path.join(dir, 'all'), outNone = path.join(dir, 'none')
  await run(['--turns', turns, '--seed', 'full', '--mode', 'replay', '--apply', 'all', '--out', outAll], { clientOverride: fakeClient() })
  const [done] = rowsOf(outAll)
  assert.equal(done.confirmed, true); assert.equal(done.job.status, 'done'); assert.ok(done.job.changeId)
  assert.deepEqual(done.graphChange.snapshots.map(s => [s.id, s.from, s.to]), [['company-server@future', 'future/planned', 'present/observed'], ['company-server@present', 'present/observed', 'past/superseded']])
  assert.equal(done.graphChange.log.length, 1)
  await run(['--turns', turns, '--seed', 'full', '--mode', 'replay', '--apply', 'none', '--out', outNone], { clientOverride: fakeClient() })
  const [skipped] = rowsOf(outNone)
  assert.equal(skipped.confirmed, false); assert.equal(skipped.graphChange.any, false)
})

test('replay: a later turn sees the earlier turn\'s change (the same sentence is then "이미 기록됨" or not proposed again)', async t => {
  const dir = tmp(t), out = path.join(dir, 'out')
  const turns = writeTurns(dir, [TURNS[0], { id: 'r3', text: '회사 서버를 서버 랙으로 옮겼어' }])
  await run(['--turns', turns, '--seed', 'full', '--mode', 'replay', '--apply', 'all', '--out', out], { clientOverride: fakeClient() })
  const rows = rowsOf(out)
  assert.equal(rows[0].job.status, 'done')
  assert.equal(rows[1].label, 'none') // the plan is no longer open
  assert.equal(rows[1].status === 'proposal', false)
})

test('replay with labels: confirms only where the expected label equals the proposal; --labels counts right/wrong', async t => {
  const dir = tmp(t), out = path.join(dir, 'out')
  const turns = writeTurns(dir, [TURNS[0], { id: 'r4', text: '또 다른 문장' }])
  const labels = path.join(dir, 'labels.jsonl')
  fs.writeFileSync(labels, ['{"id":"r1","label":"complete","subject":"회사 서버"}', '{"id":"r4","label":"fact","subject":"서버"}'].join('\n') + '\n')
  const client = fakeClient({ plan: undefined })
  const { code } = await run(['--turns', turns, '--seed', 'full', '--mode', 'replay', '--apply', `labels:${labels}`, '--labels', labels, '--out', out], { clientOverride: client })
  assert.equal(code, 0)
  const rows = rowsOf(out)
  assert.equal(rows[0].confirmed, true); assert.equal(rows[0].expected.verdict, 'right')
  assert.equal(rows[1].expected.label, 'wrong') // the app did not propose a fact (facts flag off)
  const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8')
  assert.match(summary, /기대 라벨 2개 중 맞음 1, 틀림 1 \(종류 틀림 1, 대상 틀림 0\)/)
  assert.match(summary, /\| r1 .* \| 맞음 \|/)
  assert.match(summary, /틀림\(종류\)/)
})

test('start graph sources: system seed has no work subject; an ontology-db is copied and the original stays byte for byte', t => {
  const dir = tmp(t)
  const seedGraph = JSON.parse(fs.readFileSync(path.join(HERE, '../overlay/resources/ontology/graph.json'), 'utf8'))
  const system = openWorkingStore({ seed: 'system', seedGraph })
  t.after(() => system.cleanup())
  assert.equal(system.store.readGraph().snapshots.length, 0)
  const original = path.join(dir, 'original.sqlite')
  const source = openOntologyStore({ dbPath: original }); source.importGraph(seedGraph); source.close()
  const before = fs.readFileSync(original)
  const copy = openWorkingStore({ dbFile: original })
  copy.store.applySnapshotTransition({ kind: 'cancel', snapshotId: 'company-server@future', provenance: { confirmationId: 'x' } })
  copy.cleanup()
  assert.equal(fs.existsSync(copy.dir), false)
  assert.ok(before.equals(fs.readFileSync(original)))
  assert.throws(() => openWorkingStore({ dbFile: path.join(dir, 'missing.sqlite') }), /not found/)
  assert.throws(() => openWorkingStore({}), /exactly one/)
})

test('out inside a repository is refused; outside is allowed', async t => {
  const dir = tmp(t)
  const turns = writeTurns(dir, [TURNS[1]])
  const inside = path.join(HERE, 'membrain-batch-out-should-not-exist')
  const { code, err } = await run(['--turns', turns, '--seed', 'system', '--out', inside], { clientOverride: fakeClient() })
  assert.equal(code, 2); assert.match(err.join('\n'), /inside the repository/)
  assert.equal(fs.existsSync(inside), false)
  assert.ok(repoRootOf(HERE))
  assert.throws(() => assertOutsideRepos(path.join(HERE, 'a/b'), [HERE]), /inside the repository/)
  assert.doesNotThrow(() => assertOutsideRepos(path.join(dir, 'x'), [HERE]))
})

test('dry: requests are built and validated, nothing is sent, no key is needed, a requests file is written', async t => {
  const dir = tmp(t), out = path.join(dir, 'out')
  const { code } = await run(['--turns', writeTurns(dir, TURNS), '--seed', 'full', '--dry', '--out', out], { env: {}, fetchImpl: () => { throw new Error('must not send') } })
  assert.equal(code, 0)
  const requests = fs.readFileSync(path.join(out, 'requests.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0].questions.map(q => q.name), ['plan', 'transition_kind'])
  assert.ok(requests.every(r => !r.invalid))
  assert.ok(rowsOf(out).every(row => row.calls.every(call => !('request' in call))))
  assert.match(fs.readFileSync(path.join(out, 'summary.md'), 'utf8'), /dry:/)
})

test('limit, only, max-calls, pause; keys: missing key is exit 3, a key file works, nothing secret reaches the output', async t => {
  const dir = tmp(t)
  const turns = writeTurns(dir, [TURNS[0], TURNS[1], { id: 'r5', text: '세 번째' }])
  const limited = await run(['--turns', turns, '--seed', 'full', '--limit', '1', '--only', 'r1,r2', '--out', path.join(dir, 'o1')], { clientOverride: fakeClient() })
  assert.equal(limited.code, 0); assert.equal(rowsOf(path.join(dir, 'o1')).length, 1)
  const capped = await run(['--turns', turns, '--seed', 'full', '--max-calls', '1', '--out', path.join(dir, 'o2')], { clientOverride: fakeClient() })
  assert.equal(capped.code, 0)
  assert.ok(rowsOf(path.join(dir, 'o2')).some(row => row.status === 'fallback'))
  const noKey = await run(['--turns', turns, '--seed', 'full', '--out', path.join(dir, 'o3')], { env: {} })
  assert.equal(noKey.code, 3); assert.match(noKey.err.join('\n'), /no gemini|no openai/)
  const secret = 'AIzaSyFAKEKEYVALUE0123456789abcdef'
  const keyFile = path.join(dir, 'gemini.env'); fs.writeFileSync(keyFile, `GEMINI_API_KEY=${secret}\n`)
  const sent = []
  const fetchImpl = async (url, init) => { sent.push([String(url), init]); return new Response(JSON.stringify({ error: { code: 400, message: 'x' } }), { status: 400 }) }
  const keyed = await run(['--turns', turns, '--seed', 'full', '--limit', '1', '--key-file', `gemini=${keyFile}`, '--out', path.join(dir, 'o4')], { env: {}, fetchImpl })
  assert.equal(keyed.code, 0); assert.ok(sent.length >= 1)
  for (const file of ['results.jsonl', 'summary.md']) assert.equal(fs.readFileSync(path.join(dir, 'o4', file), 'utf8').includes(secret), false)
  assert.equal(keyed.out.concat(keyed.err).join('\n').includes(secret), false)
})

test('client: fallback client only with EGDESK_DECISION_FALLBACK=on and both keys; usage errors are exit 2', t => {
  const dir = tmp(t)
  const g = path.join(dir, 'g.env'), o = path.join(dir, 'o.env')
  fs.writeFileSync(g, 'GEMINI_API_KEY=AIzaSyFAKEKEYVALUE0123456789abcdef\n'); fs.writeFileSync(o, 'OPENAI_API_KEY=sk-fakefakefakefakefakefake0123\n')
  const opts = parseArgs(['--turns', 't', '--seed', 'full', '--out', 'o', '--key-file', `gemini=${g}`, '--key-file', `openai=${o}`])
  assert.equal(buildClient(opts, {}, { env: {} }).fallback, null)
  const both = buildClient(opts, { EGDESK_DECISION_FALLBACK: 'on' }, { env: {} })
  assert.equal(both.provider, 'gemini'); assert.equal(both.fallback, 'openai'); assert.equal(typeof both.fallbackActive, 'function')
  assert.throws(() => parseArgs(['--turns', 't', '--out', 'o']), /exactly one/)
  assert.throws(() => parseArgs(['--turns', 't', '--seed', 'full', '--out', 'o', '--apply', 'all']), /needs --mode replay/)
  assert.throws(() => parseArgs(['--turns', 't', '--seed', 'full', '--out', 'o', '--bogus', '1']), /unknown option/)
})

test('recordingClient: pause between calls and the closed limit', async () => {
  const waits = []
  const inner = { decide: async () => ({ answers: {}, usage: null }) }
  const rec = recordingClient(inner, { pauseMs: 50, limit: 2, sleep: async ms => { waits.push(ms) } })
  await rec.decide({ input: 'x', questions: [] }); await rec.decide({ input: 'x', questions: [] })
  await assert.rejects(() => rec.decide({ input: 'x', questions: [] }), e => e.code === 'not_configured')
  assert.equal(waits.length, 1); assert.ok(waits[0] > 0 && waits[0] <= 50)
  assert.deepEqual(rec.take().map(c => c.error ?? null), [null, null, 'call_limit'])
})

test('graphChange: added, removed, changed and new log rows', () => {
  const before = { nodes: [{ id: 'a', label: 'A' }], snapshots: [], occurrences: [], edges: [], referenceEdges: [], membrainLog: [] }
  const after = { nodes: [{ id: 'a', label: 'A2' }, { id: 'b', label: 'B' }], snapshots: [], occurrences: [], edges: [], referenceEdges: [], membrainLog: [{ changeId: 'c1', kind: 'fact_note' }] }
  const diff = graphChange(before, after)
  assert.deepEqual(diff.added.nodes, ['b (B)']); assert.deepEqual(diff.changed.nodes, ['a']); assert.deepEqual(diff.log, [{ changeId: 'c1', kind: 'fact_note', snapshotId: null }]); assert.equal(diff.any, true)
})
