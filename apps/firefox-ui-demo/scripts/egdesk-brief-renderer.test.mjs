import test from 'node:test'
import assert from 'node:assert/strict'

import {
  computeFlowLayout,
  createVisualBriefView,
  resolveBriefTargetCard,
} from '../overlay/resources/EGDeskBriefRenderer.sys.mjs'

/**
 * Lightweight strict DOM fake that FORBIDS innerHTML / outerHTML / insertAdjacentHTML.
 * If the renderer ever touches raw HTML APIs, this test harness throws immediately.
 */
function createStrictFakeDocument() {
  class FakeNode {
    constructor(tagName, namespaceURI = null) {
      this.tagName = tagName.toLowerCase()
      this.namespaceURI = namespaceURI
      this.children = []
      this.attrs = new Map()
      this.dataset = {}
      this.listeners = new Map()
      this.hidden = false
      this.disabled = false
      this.value = ''
      this._textContent = ''
    }
    get innerHTML() { throw new Error('SECURITY VIOLATION: innerHTML access forbidden') }
    set innerHTML(_) { throw new Error('SECURITY VIOLATION: innerHTML assignment forbidden') }
    get outerHTML() { throw new Error('SECURITY VIOLATION: outerHTML access forbidden') }
    set outerHTML(_) { throw new Error('SECURITY VIOLATION: outerHTML assignment forbidden') }
    insertAdjacentHTML() { throw new Error('SECURITY VIOLATION: insertAdjacentHTML forbidden') }

    get className() { return this.attrs.get('class') || '' }
    set className(v) { this.attrs.set('class', String(v)) }

    get textContent() {
      if (this.children.length === 0) return this._textContent
      return this._textContent + this.children.map(c => c.textContent).join('')
    }
    set textContent(v) {
      this._textContent = String(v)
      this.children = []
    }

    setAttribute(k, v) { this.attrs.set(String(k), String(v)) }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null }
    appendChild(child) { this.children.push(child); return child }
    replaceChildren(...nodes) { this.children = [...nodes]; this._textContent = '' }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    }
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) fn(event)
    }
    matchesSelector(sel) {
      if (sel.startsWith('.')) {
        return this.className.split(/\s+/).includes(sel.slice(1))
      }
      const m = /^\[data-testid="([^"]+)"\]$/.exec(sel)
      if (m) return this.dataset.testid === m[1]
      return this.tagName === sel.toLowerCase()
    }
    querySelectorAll(sel) {
      const out = []
      const walk = node => {
        for (const child of node.children) {
          if (child.matchesSelector(sel)) out.push(child)
          walk(child)
        }
      }
      walk(this)
      return out
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
  }

  return {
    createElement: tag => new FakeNode(tag, null),
    createElementNS: (ns, tag) => new FakeNode(tag, ns),
  }
}

test('computeFlowLayout computes deterministic horizontal, vertical, and cycle-safe SVG graphs', () => {
  const horiz = computeFlowLayout({
    direction: 'horizontal',
    nodes: [
      { id: 'a', label: 'Start', kind: 'start' },
      { id: 'b', label: 'Branch 1', kind: 'process' },
      { id: 'c', label: 'Branch 2', kind: 'process' },
      { id: 'd', label: 'End', kind: 'end' },
    ],
    edges: [
      { from: 'a', to: 'b', label: 'ok' },
      { from: 'a', to: 'c', label: 'alt' },
      { from: 'b', to: 'd' },
      { from: 'c', to: 'd' },
    ],
  })
  assert.equal(horiz.nodes.length, 4)
  assert.equal(horiz.edges.length, 4)
  assert.ok(horiz.width > 500)
  const byId = new Map(horiz.nodes.map(n => [n.id, n]))
  assert.ok(byId.get('a').x < byId.get('b').x)
  assert.equal(byId.get('b').x, byId.get('c').x)
  assert.ok(byId.get('b').y < byId.get('c').y)
  assert.ok(byId.get('b').x < byId.get('d').x)

  const vert = computeFlowLayout({
    direction: 'vertical',
    nodes: [{ id: 'x', label: 'Top' }, { id: 'y', label: 'Bottom' }],
    edges: [{ from: 'x', to: 'y' }, { from: 'y', to: 'x' }], // cycle-safe
  })
  assert.equal(vert.nodes.length, 2)
  assert.ok(vert.height >= 150)
})

