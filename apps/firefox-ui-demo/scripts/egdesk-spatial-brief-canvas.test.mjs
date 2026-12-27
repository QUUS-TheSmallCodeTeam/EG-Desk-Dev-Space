import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FLOW_NODE_KIND_LABELS,
  SPATIAL_BRIEF_DEFAULTS,
  computeEdgePathAround,
  computeSpatialEdgePath,
  createSpatialBriefController,
  projectBriefToSpatialPlan,
} from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import {
  VISUAL_BRIEF_DISPLAY_MODES as OVERLAY_DISPLAY_MODES,
  validateVisualBrief as validateOverlayBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import {
  VISUAL_BRIEF_DISPLAY_MODES as HELPER_DISPLAY_MODES,
  validateVisualBrief as validateHelperBrief,
} from '../helper/egdesk-brief-schema.mjs';
import {
  BRIEF_MCP_TOOLS,
  createBriefMcpServer,
} from '../helper/egdesk-brief-mcp-core.mjs';
import {
  BRIEF_SPATIAL_TOGGLE_EVENT,
  createVisualBriefView,
} from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import {
  VISUAL_BRIEF_SPATIAL_TOGGLE_EVENT,
  createVisualBriefHost,
  resolveBriefHostMode,
} from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Strict XSS-hardened DOM fake (forbids innerHTML / outerHTML / insertAdjacentHTML)
 * with namespace tracking, parentNode removal, style, dataset, and event dispatch.
 */
function createStrictSpatialDom() {
  class FakeNode {
    constructor(tagName, namespaceURI = null) {
      this.tagName = String(tagName || 'div').toLowerCase();
      this.namespaceURI = namespaceURI;
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this._textContent = '';
      this.classList = {
        add: cls => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          set.add(cls);
          this.className = [...set].join(' ');
        },
        remove: cls => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          set.delete(cls);
          this.className = [...set].join(' ');
        },
        contains: cls => this.className.split(/\s+/).includes(cls),
      };
    }

    get innerHTML() { throw new Error('SECURITY VIOLATION: innerHTML read forbidden'); }
    set innerHTML(_) { throw new Error('SECURITY VIOLATION: innerHTML write forbidden'); }
    get outerHTML() { throw new Error('SECURITY VIOLATION: outerHTML read forbidden'); }
    set outerHTML(_) { throw new Error('SECURITY VIOLATION: outerHTML write forbidden'); }
    insertAdjacentHTML() { throw new Error('SECURITY VIOLATION: insertAdjacentHTML forbidden'); }

    get isConnected() {
      let curr = this;
      while (curr.parentNode) curr = curr.parentNode;
      return curr._isRoot === true;
    }

    get className() { return this.attrs.get('class') || ''; }
    set className(v) { this.attrs.set('class', String(v)); }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this._textContent = String(v);
      for (const c of this.children) c.parentNode = null;
      this.children = [];
    }

    setAttribute(k, v) { this.attrs.set(String(k), String(v)); }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
    removeAttribute(k) { this.attrs.delete(String(k)); }

    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._textContent = '';
      for (const n of nodes) this.appendChild(n);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    contains(target) {
      if (target === this) return true;
      for (const child of this.children) {
        if (child.contains(target)) return true;
      }
      return false;
    }

    dispatch(type, event = {}) {
      let stopped = false;
      const ev = {
        target: this,
        preventDefault() {},
        stopPropagation() { stopped = true; },
        get propagationStopped() { return stopped; },
        ...event,
        type,
      };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
      if (ev.bubbles && !ev.propagationStopped && this.parentNode && typeof this.parentNode.dispatchEvent === 'function') {
        this.parentNode.dispatchEvent(ev);
      }
      return ev;
    }

    dispatchEvent(event) {
      if (!event?.type) return false;
      for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
      if (event.bubbles && !event.propagationStopped && this.parentNode && typeof this.parentNode.dispatchEvent === 'function') {
        this.parentNode.dispatchEvent(event);
      }
      return true;
    }

    matchesSelector(sel) {
      if (sel.startsWith('.')) {
        return this.className.split(/\s+/).includes(sel.slice(1));
      }
      const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(sel);
      if (attrMatch) {
        const [, attrName, expected] = attrMatch;
        if (this.attrs.get(attrName) === expected) return true;
        if (attrName.startsWith('data-')) {
          const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          return this.dataset[camel] === expected;
        }
        return false;
      }
      return this.tagName === sel.toLowerCase();
    }

    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (child.matchesSelector(sel)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  const docListeners = new Map();
  const rootStage = new FakeNode('div', HTML_NS);
  rootStage._isRoot = true;
  const worldLayer = new FakeNode('div', HTML_NS);
  const edgeLayer = new FakeNode('div', HTML_NS);
  rootStage.appendChild(edgeLayer);
  rootStage.appendChild(worldLayer);

  const doc = {
    body: rootStage,
    createElement: tag => new FakeNode(tag, null),
    createElementNS: (ns, tag) => new FakeNode(tag, ns),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, event = {}) {
      const ev = { preventDefault() {}, stopPropagation() {}, ...event, type };
      for (const fn of [...(docListeners.get(type) || [])]) fn(ev);
      return ev;
    },
  };

  return { doc, rootStage, worldLayer, edgeLayer, FakeNode };
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function parseCubicBezierD(d) {
  const m = /^M\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+C\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/.exec(String(d || '').trim());
  assert.ok(m, `Expected valid cubic Bezier path d, got: ${d}`);
  return {
    x1: Number(m[1]), y1: Number(m[2]),
    c1x: Number(m[3]), c1y: Number(m[4]),
    c2x: Number(m[5]), c2y: Number(m[6]),
    x2: Number(m[7]), y2: Number(m[8]),
  };
}

function evalCubicBezier(bez, t) {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * bez.x1 + 3 * mt * mt * t * bez.c1x + 3 * mt * t * t * bez.c2x + t * t * t * bez.x2,
    y: mt * mt * mt * bez.y1 + 3 * mt * mt * t * bez.c1y + 3 * mt * t * t * bez.c2y + t * t * t * bez.y2,
  };
}

function pointStrictlyInsideRect(pt, rect, margin = 1) {
  return pt.x > rect.x + margin
    && pt.x < rect.x + rect.width - margin
    && pt.y > rect.y + margin
    && pt.y < rect.y + rect.height - margin;
}

function sampleSpatialBrief(overrides = {}) {
  return {
    id: 'brief-spatial-arch',
    title: 'Spatial Architecture Overview',
    subtitle: 'Unified Mode B Canvas body and Mode A Side-Dock shell',
    displayMode: 'spatial-canvas',
    accent: 'primary',
    source: { agent: 'antigravity', label: 'Antigravity' },
    blocks: [
      {
        id: 'b-hero',
        type: 'hero',
        eyebrow: 'ARCHITECTURE',
        headline: 'Single Source of Truth Spatial Brief',
        lead: 'Explain architectures with real connected spatial cards on the infinite Canvas.',
        badges: ['Zero innerHTML', 'Live SVG Arrows'],
      },
      {
        id: 'b-metrics',
        type: 'metrics',
        title: 'Key Metrics',
        items: [
          { label: 'Overlap', value: '0', unit: 'px', tone: 'success' },
          { label: 'Max Cards', value: '12', unit: 'nodes', tone: 'primary' },
        ],
      },
      {
        id: 'b-flow',
        type: 'flow',
        title: 'Pipeline Flow',
        nodes: [
          {
            id: 'fn-mcp',
            label: 'MCP Tool',
            sublabel: 'Schema validation',
            kind: 'agent',
            tone: 'primary',
            cardRef: { label: 'Bridge Server', cardId: 'card-file-bridge' },
          },
          {
            id: 'fn-canvas',
            label: 'Spatial Canvas',
            sublabel: 'Group frame + cards',
            kind: 'process',
            tone: 'info',
            cardRef: { label: 'Ontology Map', cardType: 'ontology', titleMatch: '기억 지도' },
          },
          {
            id: 'fn-shell',
            label: 'Side Shell',
            sublabel: 'TOC + Steps',
            kind: 'end',
            tone: 'success',
          },
        ],
        edges: [
          { from: 'fn-mcp', to: 'fn-canvas', label: 'SSE push' },
          { from: 'fn-canvas', to: 'fn-shell', label: 'sync state', style: 'dashed' },
        ],
      },
      {
        id: 'b-check',
        type: 'checklist',
        title: 'Verification Checklist',
        items: [
          { id: 'c1', label: 'Verify zero box overlap', status: 'done' },
          { id: 'c2', label: 'Verify live drag edge updates', status: 'todo' },
        ],
      },
      {
        id: 'b-spot',
        type: 'spotlight',
        title: 'Linked Desk Cards',
        targets: [
          { label: 'Live Browser', cardType: 'browser', titleMatch: 'Dashboard' },
        ],
      },
    ],
    steps: [
      { id: 's1', title: 'Overview', caption: 'Frame overview', blockIds: ['b-hero'] },
      { id: 's2', title: 'Metrics', caption: 'Inspect metrics', blockIds: ['b-metrics'] },
      { id: 's3', title: 'Pipeline', caption: 'Inspect flow nodes', blockIds: ['b-flow'] },
      { id: 's4', title: 'Checklist', caption: 'Confirm checklist', blockIds: ['b-check'] },
    ],
    ...overrides,
  };
}

test('projectBriefToSpatialPlan computes collision-free 2D layout, enclosing frame, narrative/flow edges, live cardRef edges, and Prezi cameraPlan', () => {
  const openCanvasCards = [
    { id: 'card-file-bridge', type: 'file', title: 'egdesk-brief-http.mjs', geometry: { x: 1480, y: 180, width: 420, height: 300 } },
    { id: 'card-onto-1', type: 'ontology', title: '기억 지도 V2', geometry: { x: 1480, y: 560, width: 460, height: 340 } },
    { id: 'card-browser-1', type: 'browser', title: 'Live Dashboard', geometry: { x: 1480, y: 980, width: 520, height: 360 } },
  ];

  const plan = projectBriefToSpatialPlan(sampleSpatialBrief(), {
    originX: 100,
    originY: 80,
    openCanvasCards,
  });

  // 5 blocks where the 3-node flow block expands cleanly: 4 + 3 = 7 spatial cards (<= 12)
  assert.equal(plan.nodes.length, 7);
  assert.ok(plan.nodes.length <= SPATIAL_BRIEF_DEFAULTS.maxNodes);

  // Every node has required metadata
  for (const n of plan.nodes) {
    assert.ok(n.nodeId);
    assert.equal(n.briefId, 'brief-spatial-arch');
    assert.ok(Number.isInteger(n.blockIndex));
    assert.ok(n.blockType);
    assert.ok(n.title);
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
    assert.ok(n.width > 0 && n.height > 0);
    assert.ok(n.level);
    assert.ok(n.parentRef);
    assert.ok(Number.isFinite(n.zoomHint));
  }

  // Zero overlapping bounding boxes across all pairs of spatial nodes
  for (let i = 0; i < plan.nodes.length; i++) {
    for (let j = i + 1; j < plan.nodes.length; j++) {
      assert.equal(
        rectsOverlap(plan.nodes[i], plan.nodes[j]),
        false,
        `Nodes ${plan.nodes[i].nodeId} and ${plan.nodes[j].nodeId} must not overlap`
      );
    }
  }

  // Hero + Metrics sit cleanly on top companion row with exact gapX = 64
  const heroNode = plan.nodes.find(n => n.blockId === 'b-hero');
  const metricsNode = plan.nodes.find(n => n.blockId === 'b-metrics');
  assert.equal(heroNode.y, metricsNode.y);
  assert.equal(SPATIAL_BRIEF_DEFAULTS.gapX, 64);
  assert.equal(SPATIAL_BRIEF_DEFAULTS.gapY, 44);
  assert.equal(metricsNode.x - (heroNode.x + heroNode.width), SPATIAL_BRIEF_DEFAULTS.gapX);

  // Frame strictly encloses every node with padTop=68, padX=36, padBottom=36
  const minX = Math.min(...plan.nodes.map(n => n.x));
  const minY = Math.min(...plan.nodes.map(n => n.y));
  const maxX = Math.max(...plan.nodes.map(n => n.x + n.width));
  const maxY = Math.max(...plan.nodes.map(n => n.y + n.height));
  assert.equal(plan.frame.x, minX - 36);
  assert.equal(plan.frame.y, minY - 68);
  assert.equal(plan.frame.x + plan.frame.width, maxX + 36);
  assert.equal(plan.frame.y + plan.frame.height, maxY + 36);

  // Edges include flow edges, narrative edges, and dashed live Canvas card-ref edges
  const flowEdges = plan.edges.filter(e => e.kind === 'flow');
  const narrativeEdges = plan.edges.filter(e => e.kind === 'narrative');
  const cardRefEdges = plan.edges.filter(e => e.kind === 'card-ref');

  assert.equal(flowEdges.length, 2);
  assert.equal(flowEdges[0].label, 'SSE push');
  assert.ok(narrativeEdges.length >= 3);
  assert.equal(cardRefEdges.length, 3);
  assert.deepEqual(
    cardRefEdges.map(e => e.targetCardId).sort(),
    ['card-browser-1', 'card-file-bridge', 'card-onto-1']
  );
  for (const e of plan.edges) {
    parseCubicBezierD(e.d);
    assert.ok(Number.isFinite(e.midpoint.x) && Number.isFinite(e.midpoint.y));
  }

  // Camera plan frames entire group frame at board/entity level + per-node card stops
  assert.ok(['entity', 'board'].includes(plan.cameraPlan.overview.level));
  assert.deepEqual(plan.cameraPlan.overview.rect, {
    x: plan.frame.x,
    y: plan.frame.y,
    width: plan.frame.width,
    height: plan.frame.height,
  });
  assert.equal(plan.cameraPlan.nodes.length, plan.nodes.length);
  assert.equal(plan.cameraPlan.nodes[0].level, 'card');
  assert.equal(plan.cameraPlan.stops.length, plan.nodes.length + 1);

  // Dense brief (> 12 blocks) is cleanly capped at <= 12 spatial cards with zero overlaps
  const manyBlocks = Array.from({ length: 16 }, (_, idx) => ({
    id: `blk-${idx + 1}`,
    type: 'callout',
    title: `Note ${idx + 1}`,
    body: `Body for block ${idx + 1}`,
  }));
  const densePlan = projectBriefToSpatialPlan({ id: 'brief-dense', title: 'Dense Brief', blocks: manyBlocks });
  assert.equal(densePlan.nodes.length, 12);
  for (let i = 0; i < densePlan.nodes.length; i++) {
    for (let j = i + 1; j < densePlan.nodes.length; j++) {
      assert.equal(rectsOverlap(densePlan.nodes[i], densePlan.nodes[j]), false);
    }
  }
});

test('computeSpatialEdgePath generates clean Bezier paths for horizontal, vertical, and diagonal pairs without crossing box interiors', () => {
  // Horizontal left-to-right
  const hLeft = { x: 100, y: 100, width: 300, height: 140 };
  const hRight = { x: 480, y: 100, width: 300, height: 140 };
  const hPath = computeSpatialEdgePath(hLeft, hRight, 'narrative');
  assert.equal(hPath.from.side, 'right');
  assert.equal(hPath.to.side, 'left');
  assert.equal(hPath.angleDeg, 0);
  assert.equal(hPath.orientation, 'horizontal');
  assert.equal(hPath.midpoint.x, 440);
  assert.equal(hPath.midpoint.y, 170);
  parseCubicBezierD(hPath.d);

  // Horizontal right-to-left
  const hRev = computeSpatialEdgePath(hRight, hLeft, 'flow');
  assert.equal(hRev.from.side, 'left');
  assert.equal(hRev.to.side, 'right');
  assert.equal(Math.abs(hRev.angleDeg), 180);

  // Vertical top-to-bottom
  const vTop = { x: 100, y: 100, width: 300, height: 140 };
  const vBot = { x: 100, y: 300, width: 300, height: 140 };
  const vPath = computeSpatialEdgePath(vTop, vBot, 'narrative');
  assert.equal(vPath.from.side, 'bottom');
  assert.equal(vPath.to.side, 'top');
  assert.equal(vPath.angleDeg, 90);
  assert.equal(vPath.orientation, 'vertical');
  assert.equal(vPath.midpoint.x, 250);
  assert.equal(vPath.midpoint.y, 270);

  // Vertical bottom-to-top
  const vRev = computeSpatialEdgePath(vBot, vTop, 'narrative');
  assert.equal(vRev.from.side, 'top');
  assert.equal(vRev.to.side, 'bottom');
  assert.equal(vRev.angleDeg, -90);

  // Diagonal pair (southeast & southwest wrap-around) must never cross through either box interior
  const diagCases = [
    [
      { x: 100, y: 100, width: 300, height: 140 },
      { x: 520, y: 380, width: 300, height: 140 },
    ],
    [
      { x: 600, y: 100, width: 320, height: 188 },
      { x: 156, y: 324, width: 420, height: 248 },
    ],
  ];
  for (const [src, dst] of diagCases) {
    const diag = computeSpatialEdgePath(src, dst, 'card-ref');
    assert.equal(diag.orientation, 'diagonal');
    const bez = parseCubicBezierD(diag.d);
    for (let step = 1; step <= 19; step++) {
      const pt = evalCubicBezier(bez, step / 20);
      assert.equal(pointStrictlyInsideRect(pt, src), false, 'Diagonal Bezier must not enter source box');
      assert.equal(pointStrictlyInsideRect(pt, dst), false, 'Diagonal Bezier must not enter target box');
    }
  }
});

