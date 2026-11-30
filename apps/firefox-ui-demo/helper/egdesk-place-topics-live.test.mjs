import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import * as P from './egdesk-place-topics.mjs'
import * as Screen from '../overlay/resources/EGDeskPlaceTopics.sys.mjs'

const T0 = Date.UTC(2026, 10, 30, 9)
const PICKS = P.placeTopicPicks([{ id: 'ontology:server', title: '서버', timeSlice: 'present' }])
const body = title => ({ schema: 'egdesk.board.v1', agenda: { title, topics: [] }, cards: [], notes: '' })

function rig() {
  const dataDir = createPrivateQaTempDirectory('egdesk-place-topics-live-')
  const store = openDeskStore({ dataDir, ownerScope: 'local-desktop-v1', now: () => T0, utcOffsetMinutes: 0 })
  return { store, done() { try { store.close() } catch {} rmSync(dataDir, { recursive: true, force: true }) } }
}

test('refresh signal: only run.completed with the flag on; stale marks every entry and flags in-flight reads', () => {
  assert.equal(Screen.shouldRefreshTopics(true, 'run.completed'), true)
  for (const [flag, name] of [[false, 'run.completed'], [undefined, 'run.completed'], ['on', 'run.completed'], [true, 'run.started'], [true, 'run.updated'], [true, undefined]]) assert.equal(Screen.shouldRefreshTopics(flag, name), false)
  const cache = new Map([['a', { at: 5, pending: false, topics: [] }], ['b', { at: 9, pending: true, topics: [] }]])
  assert.equal(Screen.markTopicsStale(cache), 2)
  assert.deepEqual([cache.get('a').at, cache.get('a').again, cache.get('b').at, cache.get('b').again], [0, undefined, 0, true])
  assert.equal(Screen.markTopicsStale(null), 0)
})

test('purge removes the Board topics in the same transaction; trash and restore keep them; unrelated Boards stay', () => {
  const { store, done } = rig()
  try {
    for (const id of ['it', 'other']) { store.saveBoard(id, { body: body(id), expectedRevision: null }); store.recordPlaceTopics(id, PICKS, { turnId: 't1', at: T0 }) }
    const trash = store.boardAgentAskLifecycle('it', 'trash', null)
    assert.equal(store.placeTopics('it').length, 1)
    const restore = store.boardAgentAskLifecycle('it', 'restore', trash.version)
    assert.equal(store.placeTopics('it').length, 1)
    const trash2 = store.boardAgentAskLifecycle('it', 'trash', restore.version)
    store.boardAgentAskLifecycle('it', 'purge', trash2.version)
    assert.deepEqual(store.placeTopics('it'), [])
    assert.equal(store.placeTopics('other').length, 1)
  } finally { done() }
})

test('a failed purge (stale version) leaves the topics', () => {
  const { store, done } = rig()
  try {
    store.saveBoard('it', { body: body('it'), expectedRevision: null }); store.recordPlaceTopics('it', PICKS, { turnId: 't1', at: T0 })
    store.boardAgentAskLifecycle('it', 'trash', null)
    assert.throws(() => store.boardAgentAskLifecycle('it', 'purge', 'wrong'), { code: 'BOARD_AGENT_ASK_LIFECYCLE_CONFLICT' })
    assert.equal(store.placeTopics('it').length, 1)
  } finally { done() }
})

test('flag off writes no topics, so purge changes nothing beyond what it did before (no place_topics row at all)', () => {
  const { store, done } = rig()
  try {
    store.saveBoard('it', { body: body('it'), expectedRevision: null })
    const trash = store.boardAgentAskLifecycle('it', 'trash', null)
    const purged = store.boardAgentAskLifecycle('it', 'purge', trash.version)
    assert.equal(purged.lifecycle, 'purge'); assert.equal(purged.changed, true)
    assert.deepEqual(store.placeTopics('it'), [])
  } finally { done() }
})