test('resolveBriefTargetCard matches by cardId, cardType, titleMatch, and urlMatch', () => {
  const cards = [
    { id: 'c-file-1', type: 'file', title: 'codex-bridge-server.mjs' },
    { id: 'c-web-1', type: 'browser', title: 'EG-Desk Docs', url: 'https://example.org/docs/brief' },
    { id: 'c-onto-1', type: 'ontology', title: '기억 지도' },
  ]
  assert.equal(resolveBriefTargetCard({ cardId: 'c-onto-1' }, cards)?.id, 'c-onto-1')
  assert.equal(resolveBriefTargetCard({ cardType: 'file', titleMatch: 'bridge-server' }, cards)?.id, 'c-file-1')
  assert.equal(resolveBriefTargetCard({ cardType: 'browser', urlMatch: '/docs/brief' }, cards)?.id, 'c-web-1')
  assert.equal(resolveBriefTargetCard({ cardType: 'terminal' }, cards), null)
})

test('EGDeskBriefRenderer renders all 8 blocks with ZERO innerHTML, inert XSS text, tour navigation, spotlight & jump-back, and host switch', () => {
  const doc = createStrictFakeDocument()
  const spotlightCalls = []
  let jumpBackCount = 0
  let pinnedBrief = null
  let unpinnedBrief = null
  let dismissedId = null

  const xssPayload = '<script>alert("xss")</script><img src=x onerror=alert(1)>'

  const view = createVisualBriefView({
    document: doc,
    hostMode: 'canvas',
    onSpotlight: (target, ctx) => spotlightCalls.push({ target, ctx }),
    onJumpBack: () => { jumpBackCount++ },
    onPinToSideDock: b => { pinnedBrief = b },
    onUnpinToCanvas: b => { unpinnedBrief = b },
    onDismiss: id => { dismissedId = id },
    brief: {
      id: 'render-test-1',
      title: `Brief ${xssPayload}`,
      subtitle: 'Subtitle text',
      summary: 'Summary text',
      layout: 'flow-detail',
      source: { agent: 'antigravity', label: 'Antigravity' },
      tags: ['safe', 'visual'],
      blocks: [
        { id: 'h1', type: 'hero', eyebrow: 'HERO', headline: xssPayload, lead: 'Lead body', badges: ['Badge 1'] },
        { id: 'm1', type: 'metrics', title: 'KPIs', items: [{ label: 'Score', value: '99', unit: '%', delta: '+4', trend: 'up', tone: 'success' }] },
        {
          id: 'f1',
          type: 'flow',
          title: 'Flow',
          nodes: [
            { id: 'a', label: 'Source', kind: 'agent', spotlightCardId: 'card-a' },
            { id: 'b', label: 'Target', kind: 'end' },
          ],
          edges: [{ from: 'a', to: 'b', label: 'pushes' }],
        },
        {
          id: 'c1',
          type: 'compare',
          title: 'Compare',
          mode: 'before-after',
          left: { heading: 'Before', points: ['Old'] },
          right: { heading: 'After', points: ['New'] },
          verdict: 'Better',
        },
        {
          id: 'code1',
          type: 'code',
          filename: 'patch.diff',
          kind: 'diff',
          content: '@@ -1 +1 @@\n-old\n+new',
          highlightLines: [3],
        },
        {
          id: 'chk1',
          type: 'checklist',
          items: [{ label: 'Ship', status: 'done', owner: 'me' }],
        },
        {
          id: 'mat1',
          type: 'checklist',
          variant: 'matrix',
          columns: ['Cost', 'UX'],
          rows: [{ label: 'v2', recommended: true, cells: ['Low', { text: 'Great', tone: 'success' }] }],
        },
        { id: 'call1', type: 'callout', tone: 'warning', title: 'Note', body: xssPayload, bullets: ['Bullet 1'] },
        { id: 'sp1', type: 'spotlight', targets: [{ label: 'Live Browser', cardType: 'browser', note: 'Check UI' }] },
      ],
      steps: [
        { id: 'step-1', title: 'Start', caption: 'Step 1 caption', blockIds: ['h1', 'f1'] },
        { id: 'step-2', title: 'Focus Card', caption: 'Step 2 caption', blockIds: ['sp1'], spotlight: [{ label: 'Live Browser', cardType: 'browser' }] },
      ],
    },
  })

  // Root attributes and XSS safety (script tags never created as elements)
  assert.equal(view.element.dataset.egdBriefHost, 'canvas')
  assert.equal(view.element.dataset.egdBriefLayout, 'flow-detail')
  assert.equal(view.element.querySelectorAll('script').length, 0)
  assert.equal(view.element.querySelectorAll('img').length, 0)
  assert.ok(view.element.textContent.includes(xssPayload))

  // All 9 blocks rendered + SVG flow rendered
  assert.equal(view.element.querySelectorAll('.egd-vbrief-block').length, 9)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-flow-svg').length, 1)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-flow-node').length, 2)

  // Diff line classification
  const codeLines = view.element.querySelectorAll('.egd-vbrief-code-line')
  assert.equal(codeLines.length, 3)
  assert.equal(codeLines[0].dataset.diffLine, 'hunk')
  assert.equal(codeLines[1].dataset.diffLine, 'del')
  assert.equal(codeLines[2].dataset.diffLine, 'add')
  assert.equal(codeLines[2].dataset.highlight, 'true')

  // Step tour navigation triggers block activation, spotlight, and Jump-Back reveal
  const jumpBtn = view.element.querySelector('[data-testid="vbrief-jump-back"]')
  assert.equal(jumpBtn.hidden, true)
  const nextBtn = view.element.querySelector('[data-testid="vbrief-step-next"]')
  nextBtn.dispatch('click')
  assert.equal(view.getStepIndex(), 1)
  assert.equal(spotlightCalls.length, 1)
  assert.equal(spotlightCalls[0].target.cardType, 'browser')
  assert.equal(jumpBtn.hidden, false)

  // Clicking Jump-Back calls handler and hides Jump-Back button again
  jumpBtn.dispatch('click')
  assert.equal(jumpBackCount, 1)
  assert.equal(jumpBtn.hidden, true)

  // Pin to Side-Dock & switch hostMode -> Unpin button appears
  const pinBtn = view.element.querySelector('[data-testid="vbrief-pin-side-dock"]')
  pinBtn.dispatch('click')
  assert.equal(pinnedBrief.id, 'render-test-1')

  view.setHostMode('side-dock')
  assert.equal(view.getHostMode(), 'side-dock')
  assert.equal(view.element.dataset.egdBriefHost, 'side-dock')
  const unpinBtn = view.element.querySelector('[data-testid="vbrief-unpin-canvas"]')
  unpinBtn.dispatch('click')
  assert.equal(unpinnedBrief.id, 'render-test-1')

  // Dismiss button calls onDismiss with brief id
  const dismissBtn = view.element.querySelector('[data-testid="vbrief-dismiss"]')
  dismissBtn.dispatch('click')
  assert.equal(dismissedId, 'render-test-1')

  // SVG preserveAspectRatio for narrow Side-Dock scaling
  const svg = view.element.querySelector('.egd-vbrief-flow-svg')
  assert.equal(svg.getAttribute('preserveAspectRatio'), 'xMidYMid meet')

  // Interactive checklist toggle + live progress counter
  const progress = view.element.querySelector('[data-testid="vbrief-check-progress"]')
  assert.equal(progress.textContent, '1 / 1 완료')
  const checkBtn = view.element.querySelector('[data-testid="vbrief-check-toggle"]')
  checkBtn.dispatch('click')
  assert.equal(progress.textContent, '0 / 1 완료')
  assert.equal(checkBtn.getAttribute('aria-checked'), 'false')

  // Quick layout toggle cycles flow-detail -> story -> compare
  const layoutBtn = view.element.querySelector('[data-testid="vbrief-layout-toggle"]')
  assert.equal(view.element.dataset.egdBriefLayout, 'flow-detail')
  layoutBtn.dispatch('click')
  assert.equal(view.element.dataset.egdBriefLayout, 'story')
  layoutBtn.dispatch('click')
  assert.equal(view.element.dataset.egdBriefLayout, 'compare')
})
