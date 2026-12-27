import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createEntityFrameStore,
  createEntityFrameController,
  rectCenter,
  hitTestEntityFrameForCard,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs'

function makeFakeNode(tag, doc) {
  const attrs = new Map()
  const listeners = new Map()
  const children = []
  const classSet = new Set()
  const style = {}
  const dataset = {}
  let text = ''
  const node = {
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    nodeType: 1,
    ownerDocument: doc,
    parentNode: null,
    get parentElement() { return this.parentNode },
    children,
    childNodes: children,
    style,
    dataset,
    hidden: false,
    disabled: false,
    tabIndex: 0,
    type: '',
    value: '',
    isConnected: true,
    get className() { return [...classSet].join(' ') },
    set className(v) {
      classSet.clear()
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c)
    },
    classList: {
      add: (...cs) => cs.forEach(c => classSet.add(c)),
      remove: (...cs) => cs.forEach(c => classSet.delete(c)),
      contains: c => classSet.has(c),
      toggle: (c, f) => {
        const on = f === undefined ? !classSet.has(c) : Boolean(f)
        if (on) classSet.add(c)
        else classSet.delete(c)
        return on
      },
    },
    get textContent() { return text + children.map(c => c.textContent || '').join('') },
    set textContent(v) { text = String(v ?? ''); children.length = 0 },
    setAttribute(k, v) {
      const s = String(v)
      attrs.set(k, s)
      if (k === 'id') node.id = s
      if (k === 'class') node.className = s
      if (k === 'tabindex') node.tabIndex = Number(s)
      if (k.startsWith('data-')) {
        dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = s
      }
    },
    getAttribute: k => attrs.has(k) ? attrs.get(k) : null,
    removeAttribute(k) {
      attrs.delete(k)
      if (k.startsWith('data-')) {
        delete dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())]
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n.parentNode) n.parentNode.removeChild(n)
        n.parentNode = node
        children.push(n)
      }
    },
    appendChild(n) { this.append(n); return n },
    removeChild(n) {
      const i = children.indexOf(n)
      if (i >= 0) { children.splice(i, 1); n.parentNode = null }
      return n
    },
    remove() { if (node.parentNode) node.parentNode.removeChild(node) },
    replaceChildren(...nodes) {
      for (const c of children) c.parentNode = null
      children.length = 0
      this.append(...nodes)
    },
    querySelectorAll() { return [] },
    querySelector() { return null },
  }
  return node
}

function makeFakeDoc() {
  const doc = {
    createElement: tag => makeFakeNode(tag, doc),
    createElementNS: (_ns, tag) => makeFakeNode(tag, doc),
    getElementById: () => null,
  }
  return doc
}

test('EF1: hydrate with duplicate explicit frameId preserves both frames without orphaning cards', () => {
  const store = createEntityFrameStore()
  const res = store.hydrate({
    frames: [
      { frameId: 'ef:dup', subjectId: 's1', label: 'First', cardIds: ['c1'] },
      { frameId: 'ef:dup', subjectId: 's2', label: 'Second', cardIds: ['c2'] },
      { frameId: 'ef:third', subjectId: 's3', label: 'Third', cardIds: ['c1'] },
    ],
  })
  assert.equal(res.ok, true)
  assert.equal(store.listFrames().length, 3)
  assert.equal(store.getFrame('ef:dup')?.label, 'First')
  assert.deepEqual(store.getFrame('ef:dup')?.cardIds, ['c1'])
  const ownerOfC1 = store.getFrameForCard('c1')
  assert.equal(ownerOfC1?.frameId, 'ef:dup')
  const ownerOfC2 = store.getFrameForCard('c2')
  assert.ok(ownerOfC2 && ownerOfC2.frameId !== 'ef:dup')
  assert.equal(ownerOfC2.label, 'Second')
  assert.deepEqual(store.getFrame('ef:third')?.cardIds, [])
})

