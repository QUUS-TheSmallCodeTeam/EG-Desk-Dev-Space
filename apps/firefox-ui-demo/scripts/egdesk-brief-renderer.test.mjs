import test from 'node:test'
import assert from 'node:assert/strict'

import {
  BRIEF_PRESENTER_CHANGE_EVENT,
  briefToMarkdown,
  briefToStandaloneHtml,
  buildBriefAskChatPrompt,
  buildBriefExportFilename,
  collectBriefCanvasTourStops,
  computeBriefScrollCues,
  computeFlowLayout,
  computeQuadrantLayout,
  computeSequenceLayout,
  createVisualBriefView,
  formatBriefTimestamp,
  resolveBriefTargetCard,
} from '../overlay/resources/EGDeskBriefRenderer.sys.mjs'
import { getVisualBriefTemplate } from '../overlay/resources/EGDeskBriefSchema.sys.mjs'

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
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
      if (!this.listenerOpts) this.listenerOpts = new Map()
      if (!this.listenerOpts.has(type)) this.listenerOpts.set(type, [])
      this.listenerOpts.get(type).push(opts)
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) {
        list.splice(idx, 1)
        this.listenerOpts?.get(type)?.splice(idx, 1)
      }
    }
    contains(target) {
      if (target === this) return true
      for (const child of this.children) {
        if (child.contains(target)) return true
      }
      return false
    }
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) fn(event)
    }
    dispatchEvent(event) {
      if (!event?.type) return false
      this.dispatch(event.type, event)
      return true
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

  const docListeners = new Map()
  return {
    createElement: tag => new FakeNode(tag, null),
    createElementNS: (ns, tag) => new FakeNode(tag, ns),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, [])
      docListeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatch(type, event = {}) {
      for (const fn of [...(docListeners.get(type) || [])]) fn(event)
    },
    listenerCount(type) {
      return (docListeners.get(type) || []).length
    },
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

  // Swimlane layout (grouped nodes)
  const swam = computeFlowLayout({
    direction: 'horizontal',
    nodes: [
      { id: 'a1', label: 'Antigravity', group: 'External Agents' },
      { id: 'b1', label: 'Bridge', group: 'EG-Desk Runtime' },
      { id: 'b2', label: 'Surface', group: 'EG-Desk Runtime' },
    ],
    edges: [
      { from: 'a1', to: 'b1' },
      { from: 'b1', to: 'b2' },
    ],
  })
  assert.equal(swam.lanes.length, 2)
  assert.equal(swam.lanes[0].label, 'External Agents')
  assert.equal(swam.lanes[1].label, 'EG-Desk Runtime')
  assert.ok(swam.lanes[1].y > swam.lanes[0].y)

  // Vertical swimlane layout
  const swamVert = computeFlowLayout({
    direction: 'vertical',
    nodes: [
      { id: 'v1', label: 'A', group: 'Left Zone' },
      { id: 'v2', label: 'B', group: 'Right Zone' },
    ],
    edges: [{ from: 'v1', to: 'v2' }],
  })
  assert.equal(swamVert.lanes.length, 2)
  assert.ok(swamVert.lanes[1].x > swamVert.lanes[0].x)

  // Sequence layout (horizontal arrows + self-loop)
  const seq = computeSequenceLayout({
    actors: [
      { id: 'a1', label: 'Agent' },
      { id: 'a2', label: 'Bridge' },
    ],
    messages: [
      { from: 'a1', to: 'a2', label: 'POST /present', style: 'solid' },
      { from: 'a2', to: 'a2', label: 'Validate', style: 'solid' },
      { from: 'a2', to: 'a1', label: '201 Created', style: 'dashed' },
    ],
  })
  assert.equal(seq.actors.length, 2)
  assert.equal(seq.messages.length, 3)
  assert.equal(seq.messages[1].selfLoop, true)
  assert.ok(seq.height > seq.lifelineY1)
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

test('resolveBriefTargetCard treats ontology and entity/entity-frame as compatible and prefers exact Entity Frame on level=entity', () => {
  const cards = [
    { id: 'c-onto-map', type: 'ontology', title: '서버 온톨로지 지도' },
    { id: 'ef-company-server', type: 'entity', kind: 'entity-frame', title: '회사 서버' },
    { id: 'ef-server-group', type: 'entity', kind: 'entity-frame', title: '서버 그룹' },
    { id: 'c-web-1', type: 'browser', title: '회사 서버 대시보드' },
  ]

  // Round 3 r3-02: prezi-spatial-walkthrough sends { cardType: 'ontology', titleMatch: '서버', level: 'entity' }
  const matchedEntity = resolveBriefTargetCard(
    { cardType: 'ontology', titleMatch: '서버', level: 'entity' },
    cards,
  )
  assert.equal(matchedEntity?.id, 'ef-company-server', 'prefers Entity Frame over ontology card when level === entity')

  // Exact title match on Entity Frame wins over partial title match on another Entity Frame
  const matchedExact = resolveBriefTargetCard(
    { cardType: 'ontology', titleMatch: '서버 그룹', level: 'entity' },
    cards,
  )
  assert.equal(matchedExact?.id, 'ef-server-group', 'prefers exact title match on Entity Frame')

  // Matches '회사 서버' even when only a single entity-frame exists and cardType is 'ontology'
  const singleFrame = [{ id: 'ef-only', type: 'entity-frame', title: '회사 서버' }]
  assert.equal(
    resolveBriefTargetCard({ cardType: 'ontology', titleMatch: '서버', level: 'entity' }, singleFrame)?.id,
    'ef-only',
  )
  assert.equal(
    resolveBriefTargetCard({ cardType: 'ontology', titleMatch: '서버' }, singleFrame)?.id,
    'ef-only',
  )

  // Non-entity level still prefers exact ontology card over compatible entity frame when both match title
  assert.equal(
    resolveBriefTargetCard({ cardType: 'ontology', titleMatch: '서버' }, cards)?.id,
    'c-onto-map',
  )

  // Incompatible cardType (e.g. browser) never matches an entity frame
  assert.equal(
    resolveBriefTargetCard({ cardType: 'browser', titleMatch: '서버 그룹', level: 'entity' }, cards),
    null,
  )
})

test('EGDeskBriefRenderer renders all 8 blocks with ZERO innerHTML, inert XSS text, tour navigation, spotlight & jump-back, and host switch', () => {
  const doc = createStrictFakeDocument()
  doc.body = doc.createElement('body')
  doc.execCommand = cmd => cmd === 'copy'
  const spotlightCalls = []
  let jumpBackCount = 0
  let pinnedBrief = null
  let unpinnedBrief = null
  let dismissedId = null
  let presentedFocusBrief = null
  let savedMemoArgs = null
  let askedChatArgs = null
  const checklistChanges = []
  const actionCalls = []

  const xssPayload = '<script>alert("xss")</script><img src=x onerror=alert(1)>'

  const view = createVisualBriefView({
    document: doc,
    hostMode: 'canvas',
    onSpotlight: (target, ctx) => spotlightCalls.push({ target, ctx }),
    onJumpBack: () => { jumpBackCount++ },
    onPinToSideDock: b => { pinnedBrief = b },
    onUnpinToCanvas: b => { unpinnedBrief = b },
    onDismiss: id => { dismissedId = id },
    onPresentFocus: b => { presentedFocusBrief = b },
    onSaveAsMemo: (b, md) => { savedMemoArgs = { b, md } },
    onAskAboutBrief: (b, prompt) => { askedChatArgs = { b, prompt } },
    onChecklistChange: (briefId, blockId, itemIndex, status) => checklistChanges.push({ briefId, blockId, itemIndex, status }),
    onAction: (action, ctx) => actionCalls.push({ action, ctx }),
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
            { id: 'a', label: 'Source', kind: 'agent', group: 'Agent Lane', cardRef: { cardType: 'ontology', titleMatch: '기억 지도' } },
            { id: 'b', label: 'Target', kind: 'end', group: 'Desk Lane' },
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
        {
          id: 'bc1',
          type: 'bar-chart',
          title: 'Perf Comparison',
          unit: 'ms',
          items: [
            { label: 'SSE Push', value: 18, tone: 'success' },
            { label: 'Legacy Poll', value: 1200, tone: 'warning' },
          ],
        },
        {
          id: 'tl1',
          type: 'timeline',
          title: 'Milestones',
          items: [
            { time: '15:30', title: 'Core Merged', status: 'done' },
            { time: '16:10', title: 'Inspect Card', status: 'active', cardRef: { cardType: 'file', titleMatch: 'bridge' } },
          ],
        },
        {
          id: 'tabs1',
          type: 'tabs',
          title: 'Multi View',
          tabs: [
            { id: 'tb-a', label: 'Tab A', summary: 'Summary A', items: ['Item A1'], code: { lang: 'js', code: 'const a = 1' } },
            { id: 'tb-b', label: 'Tab B', summary: 'Summary B', cardRef: { cardType: 'memo', titleMatch: 'Note' } },
          ],
        },
        {
          id: 'layers1',
          type: 'layers',
          title: 'System Layers',
          subtitle: '3 tiers',
          layers: [
            { name: 'Agents', tone: 'primary', items: [{ label: 'Claude Code', cardRef: { cardType: 'chat', titleMatch: 'Room' } }] },
            { name: 'Runtime', tone: 'success', items: [{ label: 'Bridge', detail: '127.0.0.1' }] },
          ],
        },
        {
          id: 'seq1',
          type: 'sequence',
          title: 'MCP Sequence',
          actors: [
            { id: 'c', label: 'Client', cardRef: { cardType: 'terminal', titleMatch: 'Shell' } },
            { id: 's', label: 'Server' },
          ],
          messages: [
            { from: 'c', to: 's', label: 'Call tool', style: 'solid' },
            { from: 's', to: 'c', label: 'SSE push', style: 'dashed' },
          ],
        },
        {
          id: 'act1',
          type: 'actions',
          title: 'Quick Actions',
          items: [
            { label: 'Open Server File', type: 'open-file', path: 'helper/server.mjs', line: 10 },
            { label: 'Open Docs', type: 'open-url', url: 'https://example.org/docs' },
            { label: 'Ask Follow-up', type: 'ask-chat', prompt: 'Explain sequence flow' },
            {
              label: 'Browser + File 분할 보기',
              type: 'focus-split',
              primary: { label: 'Live Browser', cardType: 'browser' },
              secondary: { label: 'Server File', cardType: 'file' },
            },
          ],
        },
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

  // All 15 blocks rendered + SVG flow + sequence SVG + actions buttons
  assert.equal(view.element.querySelectorAll('.egd-vbrief-block').length, 15)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-flow-svg').length, 1)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-flow-lane').length, 2)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-flow-node').length, 2)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-flow-edge-bg').length, 1)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-seq-svg').length, 1)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-seq-actor').length, 2)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-seq-msg-bg').length, 2)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-action-btn').length, 4)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-barchart-svg').length, 2)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-timeline-item').length, 2)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-tab-btn').length, 2)
  assert.equal(view.element.querySelectorAll('.egd-vbrief-layer').length, 2)

  // Clicking flow node with cardRef invokes onSpotlight with cardRef
  const flowNodes = view.element.querySelectorAll('.egd-vbrief-flow-node')
  assert.equal(flowNodes[0].getAttribute('data-has-card-ref'), 'true')
  flowNodes[0].dispatch('click')
  assert.equal(spotlightCalls.length, 1)
  assert.equal(spotlightCalls[0].target.titleMatch, '기억 지도')

  // Clicking timeline item cardRef invokes onSpotlight
  const tlJump = view.element.querySelector('[data-testid="vbrief-timeline-spotlight"]')
  tlJump.dispatch('click')
  assert.equal(spotlightCalls.length, 2)
  assert.equal(spotlightCalls[1].target.cardType, 'file')

  // Diff line classification (3 lines in code1 + 1 line in tabs1 code card = 4)
  const codeLines = view.element.querySelectorAll('.egd-vbrief-code-line')
  assert.equal(codeLines.length, 4)
  assert.equal(codeLines[0].dataset.diffLine, 'hunk')
  assert.equal(codeLines[1].dataset.diffLine, 'del')
  assert.equal(codeLines[2].dataset.diffLine, 'add')
  assert.equal(codeLines[2].dataset.highlight, 'true')

  // Step tour navigation triggers block activation, spotlight, and Jump-Back reveal
  const jumpBtn = view.element.querySelector('[data-testid="vbrief-jump-back"]')
  assert.equal(jumpBtn.hidden, false) // already visible after flow/timeline cardRef click
  jumpBtn.dispatch('click')
  assert.equal(jumpBtn.hidden, true)
  const beforeStepSpotlights = spotlightCalls.length
  const nextBtn = view.element.querySelector('[data-testid="vbrief-step-next"]')
  nextBtn.dispatch('click')
  assert.equal(view.getStepIndex(), 1)
  assert.equal(spotlightCalls.length, beforeStepSpotlights + 1)
  assert.equal(spotlightCalls[spotlightCalls.length - 1].target.cardType, 'browser')
  assert.equal(jumpBtn.hidden, false)

  // Clicking Jump-Back calls handler and hides Jump-Back button again
  jumpBtn.dispatch('click')
  assert.equal(jumpBackCount, 2)
  assert.equal(jumpBtn.hidden, true)

  // Copy as Markdown button gives proximate feedback
  const copyMdBtn = view.element.querySelector('[data-testid="vbrief-copy-md"]')
  assert.equal(copyMdBtn.textContent, '마크다운 복사')
  copyMdBtn.dispatch('click')
  assert.equal(copyMdBtn.textContent, '복사했습니다')
  assert.equal(copyMdBtn.dataset.copied, 'true')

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
  assert.equal(checklistChanges.length, 1)
  assert.deepEqual(checklistChanges[0], { briefId: 'render-test-1', blockId: 'chk1', itemIndex: 0, status: 'todo' })

  // Tabs block: switching via click & isolated tablist ArrowRight (does not advance presenter tour!)
  const tabBtns = view.element.querySelectorAll('.egd-vbrief-tab-btn')
  const tabPanels = view.element.querySelectorAll('.egd-vbrief-tab-panel')
  assert.equal(tabBtns[0].getAttribute('aria-selected'), 'true')
  assert.equal(tabPanels[0].hidden, false)
  assert.equal(tabPanels[1].hidden, true)
  const tabList = view.element.querySelector('.egd-vbrief-tabs-list')
  let stopped = false
  tabList.dispatch('keydown', { key: 'ArrowRight', stopPropagation: () => { stopped = true } })
  assert.equal(stopped, true)
  assert.equal(tabBtns[1].getAttribute('aria-selected'), 'true')
  assert.equal(tabPanels[1].hidden, false)
  // Root keydown ignores role="tab" targets
  view.element.dispatch('keydown', { key: 'ArrowLeft', target: tabBtns[1] })
  assert.equal(view.getStepIndex(), 1)

  // Layers block: clickable cardRef pill invokes onSpotlight
  const layerBtn = view.element.querySelector('[data-testid="vbrief-layer-pill-btn"]')
  const spotsBeforeLayer = spotlightCalls.length
  layerBtn.dispatch('click')
  assert.equal(spotlightCalls.length, spotsBeforeLayer + 1)
  assert.equal(spotlightCalls[spotlightCalls.length - 1].target.cardType, 'chat')

  // Optional Ask Chat button invokes onAskAboutBrief with prebuilt Korean prompt
  const askBtn = view.element.querySelector('[data-testid="vbrief-ask-chat"]')
  askBtn.dispatch('click')
  assert.equal(askedChatArgs.b.id, 'render-test-1')
  assert.ok(askedChatArgs.prompt.includes('[브리프:'))

  // Sequence clickable actor invokes onSpotlight; actions buttons invoke onAction
  const seqActors = view.element.querySelectorAll('.egd-vbrief-seq-actor')
  const spotsBeforeSeq = spotlightCalls.length
  seqActors[0].dispatch('click')
  assert.equal(spotlightCalls.length, spotsBeforeSeq + 1)
  assert.equal(spotlightCalls[spotlightCalls.length - 1].target.cardType, 'terminal')

  const actionBtns = view.element.querySelectorAll('[data-testid="vbrief-action-btn"]')
  actionBtns[0].dispatch('click')
  assert.equal(actionCalls.length, 1)
  assert.equal(actionCalls[0].action.type, 'open-file')
  assert.equal(actionCalls[0].action.line, 10)
  actionBtns[1].dispatch('click')
  assert.equal(actionCalls[1].action.type, 'open-url')
  assert.equal(actionCalls[1].action.url, 'https://example.org/docs')
  actionBtns[3].dispatch('click')
  assert.equal(actionCalls[2].action.type, 'focus-split')
  assert.equal(actionCalls[2].action.primary.cardType, 'browser')
  assert.equal(actionCalls[2].action.secondary.cardType, 'file')
  assert.equal(actionBtns[3].dataset.actionType, 'focus-split')

  // Quick layout toggle cycles flow-detail -> story -> compare
  const layoutBtn = view.element.querySelector('[data-testid="vbrief-layout-toggle"]')
  assert.equal(view.element.dataset.egdBriefLayout, 'flow-detail')
  layoutBtn.dispatch('click')
  assert.equal(view.element.dataset.egdBriefLayout, 'story')
  layoutBtn.dispatch('click')
  assert.equal(view.element.dataset.egdBriefLayout, 'compare')

  // Presenter keyboard tour on root (ArrowLeft/ArrowRight, IME-safe, input-safe) + tour hint
  assert.equal(view.element.querySelector('[data-testid="vbrief-tour-hint"]').textContent, '←/→ 단계 이동')
  assert.equal(view.getStepIndex(), 1)
  view.element.dispatch('keydown', { key: 'ArrowLeft', isComposing: true }) // IME composing ignored
  assert.equal(view.getStepIndex(), 1)
  view.element.dispatch('keydown', { key: 'ArrowLeft', target: { tagName: 'INPUT' } }) // editable ignored
  assert.equal(view.getStepIndex(), 1)
  view.element.dispatch('keydown', { key: 'ArrowLeft' })
  assert.equal(view.getStepIndex(), 0)
  view.element.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(view.getStepIndex(), 1)

  // Optional Presenter Focus & Save as Memo header hooks
  const presentBtn = view.element.querySelector('[data-testid="vbrief-present-focus"]')
  presentBtn.dispatch('click')
  assert.equal(presentedFocusBrief.id, 'render-test-1')

  const saveMemoBtn = view.element.querySelector('[data-testid="vbrief-save-memo"]')
  saveMemoBtn.dispatch('click')
  assert.equal(savedMemoArgs.b.id, 'render-test-1')
  assert.ok(savedMemoArgs.md.includes('# Brief'))
  assert.equal(saveMemoBtn.textContent, '저장됨')
  assert.equal(saveMemoBtn.dataset.saved, 'true')

  // Verify optional buttons stay omitted when callbacks are not provided
  const minimalView = createVisualBriefView({
    document: doc,
    brief: { title: 'Minimal', blocks: [{ type: 'hero', headline: 'Hello' }] },
  })
  assert.equal(minimalView.element.querySelector('[data-testid="vbrief-present-focus"]'), null)
  assert.equal(minimalView.element.querySelector('[data-testid="vbrief-save-memo"]'), null)
  assert.equal(minimalView.element.querySelector('[data-testid="vbrief-ask-chat"]'), null)
  assert.equal(minimalView.element.querySelector('[data-testid="vbrief-updated-badge"]'), null)

  // Live in-place update preserves activeStepIndex and renders '업데이트됨' badge when updatedAt > createdAt
  const curr = view.getBrief()
  assert.equal(view.getStepIndex(), 1)
  view.updateBrief({
    ...curr,
    title: 'Brief Live Updated',
    createdAt: 1000,
    updatedAt: 2000,
  })
  assert.equal(view.getStepIndex(), 1)
  assert.equal(view.element.querySelector('[data-testid="vbrief-updated-badge"]').textContent, '업데이트됨')
})

