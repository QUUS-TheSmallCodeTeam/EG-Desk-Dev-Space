import test from 'node:test'
import assert from 'node:assert/strict'
import { factTargets } from './egdesk-membrain-facts.mjs'

// Round m (Main): with EGDESK_MEMBRAIN_FACT_TARGETS (focus) a thing that already carries a fact of the person (no snapshot uses it, e.g. one
// EGDESK_MEMBRAIN_NEW_THING made) stays a candidate, so a later fact about the same thing can attach to it. Off (focus false) is unchanged.
const graph = edgeKeys => ({
  nodes: [
    { id: 'server', label: 'Company server', type: 'concept', layer: 'virtual' },
    { id: 'ram', label: 'RAM', type: 'concept', layer: 'virtual' },
    { id: 'acme', label: 'Acme Meters', type: 'concept', layer: 'virtual' },
    { id: 'other', label: 'Unused idea', type: 'concept', layer: 'virtual' },
    { id: 'fact-acme', label: 'Acme Meters · fact', type: 'fact', layer: 'virtual' },
  ],
  occurrences: [{ conceptId: 'server', snapshotId: 's1' }, { conceptId: 'ram', snapshotId: 's1' }],
  edges: [edgeKeys === 'store' ? { id: 'fact-acme:about:acme', source: 'fact-acme', target: 'acme', relation: 'about', kind: 'fact' } : { from: 'fact-acme', to: 'acme', type: 'fact' }],
})

for (const keys of ['store', 'export']) {
  test(`focused fact targets keep a thing that carries a fact (${keys} edge keys)`, () => {
    const labels = factTargets(graph(keys), { focus: true }).map(item => item.label)
    assert.ok(labels.includes('Acme Meters'), labels.join(', '))
    assert.ok(labels.includes('RAM'))
    assert.ok(!labels.includes('Unused idea'), 'a thing with no snapshot use and no fact stays out of the focused list')
  })
}

test('unfocused fact targets are as before (used first, then the rest)', () => {
  const labels = factTargets(graph('store'), { focus: false }).map(item => item.label)
  assert.deepEqual(labels.slice(0, 2).sort(), ['Company server', 'RAM'].sort())
  assert.ok(labels.includes('Acme Meters') && labels.includes('Unused idea'))
})