test('topic chips live in the Board head row (round j iso: cards right under the head covered chips drawn 40px down), tokens only, and the far label moves the head out of the region', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const topics = css.match(/\.egd-board-region-topics \{[^}]*\}/)?.[0] ?? ''
  assert.doesNotMatch(topics, /position: absolute|top: \d+px/, 'not drawn at an offset inside the region, where member cards sit')
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(src, /const head = region\.querySelector\('\.egd-board-region-head'\) \|\| region;\n    head\.insertBefore\(el\('div', \{ class: 'egd-board-region-topics'/)
  assert.match(css, /data-egd-board-label="far"\] \.egd-board-region-head \{[^}]*bottom: 100%/s)
  assert.doesNotMatch(css.match(/\.egd-board-region-topic[^{]*\{[^}]*\}/g).join('\n'), /#[0-9a-fA-F]{3,8}\b|rgba?\(/)
})

test('round j iso restart: a topics flag that arrives after the Desk was restored reads the shown Boards once more; a known or absent flag does not', () => {
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const at = src.indexOf('function bridgePlaceTopicsField(bridgeState) {')
  const fnSrc = src.slice(at, src.indexOf('\n  }\n', at) + 4)
  const run = (codex, capabilities) => {
    const timers = []; let synced = 0
    const field = new Function('state', 'window', 'PlaceTopics', 'syncAllBoardRegionMarks', `${fnSrc}; return bridgePlaceTopicsField;`)(
      { codex }, { setTimeout: fn => timers.push(fn) }, { placeTopicsEnabled: b => b?.capabilities?.placeTopics === true }, () => { synced++ })
    const out = field({ capabilities })
    timers.forEach(fn => fn())
    return { out, synced }
  }
  assert.deepEqual(run({}, { placeTopics: true }), { out: { placeTopicsUi: true }, synced: 1 })
  assert.deepEqual(run({ placeTopicsUi: true }, { placeTopics: true }), { out: { placeTopicsUi: true }, synced: 0 })
  assert.deepEqual(run({}, {}), { out: { placeTopicsUi: false }, synced: 0 })
})

test('round j iso restart: a topics read that could not run (store link not ready) is tried again a few times, then left to the next sync', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(Screen.topicRetryDelay), [2000, 4000, 6000, 8000, 10000])
  for (const n of [0, 6, -1, 1.5, undefined, null, '1']) assert.equal(Screen.topicRetryDelay(n), null)
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const at = src.indexOf('function syncBoardRegionTopics(region, projection) {')
  const fn = src.slice(at, src.indexOf('function refreshPlaceTopicsNow()', at))
  assert.match(fn, /if \(!result \|\| result\.error \|\| result\.unavailable\) \{ retryPlaceTopicsSoon\(entry\); return; \}/)
  assert.match(fn, /\}, \(\) => \{ entry\.pending = false; retryPlaceTopicsSoon\(entry\); \}\);/)
  const retry = new Function('PlaceTopics', 'window', 'syncAllBoardRegionMarks', `${fn.slice(fn.indexOf('function retryPlaceTopicsSoon(entry) {'))}; return retryPlaceTopicsSoon;`)
  const timers = []; let synced = 0
  const run = retry(Screen, { setTimeout: (f, ms) => timers.push([f, ms]) }, () => { synced++ })
  const entry = { at: 123, retries: 0 }
  for (let i = 0; i < 5; i++) run(entry)
  assert.equal(entry.at, 0)
  for (let i = 0; i < 2; i++) run(entry)
  assert.ok(entry.at > 0, 'tries used up: back to the 20 s mark, not a read on every sync (review)')
  assert.deepEqual(timers.map(([, ms]) => ms), [2000, 4000, 6000, 8000, 10000])
  timers.forEach(([f]) => f()); assert.equal(synced, 5)
})

test('round j iso: a snapshot document node arriving as an ontology: item with its time is shown once as name · time; same name and time is one card', () => {
  const list = [
    { id: 'ontology:server', title: '회사 서버', timeSlice: 'unknown' },
    { id: 'ontology:server-rack', title: '서버랙', timeSlice: 'unknown' },
    { id: 'ontology:snapshot.company_server.present', title: '회사 서버 · 현재', timeSlice: 'present' },
    { id: 'ontology-snapshot:company-server@present', title: '회사 서버 · 현재', timeSlice: 'present' },
    { id: 'ontology:snapshot.company_server.future', title: '회사 서버 · 미래', timeSlice: 'planned' },
  ]
  const chips = Screen.topicChips(list)
  assert.deepEqual(chips.map(c => [c.title, c.label, c.kind]), [['서버랙', '', 'concept'], ['회사 서버', '현재', 'snapshot'], ['회사 서버', '계획', 'concept']])
  assert.equal(P.topicName({ id: 'ontology:snapshot.company_server.present', title: '회사 서버 · 현재', timeSlice: 'present' }), '회사 서버')
  assert.equal(P.topicName({ id: 'ontology:x', title: 'A · 현재', timeSlice: 'unknown' }), 'A · 현재')
  assert.match(P.topicSummaryLine(list), /회사 서버 \(현재\)/)
  assert.doesNotMatch(P.topicSummaryLine(list), /현재 \(현재\)/)
})