test('createSpatialBriefController: expand -> SVG arrows -> live pointer drag -> update preserves dragged coords -> highlightNode -> collapse leaves 0 orphans', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const clickedNodes = [];
  const collapsedBriefs = [];
  const spotlightCalls = [];
  const checkToggles = [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onNodeClick: node => clickedNodes.push(node.nodeId),
    onCollapseToShell: id => collapsedBriefs.push(id),
    onSpotlightLiveCard: (ref, node) => spotlightCalls.push({ ref, nodeId: node.nodeId }),
    onChecklistToggle: payload => checkToggles.push(payload),
  });

  const openCanvasCards = [
    { id: 'card-file-bridge', type: 'file', title: 'egdesk-brief-http.mjs', geometry: { x: 1480, y: 180, width: 420, height: 300 } },
    { id: 'card-onto-1', type: 'ontology', title: '기억 지도 V2', geometry: { x: 1480, y: 560, width: 460, height: 340 } },
    { id: 'card-browser-1', type: 'browser', title: 'Live Dashboard', geometry: { x: 1480, y: 980, width: 520, height: 360 } },
  ];

  // Expand brief containing XSS payload in title to verify strict textContent / zero-innerHTML safety
  const xssBrief = sampleSpatialBrief({
    title: 'Spatial Brief <img src=x onerror=alert(1)>',
  });
  const expanded = ctrl.expand(xssBrief, { originX: 100, originY: 100, openCanvasCards });
  assert.equal(expanded.ok, true);
  assert.equal(expanded.briefId, 'brief-spatial-arch');

  // Verify XUL/HTML & SVG namespaces
  const frameEl = worldLayer.querySelector('.egd-brief-spatial-frame');
  assert.ok(frameEl);
  assert.equal(frameEl.namespaceURI, HTML_NS);
  assert.equal(frameEl.querySelector('[data-testid="spatial-brief-frame-title"]').textContent, xssBrief.title);
  assert.ok(frameEl.querySelector('[data-testid="spatial-brief-step-pill"]').textContent.includes('4단계'));

  const nodeEls = worldLayer.querySelectorAll('.egd-brief-spatial-node');
  assert.equal(nodeEls.length, 7);
  for (const el of nodeEls) {
    assert.equal(el.namespaceURI, HTML_NS);
  }

  const svgEl = edgeLayer.querySelector('.egd-brief-spatial-edges');
  assert.ok(svgEl);
  assert.equal(svgEl.namespaceURI, SVG_NS);
  const markers = svgEl.querySelectorAll('marker');
  assert.equal(markers.length, 2);
  const edgePaths = svgEl.querySelectorAll('.egd-brief-spatial-edge-path');
  assert.equal(edgePaths.length, expanded.plan.edges.length);

  // Verify minimal icon collapse button (⤡) invokes onCollapseToShell(brief.id)
  const collapseBtn = frameEl.querySelector('[data-testid="spatial-brief-collapse"]');
  assert.equal(collapseBtn.textContent, '⤡');
  assert.equal(collapseBtn.getAttribute('aria-label'), '브리프를 카드로 접기');
  collapseBtn.dispatch('click');
  assert.deepEqual(collapsedBriefs, ['brief-spatial-arch']);

  // Verify interactive cardRef button & checklist button & node click
  const refBtn = worldLayer.querySelector('[data-testid="spatial-node-card-ref"]');
  assert.ok(refBtn);
  refBtn.dispatch('click');
  assert.equal(spotlightCalls.length, 1);

  const checkBtn = worldLayer.querySelector('.egd-brief-spatial-check-btn');
  assert.ok(checkBtn);
  checkBtn.dispatch('click');
  assert.equal(checkToggles.length, 1);
  assert.equal(checkToggles[0].briefId, 'brief-spatial-arch');

  const firstNodeEl = nodeEls[0];
  const firstNodeId = firstNodeEl.dataset.nodeId;
  firstNodeEl.dispatch('click');
  assert.deepEqual(clickedNodes, [firstNodeId]);
  assert.equal(firstNodeEl.dataset.spatialActive, 'true');

  // Verify pointer drag moves node AND live-recomputes connected SVG edge path d in real time
  const flowNodeEl = nodeEls.find(el => el.dataset.blockId === 'b-flow');
  assert.ok(flowNodeEl);
  const flowNodeId = flowNodeEl.dataset.nodeId;
  const connectedEdgeG = svgEl.querySelectorAll('.egd-brief-spatial-edge').find(
    g => g.getAttribute('data-from-node-id') === flowNodeId || g.getAttribute('data-to-node-id') === flowNodeId
  );
  assert.ok(connectedEdgeG);
  const connectedPathEl = connectedEdgeG.querySelector('.egd-brief-spatial-edge-path');
  const beforeDragD = connectedPathEl.getAttribute('d');
  const origX = Number(flowNodeEl.dataset.x);
  const origY = Number(flowNodeEl.dataset.y);

  flowNodeEl.dispatch('pointerdown', { button: 0, clientX: 200, clientY: 200 });
  doc.dispatch('pointermove', { clientX: 360, clientY: 290 });
  doc.dispatch('pointerup', { clientX: 360, clientY: 290 });

  assert.equal(Number(flowNodeEl.dataset.x), origX + 160);
  assert.equal(Number(flowNodeEl.dataset.y), origY + 90);
  assert.equal(flowNodeEl.style.left, `${origX + 160}px`);
  assert.equal(flowNodeEl.style.top, `${origY + 90}px`);

  const afterDragD = connectedPathEl.getAttribute('d');
  assert.notEqual(afterDragD, beforeDragD, 'Connected SVG edge path must recompute live during pointer drag');
  parseCubicBezierD(afterDragD);

  // Verify progressive update() preserves user-dragged node coordinates where nodeId matches
  const updatedBrief = sampleSpatialBrief({
    title: 'Spatial Architecture Updated',
    blocks: [
      ...xssBrief.blocks,
      { id: 'b-note', type: 'callout', title: 'Added Live', body: 'Progressive update block' },
    ],
  });
  const updated = ctrl.update(updatedBrief, { originX: 100, originY: 100, openCanvasCards });
  assert.equal(updated.ok, true);
  assert.equal(updated.updated, true);

  const afterUpdateNodes = worldLayer.querySelectorAll('.egd-brief-spatial-node');
  assert.equal(afterUpdateNodes.length, 8);
  const draggedAfterUpdate = afterUpdateNodes.find(el => el.dataset.nodeId === flowNodeId);
  assert.ok(draggedAfterUpdate);
  assert.equal(Number(draggedAfterUpdate.dataset.x), origX + 160, 'update() must preserve dragged x');
  assert.equal(Number(draggedAfterUpdate.dataset.y), origY + 90, 'update() must preserve dragged y');

  // Verify highlightNode() works by blockIndex and by nodeId
  const hlByIndex = ctrl.highlightNode(1);
  assert.equal(hlByIndex.ok, true);
  const metricsEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockIndex === '1');
  assert.equal(metricsEl.dataset.spatialActive, 'true');
  assert.equal(worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockIndex === '0').dataset.spatialActive, 'false');

  // Verify getState() exposes inspection snapshot
  const state = ctrl.getState();
  assert.deepEqual(state.expandedBriefIds, ['brief-spatial-arch']);
  assert.equal(state.activeBriefId, 'brief-spatial-arch');
  assert.equal(state.nodesByBrief['brief-spatial-arch'].length, 8);
  assert.ok(state.frameBounds['brief-spatial-arch'].width > 0);

  // Verify collapse() leaves 0 orphaned DOM nodes in worldLayer and edgeLayer
  const collapsedRes = ctrl.collapse('brief-spatial-arch');
  assert.deepEqual(collapsedRes, { collapsed: true, briefId: 'brief-spatial-arch' });
  assert.equal(worldLayer.children.length, 0, 'worldLayer must have 0 orphaned nodes after collapse');
  assert.equal(edgeLayer.children.length, 0, 'edgeLayer must have 0 orphaned SVG nodes after collapse');
  assert.deepEqual(ctrl.getState().expandedBriefIds, []);
  assert.equal(ctrl.getState().activeBriefId, null);
});

test('end-to-end displayMode "spatial-canvas": Schema -> MCP -> Renderer Shell Toggle <-> VisualBriefHost + SpatialCanvas', async () => {
  // 1. Both overlay and helper schemas accept spatial-canvas & focus while keeping default unchanged
  assert.ok(OVERLAY_DISPLAY_MODES.includes('spatial-canvas'));
  assert.ok(OVERLAY_DISPLAY_MODES.includes('focus'));
  assert.deepEqual(HELPER_DISPLAY_MODES, OVERLAY_DISPLAY_MODES);

  const spatialChecked = validateOverlayBrief(sampleSpatialBrief());
  assert.equal(spatialChecked.ok, true);
  assert.equal(spatialChecked.brief.displayMode, 'spatial-canvas');

  const defaultChecked = validateHelperBrief({
    title: 'Default Mode Check',
    blocks: [{ type: 'callout', body: 'Hello' }],
  });
  assert.equal(defaultChecked.ok, true);
  assert.equal(defaultChecked.brief.displayMode, 'auto');

  // 2. MCP tools advertise spatial-canvas in schema enum & description, and dryRun validates cleanly
  const presentTool = BRIEF_MCP_TOOLS.find(t => t.name === 'egdesk_present_brief');
  const updateTool = BRIEF_MCP_TOOLS.find(t => t.name === 'egdesk_update_brief');
  assert.ok(presentTool.inputSchema.properties.displayMode.enum.includes('spatial-canvas'));
  assert.ok(updateTool.inputSchema.properties.displayMode.enum.includes('spatial-canvas'));
  assert.ok(presentTool.description.includes('spatial-canvas'));
  assert.ok(updateTool.description.includes('spatial-canvas'));

  const mcp = createBriefMcpServer({ port: 39218 });
  const dryRes = await mcp.callTool('egdesk_present_brief', {
    ...sampleSpatialBrief(),
    dryRun: true,
  });
  assert.equal(dryRes.isError, undefined);
  const dryPayload = JSON.parse(dryRes.content[0].text);
  assert.equal(dryPayload.ok, true);
  assert.equal(dryPayload.brief.displayMode, 'spatial-canvas');

  // 3. Renderer standalone Shell <-> Spatial toggle button dispatches bubbling custom event
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const toggleEvents = [];
  const standaloneView = createVisualBriefView({
    document: doc,
    brief: sampleSpatialBrief({ displayMode: 'side-dock' }),
    hostMode: 'side-dock',
  });
  standaloneView.element.addEventListener(BRIEF_SPATIAL_TOGGLE_EVENT, ev => toggleEvents.push(ev.detail));

  const toggleBtn = standaloneView.element.querySelector('.egd-vbrief-spatial-toggle-btn');
  assert.ok(toggleBtn);
  assert.equal(toggleBtn.getAttribute('data-brief-action'), 'toggle-spatial');
  assert.equal(toggleBtn.textContent, '캔버스에 펼치기');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');

  toggleBtn.dispatch('click');
  assert.equal(toggleBtn.textContent, '카드로 접기');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(toggleEvents[0], { briefId: 'brief-spatial-arch', expanded: true });

  toggleBtn.dispatch('click');
  assert.equal(toggleBtn.textContent, '캔버스에 펼치기');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(toggleEvents[1], { briefId: 'brief-spatial-arch', expanded: false });
  standaloneView.destroy();

  // 4. Unified VisualBriefHost + SpatialBriefController full lifecycle
  assert.equal(resolveBriefHostMode({ displayMode: 'spatial-canvas' }, { preferSideDock: true }), 'side-dock');
  assert.equal(resolveBriefHostMode({ displayMode: 'spatial-canvas' }, { preferSideDock: false }), 'canvas');

  const dockTabs = new Map();
  let dockCollapsed = true;
  let activeDockTabId = null;
  const fakeDock = {
    mountCustomTab({ id, node, label, activate = true, onRemove }) {
      dockTabs.set(id, { id, node, label, onRemove });
      if (activate || !activeDockTabId) activeDockTabId = id;
      dockCollapsed = false;
      return true;
    },
    isPinned: id => dockTabs.has(id),
    listEntries: () => [...dockTabs.values()].map(t => ({ id: t.id, kind: 'brief', label: t.label, isCard: false })),
    activeEntry: () => (activeDockTabId && dockTabs.has(activeDockTabId) ? { id: activeDockTabId } : null),
    isCollapsed: () => dockCollapsed,
    selectTab: id => {
      if (dockTabs.has(id)) {
        activeDockTabId = id;
        dockCollapsed = false;
      }
    },
    refreshTabLabel: (id, label) => {
      if (dockTabs.has(id)) dockTabs.get(id).label = label;
    },
    removeTab: id => {
      const entry = dockTabs.get(id);
      dockTabs.delete(id);
      if (activeDockTabId === id) activeDockTabId = null;
      entry?.onRemove?.();
    },
    setCollapsed: v => { dockCollapsed = v === true; },
  };

  const spatialCtrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onCollapseToShell: id => host.collapseFromSpatialCanvas(id),
  });

  const expandLog = [];
  const collapseLog = [];
  const highlightLog = [];

  const host = createVisualBriefHost({
    document: doc,
    getSideDock: () => fakeDock,
    onSpatialExpand: (brief, ctx) => {
      expandLog.push({ id: brief.id, isUpdate: Boolean(ctx?.isUpdate), hostMode: ctx?.hostMode });
      if (ctx?.isUpdate) spatialCtrl.update(brief, { originX: 80, originY: 80 });
      else spatialCtrl.expand(brief, { originX: 80, originY: 80 });
    },
    onSpatialCollapse: briefId => {
      collapseLog.push(briefId);
      spatialCtrl.collapse(briefId);
    },
    onSpatialHighlightNode: (briefId, blockIndex) => {
      highlightLog.push({ briefId, blockIndex });
      spatialCtrl.highlightNode(blockIndex, briefId);
    },
  });

  // Presenting displayMode: 'spatial-canvas' mounts Side-Dock shell, collapses solo Side-Dock to avoid duplicate Brief, and auto-expands Spatial Canvas!
  const res = host.presentBrief(sampleSpatialBrief());
  assert.equal(res.ok, true);
  assert.equal(res.hostMode, 'side-dock');
  assert.equal(res.spatialExpanded, true);
  assert.equal(dockCollapsed, true, 'solo Brief Side-Dock collapses on spatial-canvas expand so user sees one unified Spatial Brief');
  assert.equal(expandLog.length, 1);
  assert.equal(expandLog[0].id, 'brief-spatial-arch');
  assert.equal(spatialCtrl.getState().expandedBriefIds.length, 1);
  assert.equal(worldLayer.querySelectorAll('.egd-brief-spatial-node').length, 7);

  const shellEl = dockTabs.get('visual-brief').node;
  const hostToggleBtn = shellEl.querySelector('.egd-vbrief-spatial-toggle-btn');
  assert.equal(hostToggleBtn.textContent, '카드로 접기');
  assert.equal(hostToggleBtn.getAttribute('aria-pressed'), 'true');

  // Advancing step while spatially expanded lights up the matching spatial Canvas node in sync!
  const nextStepBtn = shellEl.querySelector('[data-testid="vbrief-step-next"]');
  assert.ok(nextStepBtn);
  nextStepBtn.dispatch('click');
  assert.equal(highlightLog.length, 1);
  assert.deepEqual(highlightLog[0], { briefId: 'brief-spatial-arch', blockIndex: 1 });
  const litNode = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockIndex === '1');
  assert.equal(litNode.dataset.spatialActive, 'true');

  // Clicking Shell toggle collapses Spatial Canvas cleanly and updates button to [캔버스에 펼치기]
  hostToggleBtn.dispatch('click');
  assert.equal(collapseLog.length, 1);
  assert.equal(worldLayer.children.length, 0);
  assert.equal(edgeLayer.children.length, 0);
  assert.equal(host.isSpatialExpanded(), false);
  assert.equal(hostToggleBtn.textContent, '캔버스에 펼치기');
  assert.equal(hostToggleBtn.getAttribute('aria-pressed'), 'false');

  // Clicking Shell toggle again re-expands Spatial Canvas cleanly
  hostToggleBtn.dispatch('click');
  assert.equal(expandLog.length, 2);
  assert.equal(host.isSpatialExpanded(), true);
  assert.equal(worldLayer.querySelectorAll('.egd-brief-spatial-node').length, 7);
  assert.equal(hostToggleBtn.textContent, '카드로 접기');
  assert.equal(hostToggleBtn.getAttribute('aria-pressed'), 'true');

  // Clicking [카드로 접기] inside the Canvas Group Frame also collapses, restores Side-Dock shell, and syncs button!
  const frameCollapseBtn = worldLayer.querySelector('[data-testid="spatial-brief-collapse"]');
  frameCollapseBtn.dispatch('click');
  assert.equal(host.isSpatialExpanded(), false);
  assert.equal(dockCollapsed, false, 'collapsing Spatial Brief restores Side-Dock shell');
  assert.equal(activeDockTabId, 'visual-brief', 'collapsing Spatial Brief selects visual-brief tab');
  assert.equal(worldLayer.children.length, 0);
  assert.equal(hostToggleBtn.textContent, '캔버스에 펼치기');
  assert.equal(hostToggleBtn.getAttribute('aria-pressed'), 'false');

  // Re-expand and verify dispose() cleans up expanded spatial Canvas with 0 orphans
  shellEl.dispatchEvent({ type: VISUAL_BRIEF_SPATIAL_TOGGLE_EVENT, detail: { briefId: 'brief-spatial-arch', expanded: true } });
  assert.equal(host.isSpatialExpanded(), true);
  assert.equal(worldLayer.querySelectorAll('.egd-brief-spatial-node').length, 7);

  host.dispose();
  assert.equal(worldLayer.children.length, 0);
  assert.equal(edgeLayer.children.length, 0);
  assert.deepEqual(spatialCtrl.getState().expandedBriefIds, []);
});

test('Round 4 visual polish: SPATIAL_BRIEF_DEFAULTS gapX=64 / gapY=44 gives flow edge labels clean corridor breathing room', () => {
  assert.equal(SPATIAL_BRIEF_DEFAULTS.gapX, 64);
  assert.equal(SPATIAL_BRIEF_DEFAULTS.gapY, 44);

  const flowBrief = {
    id: 'brief-r4-gaps',
    title: 'API Gateway Flow',
    blocks: [
      { id: 'b-hero', type: 'hero', headline: 'Gateway', lead: 'Flow spacing check' },
      {
        id: 'b-flow',
        type: 'flow',
        title: 'Request Pipeline',
        nodes: [
          { id: 'n-client', label: 'Client', kind: 'start' },
          { id: 'n-api', label: 'API Server', kind: 'process' },
          { id: 'n-health', label: 'Health Monitor', kind: 'end' },
        ],
        edges: [
          { from: 'n-client', to: 'n-api', label: 'API Call' },
          { from: 'n-api', to: 'n-health', label: 'Health OK' },
        ],
      },
    ],
  };

  const plan = projectBriefToSpatialPlan(flowBrief, { originX: 120, originY: 120 });
  const clientNode = plan.nodes.find(n => n.flowNodeId === 'n-client');
  const apiNode = plan.nodes.find(n => n.flowNodeId === 'n-api');
  const healthNode = plan.nodes.find(n => n.flowNodeId === 'n-health');
  const heroNode = plan.nodes.find(n => n.blockId === 'b-hero');

  assert.equal(apiNode.x - (clientNode.x + clientNode.width), 64, 'horizontal flow corridor is 64px');
  assert.equal(healthNode.x - (apiNode.x + apiNode.width), 64, 'second horizontal flow corridor is 64px');
  assert.equal(clientNode.y - (heroNode.y + heroNode.height), 44, 'vertical row corridor is 44px');

  const flowEdges = plan.edges.filter(e => e.kind === 'flow');
  assert.equal(flowEdges.length, 2);
  assert.equal(flowEdges[0].midpoint.x, clientNode.x + clientNode.width + 32, 'API Call label centered in 64px corridor');
  assert.equal(flowEdges[1].midpoint.x, apiNode.x + apiNode.width + 32, 'Health OK label centered in 64px corridor');
});

test('Round 5 fix #1: update(brief, options) preserves initial originX/originY across progressive updates and supports explicit override', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  const openCanvasCards = [
    { id: 'card-left-1', type: 'browser', title: 'The Internet', geometry: { x: 40, y: 120, width: 420, height: 320 } },
    { id: 'card-left-2', type: 'file', title: 'app.js', geometry: { x: 40, y: 480, width: 420, height: 280 } },
  ];

  // Initial expand places frame beside open cards at {x: 534, y: 120} (gap = 74px)
  const initialBrief = sampleSpatialBrief({ id: 'brief-r5-origin' });
  const expanded = ctrl.expand(initialBrief, {
    originX: 534,
    originY: 120,
    openCanvasCards,
    getZoom: () => 1,
  });
  assert.equal(expanded.ok, true);
  assert.equal(expanded.plan.frame.x, 534);
  assert.equal(expanded.plan.frame.y, 120);
  for (const card of openCanvasCards) {
    assert.equal(rectsOverlap(expanded.plan.frame, card.geometry), false, 'initial frame must not overlap open cards');
  }

  // Progressive update omits originX/originY (as POST /v1/brief/:id/update does): MUST stay at {534, 120}
  const updated1 = sampleSpatialBrief({
    id: 'brief-r5-origin',
    title: 'Spatial Architecture Progressive v2',
    blocks: [
      ...initialBrief.blocks,
      { id: 'b-extra-1', type: 'callout', title: 'Live Update', body: 'Appended without snapping origin back to 120,120' },
    ],
  });
  const res1 = ctrl.update(updated1, { openCanvasCards, getZoom: () => 1 });
  assert.equal(res1.ok, true);
  assert.equal(res1.updated, true);
  assert.equal(res1.plan.frame.x, 534, 'first progressive update must preserve originX=534');
  assert.equal(res1.plan.frame.y, 120, 'first progressive update must preserve originY=120');
  assert.equal(Number(res1.frameEl.dataset.x), 534);
  assert.equal(Number(res1.frameEl.dataset.y), 120);
  for (const card of openCanvasCards) {
    assert.equal(rectsOverlap(res1.plan.frame, card.geometry), false, 'updated frame must not jump onto open cards');
  }

  // Second consecutive update (also omitting originX/originY) confirms mergedOptions persisted on entry
  const updated2 = sampleSpatialBrief({
    id: 'brief-r5-origin',
    title: 'Spatial Architecture Progressive v3',
    blocks: [
      ...updated1.blocks,
      { id: 'b-extra-2', type: 'callout', title: 'Live Update 2', body: 'Still anchored at 534,120' },
    ],
  });
  const res2 = ctrl.update(updated2, { openCanvasCards, originX: undefined, originY: undefined });
  assert.equal(res2.plan.frame.x, 534, 'second progressive update must still preserve originX=534');
  assert.equal(res2.plan.frame.y, 120, 'second progressive update must still preserve originY=120');

  // Explicit originX/originY override still works cleanly
  const resOverride = ctrl.update(updated2, { originX: 720, originY: 180, openCanvasCards });
  assert.equal(resOverride.plan.frame.x, 720);
  assert.equal(resOverride.plan.frame.y, 180);

  ctrl.collapse('brief-r5-origin');
});

