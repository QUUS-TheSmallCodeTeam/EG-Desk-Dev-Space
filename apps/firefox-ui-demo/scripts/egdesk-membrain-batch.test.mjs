import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main, parseArgs, buildClient, renderOntologySection } from './egdesk-membrain-batch.mjs'
import { ontologySummary, humanGraph, MEMBRAIN_FLAG_OPTIONS, MEMBRAIN_FLAGS_NOT_MODELED, BATCH_CLIENT_FLAGS, appLabel, graphChange, judgeAgainstLabel, membrainOptionsFromFlags, normalizeFlagName, openWorkingStore, parseFlagFile, parseFlagWords, readLabels, readTurns, recordingClient, repoRootOf, assertOutsideRepos, isRateLimited, stripUserWords, applyUserWords } from '../helper/egdesk-membrain-batch.mjs'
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
  assert.match(summary, /기대 라벨 2개\(판정한 턴만\) 중 맞음 1, 틀림 1 \(종류 틀림 1, 대상 틀림 0\)/)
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
  assert.ok(rowsOf(path.join(dir, 'o2')).some(row => row.status === 'not_judged' && row.reason === 'call_limit')) // L158b: a failed call is not 'no proposal'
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

// ---- L158b: rate limits, rpm, not_judged, rerun ----
const rateLimited = () => Object.assign(new Error('limit'), { code: 'rate_limited' })
const okAnswer = { answers: {}, usage: null }

test('retry: rate_limited twice then ok = retries 2 with waits 5s and 15s; retryAfterMs wins; a non-limit error is not retried', async () => {
  const waits = []; let n = 0
  const inner = { decide: async () => { if (++n <= 2) throw rateLimited(); return okAnswer } }
  const rec = recordingClient(inner, { sleep: async ms => { waits.push(ms) }, now: () => 0 })
  await rec.decide({ input: 'x', questions: [] })
  assert.deepEqual(waits, [5000, 15000]); assert.equal(n, 3)
  const [call] = rec.take(); assert.equal(call.retries, 2); assert.equal(call.error, undefined)
  const waits2 = []; let m = 0
  const given = { decide: async () => { if (++m === 1) throw Object.assign(rateLimited(), { retryAfterMs: 7300 }); return okAnswer } }
  await recordingClient(given, { sleep: async ms => { waits2.push(ms) }, now: () => 0 }).decide({ input: 'x', questions: [] })
  assert.deepEqual(waits2, [7300])
  let k = 0
  const other = recordingClient({ decide: async () => { k++; throw Object.assign(new Error('bad'), { code: 'invalid_key' }) } }, { sleep: async () => {}, now: () => 0 })
  await assert.rejects(() => other.decide({ input: 'x', questions: [] }))
  assert.equal(k, 1)
})

test('retry: three waits all failing leaves the call failed (rateLimited) after 4 sends; 429 / RESOURCE_EXHAUSTED wording counts too', async () => {
  const waits = []; let n = 0
  const rec = recordingClient({ decide: async () => { n++; throw Object.assign(new Error('RESOURCE_EXHAUSTED: quota'), { status: 429 }) } }, { sleep: async ms => { waits.push(ms) }, now: () => 0 })
  await assert.rejects(() => rec.decide({ input: 'x', questions: [] }))
  assert.equal(n, 4); assert.deepEqual(waits, [5000, 15000, 45000])
  const [call] = rec.take(); assert.equal(call.rateLimited, true); assert.equal(call.retries, 3)
  assert.equal(isRateLimited(new Error('Quota exceeded: RESOURCE_EXHAUSTED')), true); assert.equal(isRateLimited(Object.assign(new Error('x'), { code: 'timeout' })), false)
})