test('round j iso: the summary line folds like the screen, and the route leaves room for folding (12, the screen keeps 4)', () => {
  const at = 1796027684334
  const list = [
    { id: 'ontology:server', title: '회사 서버', timeSlice: 'unknown', count: 8, lastAt: at, turns: [] },
    { id: 'ontology:facet.time', title: 'Time Facet', timeSlice: 'unknown', count: 7, lastAt: at, turns: [] },
    { id: 'ontology:axis.time', title: 'Time Axis', timeSlice: 'unknown', count: 5, lastAt: at, turns: [] },
    { id: 'ontology:snapshot.company_server.future', title: '회사 서버 · 미래', timeSlice: 'planned', count: 4, lastAt: at, turns: [] },
    { id: 'ontology:snapshot.company_server.present', title: '회사 서버 · 현재', timeSlice: 'present', count: 3, lastAt: at - 1, turns: [] },
    { id: 'ontology-snapshot:company-server@present', title: '회사 서버 · 현재', timeSlice: 'present', count: 1, lastAt: at - 2, turns: [] },
  ]
  assert.equal(P.PLACE_TOPIC_ROUTE_LIMIT, 12)
  assert.equal(P.topicSummaryLine(list), '이 장소의 주제: Time Facet (시점 불명), Time Axis (시점 불명), 회사 서버 (계획), 회사 서버 (현재)')
  assert.deepEqual(Screen.topicChips(P.shownTopics(list, P.PLACE_TOPIC_ROUTE_LIMIT)).map(c => [c.title, c.label]), [['Time Facet', ''], ['Time Axis', ''], ['회사 서버', '계획'], ['회사 서버', '현재']])
  const route = readFileSync(new URL('./egdesk-desk-http.mjs', import.meta.url), 'utf8')
  assert.match(route, /topics: shownTopics\(desk\.placeTopics\(match\[1\]\), PLACE_TOPIC_ROUTE_LIMIT\)/)
})

test('review: a read that raced a turn\'s write is followed by one more read; a flag turned off removes the cards already drawn', () => {
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(src, /if \(entry\.again\) \{ entry\.again = false; entry\.at = 0; window\.setTimeout\(\(\) => \{ try \{ syncAllBoardRegionMarks\(\); \} catch \{\} \}, 0\); \}/)
  const at = src.indexOf('function bridgePlaceTopicsField(bridgeState) {')
  const field = src.slice(at, src.indexOf('\n  }\n', at) + 4)
  const cat = src.indexOf('function clearPlaceTopicCards() {')
  const clear = src.slice(cat, src.indexOf('\n  }\n', cat) + 4)
  const removed = []; let cleared = 0; const timers = []
  const region = { _egdTopicSig: 'x' }
  const node = { closest: () => region, remove: () => removed.push('cards') }
  const make = new Function('state', 'window', 'PlaceTopics', 'syncAllBoardRegionMarks', 'document', 'placeTopicCache', `${clear}\n${field}; return bridgePlaceTopicsField;`)
  const fieldFn = make({ codex: { placeTopicsUi: true } }, { setTimeout: fn => timers.push(fn) }, { placeTopicsEnabled: b => b?.capabilities?.placeTopics === true }, () => {},
    { querySelectorAll: () => [node] }, { clear: () => { cleared++ } })
  assert.deepEqual(fieldFn({ capabilities: {} }), { placeTopicsUi: false })
  timers.forEach(fn => fn())
  assert.deepEqual(removed, ['cards']); assert.equal(cleared, 1); assert.equal(region._egdTopicSig, undefined)
})

test('second review: a topics read that lands after the flag went off draws nothing; the chips shrink before the Board name', () => {
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const at = src.indexOf('function syncBoardRegionTopics(region, projection) {')
  const fn = src.slice(at, src.indexOf('function retryPlaceTopicsSoon(entry)', at))
  assert.ok(fn.indexOf("if (state.codex?.placeTopicsUi !== true) return; // second review") < fn.indexOf('renderBoardRegionTopics(current, projection, entry)'))
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  assert.match(css.match(/\.egd-board-region-topics \{[^}]*\}/)?.[0] || '', /flex: 0 4 auto/)
})