test('Round 5 fix #2: metrics spatial node card scales height for 3-4 items (236px) and 5-6 items (296px) with zero overlap or clipping', () => {
  const makeMetricsBrief = (id, count) => ({
    id,
    title: 'Live Runtime Telemetry',
    blocks: [
      { id: 'b-hero', type: 'hero', headline: 'Runtime Telemetry', lead: 'Metric row sizing verification' },
      {
        id: 'b-metrics',
        type: 'metrics',
        title: 'Live Runtime Telemetry',
        items: Array.from({ length: count }, (_, idx) => ({
          label: idx === 2 ? 'Checklist Sync' : `Metric ${idx + 1}`,
          value: idx === 2 ? '2-Way HTTP' : String((idx + 1) * 10),
          unit: idx === 2 ? '' : 'ms',
          delta: idx === 2 ? 'live' : '+2%',
          tone: 'primary',
        })),
      },
      { id: 'b-note', type: 'callout', title: 'Next Row Card', body: 'Must sit cleanly below tall metrics card' },
    ],
  });

  const plan2 = projectBriefToSpatialPlan(makeMetricsBrief('m-2', 2));
  const m2 = plan2.nodes.find(n => n.blockId === 'b-metrics');
  assert.equal(m2.height, 188, '1-2 metrics keep 188px height');

  const plan3 = projectBriefToSpatialPlan(makeMetricsBrief('m-3', 3));
  const m3 = plan3.nodes.find(n => n.blockId === 'b-metrics');
  const note3 = plan3.nodes.find(n => n.blockId === 'b-note');
  assert.equal(m3.height, 236, '3 metrics scale to 236px height so 3rd KPI never clips');
  assert.ok(m3.width >= 320);
  assert.equal(note3.y - (m3.y + m3.height), SPATIAL_BRIEF_DEFAULTS.gapY, 'next row clears 236px metrics card by gapY');
  for (let i = 0; i < plan3.nodes.length; i++) {
    for (let j = i + 1; j < plan3.nodes.length; j++) {
      assert.equal(rectsOverlap(plan3.nodes[i], plan3.nodes[j]), false);
    }
  }

  const plan6 = projectBriefToSpatialPlan(makeMetricsBrief('m-6', 6));
  const m6 = plan6.nodes.find(n => n.blockId === 'b-metrics');
  assert.equal(m6.height, 296, '5-6 metrics scale to 296px height');

  // Verify default DOM renderer mounts all 6 metric tiles inside metrics node card
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });
  ctrl.expand(makeMetricsBrief('m-6-dom', 6));
  const metricsEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockType === 'metrics');
  assert.ok(metricsEl);
  assert.equal(Number(metricsEl.dataset.height), 296);
  assert.equal(metricsEl.querySelectorAll('.egd-brief-spatial-metric').length, 6);
  ctrl.collapse('m-6-dom');
});

test('Round 5 fix #3: SVG edge label pill <rect class="egd-brief-spatial-edge-label-bg" rx="6" ry="6"> renders before <text> and above all edge paths', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  const openCanvasCards = [
    { id: 'card-inet', type: 'browser', title: 'The Internet', geometry: { x: 40, y: 120, width: 380, height: 280 } },
    { id: 'card-appjs', type: 'file', title: 'app.js', geometry: { x: 40, y: 440, width: 380, height: 260 } },
  ];

  const brief = {
    id: 'brief-r5-edge-pills',
    title: 'API Gateway Flow',
    blocks: [
      { id: 'b-hero', type: 'hero', headline: 'Gateway', lead: 'Edge label pill check' },
      {
        id: 'b-flow',
        type: 'flow',
        title: 'Request Pipeline',
        nodes: [
          { id: 'n-client', label: 'Client', kind: 'start', cardRef: { label: 'The Internet', cardId: 'card-inet' } },
          { id: 'n-api', label: 'API Server', kind: 'process', cardRef: { label: 'app.js', cardId: 'card-appjs' } },
          { id: 'n-health', label: 'Health Monitor', kind: 'end' },
        ],
        edges: [
          { from: 'n-client', to: 'n-api', label: 'API Call' },
          { from: 'n-api', to: 'n-health', label: 'Health OK' },
        ],
      },
    ],
  };

  const expanded = ctrl.expand(brief, { originX: 534, originY: 120, openCanvasCards });
  const svgEl = expanded.svgEl;
  const labeledEdges = expanded.plan.edges.filter(e => Boolean(e.label));
  assert.deepEqual(
    labeledEdges.map(e => e.label).sort(),
    ['API Call', 'Health OK', 'The Internet', 'app.js']
  );

  // Label layer must come AFTER all edge path groups in SVG paint order so no connector stroke crosses any label
  const lastChild = svgEl.children[svgEl.children.length - 1];
  assert.equal(lastChild.getAttribute('class'), 'egd-brief-spatial-edge-labels');
  const pathGroups = svgEl.querySelectorAll('.egd-brief-spatial-edge');
  assert.ok(pathGroups.length >= labeledEdges.length);
  for (const pg of pathGroups) {
    assert.ok(svgEl.children.indexOf(pg) < svgEl.children.indexOf(lastChild), 'every edge path group must paint before label layer');
  }

  // Every labeled edge renders <rect class="egd-brief-spatial-edge-label-bg" rx="6" ry="6"> before <text> and <title>
  const labelGroups = svgEl.querySelectorAll('.egd-brief-spatial-edge-label');
  assert.equal(labelGroups.length, labeledEdges.length, 'only labeled edges emit pill labels');
  for (const lg of labelGroups) {
    assert.equal(lg.children.length, 3);
    const [rectEl, textEl, titleEl] = lg.children;
    assert.equal(rectEl.tagName, 'rect');
    assert.equal(rectEl.namespaceURI, SVG_NS);
    assert.equal(rectEl.getAttribute('class'), 'egd-brief-spatial-edge-label-bg');
    assert.equal(rectEl.getAttribute('rx'), '6');
    assert.equal(rectEl.getAttribute('ry'), '6');
    assert.equal(rectEl.getAttribute('height'), '20');

    assert.equal(textEl.tagName, 'text');
    assert.equal(textEl.namespaceURI, SVG_NS);
    assert.equal(textEl.getAttribute('class'), 'egd-brief-spatial-edge-label-text');
    assert.ok(Array.from(textEl.textContent).length <= 12, 'displayed edge pill text clamped to <= 12 chars');

    assert.equal(titleEl.tagName, 'title');
    assert.equal(titleEl.namespaceURI, SVG_NS);
    const matchingEdge = labeledEdges.find(e => e.edgeId === lg.getAttribute('data-edge-id'));
    assert.equal(titleEl.textContent, matchingEdge.label, '<title> preserves full edge label');

    const pillW = Number(rectEl.getAttribute('width'));
    assert.ok(pillW >= 38 && pillW <= 160, `pill width ${pillW} within clean bounds`);
    if (lg.getAttribute('data-edge-kind') === 'flow') {
      assert.ok(pillW <= SPATIAL_BRIEF_DEFAULTS.gapX - 4, `horizontal flow pill width (${pillW}) fits strictly inside gapX (${SPATIAL_BRIEF_DEFAULTS.gapX})`);
    }
  }

  // Live pointer drag moves both label <rect> and <text> in lockstep
  const apiNodeEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.nodeId.endsWith('-n-api'));
  const apiCallLabelG = labelGroups.find(lg => lg.children[1].textContent === 'API Call');
  const beforeRectX = Number(apiCallLabelG.children[0].getAttribute('x'));
  const beforeTextX = Number(apiCallLabelG.children[1].getAttribute('x'));
  apiNodeEl.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100 });
  doc.dispatch('pointermove', { clientX: 200, clientY: 140 });
  doc.dispatch('pointerup', { clientX: 200, clientY: 140 });
  assert.notEqual(Number(apiCallLabelG.children[0].getAttribute('x')), beforeRectX, 'drag updates label pill rect x');
  assert.notEqual(Number(apiCallLabelG.children[1].getAttribute('x')), beforeTextX, 'drag updates label text x');

  ctrl.collapse('brief-r5-edge-pills');
});

test('Round 6 #1: [정렬] reset-layout button is hidden initially, appears on drag, resets node coords & SVG edges/pills, calls onLayoutReset, and re-hides', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const resetCalls = [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onLayoutReset: (briefId, meta) => resetCalls.push({ briefId, meta }),
  });

  const openCanvasCards = [
    { id: 'card-file-bridge', type: 'file', title: 'egdesk-brief-http.mjs', geometry: { x: 1480, y: 180, width: 420, height: 300 } },
    { id: 'card-onto-1', type: 'ontology', title: '기억 지도 V2', geometry: { x: 1480, y: 560, width: 460, height: 340 } },
    { id: 'card-browser-1', type: 'browser', title: 'Live Dashboard', geometry: { x: 1480, y: 980, width: 520, height: 360 } },
  ];

  const brief = sampleSpatialBrief({ id: 'brief-r6-reset' });
  const expanded = ctrl.expand(brief, { originX: 120, originY: 120, openCanvasCards });
  assert.equal(expanded.ok, true);

  const frameHead = worldLayer.querySelector('.egd-brief-spatial-frame-head');
  assert.ok(frameHead, 'frame header carries .egd-brief-spatial-frame-head');
  const resetBtn = frameHead.querySelector('.egd-brief-spatial-reset-btn');
  assert.ok(resetBtn, 'whisper-quiet .egd-brief-spatial-reset-btn is mounted in frame header');
  assert.equal(resetBtn.textContent, '↺');
  assert.equal(resetBtn.getAttribute('aria-label'), '카드 배치를 기본 격자로 정렬');
  assert.equal(resetBtn.getAttribute('data-spatial-action'), 'reset-layout');
  assert.equal(resetBtn.hidden, true, '[정렬] button starts hidden when neatly aligned');
  assert.equal(resetBtn.getAttribute('hidden'), '');

  // Snapshot initial clean projected coords, frame bounds, SVG edge paths, and label pill coords
  const nodeEls = worldLayer.querySelectorAll('.egd-brief-spatial-node');
  const cleanCoords = new Map(nodeEls.map(el => [el.dataset.nodeId, { x: Number(el.dataset.x), y: Number(el.dataset.y) }]));
  const cleanFrameBounds = { ...ctrl.getState().frameBounds['brief-r6-reset'] };
  const svgEl = expanded.svgEl;
  const cleanEdgePaths = new Map(
    svgEl.querySelectorAll('.egd-brief-spatial-edge').map(g => [
      g.getAttribute('data-edge-id'),
      g.querySelector('.egd-brief-spatial-edge-path').getAttribute('d'),
    ])
  );
  const cleanLabelCoords = new Map(
    svgEl.querySelectorAll('.egd-brief-spatial-edge-label').map(lg => [
      lg.getAttribute('data-edge-id'),
      {
        rx: lg.children[0].getAttribute('x'),
        ry: lg.children[0].getAttribute('y'),
        tx: lg.children[1].getAttribute('x'),
        ty: lg.children[1].getAttribute('y'),
      },
    ])
  );

  // Drag two nodes to dirty the layout
  const heroEl = nodeEls.find(el => el.dataset.blockId === 'b-hero');
  const flowEl = nodeEls.find(el => el.dataset.blockId === 'b-flow');
  assert.ok(heroEl && flowEl);

  heroEl.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100 });
  doc.dispatch('pointermove', { clientX: 280, clientY: 210 });
  doc.dispatch('pointerup', { clientX: 280, clientY: 210 });

  assert.equal(resetBtn.hidden, false, '[정렬] button reveals immediately after user drags a node');
  assert.equal(resetBtn.getAttribute('hidden'), null);

  flowEl.dispatch('pointerdown', { button: 0, clientX: 150, clientY: 150 });
  doc.dispatch('pointermove', { clientX: 310, clientY: 320 });
  doc.dispatch('pointerup', { clientX: 310, clientY: 320 });

  assert.notEqual(Number(heroEl.dataset.x), cleanCoords.get(heroEl.dataset.nodeId).x);
  assert.notEqual(Number(flowEl.dataset.y), cleanCoords.get(flowEl.dataset.nodeId).y);

  // Progressive update while offsets exist keeps [정렬] visible
  ctrl.update(brief, { openCanvasCards });
  const resetBtnAfterUpdate = worldLayer.querySelector('.egd-brief-spatial-reset-btn');
  assert.equal(resetBtnAfterUpdate.hidden, false, '[정렬] stays visible across update() while manual offsets exist');

  // Click [정렬] -> snaps all nodes, frame, SVG edges, and label pills back cleanly and re-hides button
  resetBtnAfterUpdate.dispatch('click');

  assert.equal(resetBtnAfterUpdate.hidden, true, '[정렬] re-hides immediately after layout reset');
  assert.equal(resetBtnAfterUpdate.getAttribute('hidden'), '');
  assert.equal(resetCalls.length, 1);
  assert.equal(resetCalls[0].briefId, 'brief-r6-reset');
  assert.deepEqual(resetCalls[0].meta.frameBounds, cleanFrameBounds);
  assert.deepEqual(ctrl.getState().frameBounds['brief-r6-reset'], cleanFrameBounds);

  for (const el of worldLayer.querySelectorAll('.egd-brief-spatial-node')) {
    const clean = cleanCoords.get(el.dataset.nodeId);
    assert.equal(Number(el.dataset.x), clean.x, `node ${el.dataset.nodeId} x restored`);
    assert.equal(Number(el.dataset.y), clean.y, `node ${el.dataset.nodeId} y restored`);
    assert.equal(el.style.left, `${clean.x}px`);
    assert.equal(el.style.top, `${clean.y}px`);
  }

  const resetSvg = edgeLayer.querySelector('.egd-brief-spatial-edges');
  for (const g of resetSvg.querySelectorAll('.egd-brief-spatial-edge')) {
    const edgeId = g.getAttribute('data-edge-id');
    assert.equal(
      g.querySelector('.egd-brief-spatial-edge-path').getAttribute('d'),
      cleanEdgePaths.get(edgeId),
      `edge ${edgeId} SVG path d restored`
    );
  }
  for (const lg of resetSvg.querySelectorAll('.egd-brief-spatial-edge-label')) {
    const edgeId = lg.getAttribute('data-edge-id');
    const cleanLbl = cleanLabelCoords.get(edgeId);
    assert.equal(lg.children[0].getAttribute('x'), cleanLbl.rx);
    assert.equal(lg.children[0].getAttribute('y'), cleanLbl.ry);
    assert.equal(lg.children[1].getAttribute('x'), cleanLbl.tx);
    assert.equal(lg.children[1].getAttribute('y'), cleanLbl.ty);
  }

  // Programmatic resetLayout() returns { ok: true, reset: true } and handles unknown briefId cleanly
  const progRes = ctrl.resetLayout('brief-r6-reset');
  assert.equal(progRes.ok, true);
  assert.equal(progRes.reset, true);
  assert.equal(resetCalls.length, 2);
  assert.equal(ctrl.resetLayout('missing-brief').ok, false);

  ctrl.collapse('brief-r6-reset');
});

test('Round 6 #2: double-click spatial node fires onNodeFocus (without interfering with checkboxes/buttons) and double-click empty frame fires onFrameOverview', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const focusEvents = [];
  const overviewEvents = [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onNodeFocus: payload => focusEvents.push(payload),
    onFrameOverview: payload => overviewEvents.push(payload),
  });

  const expanded = ctrl.expand(sampleSpatialBrief({ id: 'brief-r6-dblclick' }), { originX: 140, originY: 160 });
  assert.equal(expanded.ok, true);

  const frameEl = worldLayer.querySelector('.egd-brief-spatial-frame');
  const nodeEls = worldLayer.querySelectorAll('.egd-brief-spatial-node');
  const targetNodeEl = nodeEls[1];

  // Double-clicking a spatial node focuses & highlights it with exact bounds
  targetNodeEl.dispatch('dblclick');
  assert.equal(focusEvents.length, 1);
  assert.equal(focusEvents[0].briefId, 'brief-r6-dblclick');
  assert.equal(focusEvents[0].node.nodeId, targetNodeEl.dataset.nodeId);
  assert.deepEqual(focusEvents[0].bounds, {
    x: Number(targetNodeEl.dataset.x),
    y: Number(targetNodeEl.dataset.y),
    width: Number(targetNodeEl.dataset.width),
    height: Number(targetNodeEl.dataset.height),
  });
  assert.equal(targetNodeEl.dataset.spatialActive, 'true', 'dblclick highlights focused spatial node');

  // Double-clicking a checkbox button or card-ref button inside a node MUST NOT trigger onNodeFocus
  const checkBtn = worldLayer.querySelector('.egd-brief-spatial-check-btn');
  const refBtn = worldLayer.querySelector('[data-testid="spatial-node-card-ref"]');
  assert.ok(checkBtn && refBtn);
  checkBtn.dispatch('dblclick', { bubbles: true });
  refBtn.dispatch('dblclick', { bubbles: true });
  assert.equal(focusEvents.length, 1, 'interactive controls inside node must not trigger onNodeFocus');

  // Double-clicking empty frame background fires onFrameOverview with current frameBounds
  frameEl.dispatch('dblclick');
  assert.equal(overviewEvents.length, 1);
  assert.equal(overviewEvents[0].briefId, 'brief-r6-dblclick');
  assert.deepEqual(overviewEvents[0].frameBounds, ctrl.getState().frameBounds['brief-r6-dblclick']);

  // Double-clicking buttons in frame header MUST NOT trigger onFrameOverview
  const collapseBtn = frameEl.querySelector('.egd-brief-spatial-collapse-btn');
  const resetBtn = frameEl.querySelector('.egd-brief-spatial-reset-btn');
  collapseBtn.dispatch('dblclick', { bubbles: true });
  resetBtn.dispatch('dblclick', { bubbles: true });
  assert.equal(overviewEvents.length, 1, 'header buttons must not trigger onFrameOverview');

  ctrl.collapse('brief-r6-dblclick');
});

