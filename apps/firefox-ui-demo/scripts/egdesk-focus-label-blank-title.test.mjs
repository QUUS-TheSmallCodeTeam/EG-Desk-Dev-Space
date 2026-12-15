import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

// Round 20261215 R11 L1: after FOCUSLABEL the tile title helper trimmed its result, so a title node holding only spaces became ''
// and both callers fell through to the next fallback (aria-label, strong, path) even with the flags off. Before FOCUSLABEL the
// callers computed (titleNode.textContent || fallback).trim(), where '   ' is truthy and the fallback is not used.
// This pins flag off = the pre-merge expression for every input shape, without reading another commit.

const HERE = path.dirname(fileURLToPath(import.meta.url))
const surfaceJs = readFileSync(path.join(HERE, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8')

function helper(flagOn) {
  const fnStart = surfaceJs.indexOf('  function formatSemanticTitleNodeText(node) {')
  assert.ok(fnStart > 0, 'formatSemanticTitleNodeText exists')
  const fnEnd = surfaceJs.indexOf('\n  }\n', fnStart)
  assert.ok(fnEnd > fnStart)
  const ctx = vm.createContext({ tileTitleSeparatorCapEnabled: flagOn })
  vm.runInContext(surfaceJs.slice(fnStart, fnEnd + 4), ctx)
  return ctx.formatSemanticTitleNodeText
}
const node = text => text === null ? null : ({ childNodes: [{ textContent: text }], textContent: text })
const SHAPES = [['plain', 'Card title'], ['padded', '  Card title  '], ['empty', ''], ['spaces only', '   '], ['newline and tab', '\n\t'], ['null node', null]]

test('R11 L1: flag off, the landmark title equals the pre-FOCUSLABEL expression for every title shape', () => {
  const fmt = helper(false)
  const strong = 'Strong text', aria = 'Aria label'
  for (const [label, text] of SHAPES) {
    const n = node(text)
    const before = ((n?.textContent || '') || strong || aria || '').trim()
    const now = (fmt(n) || strong || aria || '').trim()
    assert.equal(now, before, label)
  }
})

test('R11 L1: flag off, the semantic zoom titleFor equals the pre-FOCUSLABEL expression for every title shape', () => {
  const fmt = helper(false)
  const kind = 'view', aria = 'Card name', srcPath = '/x/y.md'
  for (const [label, text] of SHAPES) {
    for (const ariaValue of [aria, null]) {
      const n = node(text)
      const before = ((n?.textContent || '') || ariaValue || srcPath || kind).trim() || kind
      const now = (fmt(n) || ariaValue || srcPath || kind).trim() || kind
      assert.equal(now, before, `${label} / aria ${ariaValue ? 'set' : 'missing'}`)
    }
  }
  // the concrete R11 reproduction: a title of only spaces keeps 'view' instead of switching to the card name
  assert.equal((fmt(node('   ')) || aria || srcPath || kind).trim() || kind, 'view')
})

test('R11 L1: flag on keeps the middle-dot join; a single-part title behaves like flag off', () => {
  const on = helper(true), off = helper(false)
  const two = { childNodes: [{ textContent: '도식' }, { textContent: '층 점검용 아트보드' }], get textContent() { return '도식층 점검용 아트보드' } }
  assert.equal(on(two), '도식 · 층 점검용 아트보드')
  for (const [label, text] of SHAPES) assert.equal(on(node(text)), off(node(text)), label)
})

test('R11 L1 (static): both callers still trim after their fallback chain, so an untrimmed helper result is safe', () => {
  assert.match(surfaceJs, /const title = \(rawTitleText \|\| card\.querySelector\?\.\('strong'\)\?\.textContent \|\| card\.getAttribute\?\.\('aria-label'\) \|\| ''\)\.trim\(\);/)
  assert.match(surfaceJs, /return \(nodeText \|\| entry\.card\.getAttribute\('aria-label'\) \|\| entry\.card\._sourceRef\?\.path\s+\|\| entry\.kind\)\.trim\(\) \|\| entry\.kind;/)
})