test('rpm: no more than n real sends in any 60 s (fake clock; retries count too); pause-ms still applies', async () => {
  let clock = 1_000_000; const sends = []
  const sleep = async ms => { clock += ms }
  const rec = recordingClient({ decide: async () => { sends.push(clock); return okAnswer } }, { rpm: 3, now: () => clock, sleep })
  for (let i = 0; i < 7; i++) await rec.decide({ input: 'x', questions: [] })
  for (const at of sends) assert.ok(sends.filter(other => other >= at && other < at + 60_000).length <= 3)
  assert.ok(sends[3] - sends[0] >= 60_000)
  const spaced = []; clock = 5_000_000
  const paused = recordingClient({ decide: async () => { spaced.push(clock); return okAnswer } }, { pauseMs: 500, rpm: 100, now: () => clock, sleep })
  await paused.decide({ input: 'x', questions: [] }); await paused.decide({ input: 'x', questions: [] })
  assert.ok(spaced[1] - spaced[0] >= 500)
})

test('not_judged: a turn whose call failed after the retries is left out of every count; judged turns keep theirs', async t => {
  const dir = tmp(t), out = path.join(dir, 'out')
  const turns = writeTurns(dir, [TURNS[0], { id: 'r6', text: '실패하는 문장' }])
  const labels = path.join(dir, 'labels.jsonl')
  fs.writeFileSync(labels, ['{"id":"r1","label":"complete","subject":"회사 서버"}', '{"id":"r6","label":"none"}'].join('\n') + '\n')
  const good = fakeClient()
  const client = { decide: async request => { if (String(request.input).includes('실패하는')) throw rateLimited(); return good.decide(request) } }
  const rec = out // the CLI wraps the client in recordingClient with the real 5/15/45 s waits; shorten them through the helper's constant
  const { runBatch, stubTextWriter } = await import('../helper/egdesk-membrain-batch.mjs')
  const working = openWorkingStore({ seed: 'full', seedGraph: JSON.parse(fs.readFileSync(path.join(HERE, '../overlay/resources/ontology/graph.json'), 'utf8')) })
  t.after(() => working.cleanup())
  const recorder = recordingClient(client, { sleep: async () => {}, now: () => 0 })
  const result = await runBatch({ turns: readTurns(fs.readFileSync(turns, 'utf8')), store: working.store, client: recorder, writeText: stubTextWriter(), labels: readLabels(fs.readFileSync(labels, 'utf8')) })
  const [a, b] = result.rows
  assert.equal(a.status, 'proposal'); assert.equal(b.status, 'not_judged'); assert.equal(b.reason, 'rate_limited'); assert.equal(b.label, 'none'); assert.equal(b.retries, 3); assert.equal(b.expected, undefined)
  assert.equal(result.summary.notJudged, 1); assert.equal(result.summary.judged, 1); assert.equal(result.summary.right, 1); assert.equal(result.summary.wrong, 0)
  assert.deepEqual(result.summary.byLabel, { complete: 1 })
  assert.equal(rec, out)
})