test('Spatial alive edges: refreshCardEdges updates dashed <path d> and .egd-brief-spatial-edge-labels pill <rect>/<text> live without recreating DOM or dropping node drag state', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  const openCanvasCards = [
    { id: 'card-inet', type: 'browser', title: 'The Internet', geometry: { x: 40, y: 120, width: 380, height: 280 } },
    { id: 'ef-server', type: 'entity', kind: 'entity-frame', cardType: 'entity', title: '회사 서버', subjectId: 'company-server', geometry: { x: 40, y: 460, width: 520, height: 320 } },
  ];

  const brief = {
    id: 'brief-alive-edges',
    title: 'Alive Card-Ref Edges',
    blocks: [
      { id: 'b-hero', type: 'hero', headline: 'Live Tracking', lead: 'External card and entity frame drag' },
      {
        id: 'b-flow',
        type: 'flow',
        title: 'Connected Pipeline',
        nodes: [
          { id: 'n-web', label: 'Browser Client', kind: 'start', cardRef: { label: 'The Internet', cardId: 'card-inet' } },
          { id: 'n-srv', label: 'Server Cluster', kind: 'end', cardRef: { label: '회사 서버', cardType: 'entity', titleMatch: '회사 서버' } },
        ],
        edges: [
          { from: 'n-web', to: 'n-srv', label: 'HTTPS' },
        ],
      },
    ],
  };

  const expanded = ctrl.expand(brief, { originX: 640, originY: 120, openCanvasCards });
  assert.equal(expanded.ok, true);

  // Drag a spatial node first so we also prove refreshCardEdges never drops manual node drag state
  const webNodeEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.nodeId.endsWith('-n-web'));
  assert.ok(webNodeEl);
  const origWebX = Number(webNodeEl.dataset.x);
  const origWebY = Number(webNodeEl.dataset.y);
  webNodeEl.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100 });
  doc.dispatch('pointermove', { clientX: 145, clientY: 130 });
  doc.dispatch('pointerup', { clientX: 145, clientY: 130 });
  assert.equal(Number(webNodeEl.dataset.x), origWebX + 45);
  assert.equal(Number(webNodeEl.dataset.y), origWebY + 30);

  const svgEl = expanded.svgEl;
  const inetEdgeG = svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref').find(g => g.getAttribute('data-target-card-id') === 'card-inet');
  const srvEdgeG = svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref').find(g => g.getAttribute('data-target-card-id') === 'ef-server');
  assert.ok(inetEdgeG && srvEdgeG, 'both browser card-ref and entity-frame card-ref SVG edges mounted');

  const inetPathEl = inetEdgeG.querySelector('.egd-brief-spatial-edge-path');
  const srvPathEl = srvEdgeG.querySelector('.egd-brief-spatial-edge-path');
  const labelLayer = svgEl.querySelector('.egd-brief-spatial-edge-labels');
  assert.ok(labelLayer);
  const inetLabelG = labelLayer.querySelectorAll('.egd-brief-spatial-edge-label').find(lg => lg.getAttribute('data-edge-id') === inetEdgeG.getAttribute('data-edge-id'));
  const srvLabelG = labelLayer.querySelectorAll('.egd-brief-spatial-edge-label').find(lg => lg.getAttribute('data-edge-id') === srvEdgeG.getAttribute('data-edge-id'));
  assert.ok(inetLabelG && srvLabelG, 'both card-ref pill labels rendered inside .egd-brief-spatial-edge-labels');

  const [inetRectEl, inetTextEl] = inetLabelG.children;
  const [srvRectEl, srvTextEl] = srvLabelG.children;

  const beforeInet = {
    d: inetPathEl.getAttribute('d'),
    rx: Number(inetRectEl.getAttribute('x')),
    ry: Number(inetRectEl.getAttribute('y')),
    tx: Number(inetTextEl.getAttribute('x')),
    ty: Number(inetTextEl.getAttribute('y')),
  };
  const beforeSrv = {
    d: srvPathEl.getAttribute('d'),
    rx: Number(srvRectEl.getAttribute('x')),
    ry: Number(srvRectEl.getAttribute('y')),
    tx: Number(srvTextEl.getAttribute('x')),
    ty: Number(srvTextEl.getAttribute('y')),
  };

  // Unchanged rects return false and skip redundant DOM updates
  assert.equal(ctrl.refreshCardEdges(openCanvasCards), false);

  // Move external Browser card ("The Internet") AND Entity Frame ("회사 서버") far across canvas
  const movedCards = [
    { ...openCanvasCards[0], geometry: { x: -240, y: 20, width: 380, height: 280 } },
    { ...openCanvasCards[1], geometry: { x: 1480, y: 680, width: 520, height: 320 } },
  ];
  assert.equal(ctrl.refreshCardEdges(movedCards), true);

  // Exact same DOM nodes mutated in place (zero DOM recreation!)
  assert.equal(svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref').find(g => g.getAttribute('data-target-card-id') === 'card-inet').querySelector('.egd-brief-spatial-edge-path'), inetPathEl);
  assert.equal(labelLayer.querySelectorAll('.egd-brief-spatial-edge-label').find(lg => lg.getAttribute('data-edge-id') === inetEdgeG.getAttribute('data-edge-id')).children[0], inetRectEl);

  // Both <path d> and pill <rect>/<text> coords updated live
  assert.notEqual(inetPathEl.getAttribute('d'), beforeInet.d);
  assert.notEqual(Number(inetRectEl.getAttribute('x')), beforeInet.rx);
  assert.notEqual(Number(inetRectEl.getAttribute('y')), beforeInet.ry);
  assert.notEqual(Number(inetTextEl.getAttribute('x')), beforeInet.tx);
  assert.notEqual(Number(inetTextEl.getAttribute('y')), beforeInet.ty);
  parseCubicBezierD(inetPathEl.getAttribute('d'));

  assert.notEqual(srvPathEl.getAttribute('d'), beforeSrv.d);
  assert.notEqual(Number(srvRectEl.getAttribute('x')), beforeSrv.rx);
  assert.notEqual(Number(srvRectEl.getAttribute('y')), beforeSrv.ry);
  assert.notEqual(Number(srvTextEl.getAttribute('x')), beforeSrv.tx);
  assert.notEqual(Number(srvTextEl.getAttribute('y')), beforeSrv.ty);
  parseCubicBezierD(srvPathEl.getAttribute('d'));

  // SVG viewBox expanded cleanly to cover moved targets (-240..2000)
  const [vbX, vbY, vbW, vbH] = svgEl.getAttribute('viewBox').split(' ').map(Number);
  assert.ok(vbX <= -240, `viewBox minX (${vbX}) covers moved browser card at -240`);
  assert.ok(vbX + vbW >= 1480 + 520, `viewBox maxX (${vbX + vbW}) covers moved entity frame right edge 2000`);
  assert.ok(vbY + vbH >= 680 + 320, `viewBox maxY (${vbY + vbH}) covers moved entity frame bottom edge 1000`);

  // User-dragged spatial node coords and [정렬] button state remain intact
  assert.equal(Number(webNodeEl.dataset.x), origWebX + 45);
  assert.equal(Number(webNodeEl.dataset.y), origWebY + 30);
  assert.equal(worldLayer.querySelector('.egd-brief-spatial-reset-btn').hidden, false);

  ctrl.collapse('brief-alive-edges');
});

test('UX polish #2: localized Korean flowNodeKind badges preserve data-flow-kind and the header does not count the cards right below it', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  assert.deepEqual(FLOW_NODE_KIND_LABELS, {
    start: '시작',
    process: '단계',
    decision: '분기',
    store: '저장',
    agent: '에이전트',
    end: '',
  });

  const brief = {
    id: 'brief-ux-flow-ko',
    title: '한국어 흐름 배지 점검',
    blocks: [
      {
        id: 'b-flow-ko',
        type: 'flow',
        title: '파이프라인',
        nodes: [
          { id: 'n1', label: '입력', kind: 'start' },
          { id: 'n2', label: '처리', kind: 'process' },
          { id: 'n3', label: '분기판단', kind: 'decision' },
          { id: 'n4', label: '보관', kind: 'store' },
          { id: 'n5', label: '추론', kind: 'agent' },
          { id: 'n6', label: '종료', kind: 'end' },
        ],
        edges: [
          { from: 'n1', to: 'n2', label: '전달' },
          { from: 'n2', to: 'n3', label: '검증' },
          { from: 'n3', to: 'n4', label: '저장' },
          { from: 'n4', to: 'n5', label: '호출' },
          { from: 'n5', to: 'n6', label: '완료' },
        ],
      },
    ],
    steps: [{ id: 's1', title: '1단계', blockIds: ['b-flow-ko'] }],
  };

  ctrl.expand(brief, { originX: 100, originY: 100 });

  const stepPill = worldLayer.querySelector('[data-testid="spatial-brief-step-pill"]');
  assert.equal(stepPill.textContent, '1단계');

  const pills = worldLayer.querySelectorAll('.egd-brief-spatial-pill');
  const mapped = pills.map(p => [p.getAttribute('data-flow-kind'), p.textContent]);
  assert.deepEqual(mapped, [
    ['start', '시작'],
    ['process', '단계'],
    ['decision', '분기'],
    ['store', '저장'],
    ['agent', '에이전트'],
  ], 'the last box carries no badge: it is not a state');

  // Without steps the header has nothing to say here
  ctrl.collapse('brief-ux-flow-ko');
  ctrl.expand({ id: 'brief-no-steps', title: '단일 카드', blocks: [{ id: 'h1', type: 'hero', headline: '요약' }] });
  assert.equal(worldLayer.querySelector('[data-testid="spatial-brief-step-pill"]'), null);
  ctrl.collapse('brief-no-steps');
});

test('UX polish #3: compare spatial card scales height dynamically for 1..4 bullets and renders all 4 points cleanly', () => {
  const makeCompareBrief = (id, count, verdict = '') => ({
    id,
    title: '이전 대비 체감 변화',
    blocks: [
      {
        id: 'b-cmp',
        type: 'compare',
        title: '이전 대비 체감 변화',
        left: {
          heading: '이전 방식',
          tone: 'warn',
          points: Array.from({ length: count }, (_, i) => `이전 항목 ${i + 1}`),
        },
        right: {
          heading: '통합 Spatial Brief',
          tone: 'good',
          points: Array.from({ length: count }, (_, i) => `개선 항목 ${i + 1}`),
        },
        ...(verdict ? { verdict } : {}),
      },
    ],
  });

  const p2 = projectBriefToSpatialPlan(makeCompareBrief('cmp-2', 2));
  const p3 = projectBriefToSpatialPlan(makeCompareBrief('cmp-3', 3));
  const p4 = projectBriefToSpatialPlan(makeCompareBrief('cmp-4', 4, '한눈에 모든 항목 비교 가능'));

  assert.equal(p2.nodes[0].height, 248);
  assert.equal(p2.nodes[0].width, 420);
  assert.ok(p3.nodes[0].height > p2.nodes[0].height, '3-bullet compare card scales taller than 2-bullet');
  assert.ok(p4.nodes[0].height > p3.nodes[0].height, '4-bullet + verdict compare card scales taller than 3-bullet');
  assert.equal(p4.nodes[0].width, 460);

  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });
  ctrl.expand(makeCompareBrief('cmp-4-dom', 4, '핵심 결론 문장'));

  const cols = worldLayer.querySelectorAll('.egd-brief-spatial-compare-col');
  assert.equal(cols.length, 2);
  const leftPoints = cols[0].querySelectorAll('.egd-brief-spatial-compare-point').map(el => el.textContent);
  const rightPoints = cols[1].querySelectorAll('.egd-brief-spatial-compare-point').map(el => el.textContent);
  assert.deepEqual(leftPoints, ['• 이전 항목 1', '• 이전 항목 2', '• 이전 항목 3', '• 이전 항목 4']);
  assert.deepEqual(rightPoints, ['• 개선 항목 1', '• 개선 항목 2', '• 개선 항목 3', '• 개선 항목 4']);
  assert.equal(worldLayer.querySelector('.egd-brief-spatial-node-summary')?.textContent, '핵심 결론 문장');

  ctrl.collapse('cmp-4-dom');
});

test('UX polish #4: edge label pills clamp long text <= 12 chars with full <title> and never collide with adjacent horizontal card borders', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  const openCanvasCards = [
    { id: 'card-wide', type: 'browser', title: 'Production Monitoring Dashboard Overview', geometry: { x: 40, y: 120, width: 360, height: 260 } },
  ];

  const brief = {
    id: 'brief-ux-edge-safety',
    title: 'Edge Pill Safety',
    blocks: [
      {
        id: 'b-flow',
        type: 'flow',
        title: 'Long Edge Labels',
        nodes: [
          { id: 'n1', label: '수집', kind: 'start', cardRef: { label: 'Production Monitoring Dashboard Overview', cardId: 'card-wide' } },
          { id: 'n2', label: '동기화', kind: 'process' },
          { id: 'n3', label: '배포', kind: 'end' },
        ],
        edges: [
          { from: 'n1', to: 'n2', label: '실시간 양방향 상태 동기화 전달' },
          { from: 'n2', to: 'n3', label: '자동 배포 파이프라인 검증 완료' },
        ],
      },
    ],
  };

  const expanded = ctrl.expand(brief, { originX: 560, originY: 120, openCanvasCards });
  const nodeById = expanded.plan.nodeById;
  const labelGroups = expanded.svgEl.querySelectorAll('.egd-brief-spatial-edge-label');
  assert.equal(labelGroups.length, 3);

  for (const lg of labelGroups) {
    const [rectEl, textEl, titleEl] = lg.children;
    const edge = expanded.plan.edges.find(e => e.edgeId === lg.getAttribute('data-edge-id'));
    assert.ok(edge);
    assert.equal(titleEl.tagName, 'title');
    assert.equal(titleEl.textContent, edge.label, 'full untruncated label preserved in <title>');
    assert.ok(Array.from(textEl.textContent).length <= 12, `display text "${textEl.textContent}" <= 12 chars`);
    assert.ok(textEl.textContent.endsWith('…'), `long label "${edge.label}" clamped with ellipsis`);
    assert.equal(lg.getAttribute('data-truncated'), 'true');

    if (edge.kind === 'flow') {
      const fromNode = nodeById.get(edge.fromNodeId);
      const toNode = nodeById.get(edge.toNodeId);
      const pillLeft = Number(rectEl.getAttribute('x'));
      const pillWidth = Number(rectEl.getAttribute('width'));
      const pillRight = pillLeft + pillWidth;
      assert.ok(pillWidth <= SPATIAL_BRIEF_DEFAULTS.gapX - 4, `flow pill width (${pillWidth}) <= gapX - 4`);
      assert.ok(pillLeft >= fromNode.x + fromNode.width, `pill left (${pillLeft}) does not collide with left card right edge (${fromNode.x + fromNode.width})`);
      assert.ok(pillRight <= toNode.x, `pill right (${pillRight}) does not collide with right card left edge (${toNode.x})`);
    }
  }

  ctrl.collapse('brief-ux-edge-safety');
});

test('Spatial Brief v2 #1: draggable frame header translates whole board (frame + nodes + draggedPositions + origin + internal/card-ref SVG edges), supports moveFrame(), resetLayout(), and window.blur teardown', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const docListenerCounts = new Map();
  const winListeners = new Map();

  const origDocAdd = doc.addEventListener.bind(doc);
  const origDocRemove = doc.removeEventListener.bind(doc);
  doc.addEventListener = (type, fn) => {
    docListenerCounts.set(type, (docListenerCounts.get(type) || 0) + 1);
    origDocAdd(type, fn);
  };
  doc.removeEventListener = (type, fn) => {
    docListenerCounts.set(type, Math.max(0, (docListenerCounts.get(type) || 0) - 1));
    origDocRemove(type, fn);
  };
  const fakeWin = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      for (const fn of [...(winListeners.get(type) || [])]) fn({ type, ...ev });
    },
  };
  doc.defaultView = fakeWin;

  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });
  const openCanvasCards = [
    { id: 'card-file-bridge', type: 'file', title: 'egdesk-brief-http.mjs', geometry: { x: 1580, y: 180, width: 420, height: 300 } },
    { id: 'card-onto-1', type: 'ontology', title: '기억 지도 V2', geometry: { x: 1580, y: 560, width: 460, height: 340 } },
    { id: 'card-browser-1', type: 'browser', title: 'Live Dashboard', geometry: { x: 1580, y: 980, width: 520, height: 360 } },
  ];

  const brief = sampleSpatialBrief({ id: 'brief-v2-frame-drag' });
  const expanded = ctrl.expand(brief, {
    originX: 120,
    originY: 100,
    openCanvasCards,
    getZoom: () => 0.5,
  });
  assert.equal(expanded.ok, true);

  const frameEl = expanded.frameEl;
  const headerEl = frameEl.querySelector('.egd-brief-spatial-frame-header');
  const resetBtn = frameEl.querySelector('.egd-brief-spatial-reset-btn');
  const tourBtn = frameEl.querySelector('[data-spatial-action="start-tour"]');
  const collapseBtn = frameEl.querySelector('[data-testid="spatial-brief-collapse"]');
  assert.ok(headerEl && resetBtn && tourBtn && collapseBtn);
  assert.equal(resetBtn.hidden, true);

  // Snapshot initial clean frame bounds, node coordinates, and all SVG edge paths
  const initialFrame = { ...ctrl.getState().frameBounds['brief-v2-frame-drag'] };
  const initialNodeCoords = new Map(
    worldLayer.querySelectorAll('.egd-brief-spatial-node').map(el => [
      el.dataset.nodeId,
      { x: Number(el.dataset.x), y: Number(el.dataset.y) },
    ])
  );
  const initialEdgePaths = new Map(
    expanded.svgEl.querySelectorAll('.egd-brief-spatial-edge').map(g => [
      g.getAttribute('data-edge-id'),
      g.querySelector('.egd-brief-spatial-edge-path').getAttribute('d'),
    ])
  );

  // Pointerdown on header buttons or [data-no-spatial-drag="true"] must NOT initiate frame drag
  tourBtn.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true });
  collapseBtn.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true });
  assert.equal(docListenerCounts.get('pointermove') || 0, 0, 'header buttons must ignore frame drag');
  assert.equal((winListeners.get('blur') || []).length, 0);

  // Drag one individual node first so we prove draggedPositions translate in lockstep with frame drag
  const heroEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockId === 'b-hero');
  const heroInitial = initialNodeCoords.get(heroEl.dataset.nodeId);
  heroEl.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100 });
  // zoom=0.5 -> +20 client px = +40 world px
  doc.dispatch('pointermove', { clientX: 120, clientY: 110 });
  doc.dispatch('pointerup', { clientX: 120, clientY: 110 });
  assert.equal(Number(heroEl.dataset.x), heroInitial.x + 40);
  assert.equal(Number(heroEl.dataset.y), heroInitial.y + 20);

  const frameBeforeDrag = { ...ctrl.getState().frameBounds['brief-v2-frame-drag'] };
  const nodesBeforeDrag = new Map(
    worldLayer.querySelectorAll('.egd-brief-spatial-node').map(el => [
      el.dataset.nodeId,
      { x: Number(el.dataset.x), y: Number(el.dataset.y) },
    ])
  );
  const edgesBeforeDrag = new Map(
    expanded.svgEl.querySelectorAll('.egd-brief-spatial-edge').map(g => [
      g.getAttribute('data-edge-id'),
      g.querySelector('.egd-brief-spatial-edge-path').getAttribute('d'),
    ])
  );

  // Drag the frame header by (+100, +60) screen px at zoom=0.5 -> (+200, +120) world px!
  headerEl.dispatch('pointerdown', { button: 0, clientX: 300, clientY: 200 });
  assert.equal(docListenerCounts.get('pointermove'), 1);
  assert.equal((winListeners.get('blur') || []).length, 1);

  doc.dispatch('pointermove', { clientX: 400, clientY: 260 });
  assert.equal(frameEl.dataset.dragging, 'true');
  assert.equal(headerEl.dataset.dragging, 'true');
  doc.dispatch('pointerup', { clientX: 400, clientY: 260 });

  assert.equal(frameEl.dataset.dragging, undefined);
  assert.equal(docListenerCounts.get('pointermove'), 0);
  assert.equal((winListeners.get('blur') || []).length, 0);

  // Frame and EVERY child node moved by exact (+200, +120)
  const frameAfterDrag = ctrl.getState().frameBounds['brief-v2-frame-drag'];
  assert.equal(frameAfterDrag.x, frameBeforeDrag.x + 200);
  assert.equal(frameAfterDrag.y, frameBeforeDrag.y + 120);
  assert.equal(Number(frameEl.dataset.x), frameBeforeDrag.x + 200);
  assert.equal(Number(frameEl.dataset.y), frameBeforeDrag.y + 120);

  for (const el of worldLayer.querySelectorAll('.egd-brief-spatial-node')) {
    const prev = nodesBeforeDrag.get(el.dataset.nodeId);
    assert.equal(Number(el.dataset.x), prev.x + 200, `node ${el.dataset.nodeId} x translated with frame`);
    assert.equal(Number(el.dataset.y), prev.y + 120, `node ${el.dataset.nodeId} y translated with frame`);
  }

  // ALL internal AND external (card-ref) SVG edge paths recomputed live
  for (const g of expanded.svgEl.querySelectorAll('.egd-brief-spatial-edge')) {
    const id = g.getAttribute('data-edge-id');
    const nextD = g.querySelector('.egd-brief-spatial-edge-path').getAttribute('d');
    assert.notEqual(nextD, edgesBeforeDrag.get(id), `edge ${id} (${g.getAttribute('data-edge-kind')}) recomputed on frame drag`);
    parseCubicBezierD(nextD);
  }

  // Programmatic moveFrame(briefId, dx, dy) translates board cleanly too
  const moveRes = ctrl.moveFrame('brief-v2-frame-drag', -50, 30);
  assert.equal(moveRes.ok, true);
  assert.equal(moveRes.frameBounds.x, frameAfterDrag.x - 50);
  assert.equal(moveRes.frameBounds.y, frameAfterDrag.y + 30);
  assert.deepEqual(moveRes.frameOffset, { dx: 150, dy: 150 });
  assert.equal(resetBtn.hidden, false, '[정렬] button stays visible after frame translation');

  // Progressive update() omits originX/originY -> preserves moved origin AND translated draggedPositions!
  const updatedRes = ctrl.update(
    sampleSpatialBrief({
      id: 'brief-v2-frame-drag',
      blocks: [
        ...brief.blocks,
        { id: 'b-extra', type: 'callout', title: 'Appended', body: 'Appears inside moved board' },
      ],
    }),
    { openCanvasCards }
  );
  assert.equal(updatedRes.ok, true);
  const heroAfterUpdate = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockId === 'b-hero');
  assert.equal(Number(heroAfterUpdate.dataset.x), heroInitial.x + 40 + 150, 'hero keeps individual drag + frame offset');
  assert.equal(Number(heroAfterUpdate.dataset.y), heroInitial.y + 20 + 150, 'hero keeps individual drag + frame offset');
  const metricsAfterUpdate = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockId === 'b-metrics');
  const metricsInit = initialNodeCoords.get(metricsAfterUpdate.dataset.nodeId);
  assert.equal(Number(metricsAfterUpdate.dataset.x), metricsInit.x + 150, 'non-dragged node stays at translated origin');
  assert.equal(Number(metricsAfterUpdate.dataset.y), metricsInit.y + 150, 'non-dragged node stays at translated origin');

  // window.blur safety teardown mid-frame-drag + overlapping pointerdown deduplication
  const headerAfterUpdate = updatedRes.frameEl.querySelector('.egd-brief-spatial-frame-header');
  headerAfterUpdate.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100 });
  doc.dispatch('pointermove', { clientX: 130, clientY: 120 });
  assert.equal(updatedRes.frameEl.dataset.dragging, 'true');
  assert.equal(docListenerCounts.get('pointermove'), 1);
  assert.equal((winListeners.get('blur') || []).length, 1);

  // Overlapping pointerdown cleans up previous drag without stacking listeners
  headerAfterUpdate.dispatch('pointerdown', { button: 0, clientX: 200, clientY: 200 });
  assert.equal(docListenerCounts.get('pointermove'), 1);
  assert.equal((winListeners.get('blur') || []).length, 1);

  // window.blur stops drag cleanly and removes all listeners
  fakeWin.dispatch('blur');
  assert.equal(updatedRes.frameEl.dataset.dragging, undefined);
  assert.equal(docListenerCounts.get('pointermove'), 0);
  assert.equal(docListenerCounts.get('pointerup'), 0);
  assert.equal(docListenerCounts.get('pointercancel'), 0);
  assert.equal((winListeners.get('blur') || []).length, 0);

  // Re-expand original brief, move frame, then verify [정렬] resets BOTH frame offset and node drags cleanly
  ctrl.collapse('brief-v2-frame-drag');
  ctrl.expand(brief, { originX: 120, originY: 100, openCanvasCards });
  const resetBtn2 = worldLayer.querySelector('.egd-brief-spatial-reset-btn');
  assert.equal(resetBtn2.hidden, true);
  ctrl.moveFrame('brief-v2-frame-drag', 180, 90);
  assert.equal(resetBtn2.hidden, false, '[정렬] reveals after frame move alone');
  resetBtn2.dispatch('click');
  assert.equal(resetBtn2.hidden, true, '[정렬] hides after reset');
  assert.deepEqual(ctrl.getState().frameBounds['brief-v2-frame-drag'], initialFrame);
  for (const el of worldLayer.querySelectorAll('.egd-brief-spatial-node')) {
    const clean = initialNodeCoords.get(el.dataset.nodeId);
    assert.equal(Number(el.dataset.x), clean.x);
    assert.equal(Number(el.dataset.y), clean.y);
  }
  const svgAfterReset = edgeLayer.querySelector('.egd-brief-spatial-edges');
  for (const g of svgAfterReset.querySelectorAll('.egd-brief-spatial-edge')) {
    const id = g.getAttribute('data-edge-id');
    assert.equal(g.querySelector('.egd-brief-spatial-edge-path').getAttribute('d'), initialEdgePaths.get(id));
  }

  ctrl.dispose();
  assert.equal(worldLayer.children.length, 0);
  assert.equal(edgeLayer.children.length, 0);
});