test('Phase 10 v5: quadrant SVG plot, auto dense-brief TOC, collapsible blocks, and enriched onSpotlight callout meta', () => {
  const layout = computeQuadrantLayout({
    xAxis: { low: 'Low Effort', high: 'High Effort' },
    yAxis: { low: 'Low Impact', high: 'High Impact' },
    quadrants: ['Quick Wins', 'Big Bets', 'Fill-Ins', 'Avoid'],
    points: [
      { id: 'pt-left', label: 'Fast Win', x: 20, y: 85, tone: 'success' },
      { id: 'pt-right', label: 'Heavy Lift', x: 92, y: 70, tone: 'warning' },
    ],
  })
  assert.equal(layout.points.length, 2)
  assert.equal(layout.points[0].textAnchor, 'start')
  assert.equal(layout.points[1].textAnchor, 'end')
  assert.ok(layout.points[0].cy < layout.midY)
  assert.ok(layout.points[1].cx > layout.midX)

  const doc = createStrictFakeDocument()
  const spotlightCalls = []
  const brief = {
    id: 'brief-v5-test',
    title: 'Dense Phase 10 Brief',
    blocks: [
      { id: 'b1', type: 'hero', headline: 'Top Summary' },
      { id: 'b2', type: 'metrics', title: 'KPIs', items: [{ label: 'Blocks', value: 15 }] },
      {
        id: 'b3',
        type: 'quadrant',
        title: 'Impact vs Effort',
        subtitle: '2x2 Matrix',
        xAxis: { low: 'Low Effort', high: 'High Effort' },
        yAxis: { low: 'Low Impact', high: 'High Impact' },
        quadrants: ['Quick Wins', 'Major', 'Low', 'Drop'],
        points: [
          {
            id: 'q1',
            label: 'Brief v5',
            x: 18,
            y: 92,
            tone: 'success',
            cardRef: { label: 'Renderer', cardType: 'file', titleMatch: 'EGDeskBriefRenderer' },
          },
          { id: 'q2', label: 'Legacy', x: 80, y: 15, tone: 'danger' },
        ],
      },
      { id: 'b4', type: 'callout', tone: 'tip', title: 'Note', body: 'Dense brief gets TOC.' },
    ],
    steps: [
      {
        id: 'st1',
        title: 'Step 1',
        caption: 'Inspect KPIs',
        callout: '핵심 KPI를 먼저 확인하세요',
        blockIds: ['b2'],
        spotlight: [{ label: 'KPI Card', cardType: 'ontology', titleMatch: '기억 지도' }],
      },
      {
        id: 'st2',
        title: 'Step 2',
        caption: 'Inspect Quadrant',
        blockIds: ['b3'],
        spotlight: [{ label: 'Renderer', cardType: 'file', titleMatch: 'EGDeskBriefRenderer' }],
      },
    ],
  }

  const view = createVisualBriefView({
    document: doc,
    brief,
    onSpotlight: (target, meta) => spotlightCalls.push({ target, meta }),
  })

  // Auto TOC strip renders for >= 4 blocks
  const toc = view.element.querySelector('[data-testid="vbrief-toc"]')
  assert.ok(toc, 'expected auto TOC strip for 4-block brief')
  const tocChips = view.element.querySelectorAll('[data-testid="vbrief-toc-chip"]')
  assert.equal(tocChips.length, 4)

  // Minimal 1-block brief omits TOC strip
  const smallView = createVisualBriefView({
    document: doc,
    brief: { title: 'Short', blocks: [{ type: 'hero', headline: 'Only 1' }] },
  })
  assert.equal(smallView.element.querySelector('[data-testid="vbrief-toc"]'), null)

  // Block 15 quadrant SVG + clickable point
  const quadSvg = view.element.querySelector('.egd-vbrief-quad-svg')
  assert.ok(quadSvg)
  const quadPoints = view.element.querySelectorAll('.egd-vbrief-quad-point')
  assert.equal(quadPoints.length, 2)
  assert.equal(quadPoints[0].getAttribute('data-clickable'), 'true')
  quadPoints[0].dispatch('click')
  assert.equal(spotlightCalls.length, 1)
  assert.equal(spotlightCalls[0].target.cardType, 'file')
  assert.equal(spotlightCalls[0].meta.callout, 'Renderer')

  // Collapsible titled block: toggle collapse -> TOC chip click re-expands it
  const quadBlock = view.element.querySelectorAll('.egd-vbrief-block')[2]
  const collapseBtn = quadBlock.querySelector('[data-testid="vbrief-block-collapse"]')
  const contentHost = quadBlock.querySelector('.egd-vbrief-block-content')
  assert.ok(collapseBtn && contentHost)
  assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true')
  assert.equal(contentHost.hidden, false)
  collapseBtn.dispatch('click')
  assert.equal(collapseBtn.getAttribute('aria-expanded'), 'false')
  assert.equal(quadBlock.dataset.collapsed, 'true')
  assert.equal(contentHost.hidden, true)
  tocChips[2].dispatch('click')
  assert.equal(contentHost.hidden, false)
  assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true')
  assert.equal(quadBlock.dataset.briefActive, 'true')
  assert.equal(tocChips[2].dataset.active, 'true')

  // Guided step onSpotlight meta carries callout + stepIndex + totalSteps + callable nextStep/prevStep
  view.selectStep(0, { fireSpotlight: true })
  const step0Meta = spotlightCalls[spotlightCalls.length - 1].meta
  assert.equal(step0Meta.stepIndex, 0)
  assert.equal(step0Meta.totalSteps, 2)
  assert.equal(step0Meta.callout, '핵심 KPI를 먼저 확인하세요')
  assert.equal(step0Meta.prevStep, null)
  assert.equal(typeof step0Meta.nextStep, 'function')

  // Calling meta.nextStep() advances tour to step 1 and fires spotlight with caption fallback callout
  collapseBtn.dispatch('click') // collapse b3 first to confirm step navigation auto-expands it
  assert.equal(contentHost.hidden, true)
  step0Meta.nextStep()
  assert.equal(view.getStepIndex(), 1)
  assert.equal(contentHost.hidden, false)
  const step1Meta = spotlightCalls[spotlightCalls.length - 1].meta
  assert.equal(step1Meta.stepIndex, 1)
  assert.equal(step1Meta.callout, 'Inspect Quadrant')
  assert.equal(step1Meta.nextStep, null)
  assert.equal(typeof step1Meta.prevStep, 'function')
})