test('EF2: remapCardIds enforces single-frame ownership on collision with another frame', () => {
  const store = createEntityFrameStore()
  store.promoteSubjectToFrame({ frameId: 'f1', subjectId: 's1', label: 'A', cardIds: ['c1'] })
  store.promoteSubjectToFrame({ frameId: 'f2', subjectId: 's2', label: 'B', cardIds: ['c2'] })
  const count = store.remapCardIds({ c1: 'c2' })
  assert.equal(count, 0)
  assert.deepEqual(store.getFrame('f1').cardIds, ['c1'])
  assert.deepEqual(store.getFrame('f2').cardIds, ['c2'])

  // Swapping two cards across frames must keep working.
  const swapCount = store.remapCardIds({ c1: 'c2', c2: 'c1' })
  assert.equal(swapCount, 2)
  assert.deepEqual(store.getFrame('f1').cardIds, ['c2'])
  assert.deepEqual(store.getFrame('f2').cardIds, ['c1'])
})

test('EF2b: remapCardIds prevents two frames remapping distinct cards to the same new ID', () => {
  const store = createEntityFrameStore()
  store.promoteSubjectToFrame({ frameId: 'f1', subjectId: 's1', label: 'A', cardIds: ['c1'] })
  store.promoteSubjectToFrame({ frameId: 'f2', subjectId: 's2', label: 'B', cardIds: ['c2'] })
  const count = store.remapCardIds({ c1: 'target', c2: 'target' })
  assert.equal(count, 1)
  assert.deepEqual(store.getFrame('f1').cardIds, ['target'])
  assert.deepEqual(store.getFrame('f2').cardIds, ['c2'])
})

test('EF3: graphLinkId blocks reserved ontology:auto id spoofing via whitespace-padded endpoints', () => {
  const store = createEntityFrameStore()
  store.promoteSubjectToFrame({ frameId: 'f1', subjectId: 's1', label: 'A' })
  store.promoteSubjectToFrame({ frameId: 'f2', subjectId: 's2', label: 'B' })
  const links = store.setConceptLinks([
    { id: 'ontology:auto:f1->f2', fromFrameId: ' f1 ', toFrameId: ' f2 ', kind: 'causal', label: 'spoof' },
  ])
  assert.equal(links.length, 0)
  assert.equal(store.serialize().conceptLinks, undefined)

  const hydrated = store.hydrate({
    frames: [
      { frameId: 'f1', subjectId: 's1', label: 'A', bounds: { x: 0, y: 0, width: 100, height: 100 } },
      { frameId: 'f2', subjectId: 's2', label: 'B', bounds: { x: 200, y: 0, width: 100, height: 100 } },
    ],
    conceptLinks: [
      { id: 'ontology:auto:f1->f2', fromFrameId: ' f1 ', toFrameId: ' f2 ', kind: 'causal', label: 'spoof-hydrate' },
    ],
  })
  assert.equal(hydrated.conceptLinks.length, 0)
  assert.equal(store.serialize().conceptLinks, undefined)
})

test('EF4: bindCardByDrop with invalid cardRect and autoUnbindOutside does not unbind existing card', () => {
  const store = createEntityFrameStore()
  store.promoteSubjectToFrame({
    frameId: 'f1',
    subjectId: 's1',
    label: 'A',
    cardIds: ['c1'],
    bounds: { x: 0, y: 0, width: 300, height: 300 },
  })
  for (const badRect of [null, undefined, { x: NaN, y: 10, width: 100, height: 100 }, { x: 10, y: 10, width: -5, height: 10 }]) {
    const res = store.bindCardByDrop('c1', badRect, { autoUnbindOutside: true })
    assert.equal(res.action, 'none')
    assert.equal(res.frameId, 'f1')
    assert.deepEqual(store.getFrame('f1').cardIds, ['c1'])
  }
})