test('Spatial Brief v2 #2: built-in Prezi Tour Player ([발표] button, visual reading order, dimming, HUD bar, keyboard nav with editable guard, and dispose teardown)', () => {
  const { doc, worldLayer, edgeLayer, FakeNode } = createStrictSpatialDom();
  let activeElement = null;
  Object.defineProperty(doc, 'activeElement', { get: () => activeElement, configurable: true });

  const keydownListeners = [];
  const origDocAdd = doc.addEventListener.bind(doc);
  const origDocRemove = doc.removeEventListener.bind(doc);
  doc.addEventListener = (type, fn) => {
    if (type === 'keydown') keydownListeners.push(fn);
    origDocAdd(type, fn);
  };
  doc.removeEventListener = (type, fn) => {
    if (type === 'keydown') {
      const idx = keydownListeners.indexOf(fn);
      if (idx >= 0) keydownListeners.splice(idx, 1);
    }
    origDocRemove(type, fn);
  };

  const overviewEvents = [];
  const focusEvents = [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onFrameOverview: payload => overviewEvents.push(payload),
    onNodeFocus: payload => focusEvents.push(payload),
  });

  const expanded = ctrl.expand(sampleSpatialBrief({ id: 'brief-v2-tour' }), { originX: 120, originY: 120 });
  assert.equal(expanded.ok, true);

  const frameEl = expanded.frameEl;
  const tourBtn = frameEl.querySelector('[data-spatial-action="start-tour"]');
  assert.ok(tourBtn, 'Prezi tour icon button mounted in frame header');
  assert.equal(tourBtn.textContent, '▶');
  assert.equal(tourBtn.getAttribute('aria-label'), '공간 흐름 투어 시작');
  assert.equal(tourBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(ctrl.getTourState('brief-v2-tour').active, false);

  // Clicking [발표] starts tour at stop 0 (전체 조망)
  tourBtn.dispatch('click');
  const s0 = ctrl.getTourState('brief-v2-tour');
  assert.equal(s0.active, true);
  assert.equal(s0.stepIndex, 0);
  assert.equal(s0.totalSteps, 8, '1 overview stop + 7 spatial nodes');
  assert.equal(s0.currentStop.kind, 'overview');
  assert.equal(tourBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(frameEl.getAttribute('data-tour-active'), 'true');
  assert.equal(keydownListeners.length, 1, 'attaches exactly one keydown listener while tour is active');

  // Verify visual reading order of tour stops: overview -> hero -> metrics -> 3 flow nodes -> checklist -> spotlight
  assert.deepEqual(
    s0.stops.map(st => st.kind === 'overview' ? 'overview' : (st.blockType === 'flow' ? st.nodeId.split('-').slice(-2).join('-') : st.blockId)),
    ['overview', 'b-hero', 'b-metrics', 'fn-mcp', 'fn-canvas', 'fn-shell', 'b-check', 'b-spot']
  );

  // Overview stop fires onFrameOverview with zoomHint and dims zero nodes
  assert.equal(overviewEvents.length, 1);
  assert.equal(overviewEvents[0].briefId, 'brief-v2-tour');
  assert.ok(Number.isFinite(overviewEvents[0].zoomHint));
  assert.equal(overviewEvents[0].fromTour, true);
  for (const el of worldLayer.querySelectorAll('.egd-brief-spatial-node')) {
    assert.equal(el.getAttribute('data-tour-active'), null);
    assert.equal(el.getAttribute('data-tour-dim'), null);
  }

  // Floating tour HUD bar mounted inside frameEl
  const hudEl = frameEl.querySelector('.egd-brief-spatial-tour-hud');
  assert.ok(hudEl, 'floating tour HUD mounted inside frame');
  const hudLabel = hudEl.querySelector('[data-testid="spatial-brief-tour-label"]');
  const prevBtn = hudEl.querySelector('[data-testid="spatial-brief-tour-prev"]');
  const nextBtn = hudEl.querySelector('[data-testid="spatial-brief-tour-next"]');
  const stopBtn = hudEl.querySelector('[data-testid="spatial-brief-tour-stop"]');
  assert.equal(hudLabel.textContent, '전체 조망 · 1 / 8');
  assert.equal(prevBtn.textContent, '이전');
  assert.equal(nextBtn.textContent, '다음');
  assert.equal(stopBtn.textContent, '종료');
  assert.equal(prevBtn.disabled, true);
  assert.equal(nextBtn.disabled, false);

  // Advance to stop 1 (hero) via HUD [다음] button
  nextBtn.dispatch('click');
  const s1 = ctrl.getTourState('brief-v2-tour');
  assert.equal(s1.stepIndex, 1);
  assert.equal(s1.currentStop.kind, 'node');
  assert.equal(s1.currentStop.blockId, 'b-hero');
  assert.equal(hudLabel.textContent, `${s1.currentStop.title} · 2 / 8`);
  assert.equal(prevBtn.disabled, false);
  assert.equal(focusEvents.length, 1);
  assert.equal(focusEvents[0].node.blockId, 'b-hero');
  assert.ok(Number.isFinite(focusEvents[0].zoomHint));
  assert.equal(focusEvents[0].fromTour, true);

  // Active node carries data-tour-active="true", all siblings carry data-tour-dim="true"
  const nodeEls = worldLayer.querySelectorAll('.egd-brief-spatial-node');
  for (const el of nodeEls) {
    if (el.dataset.nodeId === s1.currentStop.nodeId) {
      assert.equal(el.getAttribute('data-tour-active'), 'true');
      assert.equal(el.getAttribute('data-tour-dim'), null);
    } else {
      assert.equal(el.getAttribute('data-tour-active'), null);
      assert.equal(el.getAttribute('data-tour-dim'), 'true');
    }
  }

  // Keyboard ArrowRight -> stop 2 (metrics), Space -> stop 3 (fn-mcp), ArrowLeft -> stop 2 (metrics)
  doc.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(ctrl.getTourState('brief-v2-tour').stepIndex, 2);
  assert.equal(ctrl.getTourState('brief-v2-tour').currentStop.blockId, 'b-metrics');

  doc.dispatch('keydown', { key: ' ', code: 'Space' });
  assert.equal(ctrl.getTourState('brief-v2-tour').stepIndex, 3);
  assert.equal(ctrl.getTourState('brief-v2-tour').currentStop.title, 'MCP Tool');

  doc.dispatch('keydown', { key: 'ArrowLeft' });
  assert.equal(ctrl.getTourState('brief-v2-tour').stepIndex, 2);

  // Editable focus guard: <input>, <textarea>, and contenteditable ignore ArrowRight / Space / ArrowLeft / Escape
  const inputEl = new FakeNode('input', HTML_NS);
  const textareaEl = new FakeNode('textarea', HTML_NS);
  const editableDiv = new FakeNode('div', HTML_NS);
  editableDiv.setAttribute('contenteditable', 'true');

  for (const editable of [inputEl, textareaEl, editableDiv]) {
    activeElement = editable;
    doc.dispatch('keydown', { key: 'ArrowRight', target: editable });
    doc.dispatch('keydown', { key: ' ', code: 'Space', target: editable });
    doc.dispatch('keydown', { key: 'ArrowLeft', target: editable });
    doc.dispatch('keydown', { key: 'Escape', target: editable });
    assert.equal(ctrl.getTourState('brief-v2-tour').active, true);
    assert.equal(ctrl.getTourState('brief-v2-tour').stepIndex, 2);
  }
  activeElement = null;

  // Programmatic prevTourStep back to overview (step 0) fires onFrameOverview again
  ctrl.prevTourStep('brief-v2-tour');
  ctrl.prevTourStep('brief-v2-tour');
  assert.equal(ctrl.getTourState('brief-v2-tour').stepIndex, 0);
  assert.equal(overviewEvents.length, 2);
  assert.equal(hudLabel.textContent, '전체 조망 · 1 / 8');

  // Keyboard Escape stops tour cleanly, removes HUD & keydown listener, and clears all tour attributes
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(ctrl.getTourState('brief-v2-tour').active, false);
  assert.equal(tourBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(frameEl.getAttribute('data-tour-active'), null);
  assert.equal(frameEl.querySelector('.egd-brief-spatial-tour-hud'), null);
  assert.equal(keydownListeners.length, 0, 'Escape removes keydown listener with 0 leaks');
  for (const el of nodeEls) {
    assert.equal(el.getAttribute('data-tour-active'), null);
    assert.equal(el.getAttribute('data-tour-dim'), null);
  }

  // Start again and verify dispose() tears down active tour + keydown listener + DOM with 0 orphans
  ctrl.startTour('brief-v2-tour');
  ctrl.nextTourStep('brief-v2-tour');
  assert.equal(keydownListeners.length, 1);
  const disposed = ctrl.dispose();
  assert.equal(disposed.disposed, true);
  assert.equal(keydownListeners.length, 0, 'dispose() cleans up active tour keydown listener');
  assert.equal(worldLayer.children.length, 0);
  assert.equal(edgeLayer.children.length, 0);
});

test('Spatial Brief v2 #3: attachExternalCardRef() mounts live dashed card-ref SVG arrow, updates on moveFrame/syncExternalCards, and persists across update()', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  const brief = sampleSpatialBrief({ id: 'brief-v2-linker' });
  const expanded = ctrl.expand(brief, { originX: 120, originY: 120, openCanvasCards: [] });
  assert.equal(expanded.ok, true);

  const svgEl = expanded.svgEl;
  assert.equal(svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 0);

  const metricsNode = expanded.plan.nodes.find(n => n.blockId === 'b-metrics');
  const checkNode = expanded.plan.nodes.find(n => n.blockId === 'b-check');
  assert.ok(metricsNode && checkNode);

  // Invalid inputs fail safely without throwing
  assert.equal(ctrl.attachExternalCardRef('missing-brief', metricsNode.nodeId, { id: 'c1', geometry: { x: 0, y: 0, width: 100, height: 100 } }).ok, false);
  assert.equal(ctrl.attachExternalCardRef('brief-v2-linker', 'missing-node', { id: 'c1', geometry: { x: 0, y: 0, width: 100, height: 100 } }).ok, false);
  assert.equal(ctrl.attachExternalCardRef('brief-v2-linker', metricsNode.nodeId, { id: 'c-no-rect' }).ok, false);

  // Attach live ad-hoc card-ref to an open Browser card
  const browserCard = {
    id: 'card-live-browser',
    type: 'browser',
    title: 'Grafana Live',
    geometry: { x: 1520, y: 180, width: 420, height: 300 },
  };
  const link1 = ctrl.attachExternalCardRef('brief-v2-linker', metricsNode.nodeId, browserCard);
  assert.equal(link1.ok, true);
  assert.equal(link1.briefId, 'brief-v2-linker');
  assert.equal(link1.nodeId, metricsNode.nodeId);
  assert.equal(link1.targetCardId, 'card-live-browser');
  assert.equal(link1.edge.kind, 'card-ref');
  assert.equal(link1.edge.style, 'dashed');
  parseCubicBezierD(link1.edge.d);

  // Attach a second live ad-hoc card-ref to an open Entity Frame
  const entityFrame = {
    id: 'ef-prod-db',
    type: 'entity',
    kind: 'entity-frame',
    cardType: 'entity',
    title: '운영 DB 클러스터',
    subjectId: 'prod-db',
    geometry: { x: 1520, y: 640, width: 500, height: 340 },
  };
  const link2 = ctrl.attachExternalCardRef('brief-v2-linker', checkNode.nodeId, entityFrame);
  assert.equal(link2.ok, true);
  assert.equal(link2.targetCardId, 'ef-prod-db');

  // Verify SVG structure: 2 dashed card-ref edges, painted BEFORE .egd-brief-spatial-edge-labels, with pill labels & expanded viewBox
  const cardRefGroups = svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref');
  assert.equal(cardRefGroups.length, 2);
  const labelLayer = svgEl.querySelector('.egd-brief-spatial-edge-labels');
  assert.ok(labelLayer);
  assert.equal(svgEl.children[svgEl.children.length - 1], labelLayer, 'label layer stays last in SVG paint order');
  for (const cg of cardRefGroups) {
    const p = cg.querySelector('.egd-brief-spatial-edge-path');
    assert.equal(p.getAttribute('stroke-dasharray'), '6 5');
    assert.ok(svgEl.children.indexOf(cg) < svgEl.children.indexOf(labelLayer));
  }
  const [vbX, , vbW] = svgEl.getAttribute('viewBox').split(' ').map(Number);
  assert.ok(vbX + vbW >= 1520 + 500, 'SVG viewBox expands to cover attached external card');

  // Re-attaching same (nodeId, targetCardId) updates in place without duplicating SVG edge groups
  const relink1 = ctrl.attachExternalCardRef('brief-v2-linker', metricsNode.nodeId, {
    ...browserCard,
    geometry: { x: 1620, y: 210, width: 420, height: 300 },
  });
  assert.equal(relink1.ok, true);
  assert.equal(relink1.edgeId, link1.edgeId);
  assert.equal(svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 2);

  // Moving the Spatial Brief frame recomputes attached card-ref Bezier path live!
  const browserEdgeG = cardRefGroups.find(g => g.getAttribute('data-target-card-id') === 'card-live-browser');
  const browserPathEl = browserEdgeG.querySelector('.egd-brief-spatial-edge-path');
  const pathBeforeFrameMove = browserPathEl.getAttribute('d');
  ctrl.moveFrame('brief-v2-linker', 80, 60);
  const pathAfterFrameMove = browserPathEl.getAttribute('d');
  assert.notEqual(pathAfterFrameMove, pathBeforeFrameMove, 'moveFrame recomputes attached card-ref SVG path live');
  parseCubicBezierD(pathAfterFrameMove);

  // syncExternalCards() moves the linked external cards and preserves ad-hoc edges cleanly!
  const movedExternalCards = [
    { ...browserCard, geometry: { x: 2040, y: 120, width: 420, height: 300 } },
    { ...entityFrame, geometry: { x: 2040, y: 740, width: 500, height: 340 } },
  ];
  assert.equal(ctrl.syncExternalCards(movedExternalCards, 'brief-v2-linker'), true);
  const pathAfterSync = browserPathEl.getAttribute('d');
  assert.notEqual(pathAfterSync, pathAfterFrameMove, 'syncExternalCards updates attached card-ref SVG path live');
  parseCubicBezierD(pathAfterSync);

  // Partial syncExternalCards() (omitting entityFrame) keeps both ad-hoc links alive without dropping them
  assert.equal(ctrl.syncExternalCards([movedExternalCards[0]], 'brief-v2-linker'), false);
  assert.equal(svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 2);

  // Progressive update() preserves attached ad-hoc card-ref edges with their synced coordinates!
  const updated = ctrl.update(
    sampleSpatialBrief({
      id: 'brief-v2-linker',
      title: 'Updated After Ad-Hoc Link',
    })
  );
  assert.equal(updated.ok, true);
  const edgesAfterUpdate = updated.svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref');
  assert.equal(edgesAfterUpdate.length, 2, 'update() preserves ad-hoc attached external card-ref edges');
  assert.deepEqual(
    edgesAfterUpdate.map(g => g.getAttribute('data-target-card-id')).sort(),
    ['card-live-browser', 'ef-prod-db']
  );

  ctrl.dispose();
  assert.equal(worldLayer.children.length, 0);
  assert.equal(edgeLayer.children.length, 0);
});

test('P1 #4: 6 external card-ref edges to 1 Entity Frame emit 6 dashed paths, 6 edge <title> elements, and ONLY 1 deduplicated median label pill', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  const openCanvasCards = [
    {
      id: 'ef-company-server',
      type: 'entity-frame',
      title: '회사 서버',
      geometry: { x: 1480, y: 180, width: 420, height: 320 },
    },
    {
      id: 'card-inet',
      type: 'browser',
      title: 'The Internet',
      geometry: { x: 1480, y: 580, width: 380, height: 240 },
    },
  ];

  const serverRef = { label: '회사 서버', cardId: 'ef-company-server', emphasis: 'spotlight' };
  const brief = {
    id: 'brief-dedup-6-to-1',
    title: '서버 점검 브리프',
    blocks: [
      { id: 'n1', type: 'spotlight', title: '노드 1', targets: [serverRef] },
      { id: 'n2', type: 'spotlight', title: '노드 2', targets: [serverRef] },
      { id: 'n3', type: 'spotlight', title: '노드 3', targets: [serverRef] },
      { id: 'n4', type: 'spotlight', title: '노드 4', targets: [serverRef] },
      { id: 'n5', type: 'spotlight', title: '노드 5', targets: [serverRef] },
      { id: 'n6', type: 'spotlight', title: '노드 6', targets: [serverRef] },
    ],
  };

  const expanded = ctrl.expand(brief, { originX: 120, originY: 120, openCanvasCards });
  assert.equal(expanded.ok, true);

  const svgEl = edgeLayer.querySelector('.egd-brief-spatial-edges');
  assert.ok(svgEl);

  const cardRefEdgeGroups = svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref');
  assert.equal(cardRefEdgeGroups.length, 6, 'all 6 dashed card-ref edge groups stay intact');

  const cardRefPaths = cardRefEdgeGroups.map(g => g.querySelector('.egd-brief-spatial-edge-path')).filter(Boolean);
  assert.equal(cardRefPaths.length, 6, 'all 6 dashed <path> arrows stay intact');
  for (const p of cardRefPaths) {
    assert.equal(p.getAttribute('stroke-dasharray'), '6 5');
  }

  for (const g of cardRefEdgeGroups) {
    const titleEl = g.children.find(c => c.tagName === 'title');
    assert.ok(titleEl, 'every card-ref edge group keeps its <title> element');
    assert.equal(titleEl.textContent, '회사 서버');
  }

  const cardRefLabelPills = svgEl.querySelectorAll('.egd-brief-spatial-edge-label-card-ref');
  assert.equal(cardRefLabelPills.length, 1, '6 edges to 1 target render ONLY 1 floating target label pill');
  assert.equal(cardRefLabelPills[0].querySelector('.egd-brief-spatial-edge-label-text')?.textContent, '회사 서버');
  assert.equal(cardRefLabelPills[0].getAttribute('data-target-card-id'), 'ef-company-server');

  // Median pill must be placed on the median/middle edge (ordered by midpoint.y, midpoint.x)
  const sortedEdges = expanded.plan.edges
    .filter(e => e.kind === 'card-ref' && e.targetCardId === 'ef-company-server')
    .sort((a, b) => (a.midpoint.y - b.midpoint.y) || (a.midpoint.x - b.midpoint.x));
  const expectedMedianEdge = sortedEdges[Math.floor((sortedEdges.length - 1) / 2)];
  assert.equal(cardRefLabelPills[0].getAttribute('data-edge-id'), expectedMedianEdge.edgeId);

  // Attaching a 2nd distinct target adds 1 pill for that target while keeping 회사 서버 at 1 pill
  const firstNodeId = expanded.plan.nodes[0].nodeId;
  const attached = ctrl.attachExternalCardRef('brief-dedup-6-to-1', firstNodeId, openCanvasCards[1]);
  assert.equal(attached.ok, true);
  assert.equal(svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 7);
  const pillsAfterSecondTarget = svgEl.querySelectorAll('.egd-brief-spatial-edge-label-card-ref');
  assert.equal(pillsAfterSecondTarget.length, 2, '2 distinct targets emit exactly 2 card-ref pills');
  assert.deepEqual(
    pillsAfterSecondTarget.map(p => p.getAttribute('data-target-card-id')).sort(),
    ['card-inet', 'ef-company-server']
  );

  ctrl.dispose();
  assert.equal(worldLayer.children.length, 0);
  assert.equal(edgeLayer.children.length, 0);
});