test('Phase 11 Studio Craft: calm overflow menu, compact Side-Dock TOC, airier SVG radii, and clean listener disposal', () => {
  const doc = createStrictFakeDocument()
  const brief = {
    id: 'brief-studio-1',
    title: 'Studio Craft Brief',
    blocks: [
      { id: 'h1', type: 'hero', headline: 'Airy Editorial Layout' },
      {
        id: 'f1',
        type: 'flow',
        title: 'Flow',
        nodes: [
          { id: 'a', label: 'Start', kind: 'start' },
          { id: 'b', label: 'Process', kind: 'process' },
        ],
        edges: [{ from: 'a', to: 'b' }],
      },
      {
        id: 's1',
        type: 'sequence',
        title: 'Seq',
        actors: [
          { id: 'u', label: 'User' },
          { id: 'd', label: 'Desk' },
        ],
        messages: [{ from: 'u', to: 'd', label: 'Present' }],
      },
      {
        id: 'q1',
        type: 'quadrant',
        title: 'Matrix',
        points: [{ label: 'Studio', x: 20, y: 80 }],
      },
    ],
  }

  let asked = false
  let selectedId = null
  const view = createVisualBriefView({
    document: doc,
    brief,
    hostMode: 'side-dock',
    history: [
      { id: 'brief-studio-1', title: 'Studio Craft Brief' },
      { id: 'brief-prev', title: 'Previous Brief' },
    ],
    onPresentFocus: () => {},
    onUnpinToCanvas: () => {},
    onAskAboutBrief: () => { asked = true },
    onSaveAsMemo: () => true,
    onSelectBrief: id => { selectedId = id },
    onDismiss: () => {},
  })

  // Calm header: overflow menu is closed at rest and holds all secondary tools + history
  const moreBtn = view.element.querySelector('[data-testid="vbrief-more-menu-btn"]')
  const moreMenu = view.element.querySelector('[data-testid="vbrief-more-menu"]')
  assert.ok(moreBtn && moreMenu)
  assert.equal(moreMenu.hidden, true)
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false')
  assert.ok(moreMenu.querySelector('[data-testid="vbrief-ask-chat"]'))
  assert.ok(moreMenu.querySelector('[data-testid="vbrief-save-memo"]'))
  assert.ok(moreMenu.querySelector('[data-testid="vbrief-copy-md"]'))
  assert.ok(moreMenu.querySelector('[data-testid="vbrief-layout-toggle"]'))
  assert.ok(moreMenu.querySelector('[data-testid="vbrief-history-section"]'))
  assert.equal(moreMenu.querySelectorAll('[data-testid="vbrief-history-item"]').length, 2)
  assert.equal(view.element.querySelector('[data-testid="vbrief-dismiss"]').textContent, '×')

  // Open via click -> stays open on inside pointerdown -> closes on Escape (stopping propagation)
  moreBtn.dispatch('click', {})
  assert.equal(moreMenu.hidden, false)
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'true')
  doc.dispatch('pointerdown', { target: moreMenu.querySelector('[data-testid="vbrief-copy-md"]') })
  assert.equal(moreMenu.hidden, false)
  let escStopped = false
  doc.dispatch('keydown', { key: 'Escape', stopPropagation: () => { escStopped = true } })
  assert.equal(escStopped, true)
  assert.equal(moreMenu.hidden, true)
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false')

  // Open again -> outside pointerdown closes cleanly
  moreBtn.dispatch('click', {})
  assert.equal(moreMenu.hidden, false)
  doc.dispatch('pointerdown', { target: doc.createElement('div') })
  assert.equal(moreMenu.hidden, true)

  // Secondary menu item triggers work and close menu where appropriate
  moreBtn.dispatch('click', {})
  moreMenu.querySelector('[data-testid="vbrief-ask-chat"]').dispatch('click')
  assert.equal(asked, true)
  assert.equal(moreMenu.hidden, true)
  const selectedEvents = []
  view.element.addEventListener('egdesk-brief-select', ev => selectedEvents.push(ev.detail))
  const histItems = moreMenu.querySelectorAll('[data-testid="vbrief-history-item"]')
  assert.equal(histItems[0].dataset.active, 'true')
  assert.equal(histItems[0].getAttribute('aria-checked'), 'true')
  assert.equal(histItems[1].dataset.active, 'false')
  assert.equal(histItems[1].dataset.briefId, 'brief-prev')
  moreBtn.dispatch('click', {})
  histItems[1].dispatch('click')
  assert.equal(moreMenu.hidden, true)
  assert.equal(selectedId, 'brief-prev')
  assert.equal(selectedEvents.length, 1)
  assert.equal(selectedEvents[0].briefId, 'brief-prev')

  // Compact Side-Dock TOC: collapsed by default so Hero & diagrams own the first screen
  const toc = view.element.querySelector('[data-testid="vbrief-toc"]')
  const tocToggle = view.element.querySelector('[data-testid="vbrief-toc-toggle"]')
  const tocChips = view.element.querySelector('[data-testid="vbrief-toc-chips"]')
  assert.equal(toc.dataset.compact, 'true')
  assert.ok(tocToggle)
  assert.equal(tocToggle.getAttribute('aria-expanded'), 'false')
  assert.equal(tocChips.hidden, true)
  tocToggle.dispatch('click')
  assert.equal(tocToggle.getAttribute('aria-expanded'), 'true')
  assert.equal(tocChips.hidden, false)

  // Airier SVG radii
  const flowRects = view.element.querySelectorAll('.egd-vbrief-flow-node-rect')
  assert.equal(flowRects[0].getAttribute('rx'), '20')
  assert.equal(flowRects[1].getAttribute('rx'), '12')
  const seqRect = view.element.querySelector('.egd-vbrief-seq-actor-rect')
  assert.equal(seqRect.getAttribute('rx'), '12')
  const quadBg = view.element.querySelector('.egd-vbrief-quad-bg')
  assert.equal(quadBg.getAttribute('rx'), '14')

  // Destroy cleans up all document listeners (zero leaks)
  assert.equal(doc.listenerCount('pointerdown'), 1)
  assert.equal(doc.listenerCount('keydown'), 1)
  view.destroy()
  assert.equal(doc.listenerCount('pointerdown'), 0)
  assert.equal(doc.listenerCount('keydown'), 0)

  // Dense quadrant cluster collision avoidance (#374/#376): labels never overlap each other or neighbor dots
  for (const cluster of [
    [
      { id: 'q-a', label: 'Quadrant SVG', x: 35, y: 78 },
      { id: 'q-b', label: 'Direct Edit', x: 58, y: 82 },
      { id: 'q-c', label: 'Focus Capsule', x: 78, y: 88 },
      { id: 'q-d', label: 'Compact TOC', x: 25, y: 60 },
    ],
    [
      { id: 'c-1', label: 'Quadrant SVG', x: 72, y: 78 },
      { id: 'c-2', label: 'Focus Capsule', x: 84, y: 82 },
      { id: 'c-3', label: 'Direct Edit', x: 78, y: 76 },
    ],
  ]) {
    const denseQuad = computeQuadrantLayout({
      quadrants: ['빠른 승리', '전략적 핵심', '보류', '재검토'],
      points: cluster,
    })
    const boxes = denseQuad.points.map(pt => {
      const w = pt.label.length * 6.5
      const x1 = pt.textAnchor === 'end' ? pt.labelX - w : pt.textAnchor === 'middle' ? pt.labelX - w / 2 : pt.labelX
      const y1 = pt.labelY - 10
      return { id: pt.id, x1, y1, x2: x1 + w, y2: y1 + 14 }
    })
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const overlap = a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
      assert.equal(overlap, false, `Expected zero label overlap between ${a.id} and ${b.id}`)
    }
  }
  }
})

