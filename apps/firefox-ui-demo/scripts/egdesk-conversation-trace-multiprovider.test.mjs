import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { matchAntigravityReceipts } from '../../../plugins/egdesk-dev-wiki/src/antigravity-trace.mjs'
import { promptDigest } from '../../../plugins/egdesk-dev-wiki/src/prompt-trace.mjs'
import { capabilityWorkspace, planCapabilityChange } from '../helper/egdesk-ontology-capabilities.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { conversationMoments } from '../overlay/resources/surface/EGDeskSurfaceConversationTrace.mjs'
import { renderWikiConversationSnapshot } from './egdesk-ontology-reader-export.mjs'

const base = Date.parse('2026-12-20T01:02:03.000Z')
const iso = ms => new Date(ms).toISOString()
const at = ms => iso(base + ms)
const stages = { route: 'local', pick_s1: 'none', pick_s2: 'none', classify_turn: 'none' }
const providers = [[undefined, 'Codex'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['claude', 'Claude Code']]

// Clocks are offsets from one whole second. Codex submits after preparing.
// Antigravity and Claude Code record the input first. Only Antigravity
// reports whole seconds.
const row = ([submit, begin, prepared, received], extra) => ({ status: 'matched', at: at(begin), preparedAt: at(prepared),
  ...stages, selected: 1, included: 1, submittedAt: at(submit), receivedAt: at(received), ...extra })
const codexRow = (ms = 0, extra) => row([ms + 20, ms, ms + 10, ms + 30], extra)
const host = ms => ms % 1000 ? iso(ms) : iso(ms).slice(0, 19) + 'Z'
const agyClocks = ([submit, begin, prepared, received], extra) => row([submit, begin, prepared, received],
  { submittedAt: host(base + submit), receivedAt: host(base + received), ...extra })
const agyRow = (ms = 0, extra) => agyClocks([ms, ms + 400, ms + 450, ms], { hookReceipt: true, ...extra })
const claudeRow = (ms = 0, extra) => row([ms, ms + 400, ms + 450, ms + 460], { hookReceipt: true, ...extra })
const rowOf = { antigravity: agyRow, claude: claudeRow }
const trace = (provider, ...entries) => ({ status: 'available', hostAvailable: true, trimmed: false, entries,
  ...(provider ? { provider } : {}) })
const kept = (provider, entry) => conversationMoments(trace(provider, entry)).entries.length === 1

// Ask the real matcher about one input and one injected message for each
// row, given from the oldest to the newest.
const session = 'fixture-agy', scope = 'e'.repeat(64)
const digest = (kind, value) => promptDigest(scope, session, kind, value)
function matched(...asked) {
  const steps = asked.flatMap(({ submittedAt, receivedAt }, i) => [
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', step_index: 2 * i, created_at: submittedAt, content: '<USER_REQUEST>질문</USER_REQUEST>' },
    { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', step_index: 2 * i + 1, created_at: receivedAt,
      content: '<SYSTEM_MESSAGE>\n[Hook: PreInvocation]\n안내\n</SYSTEM_MESSAGE>' },
  ])
  return matchAntigravityReceipts({ sessionId: session, scope, now: base + 86_400_000,
    transcript: steps.map(step => JSON.stringify({ status: 'DONE', ...step }) + '\n').join(''),
    traces: asked.map(({ at, preparedAt }, i) => ({ serial: i + 1, at, preparedAt, ...stages, selected: 1, included: 1,
      turnHash: digest('turn', 'PreInvocation:' + (2 * i + 1)), promptHash: digest('prompt', '질문'), textHash: digest('context', '안내'),
      editions: [{ pageHash: 'a'.repeat(64), editionHash: 'b'.repeat(64), rev: 1, stale: false }] })) })
}

test('실제 Antigravity 대조가 인정한 수신은 모두 남고 인정하지 않은 시각은 같은 자리에서 걸러진다', () => {
  const counts = { matched: 0, prepared: 0 }
  for (const submit of [-1000, 0, 1, 400, 999, 1000]) for (const begin of [0, 1, 400, 999]) for (const work of [0, 1, 599, 1000])
    for (const received of [-1000, -1, 0, 1, 400, 999, 1000, 1400, 2000, 598_999, 599_000, 600_000, 600_001, 601_000]) {
      const clocks = [submit, begin, begin + work, received]
      // The same instant as a whole second and with its milliseconds.
      for (const asked of [agyClocks(clocks), row(clocks)]) {
        const [entry] = matched(asked)
        counts[entry.status]++
        assert.equal(kept('antigravity', asked), entry.status === 'matched', asked.submittedAt + ' ' + clocks.join(' ') + ' ' + asked.receivedAt)
        if (entry.status !== 'matched') continue
        assert.deepEqual([entry.submittedAt, entry.receivedAt], [asked.submittedAt, asked.receivedAt])
        const [moment] = conversationMoments(trace('antigravity', entry)).entries
        assert.deepEqual([moment.submit, moment.at, moment.prepared, moment.received, moment.hookReceipt, moment.editions],
          clocks.map(ms => base + ms).concat(true, [[{ rev: 1, stale: false }]]))
      }
    }
  assert.ok(counts.matched > 300 && counts.prepared > 300, JSON.stringify(counts))
})

test('Antigravity에서도 순서가 뒤집히거나 10분을 넘거나 형식이 깨진 시각은 남기지 않는다', () => {
  assert.ok(kept('antigravity', agyRow()))
  for (const [label, clocks] of [
    ['훅이 시작된 뒤의 입력', [401, 400, 450, 1000]], ['훅보다 다음 초의 입력', [1000, 400, 450, 1000]],
    ['준비보다 앞선 정밀한 수신', [0, 400, 450, 449]], ['준비보다 이전 초의 수신', [0, 400, 1000, 0]],
    ['입력보다 이전 초의 수신', [0, 400, 450, -1000]], ['시작보다 앞선 준비', [0, 450, 400, 1000]],
    ['10분을 넘긴 수신', [0, 400, 450, 600_001]], ['하루 뒤의 수신', [0, 400, 450, 86_400_000]],
    ['하루 전의 입력', [-86_400_000, 400, 450, 1000]],
  ]) assert.equal(kept('antigravity', agyClocks(clocks)), false, label)
  // '03Z' covers the whole second. '03.000Z' is the instant before the hook.
  assert.equal(kept('antigravity', agyRow(0, { receivedAt: at(0) })), false)
  assert.ok(kept('antigravity', agyRow(0, { submittedAt: at(0) })))
  for (const change of [{ submittedAt: '2026-12-20 01:02:03Z' }, { submittedAt: '2026-12-20T01:02:03.0Z' }, { receivedAt: '2026-12-20T01:02:030' },
    { receivedAt: '2026-02-30T01:02:03Z' }, { receivedAt: 'time-canary' }, { submittedAt: undefined }, { receivedAt: base }, { preparedAt: null },
    { at: host(base) }, { preparedAt: host(base + 1000), receivedAt: host(base + 1000) }]) {
    assert.equal(kept('antigravity', agyRow(0, change)), false, JSON.stringify(change))
  }
})

test('Codex는 준비가 끝난 뒤의 제출만 인정하고 제공자 없는 기존 기록을 똑같이 읽는다', () => {
  for (const provider of [undefined, 'codex']) {
    assert.ok(kept(provider, codexRow()))
    assert.ok(kept(provider, row([10, 0, 10, 10])))
    assert.ok(kept(provider, row([20, 0, 10, 700_000])))
    // Neither the truncated second nor the earlier input of Antigravity.
    for (const clocks of [[9, 0, 10, 30], [20, 0, 10, 19], [0, 400, 450, 0], [0, 400, 450, 1000], [1000, 400, 450, 0]])
      assert.equal(kept(provider, row(clocks)), false, provider + ' ' + clocks.join(' '))
    assert.equal(kept(provider, agyRow()), false)
    assert.equal(kept(provider, claudeRow()), false)
    // A clock without its milliseconds is not one of theirs either.
    assert.ok(kept(provider, row([1000, 0, 10, 1000])))
    for (const change of [{ submittedAt: host(base + 1000) }, { receivedAt: host(base + 1000) }])
      assert.equal(kept(provider, row([1000, 0, 10, 1000], change)), false)
  }
  const entries = [codexRow(5000, { citedAt: at(5040), requestedAt: at(5050), requestKind: 'read', returnedAt: at(5060) }),
    codexRow(3000, { following: { replyAt: at(3040) } }), { status: 'prepared', at: at(1000), preparedAt: at(1010), ...stages, selected: 1, included: 0 }]
  const legacy = conversationMoments(trace(undefined, ...entries))
  assert.equal(Object.hasOwn(legacy, 'provider'), false)
  assert.deepEqual(conversationMoments(trace('codex', ...entries)), { provider: 'codex', ...legacy })
  assert.deepEqual([legacy.entries.length, legacy.entries[0].output, legacy.entries[1].following], [3, base + 5060, { reply: base + 3040 }])
})

test('Claude Code는 밀리초까지 입력, 훅, 준비, 수신 순서이고 10분 안인 기록만 남긴다', () => {
  const counts = { kept: 0, dropped: 0 }
  for (const submit of [-1000, 0, 1, 400, 401, 1000]) for (const begin of [0, 1, 400]) for (const work of [-1, 0, 1, 50])
    for (const received of [-1, 0, 1, 399, 400, 401, 450, 451, 1000, 599_000, 599_001, 600_000, 600_001, 601_000]) {
      const clocks = [submit, begin, begin + work, received]
      const inOrder = submit <= begin && work >= 0 && begin + work <= received && received - submit <= 600_000
      counts[inOrder ? 'kept' : 'dropped']++
      const { entries } = conversationMoments(trace('claude', row(clocks, { hookReceipt: true })))
      assert.deepEqual(entries.map(e => [e.submit, e.at, e.prepared, e.received, e.hookReceipt]),
        inOrder ? [clocks.map(ms => base + ms).concat(true)] : [], clocks.join(' '))
    }
  assert.ok(counts.kept > 200 && counts.dropped > 200, JSON.stringify(counts))
  // The order in which Codex submits is not the order of this host.
  assert.equal(kept('claude', codexRow()), false)
})

test('Claude Code에서는 초 단위 시각과 형식이 깨진 시각을 밀리초로 올려 읽지 않는다', () => {
  // On whole seconds the clocks are in order, so only their form differs.
  const clocks = [0, 1000, 2000, 3000]
  assert.ok(kept('claude', row(clocks)))
  assert.ok(kept('antigravity', agyClocks(clocks)))
  for (const [i, key] of ['submittedAt', 'at', 'preparedAt', 'receivedAt'].entries()) {
    const ms = base + clocks[i]
    for (const value of [host(ms), host(ms).replace('T', ' '), iso(ms).replace('.000Z', '.0Z'), iso(ms).replace('Z', '+00:00'), ms, null, undefined, 'time-canary'])
      assert.equal(kept('claude', row(clocks, { [key]: value })), false, key + ' ' + value)
  }
  assert.equal(kept('claude', agyClocks(clocks)), false)
})

test('수신까지만 대조한 사본은 답변, 인용, 도구와 지시 저장을 입력에 있어도 싣지 않는다', () => {
  const forged = { citedAt: at(2000), requestedAt: at(2000), requestKind: 'shell', returnedAt: at(3000),
    following: { replyAt: at(2000) }, saved: { at: at(420), tier: 'fast' } }
  const { citedAt, requestedAt, requestKind, returnedAt, saved, ...sequence } = forged
  for (const [provider, make] of Object.entries(rowOf)) {
    const clean = conversationMoments(trace(provider, make()))
    assert.equal(clean.entries.length, 1)
    for (const extra of [forged, sequence, { saved }, { following: { requestedAt: at(2000), requestKind: 'read', returnedAt: at(3000) } },
      { following: { nextSubmittedAt: at(60_000) } }])
      assert.deepEqual(conversationMoments(trace(provider, make(0, extra))), clean, provider + ' ' + JSON.stringify(extra))
  }
  // A following question exists here, so the link would be consistent.
  const pair = extra => conversationMoments(trace('claude', claudeRow(60_000), claudeRow(0, extra)))
  assert.deepEqual(pair({ following: { nextSubmittedAt: at(60_000) } }), pair())
})

test('초가 잘린 제출 시각이 앞서 준비만 한 질문과의 순서를 뒤집지 않는다', () => {
  const waiting = { status: 'prepared', at: at(200), preparedAt: at(250), ...stages, selected: 1, included: 1 }
  for (const [provider, make] of Object.entries(rowOf)) {
    const { entries } = conversationMoments(trace(provider, make(), waiting))
    assert.deepEqual(entries.map(e => e.status), ['matched', 'prepared'], provider)
  }
})

const edition = target => [{ rev: 1, stale: false,
  ...(target && { prior: { submittedAt: target.submittedAt, receivedAt: target.receivedAt, slot: 1 } }) }]
const priorsIn = (provider, ...entries) => conversationMoments(trace(provider, ...entries)).entries.map(e => e.editions[0].prior)
const priors = (...entries) => priorsIn('antigravity', ...entries)

test('앞선 판 연결은 자기 자신이나 더 새로운 질문으로 향하지 않는다', () => {
  // The reported second starts before this very question was submitted.
  const self = agyClocks([450, 500, 700, 0], { hookReceipt: true })
  assert.deepEqual(priors({ ...self, editions: edition(self) }), [undefined])
  // The newer question reports the same second and an earlier start.
  const newer = agyClocks([0, 650, 700, 0], { hookReceipt: true, editions: edition() })
  const older = agyClocks([450, 460, 470, 480], { hookReceipt: true, editions: edition(newer) })
  assert.deepEqual(priors(newer, older), [undefined, undefined])
  assert.deepEqual(priors(older, newer), [undefined, undefined])
  for (const ms of [0, 60_000]) {
    const target = agyRow(60_000, { editions: edition() })
    assert.deepEqual(priors(target, agyRow(ms, { editions: edition(target) })).filter(Boolean), [])
  }
})

test('앞선 판 연결은 적힌 정밀도까지 같은 수신이 다음 질문보다 먼저 끝났을 때만 남는다', () => {
  const link = (receivedAt, submittedAt, claimed = receivedAt) => {
    const earlier = row([-1000, -600, -100, 0], { hookReceipt: true, receivedAt, editions: edition() })
    const later = row([0, 1100, 1200, 1300], { hookReceipt: true, submittedAt, editions: edition({ ...earlier, receivedAt: claimed }) })
    const [prior, none] = priors(later, earlier)
    assert.equal(none, undefined)
    if (prior) assert.deepEqual(prior, { index: 1, slot: 0 })
    return !!prior
  }
  const whole = host(base)
  assert.equal(link(whole, at(450)), false)
  assert.equal(link(at(0), at(450)), true)
  assert.equal(link(whole, host(base + 1000)), true)
  assert.equal(link(at(449), at(450)), true)
  assert.equal(link(at(450), at(450)), false)
  // The link must name the receipt as it was reported.
  assert.equal(link(whole, at(1000), at(0)), false)
  assert.equal(link(at(0), at(1000), whole), false)
})

test('Claude Code의 앞선 판 연결은 다음 질문보다 1밀리초라도 먼저 끝난 더 오래된 수신으로만 향한다', () => {
  const link = (received, submitted, change = {}) => {
    const earlier = row([-1000, -600, -100, received], { hookReceipt: true, editions: edition() })
    const later = row([submitted, 1100, 1200, 1300], { hookReceipt: true, editions: edition({ ...earlier, ...change }) })
    const [prior, none] = priorsIn('claude', later, earlier)
    assert.equal(none, undefined)
    if (prior) assert.deepEqual(prior, { index: 1, slot: 0 })
    return !!prior
  }
  assert.equal(link(449, 450), true)
  assert.equal(link(450, 450), false)
  assert.equal(link(451, 450), false)
  // The link must name the receipt exactly, in this host's own precision.
  assert.equal(link(0, 450, { receivedAt: at(1) }), false)
  assert.equal(link(0, 450, { submittedAt: at(-999) }), false)
  assert.equal(link(0, 1000, { receivedAt: host(base) }), false)
  assert.equal(link(0, 1000, { submittedAt: host(base - 1000) }), false)

  const linked = (ms, target) => claudeRow(ms, { editions: edition(target) })
  // Itself, a newer question, and one that shares its submission clock.
  assert.deepEqual(priorsIn('claude', linked(0, claudeRow())), [undefined])
  assert.deepEqual(priorsIn('claude', linked(60_000), linked(0, claudeRow(60_000))), [undefined, undefined])
  assert.deepEqual(priorsIn('claude', linked(60_000, claudeRow(60_000)), linked(60_000)), [undefined, undefined])
  // A receipt that is older but not in this copy leaves no link behind.
  assert.deepEqual(priorsIn('claude', linked(60_000, claudeRow(-60_000)), linked(0)), [undefined, undefined])
  assert.deepEqual(priorsIn('claude', linked(60_000, claudeRow()), linked(0)), [{ index: 1, slot: 0 }, undefined])
})

test('실제 Antigravity 대조가 이은 앞선 판은 그대로 남고 잇지 않은 판은 읽는 쪽도 잇지 않는다', () => {
  const counts = { linked: 0, withheld: 0 }
  for (const prepared of [200, 700, 999]) for (const received of [0, 200, 700, 999, 1000]) for (const submit of [0, 201, 450, 701, 1000, 1001, 2000])
    for (const form of [agyClocks, row]) for (const next of [agyClocks, row]) {
      const asked = [form([0, 100, prepared, received]), next([submit, 2100, 2200, 2300])]
      const entries = matched(...asked)
      if (entries.some(entry => entry.status !== 'matched')) continue
      const claim = entries[0].editions[0].prior
      counts[claim ? 'linked' : 'withheld']++
      assert.deepEqual(priors(...entries), [claim && { index: 1, slot: 0 }, undefined])
      const { submittedAt, receivedAt } = entries[1]
      const end = Date.parse(receivedAt) + (receivedAt.length === 20 ? 999 : 0)
      const certain = Math.max(Date.parse(entries[1].preparedAt), end) < Date.parse(entries[0].submittedAt)
      assert.equal(!!claim, certain, JSON.stringify(asked))
      if (certain) continue
      // Even a forged link cannot restore the withheld one.
      entries[0].editions[0].prior = { submittedAt, receivedAt, slot: 1 }
      assert.deepEqual(priors(...entries), [undefined, undefined])
    }
  assert.ok(counts.linked > 30 && counts.withheld > 30, JSON.stringify(counts))
})

class Element {
  constructor(tag) {
    Object.assign(this, { tag, children: [], dataset: {}, attrs: {}, listeners: {} })
    this.style = { setProperty(name, value) { this[name] = value } }
  }
  append(...items) { this.children.push(...items) }
  appendChild(node) { this.append(node); return node }
  setAttribute(key, value) { this.attrs[key] = String(value) }
  removeAttribute(key) { delete this.attrs[key] }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler) }
  focus() { this.focused = true }
  getBoundingClientRect() { return { left: 0, top: 0, width: 720, height: 340, right: 720, bottom: 340 } }
  set textContent(text) { this.children = text ? [text] : [] }
  get textContent() { return this.children.map(n => n.textContent ?? n).join('') }
  fire(type, init = {}) {
    for (const handler of this.listeners[type] ?? []) handler({ type, target: this, preventDefault() {}, stopPropagation() {}, ...init })
  }
}