test('rerun: only not_judged / fallback / error turns are asked again; the rest is carried over unchanged; counts are recomputed; summary starts with the not-judged count', async t => {
  const dir = tmp(t)
  const turnsFile = writeTurns(dir, [TURNS[0], TURNS[1], { id: 'r7', text: '세 번째 문장' }])
  const labels = path.join(dir, 'labels.jsonl')
  fs.writeFileSync(labels, ['{"id":"r1","label":"complete","subject":"회사 서버"}', '{"id":"r2","label":"none"}', '{"id":"r7","label":"none"}'].join('\n') + '\n')
  const previous = path.join(dir, 'previous.jsonl')
  const kept = { id: 'r1', text: TURNS[0].user.text, mode: 'single', status: 'proposal', label: 'complete', kind: 'complete', title: '회사 서버 · 미래', confirmText: 'KEPT-AS-IS', calls: [] }
  const oldFallback = { id: 'r2', text: TURNS[1].text, mode: 'single', status: 'fallback', label: 'none', calls: [{ error: 'rate_limited' }], expected: { label: 'right', verdict: 'right' } }
  const oldNotJudged = { id: 'r7', text: '세 번째 문장', mode: 'single', status: 'not_judged', label: 'none', reason: 'rate_limited', calls: [] }
  fs.writeFileSync(previous, [kept, oldFallback, oldNotJudged].map(r => JSON.stringify(r)).join('\n') + '\n')
  const client = fakeClient(NOT_A_PLAN); const out = path.join(dir, 'out')
  const { code } = await run(['--turns', turnsFile, '--seed', 'full', '--labels', labels, '--rerun', previous, '--out', out], { clientOverride: client })
  assert.equal(code, 0)
  assert.equal(client.calls.length >= 2, true)
  assert.ok(client.calls.every(call => !String(call.input).includes('회사 서버를 서버 랙으로')))
  const rows = rowsOf(out)
  assert.deepEqual(rows.map(r => r.id), ['r1', 'r2', 'r7'])
  assert.equal(rows[0].confirmText, 'KEPT-AS-IS'); assert.equal(rows[0].expected.verdict, 'right')
  assert.equal(rows[1].status, 'none'); assert.equal(rows[2].status, 'none')
  const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8')
  assert.match(summary.split('\n')[2], /^- 판정 못함 0턴 \/ 전체 3턴/)
  assert.match(summary, /재실행: 2턴을 다시 돌렸고 1턴은 이전 결과를 그대로 가져옴/)
  assert.match(summary, /기대 라벨 3개\(판정한 턴만\) 중 맞음 3, 틀림 0/)
  const bad = await run(['--turns', turnsFile, '--seed', 'full', '--mode', 'replay', '--rerun', previous, '--out', path.join(dir, 'o2')], { clientOverride: client })
  assert.equal(bad.code, 2)
})

test('rpm option: default 20, parsed as a positive integer', () => {
  assert.equal(parseArgs(['--turns', 't', '--seed', 'full', '--out', 'o']).rpm, 20)
  assert.equal(parseArgs(['--turns', 't', '--seed', 'full', '--out', 'o', '--rpm', '5']).rpm, 5)
  assert.throws(() => parseArgs(['--turns', 't', '--seed', 'full', '--out', 'o', '--rpm', '0']), /positive integer/)
})

test('graphChange: added, removed, changed and new log rows', () => {
  const before = { nodes: [{ id: 'a', label: 'A' }], snapshots: [], occurrences: [], edges: [], referenceEdges: [], membrainLog: [] }
  const after = { nodes: [{ id: 'a', label: 'A2' }, { id: 'b', label: 'B' }], snapshots: [], occurrences: [], edges: [], referenceEdges: [], membrainLog: [{ changeId: 'c1', kind: 'fact_note' }] }
  const diff = graphChange(before, after)
  assert.deepEqual(diff.added.nodes, ['b (B)']); assert.deepEqual(diff.changed.nodes, ['a']); assert.deepEqual(diff.log, [{ changeId: 'c1', kind: 'fact_note', snapshotId: null }]); assert.equal(diff.any, true)
})