test('Phase 13: Guided Canvas Tour controller, studio-architecture-tour template, and 15-block narrow/wide SVG hardening', () => {
  const tpl = getVisualBriefTemplate('studio-architecture-tour')
  assert.ok(tpl && tpl.example)

  // collectBriefCanvasTourStops collects & deduplicates spotlight + cardRef stops across blocks
  const stops = collectBriefCanvasTourStops(tpl.example)
  assert.ok(stops.length >= 4, `expected >= 4 canvas tour stops, got ${stops.length}`)
  assert.equal(stops[0].blockId, 'st-flow')

  const doc = createStrictFakeDocument()
  const tourSteps = []
  const tourEnds = []
  const view = createVisualBriefView({
    document: doc,
    brief: tpl.example,
    hostMode: 'side-dock',
  })
  view.element.addEventListener('egdesk-brief-tour-step', ev => tourSteps.push(ev.detail))
  view.element.addEventListener('egdesk-brief-tour-end', ev => tourEnds.push(ev.detail))

  // Tour bar starts inactive with [투어 시작 · N단계]
  const tourBar = view.element.querySelector('[data-testid="vbrief-canvas-tour"]')
  assert.ok(tourBar)
  assert.equal(tourBar.dataset.active, 'false')
  const startBtn = view.element.querySelector('[data-testid="vbrief-canvas-tour-start"]')
  assert.ok(startBtn && startBtn.textContent.includes(`${stops.length}단계`))

  // Collapse target block first to confirm starting tour auto-expands & highlights it
  const flowBlock = view.element.querySelectorAll('.egd-vbrief-block').find(b => b.dataset.briefBlockId === 'st-flow')
  flowBlock.querySelector('[data-testid="vbrief-block-collapse"]').dispatch('click')
  assert.equal(flowBlock.querySelector('.egd-vbrief-block-content').hidden, true)

  // Start tour -> dispatches egdesk-brief-tour-step with rich detail & expands block
  startBtn.dispatch('click')
  assert.equal(tourBar.dataset.active, 'true')
  assert.equal(tourSteps.length, 1)
  assert.equal(tourSteps[0].stepIndex, 0)
  assert.equal(tourSteps[0].totalSteps, stops.length)
  assert.equal(tourSteps[0].prevStep, null)
  assert.equal(typeof tourSteps[0].nextStep, 'function')
  assert.equal(typeof tourSteps[0].endTour, 'function')
  assert.equal(flowBlock.querySelector('.egd-vbrief-block-content').hidden, false)
  assert.equal(flowBlock.dataset.briefActive, 'true')

  // Advance via ▶ button & step back via ◀ button
  const nextBtn = view.element.querySelector('[data-testid="vbrief-canvas-tour-next"]')
  nextBtn.dispatch('click')
  assert.equal(tourSteps.length, 2)
  assert.equal(tourSteps[1].stepIndex, 1)
  assert.equal(view.getCanvasTourState().index, 1)

  const prevBtn = view.element.querySelector('[data-testid="vbrief-canvas-tour-prev"]')
  prevBtn.dispatch('click')
  assert.equal(tourSteps.length, 3)
  assert.equal(tourSteps[2].stepIndex, 0)

  // Advance via callback detail.nextStep() and end via [종료]
  tourSteps[2].nextStep()
  assert.equal(view.getCanvasTourState().index, 1)
  view.element.querySelector('[data-testid="vbrief-canvas-tour-end"]').dispatch('click')
  assert.equal(tourBar.dataset.active, 'false')
  assert.equal(tourEnds.length, 1)
  assert.equal(view.getCanvasTourState().active, false)

  // Restart and destroy() while active cleanly emits egdesk-brief-tour-end
  view.startCanvasTour(0)
  assert.equal(view.getCanvasTourState().active, true)
  view.destroy()
  assert.equal(tourEnds.length, 2)

  // Brief with < 2 canvas stops omits Canvas Tour bar
  const singleStopView = createVisualBriefView({
    document: doc,
    brief: {
      title: 'Single Spotlight',
      blocks: [{ type: 'spotlight', targets: [{ label: 'Only One', cardType: 'browser' }] }],
    },
  })
  assert.equal(singleStopView.element.querySelector('[data-testid="vbrief-canvas-tour"]'), null)

  // 15-block narrow/wide SVG hardening: 5-actor sequence adapts actorW & clamps edge message pills inside viewBox
  const seq5 = computeSequenceLayout({
    actors: [
      { id: 'a1', label: 'Antigravity Agent' },
      { id: 'a2', label: 'MCP Stdio Bridge' },
      { id: 'a3', label: 'Local HTTP Server' },
      { id: 'a4', label: 'SSE Event Stream' },
      { id: 'a5', label: 'Firefox Overlay UI' },
    ],
    messages: [
      { from: 'a1', to: 'a2', label: 'tools/call egdesk_present_brief' },
      { from: 'a5', to: 'a5', label: 'Render 15 visual blocks safely' },
    ],
  })
  assert.equal(seq5.actorW, 104)
  const hardView = createVisualBriefView({
    document: doc,
    brief: {
      title: 'SVG Bounds Test',
      blocks: [
        {
          id: 'sq-5',
          type: 'sequence',
          title: 'Five Actors',
          actors: [
            { id: 'a1', label: 'Antigravity Agent' },
            { id: 'a2', label: 'MCP Stdio' },
            { id: 'a3', label: 'HTTP Bridge' },
            { id: 'a4', label: 'SSE Hub' },
            { id: 'a5', label: 'Firefox UI' },
          ],
          messages: [
            { from: 'a1', to: 'a2', label: 'Long initial handshake payload' },
            { from: 'a5', to: 'a5', label: 'Self-loop on far right actor' },
          ],
        },
        {
          id: 'bc-long',
          type: 'bar-chart',
          title: 'Long Labels',
          items: [{ label: 'Long Korean and English metric label for 420px side-dock', value: 88 }],
        },
      ],
    },
  })
  const msgRects = hardView.element.querySelectorAll('.egd-vbrief-seq-msg-bg')
  for (const rect of msgRects) {
    const rx = Number(rect.getAttribute('x'))
    const rw = Number(rect.getAttribute('width'))
    assert.ok(rx >= 6, `expected clamped pill x >= 6, got ${rx}`)
    assert.ok(rx + rw <= seq5.width - 6, `expected pill right (${rx + rw}) <= width-6 (${seq5.width - 6})`)
  }
  const barLabel = hardView.element.querySelector('.egd-vbrief-barchart-label')
  assert.equal(barLabel.getAttribute('title'), 'Long Korean and English metric label for 420px side-dock')

  // Phase 14: Structured ask-chat handoff preserves concise brief summary + active step/tour context cleanly
  const askPrompt = buildBriefAskChatPrompt(
    {
      title: 'Studio Craft Summary',
      summary: 'Replaces ERP boxes with tonal layering\n\u0007and adds Guided Canvas Tour.',
      steps: [{ title: 'Compare View' }],
    },
    { activeStepIndex: 0 }
  )
  assert.ok(askPrompt.startsWith('[브리프: Studio Craft Summary] (Compare View) - Replaces ERP boxes'))
  assert.equal(/[\u0000-\u001f]/.test(askPrompt), false)

  const tourAskPrompt = buildBriefAskChatPrompt(
    {
      title: 'Architecture Tour',
      blocks: [{ type: 'hero', headline: 'Headline', lead: 'Compact hero lead summary.' }],
    },
    { canvasTourStop: { title: 'Bridge File' }, userPrompt: '리스크를 점검해 주세요.' }
  )
  assert.equal(
    tourAskPrompt,
    '[브리프: Architecture Tour] (투어: Bridge File) - Compact hero lead summary.\n리스크를 점검해 주세요.'
  )

  // Verify live [이 브리프로 질문] and ask-chat action button both pass concise structured context
  const handedPrompts = []
  const askView = createVisualBriefView({
    document: doc,
    brief: {
      title: 'Handoff Test',
      summary: 'Concise summary line for chat context.',
      blocks: [
        { type: 'spotlight', targets: [{ label: 'Card A', cardType: 'browser' }, { label: 'Card B', cardType: 'file' }] },
        { type: 'actions', items: [{ label: 'Ask', type: 'ask-chat', prompt: '다음 단계는?' }] },
      ],
    },
    onAskAboutBrief: (_b, prompt) => handedPrompts.push(prompt),
  })
  askView.startCanvasTour(1)
  askView.element.querySelector('[data-testid="vbrief-ask-chat"]').dispatch('click')
  askView.element.querySelector('[data-testid="vbrief-action-btn"]').dispatch('click')
  assert.equal(handedPrompts.length, 2)
  assert.equal(handedPrompts[0], '[브리프: Handoff Test] (투어: Card B) - Concise summary line for chat context. ')
  assert.equal(handedPrompts[1], '[브리프: Handoff Test] (투어: Card B) - Concise summary line for chat context.\n다음 단계는?')
})