// One public observation is enough for the reader next to the conversation.
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'conversation-trace-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'checkout'), profiles = path.join(dir, 'profiles'), profile = 'b'.repeat(64)
  for (const folder of [root, path.join(profiles, profile)]) mkdirSync(folder, { recursive: true, mode: 0o700 })
  const workspace = capabilityWorkspace(root), dbPath = path.join(profiles, profile, 'ontology.sqlite')
  const graph = { schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], wikiWorkspaces: [workspace] }
  const plan = planCapabilityChange(graph, { provider: 'nodejs', target: 'node', feature: 'runtime', version: '24.7.3',
    environment: 'session', aspect: 'presence', kind: 'observation', source: 'runtime', layer: 'virtual', state: 'yes',
    timeSlice: 'present', sourceHash: 'd'.repeat(64), at: at(-3_600_000) }, workspace)
  for (const { collection, record } of plan.added) graph[collection].push(record)
  const store = openOntologyStore({ dbPath })
  try { store.importGraph(graph) } finally { store.close() }
  const env = { EGDESK_DEV_WIKI_READER_ROOT: root, EGDESK_DEV_WIKI_ONTOLOGY_DIR: profiles, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile }
  return { dir, dbPath, render: value => renderWikiConversationSnapshot({ env, trace: value }) }
}

