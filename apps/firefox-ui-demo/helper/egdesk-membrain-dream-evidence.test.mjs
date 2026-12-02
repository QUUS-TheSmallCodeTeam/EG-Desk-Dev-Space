import test from 'node:test'
import assert from 'node:assert/strict'
import { dreamSpans, literalSpan, resolveEvidence } from './egdesk-membrain-dream-evidence.mjs'
test('indexed source spans are contiguous substrings in JS string coordinates, including astral characters and multiline text', () => {
  const text = 'First 𐐀.\nA 1.25?  Last clause！'
  const spans = dreamSpans(text)
  for (const s of spans) {
    assert.equal(text.slice(s.start, s.end), s.text)
    assert.equal(resolveEvidence({ id: 't', text }, { start: s.start, end: s.end }).quote, s.text)
  }
  assert.equal(
    spans
      .map((s) => s.text)
      .join('')
      .replace(/\s/g, ''),
    text.replace(/\s/g, ''),
  )
})
test('matching does not normalize case, accents, digits, polarity or math operators', () => {
  for (const [a, b] of [
    ['Output Ax', 'Output ax'],
    ['café', 'cafe'],
    ['-12', '+12'],
    ['-12', '12'],
    ['15.8', '15'],
    ['110', '10'],
    ['1.5', '15'],
    ['did not fit', 'did fit'],
    ['5 < 8', '5 > 8'],
  ])
    assert.equal(literalSpan(a, b), null)
  assert.ok(literalSpan('x（1）', 'x(1)'))
})