test('Phase 15: 1-click code copy feedback + aria-live + clipboard fallback and overflow History Switcher egdesk-brief-select', async () => {
  const doc = createStrictFakeDocument()
  const copiedPayloads = []
  const fakeWin = {
    navigator: {
      clipboard: {
        writeText: async text => { copiedPayloads.push(text) },
      },
    },
    setTimeout: () => 1, // keep copied state visible during assertion
  }
  const view = createVisualBriefView({
    document: doc,
    window: fakeWin,
    brief: {
      id: 'b-copy-1',
      title: 'Code Copy & History Test',
      blocks: [
        { id: 'c1', type: 'code', title: 'Main Diff', kind: 'diff', filename: 'a.mjs', content: '-old()\n+new()' },
        {
          id: 't1',
          type: 'tabs',
          title: 'Tabbed Code',
          tabs: [{ id: 'tb1', label: 'Tab 1', code: { language: 'js', content: 'const x = 1' } }],
        },
        {
          id: 'cmp1',
          type: 'compare',
          title: 'Side Code',
          left: { heading: 'Before', code: { language: 'js', content: 'oldFn()' } },
          right: { heading: 'After', code: { language: 'js', content: 'newFn()' } },
        },
      ],
    },
    history: [
      { id: 'b-copy-1', title: 'Code Copy & History Test' },
      { id: 'b-older-2', title: 'Older Session Brief' },
      { id: 'b-older-3', title: 'Oldest Session Brief' },
    ],
  })

  // All 4 code blocks (code, tabs code, compare left/right code) render vbrief-code-copy buttons
  const copyBtns = view.element.querySelectorAll('[data-testid="vbrief-code-copy"]')
  assert.equal(copyBtns.length, 4)
  copyBtns[0].dispatch('click')
  await Promise.resolve()
  assert.equal(copiedPayloads[0], '-old()\n+new()')
  assert.equal(copyBtns[0].textContent, '복사됨 ✓')
  assert.equal(copyBtns[0].dataset.copied, 'true')
  const srLive = view.element.querySelector('[data-testid="vbrief-sr-live"]')
  assert.ok(srLive && srLive.getAttribute('aria-live') === 'polite')
  assert.equal(srLive.textContent, '코드를 복사했습니다.')

  // Compare side code copy also works
  copyBtns[3].dispatch('click')
  await Promise.resolve()
  assert.equal(copiedPayloads[1], 'newFn()')
  assert.equal(copyBtns[3].textContent, '복사됨 ✓')

  // Clipboard rejection without execCommand must NOT report false success; when execCommand returns true, fallback succeeds
  const failWin = {
    navigator: { clipboard: { writeText: () => Promise.reject(new Error('denied')) } },
    setTimeout: () => 1,
  }
  const noExecView = createVisualBriefView({
    document: doc,
    window: failWin,
    brief: { title: 'Fallback Copy Missing Exec', blocks: [{ type: 'code', content: 'fallback()' }] },
  })
  const noExecBtn = noExecView.element.querySelector('[data-testid="vbrief-code-copy"]')
  noExecBtn.dispatch('click')
  await new Promise(r => setTimeout(r, 5))
  assert.equal(noExecBtn.textContent, '복사')
  assert.equal(noExecBtn.dataset.copied, undefined)

  const execDoc = createStrictFakeDocument()
  execDoc.body = execDoc.createElement('body')
  execDoc.execCommand = cmd => cmd === 'copy'
  const failView = createVisualBriefView({
    document: execDoc,
    window: failWin,
    brief: { title: 'Fallback Copy', blocks: [{ type: 'code', content: 'fallback()' }] },
  })
  const fbBtn = failView.element.querySelector('[data-testid="vbrief-code-copy"]')
  fbBtn.dispatch('click')
  await new Promise(r => setTimeout(r, 5))
  assert.equal(fbBtn.textContent, '복사됨 ✓')
  assert.equal(fbBtn.dataset.copied, 'true')

  // History Switcher dispatches egdesk-brief-select even without onSelectBrief callback; clicking active item is a no-op
  const events = []
  view.element.addEventListener('egdesk-brief-select', ev => events.push(ev.detail))
  const histBtns = view.element.querySelectorAll('[data-testid="vbrief-history-item"]')
  assert.equal(histBtns.length, 3)
  histBtns[0].dispatch('click')
  assert.equal(events.length, 0)
  histBtns[2].dispatch('click')
  assert.equal(events.length, 1)
  assert.equal(events[0].briefId, 'b-older-3')

  // Phase 16: Code block [줄바꿈] wrap toggle across code & tabs blocks + 2-way checklist feedback footer
  const wrapBtns = view.element.querySelectorAll('[data-testid="vbrief-code-wrap"]')
  assert.equal(wrapBtns.length, 2)
  const codePres = view.element.querySelectorAll('.egd-vbrief-code-pre')
  assert.equal(codePres[0].dataset.wrap, 'false')
  assert.equal(wrapBtns[0].getAttribute('aria-pressed'), 'false')
  wrapBtns[0].dispatch('click')
  assert.equal(codePres[0].dataset.wrap, 'true')
  assert.equal(wrapBtns[0].getAttribute('aria-pressed'), 'true')
  assert.equal(wrapBtns[0].dataset.active, 'true')
  wrapBtns[0].dispatch('click')
  assert.equal(codePres[0].dataset.wrap, 'false')
  assert.equal(wrapBtns[0].getAttribute('aria-pressed'), 'false')

  const chkView = createVisualBriefView({
    document: doc,
    brief: {
      id: 'b-chk-2way',
      title: 'Decision Feedback Test',
      blocks: [
        {
          id: 'chk-1',
          type: 'checklist',
          title: 'Decisions',
          items: [
            { id: 'd1', label: 'Option A', status: 'done' },
            { id: 'd2', label: 'Option B', status: 'todo' },
          ],
        },
      ],
    },
  })
  const footer = chkView.element.querySelector('[data-testid="vbrief-check-footer"]')
  assert.ok(footer)
  assert.equal(footer.textContent, '1 / 2 선택됨 · 에이전트와 공유됨')
  const toggles = chkView.element.querySelectorAll('[data-testid="vbrief-check-toggle"]')
  toggles[1].dispatch('click')
  assert.equal(footer.textContent, '2 / 2 선택됨 · 에이전트와 공유됨')

  // Phase 17: empty .egd-vbrief-history-dot (no Unicode double-dot) + Presenter Studio Mode ergonomics
  const dotEl = view.element.querySelector('.egd-vbrief-history-dot')
  assert.ok(dotEl)
  assert.equal(dotEl.textContent, '')

  const dtTpl = getVisualBriefTemplate('decision-tradeoff-studio')
  assert.ok(dtTpl && dtTpl.example)
  const presenterEvents = []
  let scrolledCount = 0
  let presentCallbackFired = 0
  const pView = createVisualBriefView({
    document: doc,
    brief: dtTpl.example,
    onPresentFocus: () => { presentCallbackFired++ },
  })
  for (const blk of pView.element.querySelectorAll('.egd-vbrief-block')) {
    blk.scrollIntoView = () => { scrolledCount++ }
  }
  pView.element.addEventListener(BRIEF_PRESENTER_CHANGE_EVENT, ev => presenterEvents.push(ev.detail))

  const pBar = pView.element.querySelector('[data-testid="vbrief-presenter-bar"]')
  assert.equal(pBar.hidden, true)
  assert.equal(pView.element.dataset.presenter, 'false')

  // Clicking [발표] activates Presenter Mode + fires callback + dispatches presenter change event
  pView.element.querySelector('[data-testid="vbrief-present-focus"]').dispatch('click')
  assert.equal(presentCallbackFired, 1)
  assert.equal(pView.isPresenterMode(), true)
  assert.equal(pView.element.dataset.presenter, 'true')
  assert.ok(pView.element.className.includes('egd-vbrief-presenter'))
  assert.equal(pBar.hidden, false)
  assert.equal(presenterEvents.length, 1)
  assert.equal(presenterEvents[0].active, true)

  const pProg = pView.element.querySelector('[data-testid="vbrief-presenter-progress"]')
  assert.ok(pProg.textContent.startsWith('1 / 3'))

  // Space advances step, Shift+Space goes back, ArrowRight advances, scrollIntoView called
  pView.element.dispatch('keydown', { key: ' ', code: 'Space' })
  assert.equal(pView.getStepIndex(), 1)
  assert.ok(pProg.textContent.startsWith('2 / 3'))
  assert.ok(scrolledCount >= 1)

  pView.element.dispatch('keydown', { key: ' ', code: 'Space', shiftKey: true })
  assert.equal(pView.getStepIndex(), 0)

  pView.element.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(pView.getStepIndex(), 1)

  // Escape exits Presenter Mode and emits active: false
  let escStopped = false
  pView.element.dispatch('keydown', { key: 'Escape', stopPropagation: () => { escStopped = true } })
  assert.equal(escStopped, true)
  assert.equal(pView.isPresenterMode(), false)
  assert.equal(pBar.hidden, true)
  assert.equal(presenterEvents.length, 2)
  assert.equal(presenterEvents[1].active, false)

  // Re-enter via setPresenterMode(true) and exit via [발표 종료] button
  pView.setPresenterMode(true)
  assert.equal(pView.isPresenterMode(), true)
  pView.element.querySelector('[data-testid="vbrief-presenter-exit"]').dispatch('click')
  assert.equal(pView.isPresenterMode(), false)
  assert.equal(presenterEvents[presenterEvents.length - 1].active, false)

  // Silent reset does not emit extra event
  pView.setPresenterMode(true, { silent: true })
  const countBeforeSilent = presenterEvents.length
  pView.setPresenterMode(false, { silent: true })
  assert.equal(presenterEvents.length, countBeforeSilent)

  // Stepless multi-block brief also steps cleanly block-by-block in Presenter Mode
  const stepless = createVisualBriefView({
    document: doc,
    brief: {
      title: 'Stepless Presenter',
      blocks: [
        { id: 'sb1', type: 'hero', headline: 'Slide 1' },
        { id: 'sb2', type: 'callout', tone: 'tip', title: 'Slide 2', body: 'Details' },
      ],
    },
  })
  stepless.setPresenterMode(true)
  assert.ok(stepless.element.querySelector('[data-testid="vbrief-presenter-progress"]').textContent.startsWith('1 / 2'))
  stepless.element.dispatch('keydown', { key: ' ', code: 'Space' })
  assert.ok(stepless.element.querySelector('[data-testid="vbrief-presenter-progress"]').textContent.startsWith('2 / 2'))
})