test('Spatial Brief v2 #5: viewport-fixed tourHudHost mounts tour HUD outside worldLayer with data-brief-id and removes cleanly on stopTour/collapse/dispose', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const explicitHudHost = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  explicitHudHost.setAttribute('id', 'egd-surface-host');

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    tourHudHost: explicitHudHost,
  });

  const expanded = ctrl.expand(sampleSpatialBrief({ id: 'brief-hud-fixed' }), { originX: 120, originY: 120 });
  assert.equal(expanded.ok, true);
  const frameEl = expanded.frameEl;

  // Start tour -> HUD mounts inside explicitHudHost (NOT inside transformed worldLayer/frameEl)
  const started = ctrl.startTour('brief-hud-fixed');
  assert.equal(started.ok, true);
  assert.equal(frameEl.querySelector('.egd-brief-spatial-tour-hud'), null, 'HUD is NOT inside zoomed frameEl');
  assert.equal(worldLayer.querySelector('.egd-brief-spatial-tour-hud'), null, 'HUD is NOT inside worldLayer');
  const hudEl = explicitHudHost.querySelector('.egd-brief-spatial-tour-hud');
  assert.ok(hudEl, 'HUD mounts directly inside tourHudHost');
  assert.equal(hudEl.getAttribute('data-brief-id'), 'brief-hud-fixed', 'HUD stamps data-brief-id');
  assert.equal(hudEl.dataset.briefId, 'brief-hud-fixed');

  // stopTour removes HUD cleanly with zero orphans
  const stopped = ctrl.stopTour('brief-hud-fixed');
  assert.equal(stopped.stopped, true);
  assert.equal(explicitHudHost.querySelector('.egd-brief-spatial-tour-hud'), null, 'stopTour removes HUD from tourHudHost');
  assert.equal(explicitHudHost.children.length, 0);

  // collapse() while tour is active removes HUD cleanly with zero orphans
  ctrl.startTour('brief-hud-fixed');
  assert.equal(explicitHudHost.querySelectorAll('.egd-brief-spatial-tour-hud').length, 1);
  const collapsed = ctrl.collapse('brief-hud-fixed');
  assert.equal(collapsed.collapsed, true);
  assert.equal(explicitHudHost.querySelector('.egd-brief-spatial-tour-hud'), null, 'collapse removes HUD cleanly');
  assert.equal(explicitHudHost.children.length, 0);

  // dispose() while tour is active removes HUD cleanly with zero orphans
  ctrl.expand(sampleSpatialBrief({ id: 'brief-hud-dispose' }), { originX: 120, originY: 120 });
  ctrl.startTour('brief-hud-dispose');
  assert.equal(explicitHudHost.querySelectorAll('.egd-brief-spatial-tour-hud').length, 1);
  ctrl.dispose();
  assert.equal(explicitHudHost.querySelector('.egd-brief-spatial-tour-hud'), null, 'dispose removes HUD cleanly');
  assert.equal(explicitHudHost.children.length, 0);

  // Default fallback prefers doc.getElementById('egd-surface') when tourHudHost is omitted
  const { doc: doc2, worldLayer: wl2, edgeLayer: el2 } = createStrictSpatialDom();
  const surfaceEl = doc2.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  surfaceEl.setAttribute('id', 'egd-surface');
  doc2.getElementById = (id) => (id === 'egd-surface' ? surfaceEl : null);
  const ctrl2 = createSpatialBriefController({ doc: doc2, worldLayer: wl2, edgeLayer: el2 });
  const exp2 = ctrl2.expand(sampleSpatialBrief({ id: 'brief-hud-surface' }), { originX: 120, originY: 120 });
  ctrl2.startTour('brief-hud-surface');
  assert.equal(exp2.frameEl.querySelector('.egd-brief-spatial-tour-hud'), null);
  const hud2 = surfaceEl.querySelector('.egd-brief-spatial-tour-hud');
  assert.ok(hud2, 'defaults to #egd-surface when present in document');
  assert.equal(hud2.getAttribute('data-brief-id'), 'brief-hud-surface');
  ctrl2.dispose();
  assert.equal(surfaceEl.children.length, 0);
});

test('Physical-World #1: real mouse mousedown+mousemove+mouseup drags Spatial Brief header & nodes without leaking mousedown to canvas pan, and deduplicates browser pointerdown->mousedown pair', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  let viewportMouseDowns = 0;
  let viewportPointerDowns = 0;
  worldLayer.addEventListener('mousedown', () => { viewportMouseDowns += 1; });
  worldLayer.addEventListener('pointerdown', () => { viewportPointerDowns += 1; });

  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });
  const expanded = ctrl.expand(sampleSpatialBrief({ id: 'brief-mouse-drag' }), { originX: 120, originY: 120 });
  const frameEl = expanded.frameEl;
  const headerEl = frameEl.querySelector('.egd-brief-spatial-frame-header');
  const heroEl = expanded.nodeEls.find(el => el.dataset.blockId === 'b-hero');

  const initFrameX = Number(frameEl.dataset.x);
  const initFrameY = Number(frameEl.dataset.y);
  const initHeroX = Number(heroEl.dataset.x);
  const initHeroY = Number(heroEl.dataset.y);

  // 1. Pure mouse drag (mousedown -> mousemove -> mouseup) on frame header
  const mdEv = headerEl.dispatch('mousedown', { button: 0, clientX: 200, clientY: 160, bubbles: true });
  assert.equal(mdEv.propagationStopped, true, 'header mousedown must stopPropagation so viewport pan never hijacks');
  assert.equal(viewportMouseDowns, 0, 'mousedown must not bubble to worldLayer/viewport');
  doc.dispatch('mousemove', { clientX: 310, clientY: 225 });
  doc.dispatch('mouseup', { clientX: 310, clientY: 225 });

  assert.equal(Number(frameEl.dataset.x), initFrameX + 110, 'frame X moves on pure mouse drag');
  assert.equal(Number(frameEl.dataset.y), initFrameY + 65, 'frame Y moves on pure mouse drag');
  assert.equal(Number(heroEl.dataset.x), initHeroX + 110, 'nodes translate with frame on pure mouse drag');
  assert.equal(Number(heroEl.dataset.y), initHeroY + 65);

  // 2. Real browser sequence: pointerdown followed 1ms later by mousedown, then pointermove + mousemove -> moves ONCE (no double-move!)
  const afterMouseFrameX = Number(frameEl.dataset.x);
  const afterMouseFrameY = Number(frameEl.dataset.y);
  const pdEv = headerEl.dispatch('pointerdown', { button: 0, pointerId: 7, clientX: 300, clientY: 200, bubbles: true });
  const followMdEv = headerEl.dispatch('mousedown', { button: 0, clientX: 300, clientY: 200, bubbles: true });
  assert.equal(pdEv.propagationStopped, true);
  assert.equal(followMdEv.propagationStopped, true);
  assert.equal(viewportPointerDowns, 0);
  assert.equal(viewportMouseDowns, 0);

  doc.dispatch('pointermove', { clientX: 350, clientY: 240 });
  doc.dispatch('mousemove', { clientX: 350, clientY: 240 });
  doc.dispatch('pointerup', { clientX: 350, clientY: 240 });
  doc.dispatch('mouseup', { clientX: 350, clientY: 240 });

  assert.equal(Number(frameEl.dataset.x), afterMouseFrameX + 50, 'pointerdown+mousedown pair moves exactly once');
  assert.equal(Number(frameEl.dataset.y), afterMouseFrameY + 40);

  // 3. Pure mouse drag (mousedown -> mousemove -> mouseup) on a spatial node
  const nodeStartX = Number(heroEl.dataset.x);
  const nodeStartY = Number(heroEl.dataset.y);
  const nodeMd = heroEl.dispatch('mousedown', { button: 0, clientX: 100, clientY: 100, bubbles: true });
  assert.equal(nodeMd.propagationStopped, true, 'node mousedown must stopPropagation');
  assert.equal(viewportMouseDowns, 0);
  doc.dispatch('mousemove', { clientX: 185, clientY: 145 });
  doc.dispatch('mouseup', { clientX: 185, clientY: 145 });
  assert.equal(Number(heroEl.dataset.x), nodeStartX + 85);
  assert.equal(Number(heroEl.dataset.y), nodeStartY + 45);

  ctrl.dispose();
});

test('Physical-World #2: tactile .egd-brief-spatial-port rubber-band drag draws dashed SVG curve, highlights .egd-card-link-drop-target, snaps permanent card-ref arrow on drop, and cancels cleanly on empty canvas', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const targetCardEl = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  targetCardEl.className = 'egd-canvas-card egd-browser-card';
  targetCardEl.setAttribute('id', 'card-target-live');
  worldLayer.appendChild(targetCardEl);
  doc.getElementById = (id) => (id === 'card-target-live' ? targetCardEl : null);

  const openCards = [
    {
      id: 'card-target-live',
      type: 'browser',
      kind: 'browser',
      title: 'Live Production Card',
      geometry: { x: 1400, y: 200, width: 420, height: 280 },
    },
  ];

  let leakedDown = 0;
  worldLayer.addEventListener('pointerdown', () => { leakedDown += 1; });
  worldLayer.addEventListener('mousedown', () => { leakedDown += 1; });

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    listOpenCanvasCards: () => openCards,
  });

  const expanded = ctrl.expand(sampleSpatialBrief({ id: 'brief-rubber-port' }), { originX: 100, originY: 100 });
  const heroEl = expanded.nodeEls.find(el => el.dataset.blockId === 'b-hero');
  const portEl = heroEl.querySelector('.egd-brief-spatial-port');
  assert.ok(portEl, 'every spatial node mounts .egd-brief-spatial-port');
  assert.equal(portEl.textContent, '○');
  assert.equal(portEl.getAttribute('data-spatial-action'), 'drag-connect');
  assert.equal(portEl.getAttribute('data-no-spatial-drag'), 'true');
  assert.equal(heroEl.querySelector('.egd-brief-spatial-note-btn'), null, 'zero [메모] ERP text button inside content card');
  assert.equal(heroEl.querySelector('.egd-brief-spatial-link-btn'), null, 'zero [연결] ERP text button inside content card');

  // 1. Drag from port into empty canvas -> shows rubber-band curve -> release cancels cleanly (0 arrows)
  const p1 = portEl.dispatch('pointerdown', { button: 0, clientX: 520, clientY: 220, bubbles: true });
  const m1 = portEl.dispatch('mousedown', { button: 0, clientX: 520, clientY: 220, bubbles: true });
  assert.equal(p1.propagationStopped, true);
  assert.equal(m1.propagationStopped, true);
  assert.equal(leakedDown, 0);

  doc.dispatch('pointermove', { clientX: 900, clientY: 260 });
  const rubberEmpty = expanded.svgEl.querySelector('.egd-brief-spatial-rubber-edge');
  assert.ok(rubberEmpty, 'live dashed SVG rubber-band curve renders during drag');
  assert.equal(rubberEmpty.getAttribute('stroke-dasharray'), '6 5');
  assert.ok(rubberEmpty.getAttribute('d').startsWith('M '));
  assert.equal(targetCardEl.classList.contains('egd-card-link-drop-target'), false);

  doc.dispatch('pointerup', { clientX: 900, clientY: 260 });
  assert.equal(expanded.svgEl.querySelector('.egd-brief-spatial-rubber-edge'), null, 'rubber-band removed on empty canvas cancel');
  assert.equal(expanded.svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 0, 'releasing on empty canvas attaches zero arrows');

  // 2. Drag from port onto open Canvas card -> highlights .egd-card-link-drop-target -> release snaps permanent dashed arrow!
  portEl.dispatch('mousedown', { button: 0, clientX: 520, clientY: 220, bubbles: true });
  doc.dispatch('mousemove', { clientX: 1550, clientY: 310 });
  const rubberHover = expanded.svgEl.querySelector('.egd-brief-spatial-rubber-edge');
  assert.ok(rubberHover, 'rubber-band curve works on pure mouse drag too');
  assert.equal(targetCardEl.classList.contains('egd-card-link-drop-target'), true, 'hovered open Canvas card gets .egd-card-link-drop-target highlight');

  doc.dispatch('mouseup', { clientX: 1550, clientY: 310 });
  assert.equal(expanded.svgEl.querySelector('.egd-brief-spatial-rubber-edge'), null, 'rubber-band removed after snap');
  assert.equal(targetCardEl.classList.contains('egd-card-link-drop-target'), false, 'drop highlight cleared after snap');

  const snappedEdges = expanded.svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref');
  assert.equal(snappedEdges.length, 1, 'permanent live dashed SVG arrow snapped to open Canvas card');
  assert.equal(snappedEdges[0].getAttribute('data-target-card-id'), 'card-target-live');
  assert.equal(portEl.getAttribute('data-has-links'), 'true');
  assert.equal(portEl.getAttribute('data-linked-count'), '1');

  ctrl.dispose();
});