test('EF5: controller normalizes whitespace-padded frameId across pin/collapse/zoom APIs', () => {
  const doc = makeFakeDoc()
  const container = doc.createElement('div')
  const ctrl = createEntityFrameController(doc, { container, autoMacroFold: true })
  ctrl.store.promoteSubjectToFrame({
    frameId: 'f1',
    subjectId: 's1',
    label: 'A',
    cardIds: ['c1'],
    bounds: { x: 0, y: 0, width: 300, height: 300 },
  })
  ctrl.syncAll()

  assert.equal(ctrl.togglePinOpen(' f1 ', true), true)
  assert.equal(ctrl.isPinnedOpen('f1'), true)
  assert.equal(ctrl.isPinnedOpen(' f1 '), true)

  const lod = ctrl.syncZoomLod(0.4)
  assert.equal(lod[0].pinOpen, true)
  assert.equal(lod[0].macroFolded, false)
  assert.equal(ctrl.getZoomLod(' f1 '), 'meso')
  assert.equal(ctrl.isMacroFolded(' f1 '), false)
  assert.equal(ctrl.getElement(' f1 '), ctrl.getElement('f1'))

  ctrl.toggleCollapse(' f1 ', true)
  assert.equal(ctrl.store.getFrame('f1').collapsed, true)
  assert.equal(ctrl.getElement('f1').getAttribute('data-collapsed'), 'true')
  // Unbinding via syncAll after padded collapse must unhide c1 cleanly.
  assert.equal(ctrl.togglePinOpen(' f1 ', false), false)
  assert.equal(ctrl.isPinnedOpen('f1'), false)
})

test('EF4b: rectCenter rejects overflowing Infinity coordinates across hitTest, bindCardToFrame, and bindCardByDrop', () => {
  const overflowRect = { x: 1.7e308, y: 0, width: 1.7e308, height: 100 }
  assert.equal(rectCenter(overflowRect), null)
  const store = createEntityFrameStore()
  store.promoteSubjectToFrame({
    frameId: 'f1',
    subjectId: 's1',
    label: 'A',
    cardIds: ['c1'],
    bounds: { x: 0, y: 0, width: 300, height: 300 },
  })
  assert.equal(hitTestEntityFrameForCard(store.listFrames(), overflowRect), null)
  const bindRes = store.bindCardToFrame('f1', 'c2', { cardRect: overflowRect, requireHitTest: true })
  assert.equal(bindRes.bound, false)
  assert.equal(bindRes.reason, 'outside-frame')
  const dropRes = store.bindCardByDrop('c1', overflowRect, { autoUnbindOutside: true })
  assert.equal(dropRes.action, 'none')
  assert.equal(dropRes.frameId, 'f1')
  assert.deepEqual(store.getFrame('f1').cardIds, ['c1'])
})

test('EF3b: setGraphConceptLinks normalizes whitespace-padded frameId when clearing incident edges', () => {
  const store = createEntityFrameStore()
  store.promoteSubjectToFrame({ frameId: 'f1', subjectId: 's1', label: 'A' })
  store.promoteSubjectToFrame({ frameId: 'f2', subjectId: 's2', label: 'B' })
  store.setGraphConceptLinks([{ fromFrameId: 'f1', toFrameId: 'f2', kind: 'causal', label: 'auto' }])
  assert.equal(store.listConceptLinks().length, 1)
  store.setGraphConceptLinks([], ' f1 ')
  assert.equal(store.listConceptLinks().length, 0)
})

test('EF5b: controller adoptCardIntoFrame notifies visibility callback with trimmed cardId only', () => {
  const doc = makeFakeDoc()
  const container = doc.createElement('div')
  const visCalls = []
  const ctrl = createEntityFrameController(doc, {
    container,
    onCardVisibilityChange: (cid, hidden) => visCalls.push({ cid, hidden }),
  })
  ctrl.store.promoteSubjectToFrame({
    frameId: 'f1',
    subjectId: 's1',
    label: 'A',
    bounds: { x: 0, y: 0, width: 300, height: 300 },
  })
  ctrl.syncAll()
  ctrl.toggleCollapse('f1', true)
  visCalls.length = 0
  ctrl.adoptCardIntoFrame(' f1 ', ' c1 ')
  assert.ok(visCalls.length >= 1)
  assert.ok(visCalls.every(call => call.cid === 'c1'))
})