// Run the script inside the saved file, without a host or a network.
function open(html) {
  const [, script] = html.match(/<script>([\s\S]*?)<\/script>/)
  const main = new Element('main'), body = new Element('body')
  body.append(main)
  runInNewContext(script, { document: { body, querySelector: name => name === 'main' ? main : null,
    createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag) } }, { timeout: 2000 })
  const walk = node => node instanceof Element ? [node, ...node.children.flatMap(walk)] : []
  const all = name => walk(body).filter(n => n.dataset.testid === 'ontology-reader-conversation' + (name && '-' + name))
  const one = name => {
    const found = all(name)
    assert.equal(found.length, 1, name)
    return found[0]
  }
  const text = name => one(name).textContent
  const stop = i => all('stop').find(n => n.dataset.position === String(i))
  return { all, one, text, stop, select: i => stop(i).fire('click', { detail: 0 }), everything: () => body.textContent }
}

test('네 가지 전달과 빈 기록의 문구가 제공자 이름을 그대로 따른다', t => {
  const f = fixture(t)
  for (const [provider, name] of providers) {
    const make = rowOf[provider] ?? codexRow
    const cases = [
      [make(0, { hookReceipt: true, included: 1 }), name + ' 훅으로 위키 글 1쪽이 들어왔어요.'],
      [make(0, { hookReceipt: true, included: 0 }), name + ' 훅으로 위키 안내만 들어왔어요.'],
      [make(0, { hookReceipt: false }), name + ' 대화에 위키 1쪽이 들어왔어요. 답변에 반영했는지는 몰라요.'],
      [make(0, { hookReceipt: false, included: 0 }), name + ' 대화에 안내가 들어왔어요. 첨부된 위키 글은 없어요.'],
    ]
    for (const [entry, words] of cases) {
      const view = open(f.render(trace(provider, entry)))
      assert.equal(view.text('question'), name + '에 전달됐어요')
      view.select(3)
      assert.equal(view.text('detail'), words)
      for (const [, other] of providers) if (other !== name) assert.ok(!view.everything().includes(other), name + ' 사본에 ' + other)
    }
    const direct = open(f.render(trace(provider, { status: 'host', submittedAt: at(0), receivedAt: at(1000), visiblePages: 1 })))
    direct.select(1)
    assert.equal(direct.text('detail'), '이 질문을 ' + name + '에 제출했어요.')
    const empty = open(f.render(trace(provider)))
    assert.equal(empty.text('question'), '이 대화의 ' + name + ' 질문')
  }
  // An unknown host is refused, never presented as Codex.
  for (const provider of ['openai', '', null, 'Codex', 'toString', ['codex']])
    assert.throws(() => f.render({ ...trace(undefined, codexRow()), provider }))
})