test('Phase 19: Self-contained standalone HTML export covers all 15 blocks, XSS-escapes payloads, and wires [HTML로 내보내기] menu item', () => {
  const allBlocksBrief = {
    id: 'brief/unsafe:id?v1',
    title: 'Phase 19 <script>alert(1)</script> Standalone Report',
    subtitle: 'Offline HTML with "quotes" & <img src=x onerror=alert(2)>',
    summary: 'Zero script, zero CDN, Light/Dark responsive.',
    tags: ['studio', 'html-export'],
    blocks: [
      { id: 'h1', type: 'hero', eyebrow: 'EXPORT', headline: 'Hero <svg onload=alert(3)>', lead: 'Lead copy', badges: ['Offline'] },
      { id: 'm1', type: 'metrics', title: 'KPIs', items: [{ label: 'Pass', value: '987', unit: '/ 987', trend: 'up', delta: '100%' }] },
      { id: 'f1', type: 'flow', title: 'Flow', nodes: [{ id: 'a', label: 'Agent', group: 'Ext' }, { id: 'b', label: 'Desk', group: 'Local' }], edges: [{ from: 'a', to: 'b', label: 'SSE' }] },
      { id: 'sq1', type: 'sequence', title: 'Seq', actors: [{ id: 'a1', label: 'Claude' }, { id: 'a2', label: 'Bridge' }], messages: [{ from: 'a1', to: 'a2', label: 'POST /v1/brief/present' }] },
      { id: 'q1', type: 'quadrant', title: '2x2 Map', xAxis: { low: 'Low', high: 'High' }, yAxis: { low: 'Low', high: 'High' }, quadrants: ['Quick Wins', 'Strategic', 'Fill', 'Defer'], points: [{ label: 'HTML Export', x: 25, y: 92, tone: 'success' }] },
      { id: 'bc1', type: 'bar-chart', title: 'Scores', unit: '%', items: [{ label: 'Coverage', value: 100, tone: 'success' }] },
      { id: 'cmp1', type: 'compare', title: 'Compare', left: { heading: 'Before', points: ['Screenshot only'] }, right: { heading: 'After', points: ['Self-contained HTML'] }, verdict: 'Share anywhere' },
      { id: 'cd1', type: 'code', title: 'Diff', filename: 'a.mjs', kind: 'diff', content: '-old()\n+<script>xss()</script>' },
      { id: 'ck1', type: 'checklist', title: 'Sign-Off', items: [{ label: 'Checked Task', status: 'done' }, { label: 'Open Task', status: 'todo' }] },
      { id: 'mx1', type: 'checklist', variant: 'matrix', title: 'Matrix', columns: ['Speed', 'Offline'], rows: [{ label: 'HTML', recommended: true, cells: [{ text: 'Instant', tone: 'success' }, { text: '100%' }] }] },
      { id: 'co1', type: 'callout', tone: 'warning', title: 'Security', body: 'All HTML escaped.', bullets: ['Zero script tags'] },
      { id: 'sp1', type: 'spotlight', title: 'Cards', targets: [{ label: 'Ontology', cardType: 'ontology', note: 'Live graph' }] },
      { id: 'tl1', type: 'timeline', title: 'Milestones', items: [{ time: '20:15', title: 'HTML Export Shipped', status: 'done' }] },
      { id: 'tb1', type: 'tabs', title: 'Views', tabs: [{ id: 't1', label: 'Tab A', summary: 'Overview', items: ['Item 1'], code: { language: 'js', content: 'ok()' } }] },
      { id: 'ly1', type: 'layers', title: 'Layers', layers: [{ name: 'UI', items: [{ label: 'Renderer', detail: 'Zero innerHTML' }] }] },
      { id: 'ac1', type: 'actions', title: 'Links', items: [{ label: 'Docs', type: 'open-url', url: 'https://example.org/docs' }] },
    ],
    steps: [{ id: 's1', title: 'Review Export', caption: 'Open offline', callout: '단일 HTML 파일' }],
  }

  const filename = buildBriefExportFilename(allBlocksBrief)
  assert.equal(filename.endsWith('.html'), true)
  assert.equal(/[/\\:?*"<>|]/.test(filename), false)

  const html = briefToStandaloneHtml(allBlocksBrief)
  assert.ok(html.startsWith('<!DOCTYPE html>'))
  assert.ok(html.includes('prefers-color-scheme:dark'))
  assert.ok(html.includes('prefers-contrast:more'))
  assert.equal(/<script\b/i.test(html), false, 'standalone HTML must contain ZERO <script> tags')
  assert.equal(/<img\b/i.test(html), false, 'raw <img> tag must be escaped')
  assert.equal(/<[^>]*\bon(?:error|load)\s*=/i.test(html), false, 'no unescaped HTML element may carry inline event handlers')
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'))
  assert.ok(html.includes('&lt;svg onload=alert(3)&gt;'))
  assert.ok(html.includes('data-type="quadrant"'))
  assert.ok(html.includes('data-type="sequence"'))
  assert.ok(html.includes('data-type="flow"'))
  assert.ok(html.includes('1 / 2 완료'))
  assert.ok(html.includes('href="https://example.org/docs"'))
  assert.equal(html.includes('[object Object]'), false)

  // Verify [HTML로 내보내기] inside ⋯ menu invokes onExportHtml + proximate feedback + aria-live
  const doc = createStrictFakeDocument()
  const exported = []
  const fakeWin = { setTimeout: () => 1 }
  const view = createVisualBriefView({
    document: doc,
    window: fakeWin,
    brief: allBlocksBrief,
    onExportHtml: (b, content, fname) => exported.push({ id: b.id, len: content.length, fname }),
  })
  const exportBtn = view.element.querySelector('[data-testid="vbrief-export-html"]')
  assert.ok(exportBtn)
  exportBtn.dispatch('click')
  assert.equal(exported.length, 1)
  assert.ok(exported[0].len > 500)
  assert.equal(exported[0].fname.endsWith('.html'), true)
  assert.equal(exportBtn.textContent, '내보냄 ✓')
  assert.equal(exportBtn.dataset.exported, 'true')
  assert.equal(view.element.querySelector('[data-testid="vbrief-sr-live"]').textContent, 'HTML 파일로 내보냈습니다.')

  // Also verify graceful default Blob download fallback without onExportHtml callback (never throws)
  let clickedHref = null
  const blobView = createVisualBriefView({
    document: {
      ...doc,
      body: {
        appendChild: node => {
          node.click = () => { clickedHref = node.getAttribute('href') }
          node.remove = () => {}
          return node
        },
      },
    },
    window: {
      Blob: class FakeBlob { constructor(parts, opts) { this.parts = parts; this.opts = opts } },
      URL: { createObjectURL: () => 'blob:egdesk-test-1', revokeObjectURL: () => {} },
      setTimeout: fn => { fn(); return 1 },
    },
    brief: { title: 'Default Download', blocks: [{ type: 'hero', headline: 'Works' }] },
  })
  blobView.element.querySelector('[data-testid="vbrief-export-html"]').dispatch('click')
  assert.equal(clickedHref, 'blob:egdesk-test-1')

  // Phase 20: Print/PDF @page & light-ink rules in briefToStandaloneHtml()
  assert.ok(html.includes('@page{size:A4;margin:16mm 14mm;}'))
  assert.ok(html.includes('print-color-adjust:exact'))
  assert.ok(html.includes('break-inside:avoid'))

  // Phase 20: Interactive SVG tooltips, aria-labels, data-card-ref, and click-to-spotlight across quadrant, sequence steps, and bar-chart
  const spotEvents = []
  const svgBrief = {
    id: 'brief-p20-svg',
    title: 'Interactive SVG Data Points',
    blocks: [
      {
        id: 'p20-seq',
        type: 'sequence',
        title: 'API Calls',
        actors: [
          { id: 'a1', label: 'Agent', cardRef: { label: 'Chat', cardType: 'chat' } },
          { id: 'a2', label: 'Bridge' },
        ],
        messages: [
          { from: 'a1', to: 'a2', label: 'POST /v1/brief/present', note: 'Live SSE push', cardRef: { label: 'Bridge File', cardType: 'file', titleMatch: 'bridge' } },
        ],
      },
      {
        id: 'p20-bar',
        type: 'bar-chart',
        title: 'Latency',
        unit: 'ms',
        items: [
          { label: 'SSE Push', value: 18, caption: 'Loopback', cardRef: { label: 'Live Browser', cardType: 'browser' } },
        ],
      },
      {
        id: 'p20-quad',
        type: 'quadrant',
        title: 'Matrix',
        points: [
          { id: 'qp-1', label: 'Studio Craft', x: 25, y: 92, detail: 'Zero ERP boxes', cardRef: { label: 'Ontology', cardType: 'ontology' } },
          { id: 'qp-2', label: 'Static Point', x: 75, y: 30 },
        ],
      },
    ],
  }
  const tourStops = collectBriefCanvasTourStops(svgBrief)
  assert.equal(tourStops.length, 4)

  const p20View = createVisualBriefView({
    document: doc,
    brief: svgBrief,
    onSpotlight: target => spotEvents.push(target),
  })
  const seqMsg = p20View.element.querySelector('.egd-vbrief-seq-msg')
  assert.equal(seqMsg.getAttribute('data-card-ref'), 'bridge')
  assert.equal(seqMsg.getAttribute('data-clickable'), 'true')
  assert.ok(seqMsg.getAttribute('aria-label').includes('POST /v1/brief/present'))
  assert.ok(seqMsg.querySelector('title').textContent.includes('Live SSE push'))
  seqMsg.dispatch('click')
  assert.equal(spotEvents[0].cardType, 'file')

  const barRow = p20View.element.querySelector('.egd-vbrief-barchart-row')
  assert.equal(barRow.dataset.cardRef, 'browser')
  const barSvg = barRow.querySelector('.egd-vbrief-barchart-svg')
  assert.ok(barSvg.querySelector('title').textContent.includes('SSE Push: 18 ms'))
  assert.ok(barSvg.getAttribute('aria-label').includes('SSE Push: 18 ms'))
  barRow.dispatch('click')
  assert.equal(spotEvents[1].cardType, 'browser')

  const quadPts = p20View.element.querySelectorAll('.egd-vbrief-quad-point')
  assert.equal(quadPts[0].getAttribute('data-card-ref'), 'ontology')
  assert.ok(quadPts[0].getAttribute('aria-label').includes('Studio Craft (25, 92)'))
  assert.ok(quadPts[1].getAttribute('aria-label').includes('Static Point (75, 30)'))
  quadPts[0].dispatch('click')
  assert.equal(spotEvents[2].cardType, 'ontology')

  // Phase 21: Dense-brief TOC quick-filter filters chips + highlights/dims blocks + resets via clear button or Escape
  const filterView = createVisualBriefView({
    document: doc,
    brief: allBlocksBrief,
    hostMode: 'side-dock',
  })
  const tocFilter = filterView.element.querySelector('[data-testid="vbrief-toc-filter"]')
  const tocClear = filterView.element.querySelector('[data-testid="vbrief-toc-filter-clear"]')
  assert.ok(tocFilter && tocClear)
  assert.equal(tocClear.hidden, true)

  tocFilter.value = '2x2'
  tocFilter.dispatch('input')
  assert.equal(tocClear.hidden, false)
  const visibleChips = filterView.element.querySelectorAll('[data-testid="vbrief-toc-chip"]').filter(c => !c.hidden)
  assert.equal(visibleChips.length, 1)
  assert.equal(visibleChips[0].dataset.targetBlockId, 'q1')
  const matchedBlocks = filterView.element.querySelectorAll('.egd-vbrief-block').filter(b => b.dataset.filterMatch === 'true')
  const dimmedBlocks = filterView.element.querySelectorAll('.egd-vbrief-block').filter(b => b.dataset.filterDim === 'true')
  assert.equal(matchedBlocks.length, 1)
  assert.equal(matchedBlocks[0].dataset.briefBlockId, 'q1')
  assert.equal(dimmedBlocks.length, allBlocksBrief.blocks.length - 1)

  // Escape inside filter clears query & stops propagation
  let filterEscStopped = false
  tocFilter.dispatch('keydown', { key: 'Escape', stopPropagation: () => { filterEscStopped = true } })
  assert.equal(filterEscStopped, true)
  assert.equal(tocFilter.value, '')
  assert.equal(tocClear.hidden, true)
  assert.equal(filterView.element.querySelectorAll('[data-testid="vbrief-toc-chip"]').filter(c => !c.hidden).length, allBlocksBrief.blocks.length)
  assert.equal(filterView.element.querySelectorAll('.egd-vbrief-block').filter(b => b.dataset.filterDim === 'true').length, 0)

  // Clear button also resets filter cleanly
  tocFilter.value = 'milestones'
  tocFilter.dispatch('input')
  assert.equal(filterView.element.querySelectorAll('[data-testid="vbrief-toc-chip"]').filter(c => !c.hidden).length, 1)
  tocClear.dispatch('click')
  assert.equal(tocFilter.value, '')
  assert.equal(filterView.element.querySelectorAll('[data-testid="vbrief-toc-chip"]').filter(c => !c.hidden).length, allBlocksBrief.blocks.length)
})

test('Wave 2-B Native Inspector Side-Dock: single-row header, compact 1-line stepper, timestamp, and passive scroll + ResizeObserver cues', () => {
  // 1. Pure helpers: computeBriefScrollCues & formatBriefTimestamp
  assert.deepEqual(computeBriefScrollCues({ scrollTop: 0, clientHeight: 500, scrollHeight: 480 }), {
    scrollable: false,
    scrollTop: false,
    scrollBottom: false,
  })
  assert.deepEqual(computeBriefScrollCues({ scrollTop: 0, clientHeight: 500, scrollHeight: 1200 }), {
    scrollable: true,
    scrollTop: false,
    scrollBottom: true,
  })
  assert.deepEqual(computeBriefScrollCues({ scrollTop: 300, clientHeight: 500, scrollHeight: 1200 }), {
    scrollable: true,
    scrollTop: true,
    scrollBottom: true,
  })
  assert.deepEqual(computeBriefScrollCues({ scrollTop: 700, clientHeight: 500, scrollHeight: 1200 }), {
    scrollable: true,
    scrollTop: true,
    scrollBottom: false,
  })

  assert.equal(formatBriefTimestamp(0), '')
  assert.equal(formatBriefTimestamp(2000), '')
  const fixedNow = new Date(2026, 11, 10, 14, 30, 0).getTime()
  const sameDayTs = new Date(2026, 11, 10, 3, 45, 0).getTime()
  const prevDayTs = new Date(2026, 11, 9, 23, 15, 0).getTime()
  assert.equal(formatBriefTimestamp(sameDayTs, fixedNow), '03:45')
  assert.equal(formatBriefTimestamp(prevDayTs, fixedNow), '12.09 23:15')

  // 2. Native Side-Dock Inspector DOM + ResizeObserver + passive scroll cue wiring
  const doc = createStrictFakeDocument()
  const observedTargets = []
  let disconnectCount = 0
  let activeObserverCb = null
  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb
      activeObserverCb = cb
    }
    observe(target) { observedTargets.push(target) }
    disconnect() { disconnectCount++ }
  }

  let unpinned = null
  const view = createVisualBriefView({
    document: doc,
    window: { ResizeObserver: FakeResizeObserver },
    hostMode: 'side-dock',
    onPresentFocus: () => {},
    onPinToSideDock: () => {},
    onUnpinToCanvas: b => { unpinned = b },
    onDismiss: () => {},
    brief: {
      id: 'brief-native-inspector-1',
      title: 'Native Inspector Side-Dock Brief',
      subtitle: 'Calm hairline editorial surface',
      createdAt: sameDayTs,
      updatedAt: sameDayTs,
      source: { agent: 'antigravity', label: 'Antigravity' },
      blocks: [
        { id: 'h1', type: 'hero', headline: 'Inspector Overview' },
        { id: 'm1', type: 'metrics', title: 'Metrics', items: [{ label: 'Latency', value: '18', unit: 'ms' }] },
      ],
      steps: [
        { id: 's1', title: 'Overview', caption: 'Inspect top summary', blockIds: ['h1'] },
        { id: 's2', title: 'Metrics', caption: 'Inspect latency numbers', blockIds: ['m1'] },
        { id: 's3', title: 'Wrap Up', caption: 'Final check', blockIds: ['m1'] },
      ],
    },
  })

  // Root surface contract for Wave 2-C CSS
  assert.equal(view.element.dataset.egdBriefHost, 'side-dock')
  assert.equal(view.element.dataset.briefSurface, 'inspector')

  // Single-row eyebrow + utility cluster header; '캔버스로' moved inside ⋯ menu
  const header = view.element.querySelector('.egd-vbrief-header')
  assert.equal(header.dataset.briefHeader, 'inspector')
  const headerBar = view.element.querySelector('[data-testid="vbrief-header-bar"]')
  assert.ok(headerBar, 'inspector header renders single-row eyebrow+utility bar')
  const tsEl = headerBar.querySelector('[data-testid="vbrief-timestamp"]')
  assert.ok(tsEl && tsEl.tagName === 'time')
  assert.ok(tsEl.getAttribute('datetime'))

  const actions = headerBar.querySelector('.egd-vbrief-actions')
  assert.equal(actions.dataset.compact, 'true')
  const moreMenu = actions.querySelector('[data-testid="vbrief-more-menu"]')
  const unpinInMenu = moreMenu.querySelector('[data-testid="vbrief-unpin-canvas"]')
  assert.ok(unpinInMenu, 'Side-Dock moves 캔버스로 cleanly inside overflow menu')
  assert.equal(unpinInMenu.getAttribute('role'), 'menuitem')
  unpinInMenu.dispatch('click')
  assert.equal(unpinned?.id, 'brief-native-inspector-1')

  // Compact 1-line stepper bar (◀  1 / N · Step Title  ▶) with zero wrapping pills
  const tour = view.element.querySelector('[data-testid="vbrief-tour"]')
  assert.equal(tour.dataset.compact, 'true')
  assert.equal(tour.querySelectorAll('.egd-vbrief-tour-pill').length, 0)
  assert.equal(tour.querySelector('[data-testid="vbrief-step-prev"]').textContent, '◀')
  assert.equal(tour.querySelector('[data-testid="vbrief-step-next"]').textContent, '▶')
  assert.equal(tour.querySelector('[data-testid="vbrief-step-counter"]').textContent, '1 / 3')
  assert.equal(tour.querySelector('[data-testid="vbrief-step-title"]').textContent, 'Overview')
  assert.equal(tour.querySelector('[data-testid="vbrief-tour-hint"]').hidden, true)
  assert.equal(tour.querySelector('[data-testid="vbrief-step-caption"]').hidden, true)

  tour.querySelector('[data-testid="vbrief-step-next"]').dispatch('click')
  assert.equal(tour.querySelector('[data-testid="vbrief-step-counter"]').textContent, '2 / 3')
  assert.equal(tour.querySelector('[data-testid="vbrief-step-title"]').textContent, 'Metrics')

  // Passive scroll listener & ResizeObserver scroll-edge cues
  const scrollOpts = view.element.listenerOpts?.get('scroll') || []
  assert.equal(scrollOpts.length, 1)
  assert.deepEqual(scrollOpts[0], { passive: true })
  assert.ok(observedTargets.includes(view.element))
  assert.ok(observedTargets.includes(view.element.querySelector('.egd-vbrief-body')))

  view.element.clientHeight = 400
  view.element.scrollHeight = 1200
  view.element.scrollTop = 0
  activeObserverCb()
  assert.equal(view.element.dataset.scrollable, 'true')
  assert.equal(view.element.dataset.scrollTop, 'false')
  assert.equal(view.element.dataset.scrollBottom, 'true')

  view.element.scrollTop = 260
  view.element.dispatch('scroll')
  assert.equal(view.element.dataset.scrollTop, 'true')
  assert.equal(view.element.dataset.scrollBottom, 'true')

  view.element.scrollTop = 800
  view.element.dispatch('scroll')
  assert.equal(view.element.dataset.scrollTop, 'true')
  assert.equal(view.element.dataset.scrollBottom, 'false')

  view.element.scrollHeight = 360
  activeObserverCb()
  assert.equal(view.element.dataset.scrollable, 'false')
  assert.equal(view.element.dataset.scrollTop, 'false')
  assert.equal(view.element.dataset.scrollBottom, 'false')

  // Switching to Canvas restores deck surface & horizontal step pills
  view.setHostMode('canvas')
  assert.equal(view.element.dataset.briefSurface, 'deck')
  assert.equal(view.element.querySelector('.egd-vbrief-header').dataset.briefHeader, 'deck')
  assert.equal(view.element.querySelector('[data-testid="vbrief-header-bar"]'), null)
  assert.ok(view.element.querySelector('[data-testid="vbrief-pin-side-dock"]'))
  assert.equal(view.element.querySelector('[data-testid="vbrief-tour"]').dataset.compact, 'false')
  assert.equal(view.element.querySelectorAll('.egd-vbrief-tour-pill').length, 3)

  // Destroy disconnects ResizeObserver and removes passive scroll listener cleanly
  const disconnectsBefore = disconnectCount
  view.destroy()
  assert.equal(disconnectCount, disconnectsBefore + 1)
  assert.equal((view.element.listeners.get('scroll') || []).length, 0)
})