test('Physical-World #3: Drop-to-Discuss drags Spatial Brief frame OR node onto #egd-side-dock / .egd-chat-card, glows .egd-chat-drop-active, snaps gently back, and invokes onContinueInChat', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const chatCalls = [];

  // Mount fake #egd-side-dock on the right edge (clientX 1080..1440, clientY 0..900) with an active visible Chat pane
  const sideDockEl = doc.createElementNS('http://www.w3.org/1999/xhtml', 'aside');
  sideDockEl.setAttribute('id', 'egd-side-dock');
  sideDockEl.getBoundingClientRect = () => ({ left: 1080, top: 0, right: 1440, bottom: 900, width: 360, height: 900 });
  const dockChatPane = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  dockChatPane.className = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane';
  dockChatPane.getBoundingClientRect = () => ({ left: 1080, top: 40, right: 1440, bottom: 900, width: 360, height: 860 });
  sideDockEl.appendChild(dockChatPane);
  worldLayer.appendChild(sideDockEl);
  // Mount fake standalone Canvas .egd-chat-card at (100..420, 620..860)
  const chatCardEl = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  chatCardEl.className = 'egd-canvas-card egd-chat-card';
  chatCardEl.getBoundingClientRect = () => ({ left: 100, top: 620, right: 420, bottom: 860, width: 320, height: 240 });
  worldLayer.appendChild(chatCardEl);

  doc.getElementById = (id) => (id === 'egd-side-dock' ? sideDockEl : null);
  doc.querySelector = (sel) => (sel === '#egd-side-dock' ? sideDockEl : null);
  doc.querySelectorAll = (sel) => (sel === '.egd-chat-card' ? [chatCardEl] : []);

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onContinueInChat: (brief, prompt) => {
      chatCalls.push({ briefId: brief.id, prompt });
      return true;
    },
  });

  const brief = sampleSpatialBrief({
    id: 'brief-drop-chat',
    blocks: [
      ...sampleSpatialBrief().blocks.slice(0, 2),
      { id: 'user-note-1', type: 'callout', tone: 'tip', title: '내 메모', body: '배포 직전 롤백 리허설 확인' },
    ],
  });
  const expanded = ctrl.expand(brief, { originX: 120, originY: 120 });
  const frameEl = expanded.frameEl;
  const headerEl = frameEl.querySelector('.egd-brief-spatial-frame-header');
  const heroEl = expanded.nodeEls.find(el => el.dataset.blockId === 'b-hero');

  // Verify ZERO [이어서 대화] ERP text button in header
  assert.equal(frameEl.querySelector('[data-spatial-action="continue-in-chat"]'), null, 'zero [이어서 대화] button in frame header');

  // 1. Drag Spatial Brief frame header over #egd-side-dock -> glows .egd-chat-drop-active -> release snaps frame back & triggers onContinueInChat
  const origFrameX = Number(frameEl.dataset.x);
  const origFrameY = Number(frameEl.dataset.y);
  headerEl.dispatch('mousedown', { button: 0, clientX: 250, clientY: 140 });
  doc.dispatch('mousemove', { clientX: 1180, clientY: 320 });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), true, '#egd-side-dock glows .egd-chat-drop-active during drag hover');

  doc.dispatch('mouseup', { clientX: 1180, clientY: 320 });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, '.egd-chat-drop-active clears after drop');
  assert.equal(Number(frameEl.dataset.x), origFrameX, 'frame snaps back gently to pre-drag X without stranding off-canvas');
  assert.equal(Number(frameEl.dataset.y), origFrameY, 'frame snaps back gently to pre-drag Y without stranding off-canvas');
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].briefId, 'brief-drop-chat');
  assert.ok(chatCalls[0].prompt.includes('배포 직전 롤백 리허설 확인'), 'Chat prompt includes attached Post-it memo card');

  // 2. Drag a spatial node onto standalone Canvas .egd-chat-card -> glows .egd-chat-drop-active -> release snaps node back & triggers onContinueInChat
  const origHeroX = Number(heroEl.dataset.x);
  const origHeroY = Number(heroEl.dataset.y);
  heroEl.dispatch('pointerdown', { button: 0, clientX: 200, clientY: 220 });
  doc.dispatch('pointermove', { clientX: 260, clientY: 700 });
  assert.equal(chatCardEl.classList.contains('egd-chat-drop-active'), true, 'open .egd-chat-card glows .egd-chat-drop-active during node drag hover');

  doc.dispatch('pointerup', { clientX: 260, clientY: 700 });
  assert.equal(chatCardEl.classList.contains('egd-chat-drop-active'), false);
  assert.equal(Number(heroEl.dataset.x), origHeroX, 'node snaps gently back after Drop-to-Discuss');
  assert.equal(Number(heroEl.dataset.y), origHeroY);
  assert.equal(chatCalls.length, 2);

  ctrl.dispose();
});

test('Physical-World #4: Bidirectional left + right tactile ports connect smoothly to cards on BOTH sides and sync link state across both ports', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const leftCardEl = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  leftCardEl.className = 'egd-canvas-card egd-browser-card';
  leftCardEl.setAttribute('id', 'card-left-live');
  worldLayer.appendChild(leftCardEl);

  const rightCardEl = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  rightCardEl.className = 'egd-canvas-card egd-file-card';
  rightCardEl.setAttribute('id', 'card-right-live');
  worldLayer.appendChild(rightCardEl);

  doc.getElementById = (id) => (id === 'card-left-live' ? leftCardEl : (id === 'card-right-live' ? rightCardEl : null));

  const openCards = [
    { id: 'card-left-live', type: 'browser', kind: 'browser', title: 'Left Reference Doc', geometry: { x: 40, y: 180, width: 320, height: 240 } },
    { id: 'card-right-live', type: 'file', kind: 'file', title: 'Right Spec File', geometry: { x: 1650, y: 180, width: 320, height: 240 } },
  ];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    listOpenCanvasCards: () => openCards,
  });

  const expanded = ctrl.expand(sampleSpatialBrief({ id: 'brief-bidir-ports' }), { originX: 600, originY: 120 });
  const heroEl = expanded.nodeEls.find(el => el.dataset.blockId === 'b-hero');
  const ports = heroEl.querySelectorAll('.egd-brief-spatial-port');
  assert.equal(ports.length, 2, 'every spatial node mounts BOTH left and right tactile ports');

  const leftPort = ports.find(p => p.getAttribute('data-port-side') === 'left');
  const rightPort = ports.find(p => p.getAttribute('data-port-side') === 'right');
  assert.ok(leftPort, 'left port mounted with data-port-side="left"');
  assert.ok(rightPort, 'right port mounted with data-port-side="right"');

  const heroX = Number(heroEl.dataset.x);
  const heroW = Number(heroEl.dataset.width);

  // 1. Pull rubber-band from LEFT port to card on the LEFT -> anchored on left edge & snaps permanent arrow
  leftPort.dispatch('pointerdown', { button: 0, clientX: heroX, clientY: 260, bubbles: true });
  doc.dispatch('pointermove', { clientX: 200, clientY: 260 });
  const leftRubber = expanded.svgEl.querySelector('.egd-brief-spatial-rubber-edge');
  assert.ok(leftRubber, 'left port renders live dashed rubber-band path');
  assert.equal(leftRubber.getAttribute('data-port-side'), 'left');
  assert.ok(leftRubber.getAttribute('d').startsWith(`M ${heroX} `), `left port rubber-band anchors on left edge x=${heroX}, got ${leftRubber.getAttribute('d')}`);
  assert.equal(leftCardEl.classList.contains('egd-card-link-drop-target'), true);

  doc.dispatch('pointerup', { clientX: 200, clientY: 260 });
  assert.equal(leftCardEl.classList.contains('egd-card-link-drop-target'), false);
  assert.equal(leftPort.getAttribute('data-has-links'), 'true');
  assert.equal(leftPort.getAttribute('data-linked-count'), '1');
  assert.equal(rightPort.getAttribute('data-has-links'), 'true');
  assert.equal(rightPort.getAttribute('data-linked-count'), '1');

  // 2. Pull rubber-band from RIGHT port to card on the RIGHT -> anchored on right edge & snaps second arrow
  rightPort.dispatch('pointerdown', { button: 0, clientX: heroX + heroW, clientY: 260, bubbles: true });
  doc.dispatch('pointermove', { clientX: 1750, clientY: 260 });
  const rightRubber = expanded.svgEl.querySelector('.egd-brief-spatial-rubber-edge');
  assert.ok(rightRubber, 'right port renders live dashed rubber-band path');
  assert.equal(rightRubber.getAttribute('data-port-side'), 'right');
  assert.ok(rightRubber.getAttribute('d').startsWith(`M ${heroX + heroW} `), `right port rubber-band anchors on right edge x=${heroX + heroW}, got ${rightRubber.getAttribute('d')}`);
  assert.equal(rightCardEl.classList.contains('egd-card-link-drop-target'), true);

  doc.dispatch('pointerup', { clientX: 1750, clientY: 260 });
  const snappedEdges = expanded.svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref');
  assert.equal(snappedEdges.length, 2, 'both left and right card-ref edges snapped cleanly');
  assert.equal(leftPort.getAttribute('data-linked-count'), '2');
  assert.equal(rightPort.getAttribute('data-linked-count'), '2');

  ctrl.dispose();
});

test('Physical-World #5: Post-it Memo double-click & Enter immediately open inline editor without camera zoom, while content card double-click still Prezi-zooms', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const focusCalls = [];
  const savedNotes = [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onNodeFocus: (payload) => focusCalls.push(payload.node.blockId),
    onNodeNoteSave: (payload) => savedNotes.push(payload),
  });

  const brief = sampleSpatialBrief({
    id: 'brief-postit-dblclick',
    blocks: [
      ...sampleSpatialBrief().blocks.slice(0, 2),
      { id: 'user-note-1', type: 'callout', tone: 'tip', title: '내 메모', body: '초기 포스트잇 내용' },
    ],
  });
  const expanded = ctrl.expand(brief, { originX: 100, originY: 100 });
  const heroEl = expanded.nodeEls.find(el => el.dataset.blockId === 'b-hero');
  const postItEl = expanded.nodeEls.find(el => el.dataset.blockId === 'user-note-1');
  assert.ok(postItEl && postItEl.dataset.userNote === 'true', 'Post-it card marked data-user-note="true"');

  // 1. Double-clicking non-note content card Prezi-zooms via onNodeFocus and does NOT open inline editor
  heroEl.dispatch('dblclick', { bubbles: true });
  assert.deepEqual(focusCalls, ['b-hero'], 'content card double-click triggers Prezi onNodeFocus');
  assert.equal(heroEl.querySelector('.egd-brief-spatial-note-input'), null, 'content card double-click does not open note editor');

  // 2. Double-clicking Post-it Memo card immediately opens inline editor prefilled with existing body and does NOT zoom camera
  const postItBody = postItEl.querySelector('.egd-brief-spatial-node-body');
  postItEl.dispatch('dblclick', { bubbles: true });
  assert.deepEqual(focusCalls, ['b-hero'], 'Post-it double-click must NOT trigger camera zoom');
  assert.equal(postItEl.dataset.editing, 'true', 'Post-it sets data-editing="true" while inline editing');
  assert.equal(postItBody.hidden, true, 'Post-it hides duplicate preview body while inline textarea is open');
  const ta = postItEl.querySelector('.egd-brief-spatial-note-input');
  assert.ok(ta, 'Post-it inline textarea opened immediately on dblclick');
  assert.equal(ta.value, '초기 포스트잇 내용', 'Post-it inline textarea prefills existing body text');

  // 3. Save with Ctrl+Enter updates Post-it body cleanly, clears editing state, and restores body visibility
  ta.value = '수정된 포스트잇 메모';
  ta.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  assert.equal(postItEl.querySelector('.egd-brief-spatial-note-input'), null);
  assert.equal(postItEl.dataset.editing, undefined);
  assert.equal(postItBody.hidden, false);
  assert.equal(postItEl.querySelector('.egd-brief-spatial-node-summary').textContent, '수정된 포스트잇 메모');
  assert.equal(savedNotes.length, 1);
  assert.equal(savedNotes[0].text, '수정된 포스트잇 메모');

  // 4. Pressing Enter on focused Post-it card also opens inline editor without zooming camera
  postItEl.dispatch('keydown', { key: 'Enter', target: postItEl });
  assert.deepEqual(focusCalls, ['b-hero'], 'Enter on Post-it opens editor instead of camera zoom');
  assert.ok(postItEl.querySelector('.egd-brief-spatial-note-input'));

  ctrl.dispose();
});

test('Night Audit Fixes: Post-it click/dblclick zero camera zoom, 4px screen threshold at 0.6x zoom, custom findChatDropTarget no fallback, and data-port-dragging', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const clickCalls = [];
  const focusCalls = [];
  const chatCalls = [];

  // Side-Dock showing Brief tab with a hidden inactive Chat tab still in DOM
  const sideDockEl = doc.createElementNS('http://www.w3.org/1999/xhtml', 'aside');
  sideDockEl.setAttribute('id', 'egd-side-dock');
  sideDockEl.getBoundingClientRect = () => ({ left: 1080, top: 0, right: 1440, bottom: 900, width: 360, height: 900 });
  const hiddenDockChat = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  hiddenDockChat.className = 'egd-canvas-card egd-chat-card egd-side-dock-card';
  hiddenDockChat.hidden = true;
  hiddenDockChat.setAttribute('hidden', '');
  const activeDockBrief = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  activeDockBrief.className = 'egd-visual-brief-card egd-side-dock-card egd-side-dock-active-pane';
  activeDockBrief.getBoundingClientRect = () => ({ left: 1080, top: 40, right: 1440, bottom: 900, width: 360, height: 860 });
  sideDockEl.appendChild(hiddenDockChat);
  sideDockEl.appendChild(activeDockBrief);
  worldLayer.appendChild(sideDockEl);

  doc.getElementById = (id) => (id === 'egd-side-dock' ? sideDockEl : null);
  doc.querySelector = (sel) => (sel === '#egd-side-dock' ? sideDockEl : null);
  doc.querySelectorAll = () => [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onNodeClick: (node) => clickCalls.push(node.blockId),
    onNodeFocus: (payload) => focusCalls.push(payload.node.blockId),
    onContinueInChat: (brief, prompt) => {
      chatCalls.push({ briefId: brief.id, prompt });
      return true;
    },
  });

  const brief = sampleSpatialBrief({
    id: 'brief-postit-guard',
    blocks: [
      ...sampleSpatialBrief().blocks.slice(0, 2),
      { id: 'user-note-1', type: 'callout', tone: 'tip', title: '내 메모', body: '저배율 더블클릭 점검' },
    ],
  });
  const expanded = ctrl.expand(brief, {
    originX: 100,
    originY: 100,
    getZoom: () => 0.6,
  });
  const heroEl = expanded.nodeEls.find(el => el.dataset.blockId === 'b-hero');
  const postItEl = expanded.nodeEls.find(el => el.dataset.blockId === 'user-note-1');

  // 1. Clicking non-note content card fires onNodeClick; clicking or double-clicking Post-it NEVER fires onNodeClick or onNodeFocus
  heroEl.dispatch('click', { bubbles: true });
  assert.deepEqual(clickCalls, ['b-hero']);

  postItEl.dispatch('click', { detail: 1, bubbles: true });
  postItEl.dispatch('click', { detail: 2, bubbles: true });
  postItEl.dispatch('dblclick', { bubbles: true });
  assert.deepEqual(clickCalls, ['b-hero'], 'Post-it click/dblclick must NEVER invoke onNodeClick camera glide');
  assert.deepEqual(focusCalls, [], 'Post-it dblclick must NEVER invoke onNodeFocus camera zoom');
  assert.ok(postItEl.querySelector('.egd-brief-spatial-note-input'), 'Post-it dblclick still opens inline editor');
  // Close editor via Escape
  postItEl.querySelector('.egd-brief-spatial-note-input').dispatch('keydown', { key: 'Escape' });

  // 2. At 0.6x zoom, a 2px screen tremor (3.33 world px >= 1) during double-click must NOT jitter Post-it into a drag
  const origPostX = Number(postItEl.dataset.x);
  const origPostY = Number(postItEl.dataset.y);
  postItEl.dispatch('pointerdown', { button: 0, clientX: 400, clientY: 300 });
  doc.dispatch('pointermove', { clientX: 402, clientY: 301 });
  assert.equal(postItEl.dataset.dragging, undefined, '<4px screen movement must not enter dragging state even at 0.6x zoom');
  assert.equal(Number(postItEl.dataset.x), origPostX);
  assert.equal(Number(postItEl.dataset.y), origPostY);
  // Firing dblclick while pointer drag is still open cancels the drag cleanly and opens editor
  postItEl.dispatch('dblclick', { bubbles: true });
  assert.ok(postItEl.querySelector('.egd-brief-spatial-note-input'), 'dblclick cancels active drag and opens editor');
  // Subsequent stray pointermove must not move the card because drag was cancelled
  doc.dispatch('pointermove', { clientX: 520, clientY: 420 });
  assert.equal(Number(postItEl.dataset.x), origPostX);
  assert.equal(Number(postItEl.dataset.y), origPostY);
  postItEl.querySelector('.egd-brief-spatial-note-input').dispatch('keydown', { key: 'Escape' });

  // 3. Dragging over Side-Dock when Brief tab is active (Chat tab hidden) MUST NOT glow or hijack drop
  const frameHeader = expanded.frameEl.querySelector('.egd-brief-spatial-frame-header');
  frameHeader.dispatch('mousedown', { button: 0, clientX: 160, clientY: 120 });
  doc.dispatch('mousemove', { clientX: 1180, clientY: 320 });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'Side-Dock showing Brief tab must NOT glow .egd-chat-drop-active');
  doc.dispatch('mouseup', { clientX: 1180, clientY: 320 });
  assert.equal(chatCalls.length, 0, 'Dropping on Side-Dock Brief tab must NOT hijack to Chat');

  // 4. Port drag sets and clears data-port-dragging="true"
  const portEl = postItEl.querySelectorAll('.egd-brief-spatial-port').find(el => el.getAttribute('data-port-side') === 'right');
  assert.ok(portEl);
  portEl.dispatch('pointerdown', { button: 0, clientX: 450, clientY: 320 });
  doc.dispatch('pointermove', { clientX: 520, clientY: 340 });
  assert.equal(postItEl.getAttribute('data-port-dragging'), 'true');
  assert.equal(portEl.getAttribute('data-port-dragging'), 'true');
  doc.dispatch('pointerup', { clientX: 520, clientY: 340 });
  assert.equal(postItEl.getAttribute('data-port-dragging'), null);
  assert.equal(portEl.getAttribute('data-port-dragging'), null);

  ctrl.dispose();

  // 5. Custom findChatDropTarget returning null MUST NOT fall through to DOM fallback even when dock has active Chat
  hiddenDockChat.hidden = false;
  hiddenDockChat.removeAttribute('hidden');
  hiddenDockChat.className = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane';
  hiddenDockChat.getBoundingClientRect = () => ({ left: 1080, top: 40, right: 1440, bottom: 900, width: 360, height: 860 });
  let customFinderCalls = 0;
  const ctrlCustom = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    findChatDropTarget: () => {
      customFinderCalls += 1;
      return null;
    },
    onContinueInChat: () => {
      chatCalls.push({ briefId: 'should-not-fire' });
      return true;
    },
  });
  const exp2 = ctrlCustom.expand(brief, { originX: 100, originY: 100 });
  const hdr2 = exp2.frameEl.querySelector('.egd-brief-spatial-frame-header');
  hdr2.dispatch('mousedown', { button: 0, clientX: 160, clientY: 120 });
  doc.dispatch('mousemove', { clientX: 1180, clientY: 320 });
  assert.ok(customFinderCalls >= 1, 'custom findChatDropTarget was invoked');
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'null from custom findChatDropTarget must NOT fall through to DOM fallback');
  doc.dispatch('mouseup', { clientX: 1180, clientY: 320 });
  assert.equal(chatCalls.length, 0);
  ctrlCustom.dispose();
});