test('호스트 기록을 열지 못한 사실을 일부만 읽었다는 말보다 먼저 알린다', t => {
  const f = fixture(t)
  const waiting = { status: 'prepared', at: at(0), preparedAt: at(10), ...stages, selected: 1, included: 1 }
  const notes = ['호스트 기록을 열지 못했어요.', '대화 기록의 일부만 확인했어요.', '원문은 포함하지 않았어요.']
  for (const [provider] of providers) for (const [hostAvailable, trimmed, expected] of [[false, true, 0], [false, false, 0], [true, true, 1], [true, false, 2]]) {
    const words = open(f.render({ ...trace(provider, waiting), hostAvailable, trimmed })).text('evidence')
    assert.deepEqual(notes.map(note => words.includes(note)), notes.map((_, i) => i === expected))
  }
})

test('Antigravity 대화를 내보낸 HTML은 이 대화 탭에서 수신을 보이고 앞선 판으로 갔다가 돌아온다', t => {
  const f = fixture(t)
  const bytes = readFileSync(f.dbPath)
  const older = agyRow(0, { selected: 2, included: 2, editions: [{ rev: 1, stale: false }, { rev: 4, stale: true }] })
  const between = agyRow(60_000, { hookReceipt: undefined })
  const prior = { submittedAt: older.submittedAt, receivedAt: older.receivedAt, slot: 2 }
  const latest = agyRow(120_000, { editions: [{ rev: 5, stale: false, prior }] })
  const canary = { sessionId: 'session-canary', path: f.dir, token: 'token-canary', prompt: '</script><script>leak()</script>' }
  const html = f.render({ ...trace('antigravity', latest, between, older), ...canary,
    entries: [latest, between, older].map(entry => ({ ...entry, ...canary })) })
  assert.ok(html === f.render(trace('antigravity', latest, between, older)))
  for (const value of ['canary', f.dir, 'leak()']) assert.ok(!html.includes(value))
  assert.ok(html.includes("default-src 'none'") && html.match(/<script>/g).length === 1)
  assert.deepEqual(readFileSync(f.dbPath), bytes)

  const view = open(html)
  assert.equal(view.text('tab'), '이 대화')
  assert.equal(view.one('tab').attrs['aria-pressed'], 'true')
  assert.equal(view.text('index'), '1 / 3')
  assert.equal(view.text('question'), 'Antigravity에 전달됐어요')
  // This fixture has no composed workspace before the question.
  assert.deepEqual(view.all('stop').map(n => n.dataset.known), ['false', 'true', 'true', 'true', 'false', 'false', 'false'])
  // The receipt reports only its second, which began before the question.
  assert.match(view.stop(3).textContent, /1초 이내$/)
  assert.doesNotMatch(view.stop(3).textContent, / 전$/)
  assert.match(view.text('evidence'), /초 단위로만.*수신까지만 대조해요\. 답변과 도구 사용은 확인하지 않아요/)
  assert.doesNotMatch(view.text('evidence'), /첫 도구 출력까지 확인/)
  for (const i of [4, 5, 6]) {
    view.select(i)
    assert.match(view.text('detail'), /대조하지 않아요/)
  }

  view.select(3)
  assert.equal(view.text('edition-name'), '5판')
  assert.equal(view.text('edition-hop'), '앞서 4판 · 10:02:03')
  view.one('edition').fire('click')
  assert.equal(view.text('index'), '3 / 3')
  const [first, second] = view.all('edition')
  assert.deepEqual([first.textContent, first.tag, second.tag, second.focused], ['1번째 글 · 1판', 'div', 'button', true])
  assert.match(second.textContent, /^2번째 글 · 4판10:04:03로 돌아가기받을 때 원문 변경·누락 표시가 있었어요\.$/)
  second.fire('click')
  assert.equal(view.text('index'), '1 / 3')
  assert.equal(view.text('edition-name'), '5판')
})