// ---- L180: the ontology a replay built ----
test('replay end: summary.md ends with the 쌓인 온톨로지 section and final-graph.json holds people\'s records only; the offline writer is marked', async t => {
  const dir = tmp(t), out = path.join(dir, 'out')
  const turns = writeTurns(dir, [TURNS[0], { id: 'r2', text: '서버 랙에 메모리 64GB를 달았어' }, { id: 'r3', text: '랙은 지하 창고에 있어' }])
  const { code } = await run(['--turns', turns, '--seed', 'system', '--mode', 'replay', '--apply', 'all', '--flags', 'FACTS=on,NEW_THING=on', '--out', out], { clientOverride: fakeClient({ plan: undefined }) })
  assert.equal(code, 0)
  const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8')
  const section = summary.slice(summary.indexOf('## 쌓인 온톨로지'))
  assert.ok(summary.indexOf('## 쌓인 온톨로지') > summary.indexOf('| id |'))
  assert.match(section, /오프라인 대용 글/)
  const graph = JSON.parse(fs.readFileSync(path.join(out, 'final-graph.json'), 'utf8'))
  const facts = graph.nodes.filter(n => n.type === 'fact')
  assert.ok(facts.length >= 1)
  for (const fact of facts) { assert.ok(section.includes(fact.value.slice(0, 20))); assert.ok(fact.about) }
  assert.match(section, /### 새로 생긴 대상/); assert.match(section, /### 사실/); assert.match(section, /### 스냅숏/)
  assert.doesNotMatch(section, /### 되돌린 것/)
  assert.equal(graph.nodes.some(n => n.layer === 'operation' && n.synthetic), false) // system layer left out
  assert.equal(graph.membrainLog.some(r => r.kind === 'seed_import'), false)
  assert.equal(graph.membrainLog.every(r => /^r\d$/.test(r.turn)), true)
  assert.doesNotMatch(summary, /—/)
  assert.equal(fs.existsSync(path.join(out, 'results.jsonl')), true)
})

test('replay end: --no-final-summary, single mode and dry leave summary.md and the out folder as before', async t => {
  const dir = tmp(t)
  const turns = writeTurns(dir, [TURNS[0]])
  for (const [name, argv] of [['off', ['--mode', 'replay', '--apply', 'all', '--no-final-summary']], ['single', []], ['dry', ['--mode', 'replay', '--apply', 'all', '--dry']]]) {
    const out = path.join(dir, name)
    await run(['--turns', turns, '--seed', 'full', ...argv, '--out', out], { clientOverride: fakeClient() })
    assert.doesNotMatch(fs.readFileSync(path.join(out, 'summary.md'), 'utf8'), /쌓인 온톨로지/, name)
    assert.equal(fs.existsSync(path.join(out, 'final-graph.json')), false, name)
  }
})

test('ontologySummary: new things with their first turn and fact count, facts with the source turn, snapshot states, and reverted changes', t => {
  const seedGraph = JSON.parse(fs.readFileSync(path.join(HERE, '../overlay/resources/ontology/graph.json'), 'utf8'))
  const work = openWorkingStore({ seed: 'system', seedGraph })
  t.after(() => work.cleanup())
  const before = work.store.readGraph()
  const turn = id => ({ conversationId: 'c', runId: `run-${id}`, answerId: `ans-${id}` })
  const made = work.store.applyFactNote({ newConcept: { label: 'A사 서버', body: '# A사 서버\n\nA사의 서버입니다.' }, label: 'A사 서버 · 사실', text: '렉에 들어 있다 '.repeat(20), provenance: { confirmationId: 'k1', turn: turn('t1') } })
  work.store.applyFactNote({ aboutConceptId: made.thingId, label: 'A사 서버 · 용도', text: '파일 보관용', provenance: { confirmationId: 'k2', turn: turn('t2') } })
  const created = work.store.applySnapshotCreate({ mode: 'present', subject: { newConcept: { label: 'B 시스템', body: '# B 시스템\n\n본문' } }, components: [{ key: 'c0', parentKey: null, relation: 'runs_on', kind: 'hardware', newConcept: { label: 'B 랙', body: '# B 랙\n\n본문' } }], body: '# x\n\n본문', provenance: { confirmationId: 'k3', turn: turn('t3') } })
  const undone = work.store.applyFactNote({ aboutConceptId: made.thingId, label: 'A사 서버 · 잘못', text: '틀린 말', provenance: { confirmationId: 'k4', turn: turn('t4') } })
  work.store.revertChange(undone.changeId, { provenance: { source: 'test' } })
  const found = ontologySummary(before, work.store.readGraph())
  assert.deepEqual(found.subjects.map(s => [s.label, s.turn, s.factCount]), [['A사 서버', 't1', 2], ['B 시스템', 't3', 0]]) // a component's concept is not a subject: it is listed in its snapshot
  assert.deepEqual(found.facts.map(f => [f.aboutLabel, f.name, f.turn]), [['A사 서버', 'A사 서버 · 사실', 't1'], ['A사 서버', 'A사 서버 · 용도', 't2']])
  assert.deepEqual(found.snapshots.map(s => [s.subjectLabel, s.state, s.components, s.turns]), [['B 시스템', 'present/observed', ['B 시스템', 'B 랙'], ['t3']]])
  assert.deepEqual(found.reverted.map(r => [r.changeId, r.kind, r.turn, r.title]), [[undone.changeId, 'fact_note', 't4', 'A사 서버']])
  assert.ok(created.changeId)
  const text = renderOntologySection(found, { stub: true })
  assert.match(text, /\| A사 서버 \(대용\) \| t1 \| 2 \|/)
  assert.match(text, /### 되돌린 것/); assert.match(text, /A사 서버 \(대용\) · 용도 \| 파일 보관용 \| t2/)
  assert.ok([...text.split('\n').find(l => l.includes('렉에 들어 있다'))].length < 260) // the fact text is cut at 120 characters
  assert.equal(humanGraph(before, work.store.readGraph()).membrainLog.find(r => r.changeId === undone.changeId).revertedAt !== undefined, true)
  assert.doesNotMatch(renderOntologySection(found, { stub: false }), /대용/)
})

// ---- --user-words (round m L192): invented texts only ----
const W_FILES = '# Files mentioned by the user:\n\n## 가짜.pdf: /tmp/fake/가짜.pdf\n(2 pages)\n\n## 두번째.png: /tmp/fake/b.png\n\n'
const W_IDE = '# Context from my IDE setup:\n\n## Active file: a.js\n\n## Open tabs:\n- a.js\n- b.js\n\n'
const W_DIFF = '# Diff comments:\n\n## User Comment 1: x.js:3\n지어낸 코멘트\n\n'
const W_ANNO = '# Response annotations:\n\n지어낸 안내 줄.\n<annotations>\n[{"a":"b"}]\n</annotations>\n\n'
const W_SEL = '# Selected text:\n\n## Selection 1\n선택 글\n\n'
test('user-words: each wrapper shape is cut and only the request part stays', () => {
  for (const head of [W_FILES, W_IDE, W_DIFF, W_ANNO, W_SEL, W_IDE + W_FILES, W_ANNO + W_FILES]) {
    assert.deepEqual(stripUserWords(head + '## My request for Codex:\n서버를 옮겼어\n둘째 줄'), { text: '서버를 옮겼어\n둘째 줄', changed: true, empty: false })
  }
  assert.equal(stripUserWords(W_FILES + '## My request:\n옮겼어').text, '옮겼어')
  assert.equal(stripUserWords('## My request for Codex: 한 줄로').text, '한 줄로')
  assert.equal(stripUserWords(W_ANNO + '## My request…').empty, true)
  // no request line: the wrapper sections are cut, a non-wrapper "# " part stays
  assert.deepEqual(stripUserWords(W_FILES + '# 단건 작업\n내 글'), { text: '# 단건 작업\n내 글', changed: true, empty: false })
})
test('user-words: a text with no wrapper is returned as it is (not even trimmed)', () => {
  const plain = '  서버를 옮겼어\n\n# 내 제목\n끝  '
  assert.deepEqual(stripUserWords(plain), { text: plain, changed: false, empty: false })
})
test('user-words: wrapper-only turns are marked, counted apart; prev text and the earlier-turn context get the same strip', () => {
  const turns = [
    { id: 'a', text: W_FILES + '## My request for Codex:\n서버를 옮겼어', conversation: 'c', prevText: W_IDE + '## My request for Codex:\n앞말' },
    { id: 'b', text: W_ANNO, conversation: 'c', prevText: null },
    { id: 'c', text: '그냥 글', conversation: 'c', prevText: null },
  ]
  const out = applyUserWords(turns)
  assert.equal(out.changed, 1); assert.equal(out.skipped, 1)
  assert.equal(out.turns[0].text, '서버를 옮겼어'); assert.equal(out.turns[0].prevText, '앞말')
  assert.equal(out.turns[1].wrapperOnly, true); assert.equal(out.turns[2].wrapperOnly, undefined)
  assert.equal(turns[0].text.startsWith('# Files'), true) // input not mutated
})
test('user-words CLI: skipped turn is wrapper_only (no call, not not_judged), summary says it, recent context holds the stripped text; off = identical bytes', async t => {
  const dir = tmp(t)
  const rows = [
    { id: 'u1', text: W_FILES + '## My request for Codex:\n서버를 옮겼어', conversation: 'c' },
    { id: 'u2', text: W_ANNO, conversation: 'c' },
    { id: 'u3', text: '서버 랙에 메모리 64GB를 달았어', conversation: 'c' },
  ]
  const turns = writeTurns(dir, rows)
  const seen = []
  const client = fakeClient(NOT_A_PLAN)
  const spy = { decide: async request => { seen.push(String(request.input ?? '')); return client.decide(request) } }
  const on = path.join(dir, 'on')
  const { code } = await run(['--turns', turns, '--seed', 'full', '--flags', 'RECENT_CONTEXT=on', '--user-words', '--out', on], { clientOverride: spy })
  assert.equal(code, 0)
  const got = rowsOf(on)
  assert.equal(got.find(r => r.id === 'u2').status, 'wrapper_only'); assert.deepEqual(got.find(r => r.id === 'u2').calls, [])
  assert.equal(got.find(r => r.id === 'u1').text, '서버를 옮겼어')
  const summary = fs.readFileSync(path.join(on, 'summary.md'), 'utf8')
  assert.match(summary, /--user-words 사용.*글이 바뀐 턴 1개/); assert.match(summary, /포장만 있어 판정하지 않은 턴 1개/); assert.match(summary, /wrapper_only 1/)
  assert.doesNotMatch(summary, /판정 못함 [1-9]/)
  assert.equal(seen.some(text => text.includes('Files mentioned') || text.includes('annotations')), false)
  // off: the same output as a run without the option (and no mention of it)
  const off1 = path.join(dir, 'off1'), off2 = path.join(dir, 'off2')
  const clean = writeTurns(dir, [{ id: 'k1', text: '서버를 옮겼어' }, { id: 'k2', text: W_ANNO + '## My request for Codex:\n안녕' }])
  await run(['--turns', clean, '--seed', 'full', '--out', off1], { clientOverride: fakeClient(NOT_A_PLAN) })
  await run(['--turns', clean, '--seed', 'full', '--out', off2], { clientOverride: fakeClient(NOT_A_PLAN) })
  for (const name of ['results.jsonl', 'summary.md']) {
    const a = fs.readFileSync(path.join(off1, name), 'utf8').replace(/"ms":\d+/g, '"ms":0'), b = fs.readFileSync(path.join(off2, name), 'utf8').replace(/"ms":\d+/g, '"ms":0')
    assert.equal(a, b)
  }
  assert.doesNotMatch(fs.readFileSync(path.join(off1, 'summary.md'), 'utf8'), /user-words|wrapper_only/)
  assert.equal(rowsOf(off1).find(r => r.id === 'k2').text.startsWith('# Response annotations'), true)
  assert.throws(() => parseArgs([]), /./)
  assert.equal(parseArgs(['--turns', 'x', '--out', 'y', '--seed', 'full']).userWords, undefined)
  assert.equal(parseArgs(['--turns', 'x', '--out', 'y', '--seed', 'full', '--user-words']).userWords, true)
})

// ---- L196: --stub-names ----
test('stub names: message mode takes @domain, quoted, Latin capitalised names in order; numbered (default) is the earlier output', async () => {
  const { stubTextWriter, namesFromMessage } = await import('../helper/egdesk-membrain-batch.mjs')
  assert.deepEqual(namesFromMessage('"오메가 센서"랑 Kappa Instruments와 @kappa.example.com 에서 왔어'), ['오메가 센서', 'Kappa Instruments', '@kappa.example.com'])
  assert.deepEqual(namesFromMessage('거래처는 Omega Sensors의 Park이고 The 담당'), ['Omega Sensors', 'Park'])
  assert.deepEqual(namesFromMessage("회사 '한빛 상사'는 안 쓴다. it's fine"), ['한빛 상사'])
  assert.deepEqual(namesFromMessage('그냥 서버 얘기야'), [])
  assert.deepEqual(namesFromMessage('Omega Sensors 그리고 omega sensors, Omega Sensors'), ['Omega Sensors'])
  const nameP = 'You maintain...\nReply with only the short name of the thing the fact is about (a company)...\n\n[the fact]\nKappa Instruments 담당자는 김씨야'
  const multiP = 'x\nNumber of things the person\'s message is about: 3.\nReply with only one JSON object: {"things":[{"name":"...","fact":"..."}]}.\n\n[the message]\n"한빛"과 Omega Sensors 방문했고 셋째는 모름'
  const createP = (extra = '') => `The person described a real thing of theirs. Record it.\nWrite the present state of a subject that is not in the knowledge base yet as ONE JSON\n\n[person's words]\n${extra}\n\n[concept list: id | name]\nA | Alpha Corp`
  const msg = stubTextWriter({ names: 'message' }), num = stubTextWriter()
  assert.equal(await msg({ prompt: nameP }), 'Kappa Instruments')
  assert.equal(await num({ prompt: nameP }), '새 대상 1')
  assert.deepEqual(JSON.parse(await msg({ prompt: multiP })).things.map(x => x.name), ['한빛', 'Omega Sensors', '대상 3'])
  assert.deepEqual(JSON.parse(await num({ prompt: multiP })).things.map(x => x.name), ['대상 1', '대상 2', '대상 3'])
  assert.equal(JSON.parse(await msg({ prompt: createP('Beta Labs 서버는 랙에 있다') })).subject, 'Beta Labs')
  assert.equal(JSON.parse(await msg({ prompt: createP('이름 없는 서버') })).subject, '새 대상 2') // the counter also counts the earlier create call, as before
  assert.equal(JSON.parse(await num({ prompt: createP('Beta Labs 서버') })).subject, '새 대상 2')
  // default and explicit numbered answer the same on the same prompts, whatever the words
  for (const p of [nameP, multiP, createP('Beta Labs'), 'plain']) assert.equal(await stubTextWriter()({ prompt: p }), await stubTextWriter({ names: 'numbered' })({ prompt: p }))
  assert.throws(() => stubTextWriter({ names: 'x' }))
})

test('stub names CLI: option parsed, only with the stub writer; message mode says so in summary.md; default output has no such line', async t => {
  assert.equal(parseArgs(['--turns', 'a', '--out', 'b', '--seed', 'full', '--stub-names', 'message']).stubNames, 'message')
  assert.equal(parseArgs(['--turns', 'a', '--out', 'b', '--seed', 'full']).stubNames, undefined)
  assert.throws(() => parseArgs(['--turns', 'a', '--out', 'b', '--seed', 'full', '--stub-names', 'x']), /numbered or message/)
  assert.throws(() => parseArgs(['--turns', 'a', '--out', 'b', '--seed', 'full', '--writer', 'w.mjs', '--stub-names', 'message']), /stub writer/)
  const dir = tmp(t)
  const turns = writeTurns(dir, [TURNS[0]])
  const sums = {}
  for (const mode of ['message', null]) {
    const out = path.join(dir, `out-${mode ?? 'default'}`)
    const r = await run(['--turns', turns, '--out', out, '--seed', 'full', '--mode', 'replay', '--apply', 'all', ...(mode ? ['--stub-names', mode] : [])], { clientOverride: fakeClient() })
    assert.equal(r.code, 0, r.err.join('\n'))
    sums[mode ?? 'default'] = fs.readFileSync(path.join(out, 'summary.md'), 'utf8')
  }
  assert.match(sums.message, /대용 이름은 메시지에서 딴 것/)
  assert.doesNotMatch(sums.default, /대용 이름은 메시지에서 딴 것/)
})
