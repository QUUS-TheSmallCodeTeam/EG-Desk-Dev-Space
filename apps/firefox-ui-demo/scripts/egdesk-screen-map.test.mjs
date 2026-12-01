import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildScreenMap, extractTables, extractEndpoints } from './egdesk-screen-map.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/screen-map')
const map = buildScreenMap({ root })
const edge = (type, from, to) => map.edges.some(e => e.type === type && e.from === from && e.to === to)

test('elements: stable ids, enclosing function, static text, reference-only lines skipped', () => {
  const panel = map.elements.find(e => e.testid === 'fx-panel')
  assert.equal(panel.kind, 'section')
  assert.equal(panel.fn, 'renderPanel')
  assert.equal(panel.role, 'dialog')
  assert.equal(panel.ariaLabel, '가짜 패널')
  assert.equal(panel.text, '가짜 패널')
  const btn = map.elements.find(e => e.title === '저장')
  assert.equal(btn.kind, 'button')
  const dyn = map.elements.find(e => e.ariaLabelDynamic)
  assert.equal(dyn.ariaLabel, null)
  assert.equal(map.elements.some(e => e.testid === 'fx-ref-only'), false)
  assert.ok(map.elements.find(e => e.testid === 'fx-lonely'))
})

test('endpoints: table rows, RegExp rows, pathname equality', () => {
  const ids = map.endpoints.map(e => `${e.method} ${e.path}`)
  assert.deepEqual(ids.sort(), ['GET /v1/notes', 'GET /v1/ping', 'PUT /v1/notes/:id', '* /v1/orphan'].sort())
})

test('tables and store links', () => {
  assert.deepEqual(extractTables('CREATE TABLE a(x); create table if not exists "b" (y)'), ['a', 'b'])
  assert.deepEqual(map.tables.map(t => t.name), ['note_revisions', 'notes'])
  assert.ok(edge('uses-store', 'helper/fake-notes-http.mjs', 'helper/fake-notes-store.mjs'))
  assert.ok(edge('has-table', 'helper/fake-notes-store.mjs', 'helper/fake-notes-store.mjs#notes'))
  assert.equal(map.edges.some(e => e.type === 'uses-store' && e.from === 'helper/fake-orphan-http.mjs'), false)
})

test('element -> endpoint -> module chain (direct and via callee); unlinked stays unlinked', () => {
  const btn = map.elements.find(e => e.title === '저장')
  const put = map.endpoints.find(e => e.method === 'PUT').id
  assert.ok(edge('calls', btn.id, put))
  assert.ok(edge('served-by', put, 'helper/fake-notes-http.mjs'))
  const lonely = map.elements.find(e => e.testid === 'fx-lonely')
  assert.equal(lonely.linked, false)
  assert.ok(map.summary.elementsWithoutDataRatio > 0 && map.summary.elementsWithoutDataRatio < 1)
})

test('deterministic and root-relative', () => {
  assert.equal(JSON.stringify(buildScreenMap({ root })), JSON.stringify(map))
  assert.ok(map.elements.every(e => !path.isAbsolute(e.file)))
  assert.deepEqual(extractEndpoints('x.mjs', ''), [])
})

test('L173: the map records a relative root, a fingerprint per source file, and each element\'s resolved handler functions (at most 2)', () => {
  assert.ok(map.root && typeof map.root.rel === 'string' && !path.isAbsolute(map.root.rel), 'relative root')
  assert.ok(!JSON.stringify(map).includes(root), 'no absolute path of this machine in the map')
  const files = Object.keys(map.sources)
  assert.ok(files.includes('overlay/JS/fake-surface.uc.js') && files.every(f => /^[0-9a-f]{40}$/.test(map.sources[f].sha1)))
  const save = map.elements.find(e => e.title === '저장')
  assert.deepEqual(save.handlers, [{ file: 'overlay/JS/fake-surface.uc.js', symbol: 'saveNotes', line: save.handlers[0].line }])
  assert.ok(Number.isInteger(save.handlers[0].line) && save.handlers[0].line >= 1)
  assert.ok(map.elements.every(e => !e.handlers || e.handlers.length <= 2))
})