test('Claude Code 대화를 내보낸 HTML은 네 시각을 밀리초로 보이고 수신 뒤는 대조하지 않았다고 적는다', t => {
  const f = fixture(t)
  const older = claudeRow(0, { editions: [{ rev: 4, stale: true }] })
  const prior = { submittedAt: older.submittedAt, receivedAt: older.receivedAt, slot: 1 }
  const latest = claudeRow(120_000, { editions: [{ rev: 5, stale: false, prior }] })
  const claims = { following: { replyAt: at(121_000), requestedAt: at(121_500), requestKind: 'shell', returnedAt: at(122_000) },
    saved: { at: at(120_420), tier: 'fast' }, sessionId: 'session-canary', path: f.dir, prompt: 'prompt-canary' }
  const html = f.render(trace('claude', { ...latest, ...claims }, older))
  assert.ok(html === f.render(trace('claude', latest, older)))
  for (const value of ['canary', f.dir]) assert.ok(!html.includes(value))

  const view = open(html)
  assert.equal(view.text('question'), 'Claude Code에 전달됐어요')
  assert.deepEqual(view.all('stop').map(n => n.dataset.known), ['false', 'true', 'true', 'true', 'false', 'false', 'false'])
  assert.match(view.text('evidence'), /질문과 훅 안내의 수신까지만 대조해요\. 답변과 도구 사용은 확인하지 않아요/)
  assert.doesNotMatch(view.text('evidence'), /초 단위로만|첫 도구 출력까지 확인/)
  for (const [i, words] of [[4, '답변의 위키 인용은'], [5, '도구 요청은'], [6, '도구 출력은']]) {
    view.select(i)
    assert.equal(view.text('detail'), 'Claude Code ' + words + ' 대조하지 않아요.')
  }
  view.select(3)
  assert.equal(view.text('edition-name'), '5판')
  view.one('edition').fire('click')
  assert.equal(view.text('index'), '2 / 2')
  assert.doesNotMatch(view.everything(), /Codex|Antigravity/)
})