test('Round 3 Prezi Spatial Tour: breadcrumb chip, enriched tour-step detail, and 15-block Inspector compactness + XSS-safe HTML export', () => {
  const preziTpl = getVisualBriefTemplate('prezi-spatial-walkthrough')
  assert.ok(preziTpl && preziTpl.example)

  // 1. collectBriefCanvasTourStops preserves Prezi spatial hints (level, parentRef, zoomHint, breadcrumb)
  const stops = collectBriefCanvasTourStops(preziTpl.example)
  assert.ok(stops.length >= 4)
  assert.equal(stops[0].level, 'desk')
  assert.equal(stops[0].zoomHint, 0.28)
  assert.equal(stops[1].level, 'entity')
  assert.equal(stops[1].parentRef, '전체 보기')
  assert.equal(stops[1].breadcrumb, '전체 보기 › 서버 그룹')
  assert.equal(stops[2].level, 'card')
  assert.equal(stops[2].parentRef, '서버 그룹')
  assert.equal(stops[2].zoomHint, 1.0)
  assert.equal(stops[2].breadcrumb, '전체 보기 › 서버 그룹 › Supabase')
  assert.equal(stops[3].level, 'detail')
  assert.equal(stops[3].zoomHint, 1.55)

  // 2. Guided Canvas Tour dispatches spatial detail & renders calm Prezi breadcrumb chip
  const doc = createStrictFakeDocument()
  const tourSteps = []
  const spotlightEvents = []
  const view = createVisualBriefView({
    document: doc,
    brief: preziTpl.example,
    hostMode: 'side-dock',
    onSpotlight: (target, meta) => spotlightEvents.push({ target, meta }),
  })
  view.element.addEventListener('egdesk-brief-tour-step', ev => tourSteps.push(ev.detail))

  // Step bar renders initial Prezi breadcrumb chip and updates on step navigation
  const stepCrumb = view.element.querySelector('[data-testid="vbrief-step-prezi-crumb"]')
  assert.ok(stepCrumb)
  assert.equal(stepCrumb.hidden, false)
  assert.equal(stepCrumb.dataset.preziLevel, 'desk')
  assert.equal(stepCrumb.textContent, '전체 보기')

  view.selectStep(2)
  assert.equal(stepCrumb.dataset.preziLevel, 'card')
  assert.equal(stepCrumb.textContent, '전체 보기 › 서버 그룹 › Supabase')
  assert.equal(spotlightEvents.length, 1)
  assert.equal(spotlightEvents[0].meta.level, 'card')
  assert.equal(spotlightEvents[0].meta.parentRef, '서버 그룹')
  assert.equal(spotlightEvents[0].meta.zoomHint, 1.0)
  assert.equal(spotlightEvents[0].meta.breadcrumb, '전체 보기 › 서버 그룹 › Supabase')

  // Start Guided Canvas Tour and step to Supabase stop
  view.element.querySelector('[data-testid="vbrief-canvas-tour-start"]').dispatch('click')
  assert.equal(tourSteps.length, 1)
  assert.equal(tourSteps[0].level, 'desk')
  assert.equal(tourSteps[0].zoomHint, 0.28)
  assert.equal(tourSteps[0].breadcrumb, '전체 보기')
  assert.equal(view.element.querySelector('[data-testid="vbrief-tour-prezi-crumb"]').textContent, '전체 보기')

  view.startCanvasTour(2)
  assert.equal(tourSteps.length, 2)
  assert.equal(tourSteps[1].level, 'card')
  assert.equal(tourSteps[1].parentRef, '서버 그룹')
  assert.equal(tourSteps[1].zoomHint, 1.0)
  assert.equal(tourSteps[1].cardRef.titleMatch, 'Supabase')
  const tourCrumb = view.element.querySelector('[data-testid="vbrief-tour-prezi-crumb"]')
  assert.ok(tourCrumb)
  assert.equal(tourCrumb.dataset.preziLevel, 'card')
  assert.equal(tourCrumb.textContent, '전체 보기 › 서버 그룹 › Supabase')
  view.destroy()

  // Non-Prezi brief omits breadcrumb chips cleanly
  const plainView = createVisualBriefView({
    document: doc,
    brief: getVisualBriefTemplate('studio-architecture-tour').example,
    hostMode: 'side-dock',
  })
  assert.equal(plainView.element.querySelector('[data-testid="vbrief-step-prezi-crumb"]'), null)
  plainView.startCanvasTour(0)
  assert.equal(plainView.element.querySelector('[data-testid="vbrief-tour-prezi-crumb"]'), null)
  plainView.destroy()

  // 3. 15-Block Inspector Compactness Audit (data-brief-surface="inspector")
  const longMetricLabel = '아주 긴 메트릭 라벨: Side-Dock 420px 및 KakaoTalk Stack 툴팁 확인'
  const longMetricCaption = '긴 보조 캡션 설명 텍스트는 title 툴팁으로 전체 문구를 읽을 수 있습니다'
  const all15InspectorBrief = {
    title: '15-Block Inspector Compactness Audit',
    subtitle: '   ',
    summary: '   ',
    tags: ['   ', ''],
    blocks: [
      { id: 'i1', type: 'hero', headline: 'Compact Hero', eyebrow: '  ', lead: '  ', badges: ['  '] },
      {
        id: 'i2',
        type: 'metrics',
        title: 'Narrow Pane KPIs',
        items: [
          { label: longMetricLabel, value: '99.9', unit: '%', delta: '+1.2%', trend: 'up', caption: longMetricCaption },
          { label: 'Compact Only', value: '42', caption: '   ' },
        ],
      },
      { id: 'i3', type: 'flow', title: 'Flow', nodes: [{ id: 'a', label: 'Desk', level: 'desk' }, { id: 'b', label: 'Card', level: 'card', parentRef: '서버 그룹' }], edges: [{ from: 'a', to: 'b' }] },
      { id: 'i4', type: 'compare', title: 'Compare', left: { heading: 'Left', badge: '  ', summary: '  ', points: ['A'] }, right: { heading: 'Right', points: ['B'] }, verdict: '   ' },
      { id: 'i5', type: 'code', title: 'Code', filename: 'very/long/path/to/inspector/compact/module.sys.mjs', language: 'js', content: 'export const ok = true' },
      { id: 'i6', type: 'checklist', title: 'Checklist', items: [{ label: 'Long checklist item label for narrow inspector', detail: '   ', owner: '  ', status: 'todo' }] },
      { id: 'i7', type: 'checklist', variant: 'matrix', title: 'Matrix', columns: ['Latency', 'Safety'], rows: [{ label: 'Option A', cells: ['Fast', 'Safe'] }] },
      { id: 'i8', type: 'callout', tone: 'info', title: '  ', body: 'Clean callout body' },
      { id: 'i9', type: 'spotlight', title: 'Spotlight', caption: '   ', targets: [{ label: 'Supabase', cardType: 'browser', level: 'card', parentRef: '서버 그룹', note: '   ' }] },
      { id: 'i10', type: 'bar-chart', title: 'Bar Chart', subtitle: '   ', items: [{ label: 'Coverage', value: 100, caption: '   ' }] },
      { id: 'i11', type: 'timeline', title: 'Timeline', items: [{ title: 'No Meta Row Item', time: '   ', badge: '   ', detail: '   ' }] },
      { id: 'i12', type: 'tabs', title: 'Tabs', tabs: [{ id: 't1', label: 'Overview', badge: '  ', summary: '   ', items: ['Clean item'] }] },
      { id: 'i13', type: 'layers', title: 'Layers', subtitle: '   ', layers: [{ name: 'UI Layer', badge: '  ', caption: '   ', items: [{ label: 'Inspector', detail: '   ' }] }] },
      { id: 'i14', type: 'sequence', title: 'Sequence', subtitle: '   ', actors: [{ id: 'a1', label: 'Agent' }, { id: 'a2', label: 'Desk' }], messages: [{ from: 'a1', to: 'a2', label: 'Push' }] },
      { id: 'i15', type: 'actions', title: 'Actions', caption: '   ', items: [{ label: 'Ask Follow-up', type: 'ask-chat', prompt: 'Check details', detail: '   ' }] },
      { id: 'i16', type: 'quadrant', title: 'Quadrant', subtitle: '   ', points: [{ label: 'Prezi Tour', x: 25, y: 90 }] },
    ],
  }

  const inspView = createVisualBriefView({
    document: doc,
    brief: all15InspectorBrief,
    hostMode: 'side-dock',
  })
  assert.equal(inspView.element.dataset.briefSurface, 'inspector')
  assert.equal(inspView.element.querySelectorAll('.egd-vbrief-block').length, 16)

  // Zero redundant empty captions / subtitles / tags / meta rows
  assert.equal(inspView.element.querySelector('.egd-vbrief-tags'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-subtitle'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-summary'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-hero-eyebrow'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-hero-lead'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-hero-badges'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-compare-verdict'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-spotlight-caption'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-spotlight-note'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-barchart-sub'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-barchart-caption'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-timeline-meta'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-timeline-detail'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-layers-sub'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-layer-caption'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-seq-sub'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-actions-caption'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-action-detail'), null)
  assert.equal(inspView.element.querySelector('.egd-vbrief-quad-sub'), null)

  // Metrics items carry crisp title tooltips for narrow 420px Side-Dock & KakaoTalk Stack panes
  const metricsGrid = inspView.element.querySelector('.egd-vbrief-metrics-grid')
  assert.equal(metricsGrid.dataset.compact, 'true')
  assert.equal(metricsGrid.dataset.count, '2')
  const metricLabels = inspView.element.querySelectorAll('.egd-vbrief-metric-label')
  assert.equal(metricLabels[0].getAttribute('title'), longMetricLabel)
  const metricCaptions = inspView.element.querySelectorAll('.egd-vbrief-metric-caption')
  assert.equal(metricCaptions.length, 1)
  assert.equal(metricCaptions[0].getAttribute('title'), longMetricCaption)
  const metricDeltas = inspView.element.querySelectorAll('.egd-vbrief-metric-delta')
  assert.equal(metricDeltas.length, 1)
  assert.equal(metricDeltas[0].getAttribute('title'), '↑ +1.2%')

  // 4. Standalone HTML export reflects Prezi level hints cleanly with zero XSS and zero [object Object]
  const xssPreziBrief = {
    title: 'Prezi Export <script>alert(1)</script>',
    blocks: [
      {
        id: 'xf',
        type: 'flow',
        nodes: [{ id: 'n1', label: 'Supabase', level: 'card', parentRef: '서버 <b>그룹</b>' }],
      },
      {
        id: 'xs',
        type: 'spotlight',
        targets: [{ label: 'Supabase', cardType: 'browser', level: 'card', parentRef: '서버 <b>그룹</b>' }],
      },
      {
        id: 'xt',
        type: 'timeline',
        items: [{ title: 'No Meta Timeline' }],
      },
    ],
    steps: [
      {
        id: 'xst1',
        title: 'Inspect <img src=x onerror=alert(1)>',
        caption: 'Safe caption',
        level: 'card',
        parentRef: '서버 <script>bad</script>',
      },
    ],
  }
  const html = briefToStandaloneHtml(xssPreziBrief)
  assert.equal(html.includes('[object Object]'), false)
  assert.equal(html.includes('<script>alert(1)</script>'), false)
  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false)
  assert.equal(html.includes('<script>bad</script>'), false)
  assert.equal(html.includes('<div class="tl-meta"></div>'), false)
  assert.ok(html.includes('data-prezi-level="card"'))
  assert.ok(html.includes('전체 보기 › 서버 &lt;b&gt;그룹&lt;/b&gt; › Supabase'))
  inspView.destroy()
})

test('R11 Export & Shell parity: briefToStandaloneHtml() & briefToMarkdown() include XSS-escaped userNotes with zero duplicate user-note-* text', () => {
  const userNoteBody = '오후 5시 15분 라이브 반영 전 최종 확인'
  const agentNoteRaw = '<script>alert(7)</script><img src=x onerror=alert(8)>Keep p99 < 40ms & verify Dark Mode'
  const agentNoteClean = 'Keep p99 < 40ms & verify Dark Mode'

  const collabBrief = {
    id: 'brief-r11-export',
    title: 'R11 Export Parity Brief',
    blocks: [
      { id: 'h1', type: 'hero', headline: 'Release Readiness', lead: 'All checks green.' },
      { id: 'user-note-1', type: 'callout', tone: 'tip', title: '내 메모', body: userNoteBody },
    ],
    userNotes: [
      { nodeId: 'sb-brief-r11-export-h1', blockId: 'h1', blockIndex: 0, text: agentNoteRaw, updatedAt: 1700000000001 },
      { nodeId: 'sb-brief-r11-export-user-note-1', blockId: 'user-note-1', blockIndex: 1, text: userNoteBody, updatedAt: 1700000000002 },
    ],
  }

  // 1. Mode A Shell renders agent hero note, suppresses duplicate user-note-1 box
  const doc = createStrictFakeDocument()
  const view = createVisualBriefView({
    document: doc,
    hostMode: 'side-dock',
    brief: collabBrief,
  })
  const blocks = view.element.querySelectorAll('.egd-vbrief-block')
  const heroBlock = blocks.find(b => b.dataset.briefBlockId === 'h1')
  assert.ok(heroBlock)
  const heroNote = heroBlock.querySelector('.egd-vbrief-user-note')
  assert.ok(heroNote, 'Agent hero card must render .egd-vbrief-user-note')
  assert.ok(heroNote.textContent.includes(agentNoteClean))

  const userNoteBlock = blocks.find(b => b.dataset.briefBlockId === 'user-note-1')
  assert.ok(userNoteBlock)
  assert.equal(userNoteBlock.querySelector('.egd-vbrief-callout-body').textContent, userNoteBody)
  assert.equal(userNoteBlock.querySelector('.egd-vbrief-user-note'), null, 'user-note-1 must NOT render duplicate .egd-vbrief-user-note')
  view.destroy()

  // 2. briefToStandaloneHtml(brief): includes XSS-escaped agent userNote, zero [object Object], zero duplicate user-note-1 text
  const html = briefToStandaloneHtml(collabBrief)
  assert.equal(/<script\b/i.test(html), false, 'Standalone HTML must contain ZERO <script> tags')
  assert.equal(/<img\b/i.test(html), false, 'Standalone HTML must escape raw <img> tags')
  assert.equal(html.includes('[object Object]'), false)
  assert.ok(html.includes('class="user-note"'), 'Standalone HTML must render agent card userNote')
  assert.ok(html.includes('Keep p99 &lt; 40ms &amp; verify Dark Mode'), 'Standalone HTML must XSS-escape userNote text')
  assert.equal(html.split(userNoteBody).length - 1, 1, 'user-note-1 text must appear EXACTLY ONCE in standalone HTML')

  // Unvalidated fallback path still XSS-escapes raw <script> in userNotes
  const invalidFallbackHtml = briefToStandaloneHtml({
    title: 'Fallback XSS Check',
    blocks: [],
    userNotes: [{ nodeId: 'orphan-1', text: '<script>xss()</script>Safe & sound' }],
  })
  assert.equal(/<script\b/i.test(invalidFallbackHtml), false)
  assert.ok(invalidFallbackHtml.includes('&lt;script&gt;xss()&lt;/script&gt;Safe &amp; sound'))

  // 3. briefToMarkdown(brief): includes agent userNote under ## User Notes without duplicating user-note-1 body text
  const md = briefToMarkdown(collabBrief)
  assert.ok(md.includes('## User Notes'))
  assert.ok(md.includes(agentNoteRaw) || md.includes(agentNoteClean))
  assert.equal(md.split(userNoteBody).length - 1, 1, 'user-note-1 text must appear EXACTLY ONCE in Markdown export')

  // When the ONLY userNote belongs to a user-note-* card matching its body, Markdown omits redundant ## User Notes section
  const onlyUserCardBrief = {
    id: 'brief-r11-only-card',
    title: 'Only User Card',
    blocks: [
      { id: 'h1', type: 'hero', headline: 'Summary' },
      { id: 'user-note-1', type: 'callout', tone: 'tip', title: '내 메모', body: userNoteBody },
    ],
    userNotes: [
      { nodeId: 'sb-brief-r11-only-card-user-note-1', blockId: 'user-note-1', blockIndex: 1, text: userNoteBody, updatedAt: 1700000000002 },
    ],
  }
  const mdOnlyCard = briefToMarkdown(onlyUserCardBrief)
  assert.equal(mdOnlyCard.split(userNoteBody).length - 1, 1)
  assert.equal(mdOnlyCard.includes('## User Notes'), false)

  // Legacy brief with stale '새 메모' body + saved userNotes upgrades cleanly in HTML & Markdown exports
  const legacyBrief = {
    id: 'brief-r11-legacy',
    title: 'Legacy Note Upgrade',
    blocks: [
      { id: 'user-note-1', type: 'callout', tone: 'tip', title: '내 메모', body: '새 메모' },
    ],
    userNotes: [
      { nodeId: 'sb-brief-r11-legacy-user-note-1', blockId: 'user-note-1', blockIndex: 0, text: userNoteBody },
    ],
  }
  const legacyHtml = briefToStandaloneHtml(legacyBrief)
  assert.equal(legacyHtml.includes('새 메모'), false)
  assert.equal(legacyHtml.split(userNoteBody).length - 1, 1)
  const legacyMd = briefToMarkdown(legacyBrief)
  assert.equal(legacyMd.includes('새 메모'), false)
  assert.equal(legacyMd.split(userNoteBody).length - 1, 1)
})