test('Flow 10 UX polish: dragging a Spatial Brief node elevates its z-index monotonically above siblings, persists across update(), and resets cleanly on resetLayout()', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const brief = {
    id: 'brief-z-order',
    title: '자원 활용 현황 브리프',
    displayMode: 'spatial-canvas',
    blocks: [
      { id: 'metrics', type: 'metrics', title: '핵심 자원 지표', items: [{ label: 'CPU', value: '12%' }] },
      { id: 'note', type: 'callout', title: '배경 작업 안내', body: '기기 여유가 충분합니다.' },
      { id: 'check', type: 'checklist', title: '점검 항목', items: [{ label: '확인', status: 'todo' }] },
    ],
  };

  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });
  const expanded = ctrl.expand(brief, { originX: 120, originY: 120 });
  const metricsEl = expanded.nodeEls.find(el => el.dataset.blockId === 'metrics');
  const noteEl = expanded.nodeEls.find(el => el.dataset.blockId === 'note');
  const checkEl = expanded.nodeEls.find(el => el.dataset.blockId === 'check');
  assert.ok(metricsEl && noteEl && checkEl);

  // Initially no inline z-index override (base CSS z-index: 3 applies)
  assert.equal(metricsEl.style.zIndex || '', '');
  assert.equal(noteEl.style.zIndex || '', '');

  // 1. Drag metrics node down-right -> rises to zIndex 4 above sibling noteEl
  metricsEl.dispatch('pointerdown', { button: 0, clientX: 200, clientY: 200 });
  doc.dispatch('pointermove', { clientX: 340, clientY: 290 });
  doc.dispatch('pointerup', { clientX: 340, clientY: 290 });
  const zMetrics1 = Number(metricsEl.style.zIndex);
  assert.equal(zMetrics1, 4, 'first dragged node elevates to z-index 4 (> CSS base 3)');
  assert.equal(noteEl.style.zIndex || '', '', 'untouched sibling keeps default z-index');

  // 2. Drag note node -> rises monotonically above metrics node (zIndex 5 > 4)
  noteEl.dispatch('pointerdown', { button: 0, clientX: 400, clientY: 200 });
  doc.dispatch('pointermove', { clientX: 460, clientY: 250 });
  doc.dispatch('pointerup', { clientX: 460, clientY: 250 });
  const zNote1 = Number(noteEl.style.zIndex);
  assert.ok(zNote1 > zMetrics1, `second dragged node (${zNote1}) rises above first (${zMetrics1})`);
  assert.equal(zNote1, 5);

  // 3. Drag metrics node again -> rises above note node (zIndex 6 > 5)
  metricsEl.dispatch('pointerdown', { button: 0, clientX: 340, clientY: 290 });
  doc.dispatch('pointermove', { clientX: 380, clientY: 320 });
  doc.dispatch('pointerup', { clientX: 380, clientY: 320 });
  assert.equal(Number(metricsEl.style.zIndex), 6);

  // 4. Progressive update() preserves elevated z-index ordering
  const updated = ctrl.update({
    ...brief,
    subtitle: '업데이트됨',
  });
  const metricsAfterUpdate = updated.nodeEls.find(el => el.dataset.blockId === 'metrics');
  const noteAfterUpdate = updated.nodeEls.find(el => el.dataset.blockId === 'note');
  assert.equal(Number(metricsAfterUpdate.style.zIndex), 6);
  assert.equal(Number(noteAfterUpdate.style.zIndex), 5);

  // 5. Layout reset (↺) clears inline zIndex on all nodes and resets per-frame topNodeZ counter
  const resetRes = ctrl.resetLayout('brief-z-order');
  assert.equal(resetRes.ok, true);
  assert.equal(metricsAfterUpdate.style.zIndex, '');
  assert.equal(noteAfterUpdate.style.zIndex, '');

  // Next drag after reset starts cleanly from zIndex 4 again
  checkEl_after: {
    const checkAfterUpdate = updated.nodeEls.find(el => el.dataset.blockId === 'check');
    checkAfterUpdate.dispatch('pointerdown', { button: 0, clientX: 150, clientY: 400 });
    doc.dispatch('pointermove', { clientX: 210, clientY: 440 });
    doc.dispatch('pointerup', { clientX: 210, clientY: 440 });
    assert.equal(Number(checkAfterUpdate.style.zIndex), 4, 'topNodeZ resets cleanly on resetLayout');
    break checkEl_after;
  }

  ctrl.dispose();
});

test('Spatial Frame header approval pill syncs live on approve/cancel and reverts cleanly on bridge rejection', async () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  let allowDecision = true;
  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onApprovalDecision: async () => allowDecision,
  });

  const makeBrief = (id) => ({
    id,
    title: '운영팀 안내 메일 발송',
    subtitle: '발송 내용을 확인한 뒤 실행 여부를 결정합니다.',
    blocks: [
      { id: 'h1', type: 'hero', headline: '점검 요약', lead: '자동 점검이 모두 완료되었습니다.' },
      {
        id: 'appr-1',
        type: 'approval-receipt',
        requestId: 'req-pill-1',
        actionType: 'send-email',
        headline: '운영팀 메일 발송',
        targetLabel: '제품 운영팀',
        previewLines: ['받는 사람: 제품 운영팀'],
        consequence: '승인하면 발송을 시작합니다.',
        status: 'pending',
      },
    ],
  });

  ctrl.expand(makeBrief('brief-appr-pill-ok'));
  const pill = worldLayer.querySelector('[data-testid="spatial-brief-approval-pill"]');
  assert.ok(pill, 'spatial frame header mounts live approval status pill');
  assert.equal(pill.dataset.approvalState, 'pending');
  assert.equal(pill.textContent, '확인 대기');

  worldLayer.querySelector('[data-testid="brief-approval-approve"]').dispatch('click');
  await new Promise(r => setImmediate(r));
  assert.equal(pill.dataset.approvalState, 'approved');
  assert.equal(pill.textContent, '승인됨');
  ctrl.collapse('brief-appr-pill-ok');

  allowDecision = false;
  ctrl.expand(makeBrief('brief-appr-pill-fail'));
  const pill2 = worldLayer.querySelector('[data-testid="spatial-brief-approval-pill"]');
  worldLayer.querySelector('[data-testid="brief-approval-approve"]').dispatch('click');
  await new Promise(r => setImmediate(r));
  assert.equal(pill2.dataset.approvalState, 'pending');
  assert.equal(pill2.textContent, '확인 대기');
  ctrl.dispose();
});

test('Spatial Brief matrix checklist renders full comparison table with headers, recommended marker, and cell tones', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  const brief = {
    id: 'brief-spatial-matrix-table',
    title: '주간 서버 운영안 비교',
    subtitle: '후보별 전환 시간과 중단 위험을 비교합니다.',
    blocks: [
      { id: 'mh1', type: 'hero', headline: '2안 권장', lead: '야간 점검으로 무중단 전환이 가능합니다.' },
      {
        id: 'mm1',
        type: 'checklist',
        variant: 'matrix',
        title: '방안별 비교표',
        columns: ['전환 시간', '중단 위험', '권장 여부'],
        rows: [
          {
            label: '1안 · 일괄 교체',
            cells: [
              { text: '2시간', tone: 'warning' },
              { text: '높음', tone: 'danger' },
              { text: '보류', tone: 'neutral' },
            ],
          },
          {
            label: '2안 · 점진 전환',
            recommended: true,
            cells: [
              { text: '30분', tone: 'success' },
              { text: '낮음', tone: 'success' },
              { text: '권장', tone: 'success' },
            ],
          },
        ],
      },
    ],
  };

  const expanded = ctrl.expand(brief);
  assert.equal(expanded.ok, true);
  const matrixNode = expanded.plan.nodes.find(n => n.blockId === 'mm1');
  assert.ok(matrixNode.width >= 460, `matrix node width scales for columns (got ${matrixNode.width})`);

  const nodeEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockId === 'mm1');
  assert.equal(nodeEl.querySelector('.egd-brief-spatial-node-header').children[0].dataset.testid, 'spatial-node-title', 'the title stands first, with no kind of block before it');

  const table = nodeEl.querySelector('[data-testid="spatial-brief-matrix"]');
  assert.ok(table, 'renders structured spatial comparison table');
  const colHeaders = table.querySelector('thead').querySelectorAll('th').map(el => el.textContent);
  assert.deepEqual(colHeaders, ['옵션', '전환 시간', '중단 위험', '권장 여부']);

  const tbody = table.querySelector('tbody');
  const bodyRows = tbody.querySelectorAll('tr');
  assert.equal(bodyRows.length, 2);
  assert.equal(bodyRows[1].dataset.recommended, 'true');
  assert.equal(bodyRows[1].querySelector('.egd-brief-spatial-matrix-rec')?.textContent, '추천');

  const cells = tbody.querySelectorAll('td').map(el => ({ text: el.textContent, tone: el.dataset.tone }));
  assert.deepEqual(cells, [
    { text: '2시간', tone: 'warning' },
    { text: '높음', tone: 'danger' },
    { text: '보류', tone: 'neutral' },
    { text: '30분', tone: 'success' },
    { text: '낮음', tone: 'success' },
    { text: '권장', tone: 'success' },
  ]);
  ctrl.dispose();
});

test('Spatial Brief tour elevates frame/edges/nodes via data-tour-brief-active and survives same-ID update() in place', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });

  const v1 = {
    id: 'brief-tour-live-update',
    title: '운영안 검토',
    blocks: [
      { id: 'h1', type: 'hero', headline: '초기안', lead: '2개 방안 비교' },
      {
        id: 'm1',
        type: 'checklist',
        variant: 'matrix',
        title: '비교표',
        columns: ['시간', '위험'],
        rows: [
          { label: '1안', cells: [{ text: '2시간', tone: 'warning' }, { text: '높음', tone: 'danger' }] },
          { label: '2안', recommended: true, cells: [{ text: '30분', tone: 'success' }, { text: '낮음', tone: 'success' }] },
        ],
      },
    ],
  };

  const exp = ctrl.expand(v1);
  assert.equal(exp.ok, true);
  const started = ctrl.startTour('brief-tour-live-update');
  assert.equal(started.ok, true);
  assert.equal(exp.frameEl.dataset.tourActive, 'true');
  assert.equal(exp.svgEl.getAttribute('data-tour-brief-active'), 'true');
  assert.ok(exp.nodeEls.every(el => el.dataset.tourBriefActive === 'true'), 'all touring nodes elevated');

  // Same-ID update mid-tour preserves active tour + HUD + elevation while updating matrix to 3 rows
  const v2 = {
    ...v1,
    title: '운영안 검토 (갱신)',
    blocks: [
      v1.blocks[0],
      {
        ...v1.blocks[1],
        rows: [
          ...v1.blocks[1].rows,
          { label: '3안', recommended: true, cells: [{ text: '15분', tone: 'success' }, { text: '없음', tone: 'success' }] },
        ],
      },
    ],
  };
  const upd = ctrl.update(v2);
  assert.equal(upd.ok, true);
  assert.equal(ctrl.getTourState('brief-tour-live-update').active, true, 'tour remains active across same-ID update');
  assert.equal(upd.frameEl.dataset.tourActive, 'true');
  assert.equal(upd.svgEl.getAttribute('data-tour-brief-active'), 'true');
  assert.ok(upd.nodeEls.every(el => el.dataset.tourBriefActive === 'true'));
  const matrixRows = worldLayer.querySelector('[data-testid="spatial-brief-matrix"]').querySelector('tbody').querySelectorAll('tr');
  assert.equal(matrixRows.length, 3);

  ctrl.stopTour('brief-tour-live-update');
  assert.equal(upd.frameEl.dataset.tourActive, undefined);
  assert.equal(upd.svgEl.getAttribute('data-tour-brief-active'), null);
  assert.ok(upd.nodeEls.every(el => el.dataset.tourBriefActive === undefined));
  ctrl.dispose();
});

test('Flow 34 polish: attachExternalCardRef immediately mounts header link button with human title and detachExternalCardRef removes it', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const spotlightCalls = [];
  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onSpotlightLiveCard: (ref) => spotlightCalls.push(ref),
  });
  const exp = ctrl.expand({
    id: 'brief-live-cardref-btn',
    title: '외부 카드 연결 즉시 동기화',
    blocks: [{ id: 'h1', type: 'hero', headline: '발송 검토' }],
  });
  const nodeId = exp.plan.nodes[0].nodeId;
  const nodeEl = worldLayer.querySelector('.egd-brief-spatial-node');
  assert.equal(nodeEl.querySelector('.egd-brief-spatial-node-ref-btn'), null, 'no link button before attach');

  const attached = ctrl.attachExternalCardRef('brief-live-cardref-btn', nodeId, {
    id: 'egd-memo-card-2',
    type: 'memo',
    title: '메모 #1',
    geometry: { x: 100, y: 120, width: 280, height: 190 },
  });
  assert.equal(attached.ok, true);
  const btn = nodeEl.querySelector('.egd-brief-spatial-node-ref-btn');
  assert.ok(btn, 'header link button mounts immediately after attachExternalCardRef');
  assert.equal(btn.textContent, '↗ 메모 #1');
  btn.dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(spotlightCalls.length, 1);
  assert.equal(spotlightCalls[0].cardId, 'egd-memo-card-2');

  const detached = ctrl.detachExternalCardRef('brief-live-cardref-btn', nodeId, 'egd-memo-card-2');
  assert.equal(detached.ok, true);
  assert.equal(nodeEl.querySelector('.egd-brief-spatial-node-ref-btn'), null, 'header link button removed immediately on detach');
  ctrl.dispose();
});

test('Flow 34 P2 polish: cancelled approval receipt uses action-specific everyday Korean copy', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });
  ctrl.expand({
    id: 'brief-cancel-copy',
    title: '메일 발송 검토',
    blocks: [
      {
        id: 'appr-mail',
        type: 'approval-receipt',
        requestId: 'req-mail-cancel',
        actionType: 'send-email',
        headline: '견적 메일 발송',
        targetLabel: '대외 협력 담당자',
        previewLines: ['첨부: 견적서.pdf'],
        consequence: '승인하면 메일을 발송합니다.',
        status: 'pending',
      },
    ],
  });
  const cancelBtn = worldLayer.querySelector('[data-testid="brief-approval-cancel"]');
  assert.ok(cancelBtn);
  cancelBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
  const consequence = worldLayer.querySelector('[data-testid="brief-approval-consequence"]');
  assert.equal(consequence.textContent, '발송을 취소했습니다. 메일은 전송되지 않았습니다.');
  ctrl.dispose();
});

const strangersOnLine = (plan, edge) => {
  const bez = parseCubicBezierD(edge.d);
  const strangers = plan.nodes.filter(node => node.nodeId !== edge.fromNodeId && node.nodeId !== edge.toNodeId);
  return strangers.filter(node => Array.from({ length: 63 }, (_, i) => evalCubicBezier(bez, (i + 1) / 64)).some(pt => pointStrictlyInsideRect(pt, node, 0))).map(node => node.title);
};
const steps = (...labels) => labels.map((label, i) => ({ id: `s${i + 1}`, label }));
const links = (...pairs) => pairs.map(([from, to]) => ({ from: `s${from}`, to: `s${to}` }));

test('No line of a spread brief runs behind a block it has nothing to do with, and only the ones that did have moved', () => {
  const plan = projectBriefToSpatialPlan({
    id: 'lines', title: '견적 두 건 비교',
    blocks: [
      { id: 'top', type: 'hero', headline: '바다산업이 130만 원 낮고 1주 빠릅니다', lead: '설치까지 들어 있습니다.' },
      { id: 'way', type: 'flow', title: '순서', nodes: steps('견적 비교', '금액 확인', '누구로 할까', '발주서 보내기'), edges: links([1, 2], [2, 3], [3, 4], [2, 4]) },
      { id: 'todo', type: 'checklist', title: '확인할 것', items: [{ id: 'one', label: '설치비 포함인지 전화' }] },
      { id: 'until', type: 'callout', title: '유효기간', body: '12월 31일까지입니다.' },
    ],
  }, {});
  const named = (from, to) => plan.edges.find(edge => plan.nodeById.get(edge.fromNodeId).title === from && plan.nodeById.get(edge.toNodeId).title === to);
  assert.ok(plan.edges.length >= 7);
  for (const edge of plan.edges) assert.deepEqual(strangersOnLine(plan, edge), [], `${edge.fromNodeId} > ${edge.toNodeId}`);

  // Down between the rows, to the first block of the next one; and under the step it passes over.
  const wrapped = named('발주서 보내기', '확인할 것');
  assert.deepEqual([wrapped.from.side, wrapped.to.side], ['bottom', 'top']);
  const passing = named('금액 확인', '발주서 보내기');
  assert.deepEqual([passing.from.side, passing.to.side], ['bottom', 'bottom']);
  for (const edge of plan.edges) {
    if (edge === wrapped || edge === passing) continue;
    assert.equal(edge.d, computeSpatialEdgePath(plan.nodeById.get(edge.fromNodeId), plan.nodeById.get(edge.toNodeId), edge.kind).d);
  }
});

test('A block put down on the line between two others moves that line, and taken away gives it back', () => {
  const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
  const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });
  const { plan, svgEl } = ctrl.expand({
    id: 'moving', title: '두 단계',
    blocks: [
      { id: 'way', type: 'flow', title: '순서', nodes: steps('요청', '답'), edges: links([1, 2]) },
      { id: 'until', type: 'callout', title: '유효기간', body: '12월 31일까지입니다.' },
    ],
  }, { originX: 120, originY: 120 });
  const edge = plan.edges.find(one => one.kind === 'flow');
  const [ask, answer, note] = plan.nodes;
  const noteEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(node => node.dataset.nodeId === note.nodeId);
  const drawn = () => svgEl.querySelectorAll('.egd-brief-spatial-edge-path').map(line => line.getAttribute('d')).includes(edge.d);
  const drag = (dx, dy) => { noteEl.dispatch('pointerdown', { button: 0, clientX: 0, clientY: 0 }); doc.dispatch('pointermove', { clientX: dx, clientY: dy }); doc.dispatch('pointerup', { clientX: dx, clientY: dy }); };
  const straight = edge.d;
  const [dx, dy] = [ask.x + ask.width + 32 - note.x - note.width / 2, ask.y + ask.height / 2 + 20 - note.y - note.height];
  drag(dx, dy);
  assert.deepEqual([edge.from.side, edge.to.side], ['bottom', 'bottom']);
  assert.deepEqual(strangersOnLine(plan, edge), []);
  assert.ok(drawn());
  drag(-dx, -dy);
  assert.equal(edge.d, straight);
  assert.ok(drawn());
  assert.equal(answer.y, ask.y);
  ctrl.dispose?.();
});

test('While a block is dragged past a line between two others, that line turns only when it has to and is seen going there', () => {
  const run = (attrs = {}) => {
    const { doc, worldLayer, edgeLayer } = createStrictSpatialDom();
    doc.documentElement ||= {};
    doc.documentElement.getAttribute = name => attrs[name] ?? null;
    const ctrl = createSpatialBriefController({ doc, worldLayer, edgeLayer });
    const { plan, svgEl } = ctrl.expand({
      id: 'steady', title: '두 단계',
      blocks: [
        { id: 'way', type: 'flow', title: '순서', nodes: steps('요청', '답'), edges: links([1, 2]) },
        { id: 'until', type: 'callout', title: '유효기간', body: '12월 31일까지입니다.' },
      ],
    }, { originX: 120, originY: 120 });
    const edge = plan.edges.find(one => one.kind === 'flow'), [ask, , note] = plan.nodes, swings = [];
    const line = svgEl.querySelectorAll('.egd-brief-spatial-edge-path').find(path => path.getAttribute('d') === edge.d);
    line.animate = (frames, timing) => { swings.push([frames[0].d, timing.duration]); return { playState: 'finished', cancel() {} }; };
    const noteEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(node => node.dataset.nodeId === note.nodeId);
    const x = ask.x + ask.width + 32 - note.x - note.width / 2, y = ask.y + ask.height / 2 - note.y - note.height;
    noteEl.dispatch('pointerdown', { button: 0, clientX: 0, clientY: 0 });
    doc.dispatch('pointermove', { clientX: x, clientY: y - 40 });
    swings.length = 0;
    const seen = [edge.d], turns = [];
    // The hand trembles by a few px right where the line would turn.
    for (const dy of Array.from({ length: 80 }, (_, i) => i).flatMap(i => [i, i + 6, i])) {
      doc.dispatch('pointermove', { clientX: x, clientY: y - 40 + dy });
      if (edge.d !== seen.at(-1)) { turns.push([seen.at(-1), edge.d]); seen.push(edge.d); }
    }
    doc.dispatch('pointerup', { clientX: x, clientY: y + 39 });
    const rest = computeEdgePathAround(ask, plan.nodes[1], edge.kind, plan.nodes).d;
    ctrl.dispose?.();
    return { turns, swings, edge, rest };
  };
  const { turns, swings, edge, rest } = run();
  assert.ok(turns.length <= 2, `it turned ${turns.length} times`);
  assert.ok(turns.length > 0);
  assert.deepEqual(swings.slice(0, turns.length), turns.map(([was]) => [`path("${was}")`, 190]));
  assert.equal(edge.d, rest, 'let go, it lies as on a brief opened like this');
  assert.equal(run({ 'data-egd-motion': 'reduce' }).swings.length, 0);
});
