import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import {
  createSpatialBriefController,
  resolveBriefTargetCard,
} from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs';
import {
  createSideDock,
} from '../overlay/resources/EGDeskSideDock.sys.mjs';
import {
  createEntityFrameController,
  createEntityFrameStore,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  buildOverviewVisualBrief,
  buildSubjectVisualBrief,
} from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import {
  computeRectFramingCamera,
  planPreziCameraArc,
} from '../overlay/resources/EGDeskPreziTour.sys.mjs';
import {
  VISUAL_BRIEF_HOST_TEXT,
  createVisualBriefHost,
} from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const surfaceJs = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const ontologyJs = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const HTML_NS = 'http://www.w3.org/1999/xhtml';

function createStrictSurfaceDom() {
  const byId = new Map();

  class FakeEl {
    constructor(tagName, ns = HTML_NS) {
      this.tagName = String(tagName || 'div').toLowerCase();
      this.namespaceURI = ns;
      this.parentNode = null;
      this.children = [];
      this.childNodes = this.children;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this._text = '';
      this._id = '';
      this.offsetLeft = 0;
      this.offsetTop = 0;
      this.offsetWidth = 0;
      this.offsetHeight = 0;
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) if (n) set.add(n);
          this.className = [...set].join(' ');
        },
        remove: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.delete(n);
          this.className = [...set].join(' ');
        },
        contains: (name) => this.className.split(/\s+/).includes(name),
        toggle: (name, force) => {
          const next = force === undefined ? !this.classList.contains(name) : Boolean(force);
          if (next) this.classList.add(name);
          else this.classList.remove(name);
          return next;
        },
      };
    }

    get innerHTML() { throw new Error('innerHTML read forbidden'); }
    set innerHTML(_) { throw new Error('innerHTML write forbidden'); }
    get outerHTML() { throw new Error('outerHTML read forbidden'); }
    set outerHTML(_) { throw new Error('outerHTML write forbidden'); }
    insertAdjacentHTML() { throw new Error('insertAdjacentHTML forbidden'); }

    get id() { return this._id; }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val || '');
      if (this._id) {
        this.attrs.set('id', this._id);
        byId.set(this._id, this);
      }
    }

    get className() { return this.attrs.get('class') || ''; }
    set className(val) { this.attrs.set('class', String(val || '')); }

    get isConnected() {
      let cur = this;
      while (cur.parentNode) cur = cur.parentNode;
      return cur._isRoot === true;
    }

    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      this._text = String(val ?? '');
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
    }

    setAttribute(k, v) {
      const key = String(k);
      const str = String(v);
      this.attrs.set(key, str);
      if (key === 'id') this.id = str;
      if (key === 'class') this.attrs.set('class', str);
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
    removeAttribute(k) { this.attrs.delete(String(k)); }

    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) child.parentNode.removeChild(child);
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
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      this._text = '';
      for (const n of nodes) if (n) this.appendChild(n);
    }
    after(sibling) {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx < 0) return;
      if (sibling.parentNode) sibling.parentNode.removeChild(sibling);
      sibling.parentNode = this.parentNode;
      this.parentNode.children.splice(idx + 1, 0, sibling);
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
    dispatchEvent(event) {
      if (!event?.type) return false;
      for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
      if (event.bubbles && this.parentNode && typeof this.parentNode.dispatchEvent === 'function') {
        this.parentNode.dispatchEvent(event);
      }
      return true;
    }
    dispatch(type, detail = null) {
      return this.dispatchEvent({
        type,
        detail,
        target: this,
        bubbles: true,
        preventDefault() {},
        stopPropagation() {},
      });
    }

    matches(selector) {
      return selector.split(',').map(s => s.trim()).some(part => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (part.startsWith('#')) return this.id === part.slice(1);
        const attrMatch = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attrMatch) {
          const val = this.getAttribute(attrMatch[1]);
          return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
        }
        return this.tagName === part.toLowerCase();
      });
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  const root = new FakeEl('div');
  root._isRoot = true;
  const doc = {
    documentElement: root,
    body: root,
    listeners: new Map(),
    createElement: (tag) => new FakeEl(tag, HTML_NS),
    createElementNS: (ns, tag) => new FakeEl(tag, ns),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    querySelector: (sel) => root.querySelector(sel),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, extra = {}) {
      const ev = { type, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
      return ev;
    },
  };
  return { doc, root };
}

function extractFunctionSource(source, name) {
  const marker = `  function ${name}(`;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `expected function ${name} in source`);
  let parenDepth = 0;
  let i = source.indexOf('(', start);
  for (; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) break;
    }
  }
  let depth = 0;
  i = source.indexOf('{', i);
  for (; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`unterminated function ${name}`);
}

test('1. eg-desk-surface.uc.js wires EGDeskBriefSpatialCanvas, world layer, callbacks, and zero innerHTML block renderer', () => {
  assert.ok(
    surfaceJs.includes("ChromeUtils.importESModule('chrome://userchrome/content/EGDeskBriefSpatialCanvas.sys.mjs')"),
    'imports EGDeskBriefSpatialCanvas.sys.mjs alongside EGDeskEntityFrames.sys.mjs',
  );
  assert.ok(surfaceJs.includes("id: 'egd-spatial-brief-layer'"), 'mounts dedicated world-space spatial brief layer');
  assert.ok(surfaceJs.includes('BriefSpatialCanvas.createSpatialBriefController({'), 'instantiates createSpatialBriefController');
  assert.ok(surfaceJs.includes('tourHudHost,'), 'passes viewport-level tourHudHost outside worldLayer to createSpatialBriefController');
  assert.ok(surfaceJs.includes('renderBlockNode: renderSpatialBriefBlockNode'), 'passes rich zero-innerHTML block renderer');
  assert.ok(surfaceJs.includes('onSpatialExpand: (brief, ctx) => expandSpatialBriefOnCanvas(brief, ctx)'), 'wires onSpatialExpand');
  assert.ok(surfaceJs.includes('onSpatialCollapse: (briefId) => collapseSpatialBriefOnCanvas(briefId)'), 'wires onSpatialCollapse');
  assert.ok(surfaceJs.includes('onSpatialHighlightNode: (briefId, blockIndex) => highlightSpatialBriefNode(briefId, blockIndex)'), 'wires onSpatialHighlightNode');

  const blockRendererSrc = extractFunctionSource(surfaceJs, 'renderSpatialBriefBlockNode');
  assert.doesNotMatch(blockRendererSrc, /innerHTML|outerHTML|insertAdjacentHTML/, 'spatial block renderer forbids innerHTML');
  for (const kind of ['hero', 'metrics', 'flow', 'compare', 'code', 'checklist', 'callout', 'timeline', 'bar-chart', 'quadrant', 'spotlight']) {
    assert.ok(blockRendererSrc.includes(`case '${kind}':`), `renderSpatialBriefBlockNode handles ${kind}`);
  }
});

test('2. Live spatial brief lifecycle: expand with card-ref edges, rich zero-innerHTML blocks, 2-way checklist sync, node click glide, and collapse to Shell', async () => {
  const { doc, root } = createStrictSurfaceDom();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  root.appendChild(canvasLayer);

  const browserCard = doc.createElement('div');
  browserCard.id = 'card-browser-1';
  browserCard.className = 'egd-canvas-card egd-browser-card';
  browserCard.dataset.deskWindowKind = 'browser';
  browserCard._windowTitle = 'Production Dashboard';
  browserCard.style.left = '80px';
  browserCard.style.top = '100px';
  browserCard.style.width = '480px';
  browserCard.style.height = '340px';
  canvasLayer.appendChild(browserCard);

  const spatialLayer = doc.createElement('div');
  spatialLayer.id = 'egd-spatial-brief-layer';
  spatialLayer.className = 'egd-spatial-brief-layer';
  canvasLayer.appendChild(spatialLayer);

  // Evaluate the actual production renderSpatialBriefBlockNode + createSpatialHtmlEl in a strict DOM
  const helperSrc = `${extractFunctionSource(surfaceJs, 'createSpatialHtmlEl')}\n${extractFunctionSource(surfaceJs, 'renderSpatialBriefBlockNode')}\n({ renderSpatialBriefBlockNode });`;
  const { renderSpatialBriefBlockNode } = runInNewContext(helperSrc, {
    SPATIAL_HTML_NS: HTML_NS,
    document: doc,
    deskVisualBriefHost: () => null,
  });

  const glides = [];
  const bridgePosts = [];
  let host = null;
  let ctrl = null;

  const dockTabs = new Map();
  const sideDock = {
    mountCustomTab: ({ id, node }) => { dockTabs.set(id, node); return true; },
    removeTab: (id) => { dockTabs.delete(id); },
    isPinned: (id) => dockTabs.has(typeof id === 'string' ? id : id?.id),
    selectTab: () => {},
    setCollapsed: () => {},
    refreshTabLabel: () => {},
  };

  let syncingSpatialChecklist = false;
  ctrl = createSpatialBriefController({
    doc,
    worldLayer: spatialLayer,
    edgeLayer: spatialLayer,
    renderBlockNode: renderSpatialBriefBlockNode,
    onNodeClick: (node) => {
      ctrl.highlightNode(node.nodeId, node.briefId);
      glides.push({ reason: 'node-click', rect: { x: node.x, y: node.y, width: node.width, height: node.height } });
    },
    onCollapseToShell: (briefId) => {
      host.collapseFromSpatialCanvas(briefId);
      ctrl.collapse(briefId);
    },
    onSpotlightLiveCard: (cardRef) => {
      host.spotlight(cardRef);
    },
    onChecklistToggle: (change) => {
      syncingSpatialChecklist = true;
      try {
        void host.updateChecklist(change);
        const active = host.getActive();
        if (active && active.id === change.briefId) {
          host.handleBridgeEvent({ type: 'brief.checklist.updated', brief: active });
        }
      } finally {
        syncingSpatialChecklist = false;
      }
    },
  });

  host = createVisualBriefHost({
    document: doc,
    window: { setTimeout, clearTimeout, requestAnimationFrame: (fn) => { fn(0); return 1; } },
    getSideDock: () => sideDock,
    listCanvasCards: () => Array.from(canvasLayer.querySelectorAll('.egd-canvas-card')),
    getCardGeometry: (card) => ({
      x: Number.parseFloat(card.style.left) || 0,
      y: Number.parseFloat(card.style.top) || 0,
      width: Number.parseFloat(card.style.width) || 300,
      height: Number.parseFloat(card.style.height) || 200,
    }),
    setCamera: (cam) => glides.push({ reason: 'spotlight', cam }),
    fetchJson: async (path, opts) => {
      bridgePosts.push({ path, opts });
      return { ok: true };
    },
    onSpatialExpand: (brief, ctx) => {
      if (ctx?.isUpdate && syncingSpatialChecklist) return;
      const openCanvasCards = [{
        id: browserCard.id,
        type: 'browser',
        title: browserCard._windowTitle,
        geometry: { x: 80, y: 100, width: 480, height: 340 },
      }];
      if (ctx?.isUpdate) {
        ctrl.update(brief, { openCanvasCards });
        return;
      }
      const res = ctrl.expand(brief, { originX: 660, originY: 100, openCanvasCards });
      glides.push({ reason: 'expand', rect: res.plan.frame });
    },
    onSpatialCollapse: (briefId) => ctrl.collapse(briefId),
    onSpatialHighlightNode: (briefId, blockIndex) => ctrl.highlightNode(blockIndex, briefId),
  });

  const sampleBrief = {
    id: 'brief-spatial-surface-1',
    title: '배포 상태 점검',
    displayMode: 'side-dock',
    blocks: [
      { id: 'b-hero', type: 'hero', eyebrow: 'LIVE', headline: '프로덕션 상태', lead: '핵심 지표를 캔버스에서 확인합니다.', badges: ['OK'] },
      { id: 'b-metrics', type: 'metrics', title: '지표', items: [{ label: '지연', value: '42', unit: 'ms', tone: 'good' }] },
      { id: 'b-check', type: 'checklist', title: '체크리스트', items: [{ id: 'chk-1', label: '헬스체크 확인', status: 'todo' }] },
      { id: 'b-code', type: 'code', title: '설정', filename: 'nginx.conf', language: 'nginx', content: 'proxy_pass http://127.0.0.1:8080;' },
      { id: 'b-spot', type: 'spotlight', title: '관련 카드', targets: [{ label: 'Production Dashboard', cardId: 'card-browser-1', emphasis: 'spotlight' }] },
      { id: 'b-chart', type: 'bar-chart', title: '트래픽', items: [{ label: 'API', value: 84, unit: '%' }] },
      { id: 'b-time', type: 'timeline', title: '이력', items: [{ time: '10:00', title: '배포 시작' }] },
    ],
  };

  const presented = host.present(sampleBrief);
  assert.equal(presented.ok, true);
  assert.equal(host.isSpatialExpanded(), false);

  // Mode A Shell -> Mode B Spatial Canvas expand
  assert.equal(host.expandToSpatialCanvas(), true);
  assert.equal(host.isSpatialExpanded(), true);
  assert.equal(spatialLayer.querySelectorAll('.egd-brief-spatial-frame').length, 1);
  assert.equal(spatialLayer.querySelectorAll('.egd-brief-spatial-node').length, 7);
  assert.equal(spatialLayer.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 1, 'live dashed card-ref SVG arrow connects to open browser card');
  assert.ok(glides.some(g => g.reason === 'expand'), 'expanding glides camera to frame');

  // Toggle checklist directly on Canvas spatial node -> syncs to Shell AND bridge POST for MCP egdesk_brief_get
  const spatialCheckBtn = spatialLayer.querySelector('.egd-brief-spatial-check-btn');
  assert.ok(spatialCheckBtn, 'checklist toggle button rendered inside spatial node');
  spatialCheckBtn.dispatch('click');
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(spatialCheckBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(host.getActive().blocks.find(b => b.id === 'b-check').items[0].status, 'done');
  assert.equal(bridgePosts.length, 1);
  assert.equal(bridgePosts[0].path, '/v1/brief/brief-spatial-surface-1/checklist');
  assert.equal(bridgePosts[0].opts.body.status, 'done');

  const shellNode = dockTabs.get('visual-brief');
  const shellCheckIcon = shellNode.querySelector('.egd-vbrief-check-icon');
  assert.equal(shellCheckIcon.getAttribute('aria-checked'), 'true', 'Side-Dock Shell checkbox synced from Canvas node click');

  // Click a spatial node -> highlights and glides camera
  const metricsNode = spatialLayer.querySelectorAll('.egd-brief-spatial-node')[1];
  metricsNode.dispatch('click');
  assert.equal(metricsNode.getAttribute('data-spatial-active'), 'true');
  assert.ok(glides.some(g => g.reason === 'node-click'), 'clicking spatial node glides camera');

  // Collapse from Spatial Canvas frame header button -> clears Canvas DOM and syncs Shell toggle button
  const collapseBtn = spatialLayer.querySelector('.egd-brief-spatial-collapse-btn');
  assert.ok(collapseBtn);
  collapseBtn.dispatch('click');
  assert.equal(host.isSpatialExpanded(), false);
  assert.equal(spatialLayer.querySelectorAll('.egd-brief-spatial-frame').length, 0);
  assert.equal(spatialLayer.querySelectorAll('.egd-brief-spatial-node').length, 0);
  const shellToggleBtn = shellNode.querySelector('.egd-vbrief-spatial-toggle-btn');
  assert.equal(shellToggleBtn.textContent, '캔버스에 펼치기');
});

test('3. Round 2 Bug #2 fix: listCanvasCards includes .egd-entity-frame and .egd-brief-spatial-node so Prezi entity steps resolve with zero not-found toast', () => {
  const { doc, root } = createStrictSurfaceDom();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  root.appendChild(canvasLayer);

  const framesLayer = doc.createElement('div');
  framesLayer.id = 'egd-entity-frames-layer';
  canvasLayer.appendChild(framesLayer);

  const spatialLayer = doc.createElement('div');
  spatialLayer.id = 'egd-spatial-brief-layer';
  canvasLayer.appendChild(spatialLayer);

  // Mount a real Entity Frame ("서버 그룹") via EGDeskEntityFrames
  const store = createEntityFrameStore({});
  const promoted = store.promoteSubjectToFrame({
    subjectId: 'company-server',
    label: '서버 그룹',
    bounds: { x: 240, y: 180, width: 640, height: 420 },
    factCount: 3,
  });
  const frameCtrl = createEntityFrameController(doc, { store, container: framesLayer });
  frameCtrl.syncAll();

  // Mount a real Spatial Brief node via EGDeskBriefSpatialCanvas
  const spatialCtrl = createSpatialBriefController({
    doc,
    worldLayer: spatialLayer,
    edgeLayer: spatialLayer,
  });
  const expanded = spatialCtrl.expand({
    id: 'brief-node-target',
    title: '서버 요약',
    blocks: [{ id: 'b1', type: 'hero', headline: '장애 대응 요약', lead: '핵심 조치 사항' }],
  }, { originX: 980, originY: 180 });
  const expectedNodeId = expanded.plan.nodes[0].nodeId;

  // Evaluate the exact production listCanvasCards and visualBriefCardGeometry logic from eg-desk-surface.uc.js
  const listStart = surfaceJs.indexOf('      listCanvasCards: () => {');
  const listEnd = surfaceJs.indexOf('      getCardGeometry:', listStart);
  assert.ok(listStart > 0 && listEnd > listStart, 'found listCanvasCards in eg-desk-surface.uc.js');
  const listFnBody = surfaceJs.slice(listStart, listEnd).replace(/^\s*listCanvasCards:\s*/, '').replace(/,\s*$/, '');
  const geomSrc = extractFunctionSource(surfaceJs, 'visualBriefCardGeometry');
  const { listCanvasCards, visualBriefCardGeometry } = runInNewContext(
    `${geomSrc}\nconst listCanvasCards = ${listFnBody};\n({ listCanvasCards, visualBriefCardGeometry });`,
    {
      document: doc,
      sideDockInstance: null,
      entityFramesRuntime: { store, controller: frameCtrl },
      persistentEntityGeometry: (el) => ({
        x: Number.parseFloat(el.style.left) || 0,
        y: Number.parseFloat(el.style.top) || 0,
        width: Number.parseFloat(el.style.width) || 200,
        height: Number.parseFloat(el.style.height) || 120,
      }),
    },
  );

  const notices = [];
  const cameraMoves = [];
  const preziFocused = [];
  const host = createVisualBriefHost({
    document: doc,
    window: { setTimeout, clearTimeout },
    listCanvasCards,
    getCardGeometry: visualBriefCardGeometry,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    setCamera: (cam, meta) => cameraMoves.push({ cam, meta }),
    getSafeViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    focusCard: (card) => {
      if (card.classList?.contains?.('egd-entity-frame')) {
        preziFocused.push(card.getAttribute('data-frame-id'));
      }
    },
    notify: (msg) => notices.push(msg),
  });

  // Scenario A: Round 2 r2-11 Prezi step targeting titleMatch: '서버 그룹', level: 'entity'
  const okByTitle = host.spotlight({ titleMatch: '서버 그룹', level: 'entity' }, { level: 'entity', title: '서버 그룹' });
  assert.equal(okByTitle, true, 'resolves live .egd-entity-frame by titleMatch');
  assert.equal(notices.includes(VISUAL_BRIEF_HOST_TEXT.spotlightMissing), false, 'ZERO not-found toast');
  assert.equal(preziFocused.includes(promoted.frame.frameId), true, 'highlights entity frame cleanly');
  assert.ok(cameraMoves.length >= 1, 'glides camera to entity frame bounds');

  // Scenario B: targeting cardType: 'entity'
  const okByType = host.spotlight({ cardType: 'entity', titleMatch: '서버 그룹' }, { level: 'entity' });
  assert.equal(okByType, true, 'resolves live .egd-entity-frame by cardType entity');

  // Scenario C: targeting live .egd-brief-spatial-node
  const okNode = host.spotlight({ cardType: 'brief-node', titleMatch: '장애 대응 요약' }, { level: 'card' });
  assert.equal(okNode, true, 'resolves live .egd-brief-spatial-node');
  const listed = listCanvasCards();
  const frameItem = listed.find(n => n.classList.contains('egd-entity-frame'));
  const briefNodeItem = listed.find(n => n.classList.contains('egd-brief-spatial-node'));
  assert.equal(frameItem.dataset.kind, 'entity-frame');
  assert.equal(frameItem.dataset.cardKind, 'entity');
  assert.equal(frameItem.dataset.subjectId, 'company-server');
  assert.equal(briefNodeItem.dataset.cardId, expectedNodeId);
  assert.equal(briefNodeItem.dataset.kind, 'brief-node');
  assert.equal(notices.length, 0, 'zero error notices across all entity & spatial node spotlights');
});

test('4. EGDeskSurfaceOntology passes focused.mergeNodeId || focused.id to mergeSubjectAction and preserves zero inline forms', () => {
  assert.ok(
    ontologyJs.includes('const mergeTargetId = hvm.focusedTopic.mergeNodeId || hvm.focusedTopic.id;'),
    'uses focused.mergeNodeId || focused.id as merge targetId',
  );
  assert.ok(
    ontologyJs.includes('targetId: mergeTargetId,'),
    'passes resolved mergeTargetId to mergeSubjectAction and data attributes',
  );
  assert.ok(
    ontologyJs.includes('focusSubjectId: hvm.focusedTopic.id,'),
    'preserves snapshot-backed topic focus after merge',
  );
  // Zero inline form/input/select in merge hint markup
  const mergeStart = ontologyJs.indexOf('const mergePeers = Array.isArray(hvm.focusedTopic?.nearDuplicatePeers)');
  const mergeEnd = ontologyJs.indexOf('const withReader = ', mergeStart);
  assert.ok(mergeStart > 0 && mergeEnd > mergeStart);
  const mergeSlice = ontologyJs.slice(mergeStart, mergeEnd);
  assert.ok(mergeSlice.includes("testid: 'ontology-merge-suggestion'") && mergeSlice.includes('createMergeSubjectButton({'), 'slice covers the merge bar');
  // 단추를 그리는 함수까지 함께 본다
  for (const src of [mergeSlice, extractFunctionSource(ontologyJs, 'createMergeSubjectButton')]) {
    assert.doesNotMatch(src, /el\(['"](?:form|input|select)['"]/i, 'zero inline form/input/select in merge bar');
  }
});

test('5. Native macOS Spatial Brief CSS inside EGD-DESIGN-VIRTUAL (VISUALBRIEF, L25208+) obeys all token, contrast, and motion invariants', () => {
  const virtualStart = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const virtualEnd = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  const briefStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISUALBRIEF-BEGIN */');
  const briefEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISUALBRIEF-END */');
  assert.ok(briefStart > virtualStart && briefEnd > briefStart && briefEnd < virtualEnd);

  const briefBlock = surfaceCss.slice(briefStart, briefEnd);
  for (const sel of [
    '.egd-brief-spatial-frame',
    '.egd-brief-spatial-frame-header',
    '.egd-brief-spatial-frame-head',
    '.egd-brief-spatial-reset-btn',
    '.egd-brief-spatial-reset-btn[hidden]',
    '.egd-brief-spatial-node',
    '.egd-brief-spatial-node[data-spatial-active="true"]',
    '.egd-brief-spatial-edges',
    '.egd-brief-spatial-edge-card-ref',
    '.egd-vbrief-spatial-toggle-btn',
  ]) {
    assert.ok(briefBlock.includes(sel), `VISUALBRIEF styles ${sel}`);
  }

  assert.match(briefBlock, /prefers-contrast:\s*more[\s\S]*\.egd-vbrief-spatial-toggle-btn/);
  assert.match(briefBlock, /prefers-contrast:\s*more[\s\S]*\.egd-brief-spatial-reset-btn/);
  assert.match(briefBlock, /prefers-contrast:\s*more[\s\S]*\.egd-brief-spatial-node\[data-spatial-active="true"\]/);
  assert.match(briefBlock, /prefers-reduced-motion:\s*no-preference[\s\S]*\.egd-brief-spatial-reset-btn/);
  assert.match(briefBlock, /prefers-reduced-motion:\s*no-preference[\s\S]*\.egd-brief-spatial-node/);
  assert.match(briefBlock, /\.egd-brief-spatial-reset-btn[\s\S]*?:focus-visible[\s\S]*?--egd-focus-outline-offset/);

  const codeOnly = briefBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(codeOnly, /!important/, 'zero !important');
  assert.doesNotMatch(codeOnly, /backdrop-filter/, 'zero backdrop-filter');
  assert.doesNotMatch(briefBlock, /#[0-9a-fA-F]{3,8}\b/, 'zero raw hex or #NNN in comments');
  assert.doesNotMatch(codeOnly, /\brgba?\s*\(/, 'zero raw rgb/rgba');
  assert.doesNotMatch(codeOnly, /\bhsla?\s*\(/, 'zero raw hsl/hsla');

  // Round 4 single-line header badge & button wrapping polish inside VISUALBRIEF
  assert.match(briefBlock, /\.egd-vbrief-source-badge,\s*\n:root\.egd-design-virtual \.egd-vbrief-author\s*\{[^}]*max-width:\s*112px[^}]*white-space:\s*nowrap[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/);
  assert.match(briefBlock, /\.egd-vbrief-updated-badge\s*\{[^}]*white-space:\s*nowrap[^}]*flex-shrink:\s*0/);
  assert.match(briefBlock, /\.egd-vbrief-spatial-toggle-btn\s*\{[^}]*white-space:\s*nowrap[\s\S]*?flex-shrink:\s*0/);
});

test('6. Round 3 r3-02 fix: prezi-spatial-walkthrough { cardType: "ontology", titleMatch: "서버", level: "entity" } resolves live .egd-entity-frame with zero toast', () => {
  const { doc, root } = createStrictSurfaceDom();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  root.appendChild(canvasLayer);

  const framesLayer = doc.createElement('div');
  framesLayer.id = 'egd-entity-frames-layer';
  canvasLayer.appendChild(framesLayer);

  const store = createEntityFrameStore({});
  const promoted = store.promoteSubjectToFrame({
    subjectId: 'company-server',
    label: '회사 서버',
    bounds: { x: 160, y: 140, width: 620, height: 400 },
    factCount: 4,
  });
  const frameCtrl = createEntityFrameController(doc, { store, container: framesLayer });
  frameCtrl.syncAll();

  const listStart = surfaceJs.indexOf('      listCanvasCards: () => {');
  const listEnd = surfaceJs.indexOf('      getCardGeometry:', listStart);
  const listFnBody = surfaceJs.slice(listStart, listEnd).replace(/^\s*listCanvasCards:\s*/, '').replace(/,\s*$/, '');
  const geomSrc = extractFunctionSource(surfaceJs, 'visualBriefCardGeometry');
  const { listCanvasCards, visualBriefCardGeometry } = runInNewContext(
    `${geomSrc}\nconst listCanvasCards = ${listFnBody};\n({ listCanvasCards, visualBriefCardGeometry });`,
    {
      document: doc,
      sideDockInstance: null,
      entityFramesRuntime: { store, controller: frameCtrl },
      persistentEntityGeometry: () => ({ x: 0, y: 0, width: 200, height: 120 }),
    },
  );

  const notices = [];
  const focused = [];
  const host = createVisualBriefHost({
    document: doc,
    window: { setTimeout, clearTimeout },
    listCanvasCards,
    getCardGeometry: visualBriefCardGeometry,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    setCamera: () => {},
    getSafeViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    focusCard: (card) => {
      if (card.classList?.contains?.('egd-entity-frame')) focused.push(card.getAttribute('data-frame-id'));
    },
    notify: (msg) => notices.push(msg),
  });

  const ok = host.spotlight(
    { cardType: 'ontology', titleMatch: '서버', level: 'entity' },
    { level: 'entity', title: '서버 그룹' },
  );
  assert.equal(ok, true, 'ontology+entity level spotlight resolves .egd-entity-frame ("회사 서버")');
  assert.equal(notices.includes(VISUAL_BRIEF_HOST_TEXT.spotlightMissing), false, 'zero target-not-found toast');
  assert.deepEqual(focused, [promoted.frame.frameId]);
});

test('7. Round 3 r3-03..r3-10 fix: openAgentTimeline avoids (8, 8) orphan, clamps top >= 58, aborts when card hidden, and closes on Focus Mode entry', () => {
  const startMarker = '    const closeAgentTimeline = ({ restoreFocus = false } = {}) => {';
  const endMarker = '    const toggleAgentTimeline = () => (agentControl.popover';
  const startIdx = surfaceJs.indexOf(startMarker);
  const endIdx = surfaceJs.indexOf(endMarker, startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx, 'found openAgentTimeline block in eg-desk-surface.uc.js');
  const timelineBlock = surfaceJs.slice(startIdx, endIdx);
  const closeAllSrc = extractFunctionSource(surfaceJs, 'closeAllAgentTimelines');

  const createHarness = ({ badgeRect, badgeHidden = false, menuRect, menuHidden = false, cardRect, cardHidden = false }) => {
    const { doc, root } = createStrictSurfaceDom();
    const makeBtn = (rect, hidden) => {
      const n = doc.createElement('button');
      n.hidden = hidden;
      n.getBoundingClientRect = () => rect;
      n.focus = () => { doc.activeElement = n; };
      n.contains = (t) => t === n;
      root.appendChild(n);
      return n;
    };
    const card = doc.createElement('div');
    card.id = 'browser-r4-test';
    card.hidden = cardHidden;
    card.getBoundingClientRect = () => cardRect;
    root.appendChild(card);
    const agentBadge = makeBtn(badgeRect, badgeHidden);
    const menuButton = makeBtn(menuRect, menuHidden);
    const agentControl = { popover: null };
    const listeners = [];
    const win = {
      innerWidth: 1280,
      innerHeight: 800,
      setTimeout: (fn) => { fn(); return 1; },
      addEventListener: (t, fn) => listeners.push({ t, fn }),
      removeEventListener: (t, fn) => {
        const i = listeners.findIndex(x => x.t === t && x.fn === fn);
        if (i >= 0) listeners.splice(i, 1);
      },
    };
    const el = (tag, attrs = {}, ...children) => {
      const n = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (k === 'class') n.className = v;
        else if (k === 'data') Object.assign(n.dataset, v);
        else if (k === 'onclick') n.addEventListener('click', v);
        else if (v != null) n.setAttribute(k, v);
      }
      n.focus = () => { doc.activeElement = n; };
      for (const c of children) {
        if (typeof c === 'string') n.textContent = c;
        else if (c) n.appendChild(c);
      }
      return n;
    };
    const fns = runInNewContext(
      `${timelineBlock}\n${closeAllSrc}\n({ openAgentTimeline, closeAgentTimeline, closeAllAgentTimelines });`,
      {
        card,
        agentBadge,
        menuButton,
        agentControl,
        window: win,
        document: doc,
        el,
        deskIcon: () => el('span', {}, 'x'),
        closeBrowserMenu: () => {},
        renderAgentTimeline: () => {},
      },
    );
    return { doc, root, card, agentBadge, menuButton, agentControl, listeners, ...fns };
  };

  // Case A: agentBadge hidden (0x0 rect) -> anchors from menuButton, never (8, 8)
  const hMenu = createHarness({
    badgeRect: { left: 0, top: 0, bottom: 0, width: 0, height: 0 },
    badgeHidden: true,
    menuRect: { left: 420, top: 90, bottom: 118, width: 28, height: 28 },
    cardRect: { left: 100, top: 80, bottom: 520, width: 400, height: 440 },
  });
  hMenu.openAgentTimeline();
  assert.ok(hMenu.agentControl.popover, 'opens anchored to menuButton');
  assert.equal(hMenu.agentControl.popover.style.left, '420px');
  assert.equal(hMenu.agentControl.popover.style.top, '124px');

  // Case B: menuButton near topbar (bottom=10) -> clamps top >= 58 strictly below 48px topbar
  const hClamp = createHarness({
    badgeRect: { left: 0, top: 0, bottom: 0, width: 0, height: 0 },
    menuRect: { left: 200, top: 4, bottom: 10, width: 24, height: 24 },
    cardRect: { left: 100, top: 80, bottom: 520, width: 400, height: 440 },
  });
  hClamp.openAgentTimeline();
  assert.equal(Number.parseInt(hClamp.agentControl.popover.style.top, 10), 58);

  // Case C: badge + menu hidden -> falls back to visible card rect
  const hCard = createHarness({
    badgeRect: { left: 0, top: 0, bottom: 0, width: 0, height: 0 },
    menuRect: { left: 0, top: 0, bottom: 0, width: 0, height: 0 },
    cardRect: { left: 310, top: 100, bottom: 540, width: 480, height: 440 },
  });
  hCard.openAgentTimeline();
  assert.equal(hCard.agentControl.popover.style.left, '310px');
  assert.equal(hCard.agentControl.popover.style.top, '138px');

  // Case D: Focus Mode entry calls closeAllAgentTimelines() and removes open dialog + listeners cleanly
  hCard.closeAllAgentTimelines();
  assert.equal(hCard.agentControl.popover, null);
  assert.equal(hCard.doc.querySelectorAll('.egd-browser-agent-timeline').length, 0);
  assert.equal(hCard.listeners.length, 0);

  // Case E: badge + menu + card all hidden (0x0) -> aborts opening completely (zero orphaned popover!)
  const hHidden = createHarness({
    badgeRect: { left: 0, top: 0, bottom: 0, width: 0, height: 0 },
    menuRect: { left: 0, top: 0, bottom: 0, width: 0, height: 0 },
    cardRect: { left: 0, top: 0, bottom: 0, width: 0, height: 0 },
  });
  hHidden.openAgentTimeline();
  assert.equal(hHidden.agentControl.popover, null);
  assert.equal(hHidden.doc.querySelectorAll('.egd-browser-agent-timeline').length, 0);

  // Verify Focus Mode functions invoke closeAllAgentTimelines()
  const enterFsSrc = extractFunctionSource(surfaceJs, 'enterCardFullscreen');
  const enterFocusSrc = extractFunctionSource(surfaceJs, 'enterCardFocusView');
  assert.ok(enterFsSrc.includes('closeAllAgentTimelines()'), 'enterCardFullscreen closes open agent timelines');
  assert.ok(enterFocusSrc.includes('closeAllAgentTimelines()'), 'enterCardFocusView closes open agent timelines');
});

test('8. Round 3 r3-07/r3-09 fix: computeSpatialBriefOrigin uses actual bounding rects and places frame cleanly RIGHT or BELOW open cards with zero overlap', () => {
  const liveRectSrc = extractFunctionSource(surfaceJs, 'liveCanvasCardWorldRect');
  const originSrc = extractFunctionSource(surfaceJs, 'computeSpatialBriefOrigin');

  const { liveCanvasCardWorldRect, computeSpatialBriefOrigin } = runInNewContext(
    `${liveRectSrc}\n${originSrc}\n({ liveCanvasCardWorldRect, computeSpatialBriefOrigin });`,
    {
      state: { pan: { x: 100, y: 50 }, zoom: 1 },
      safeViewportRect: () => ({ left: 0, top: 52, width: 1280, height: 748 }),
      BriefSpatialCanvas: {
        projectBriefToSpatialPlan: () => ({ frame: { width: 1120, height: 680 } }),
      },
    },
  );

  // Live bounding rect maps screen rect accurately back to canvas world coordinates
  const fakeLayer = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 2000, height: 1200 }) };
  const fakeInternetCard = {
    hidden: false,
    classList: { contains: () => false },
    dataset: {},
    getBoundingClientRect: () => ({ left: 180, top: 140, width: 740, height: 540 }),
  };
  const fakeAppJsCard = {
    hidden: false,
    classList: { contains: () => false },
    dataset: {},
    getBoundingClientRect: () => ({ left: 960, top: 150, width: 520, height: 500 }),
  };

  const internetRect = liveCanvasCardWorldRect(fakeInternetCard, fakeLayer);
  const appJsRect = liveCanvasCardWorldRect(fakeAppJsCard, fakeLayer);
  assert.deepEqual({ ...internetRect }, { x: 80, y: 90, width: 740, height: 540, zIndex: 0 });
  assert.deepEqual({ ...appJsRect }, { x: 860, y: 100, width: 520, height: 500, zIndex: 0 });

  // Normal layout: places cleanly to the RIGHT at maxRight + 72, aligned with minTop (zero overlap!)
  const openCards = [
    { id: 'c-internet', title: 'The Internet', geometry: internetRect },
    { id: 'c-appjs', title: 'app.js', geometry: appJsRect },
  ];
  const rightPos = computeSpatialBriefOrigin(openCards, { id: 'b-test', blocks: [] });
  assert.equal(rightPos.originX, 860 + 520 + 72, 'originX is maxRight + 72');
  assert.equal(rightPos.originY, 90, 'originY aligns cleanly with minTop');
  for (const c of openCards) {
    assert.ok(rightPos.originX > c.geometry.x + c.geometry.width, `zero overlap with ${c.title}`);
  }

  // Super-wide horizontal strip (> 2200px wide): places cleanly BELOW at minLeft, maxBottom + 64 (zero overlap!)
  const wideCards = [
    { id: 'w1', geometry: { x: 100, y: 120, width: 900, height: 500 } },
    { id: 'w2', geometry: { x: 1100, y: 140, width: 1400, height: 520 } },
  ];
  const belowPos = computeSpatialBriefOrigin(wideCards, { id: 'b-test', blocks: [] });
  assert.equal(belowPos.originX, 100, 'originX aligns with minLeft');
  assert.equal(belowPos.originY, 140 + 520 + 64, 'originY is maxBottom + 64');
  for (const c of wideCards) {
    assert.ok(belowPos.originY > c.geometry.y + c.geometry.height, `zero vertical overlap with ${c.id}`);
  }
});

test('9. Round 6: double-click onNodeFocus (1.0x Prezi glide) & onFrameOverview (entity overview glide) wiring in eg-desk-surface.uc.js', () => {
  const ensureCtrlSrc = extractFunctionSource(surfaceJs, 'ensureSpatialBriefController');
  assert.ok(ensureCtrlSrc.includes('onNodeFocus:'), 'wires onNodeFocus callback on SpatialBriefController');
  assert.ok(ensureCtrlSrc.includes('onFrameOverview:'), 'wires onFrameOverview callback on SpatialBriefController');
  assert.ok(ensureCtrlSrc.includes("typeof ensurePreziArcPlayer === 'function'"), 'guards ensurePreziArcPlayer check');
  assert.ok(ensureCtrlSrc.includes('preferredZoom: 1.0'), 'onNodeFocus glides to 1.0x crisp reading zoom');
  assert.ok(ensureCtrlSrc.includes("level: 'entity'"), 'onFrameOverview glides out to entity overview level');

  const { doc, root } = createStrictSurfaceDom();
  const spatialLayer = doc.createElement('div');
  spatialLayer.id = 'egd-spatial-brief-layer';
  root.appendChild(spatialLayer);

  const playedArcs = [];
  const glideCalls = [];
  const viewport = { left: 0, top: 48, width: 1280, height: 752 };
  const stateObj = { pan: { x: 0, y: 0 }, zoom: 0.65, setCanvasViewportTarget: () => {} };

  const glideSrc = extractFunctionSource(surfaceJs, 'glideCameraWithPreziArc');
  const { ensureSpatialBriefController } = runInNewContext(
    `let spatialBriefControllerInstance = null;\n${glideSrc}\n${ensureCtrlSrc}\n({ ensureSpatialBriefController });`,
    {
      document: doc,
      BriefSpatialCanvas: { createSpatialBriefController },
      PreziTour: { computeRectFramingCamera, planPreziCameraArc },
      ensureSpatialBriefLayer: () => spatialLayer,
      renderSpatialBriefBlockNode: null,
      safeViewportRect: () => viewport,
      state: stateObj,
      prefersReducedMotion: () => false,
      ensurePreziArcPlayer: () => ({ play: (arc) => playedArcs.push(arc) }),
      refreshDeskMinimap: () => {},
      visualBriefHostInstance: null,
      deskVisualBriefHost: () => null,
      syncingSpatialChecklist: false,
    },
  );

  // Also spy on actual zoom targets computed by PreziTour through playedArcs
  const ctrl = ensureSpatialBriefController();
  assert.ok(ctrl);
  const expanded = ctrl.expand({
    id: 'brief-r6-surface-dbl',
    title: 'Prezi Double-Click Brief',
    blocks: [
      { id: 'b-hero', type: 'hero', headline: '개요 카드', lead: '더블클릭 포커스 테스트' },
      { id: 'b-note', type: 'callout', title: '상세 노트', body: '1.0x 확대 확인' },
    ],
  }, { originX: 160, originY: 140 });
  assert.equal(expanded.ok, true);

  // Double-click spatial node -> highlights it and plays Prezi arc ending at exact 1.0x zoom centered on node
  const noteEl = spatialLayer.querySelectorAll('.egd-brief-spatial-node')[1];
  noteEl.dispatch('dblclick');
  assert.equal(noteEl.getAttribute('data-spatial-active'), 'true');
  assert.equal(playedArcs.length, 1);
  assert.equal(playedArcs[0].toCamera.zoom, 1, 'onNodeFocus glides to exact 1.0x crisp reading zoom');

  // Double-click empty spatial frame background -> plays Prezi overview arc framing the entire frame
  const frameEl = spatialLayer.querySelector('.egd-brief-spatial-frame');
  frameEl.dispatch('dblclick');
  assert.equal(playedArcs.length, 2);
  assert.ok(playedArcs[1].toCamera.zoom <= 0.95, 'onFrameOverview glides back out to overview zoom (<= 0.95)');
  glideCalls.push(playedArcs[0], playedArcs[1]);
  assert.equal(glideCalls.length, 2);

  ctrl.collapse('brief-r6-surface-dbl');
});

test('10. Round 6: collectOpenCardsForSpatialBrief includes live .egd-entity-frame so Ontology Overview & Subject Briefs draw dashed card-ref SVG arrows straight to Entity Frame', () => {
  const { doc, root } = createStrictSurfaceDom();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  root.appendChild(canvasLayer);

  const framesLayer = doc.createElement('div');
  framesLayer.id = 'egd-entity-frames-layer';
  canvasLayer.appendChild(framesLayer);

  const spatialLayer = doc.createElement('div');
  spatialLayer.id = 'egd-spatial-brief-layer';
  canvasLayer.appendChild(spatialLayer);

  // Mount live .egd-entity-frame ("회사 서버") via EGDeskEntityFrames
  const frameStore = createEntityFrameStore({});
  const promoted = frameStore.promoteSubjectToFrame({
    subjectId: 'company-server',
    label: '회사 서버',
    bounds: { x: 120, y: 140, width: 580, height: 380 },
    factCount: 3,
  });
  const frameCtrl = createEntityFrameController(doc, { store: frameStore, container: framesLayer });
  frameCtrl.syncAll();

  // Evaluate exact production collectOpenCardsForSpatialBrief + visualBriefCardGeometry + liveCanvasCardWorldRect
  const geomSrc = extractFunctionSource(surfaceJs, 'visualBriefCardGeometry');
  const liveRectSrc = extractFunctionSource(surfaceJs, 'liveCanvasCardWorldRect');
  const collectSrc = extractFunctionSource(surfaceJs, 'collectOpenCardsForSpatialBrief');
  const { collectOpenCardsForSpatialBrief } = runInNewContext(
    `${geomSrc}\n${liveRectSrc}\n${collectSrc}\n({ collectOpenCardsForSpatialBrief });`,
    {
      document: doc,
      state: { zoom: 1 },
      entityFramesRuntime: { store: frameStore, controller: frameCtrl },
      persistentEntityGeometry: (el) => ({
        x: Number.parseFloat(el.style.left) || 0,
        y: Number.parseFloat(el.style.top) || 0,
        width: Number.parseFloat(el.style.width) || 200,
        height: Number.parseFloat(el.style.height) || 120,
      }),
    },
  );

  const openCards = collectOpenCardsForSpatialBrief();
  const entityEntry = openCards.find(c => c.id === promoted.frame.frameId);
  assert.ok(entityEntry, 'collectOpenCardsForSpatialBrief includes live .egd-entity-frame');
  assert.equal(entityEntry.cardType, 'entity');
  assert.equal(entityEntry.title, '회사 서버');
  assert.equal(entityEntry.subjectId, 'company-server');
  assert.equal(entityEntry.x, 120);
  assert.equal(entityEntry.y, 140);
  assert.equal(entityEntry.width, 580);
  assert.equal(entityEntry.height, 380);
  assert.deepEqual(
    { x: entityEntry.geometry.x, y: entityEntry.geometry.y, width: entityEntry.geometry.width, height: entityEntry.geometry.height },
    { x: 120, y: 140, width: 580, height: 380 },
  );

  // Build real Ontology Overview Brief ([전체 브리프]) & Subject Brief ([브리프로 요약])
  const ontologyGraph = {
    nodes: [
      { id: 'subj-server', type: 'subject', label: '회사 서버', roomId: 'room-ops' },
      { id: 'fact-ip', type: 'fact', subjectId: 'subj-server', label: '프로덕션 서버 IP는 10.0.1.42', roomId: 'room-ops', slice: 'present', status: 'active' },
      { id: 'fact-port', type: 'fact', subjectId: 'subj-server', label: 'API 포트는 8443 TLS 사용', roomId: 'room-ops', slice: 'present', status: 'active' },
    ],
    edges: [],
    logs: [],
  };
  const overviewBrief = buildOverviewVisualBrief(ontologyGraph);
  const subjectBrief = buildSubjectVisualBrief(ontologyGraph, 'subj-server');

  const spatialCtrl = createSpatialBriefController({
    doc,
    worldLayer: spatialLayer,
    edgeLayer: spatialLayer,
  });

  // Expand [전체 브리프] on Canvas -> live dashed card-ref SVG arrow points directly to "회사 서버" Entity Frame!
  const expOverview = spatialCtrl.expand(overviewBrief, { originX: 780, originY: 140, openCanvasCards: openCards });
  assert.equal(expOverview.ok, true);
  const overviewRefEdges = expOverview.plan.edges.filter(e => e.kind === 'card-ref' && e.targetCardId === promoted.frame.frameId);
  assert.ok(overviewRefEdges.length >= 1, 'Ontology Overview Brief draws live card-ref edge to .egd-entity-frame');
  const overviewSvgEdge = expOverview.svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref')
    .find(g => g.getAttribute('data-target-card-id') === promoted.frame.frameId);
  assert.ok(overviewSvgEdge, 'SVG DOM renders .egd-brief-spatial-edge-card-ref pointing to Entity Frame');
  assert.equal(overviewSvgEdge.querySelector('.egd-brief-spatial-edge-path').getAttribute('stroke-dasharray'), '6 5');
  spatialCtrl.collapse(overviewBrief.id);

  // Expand [브리프로 요약] on Canvas -> live dashed card-ref SVG arrow also points directly to "회사 서버" Entity Frame!
  const expSubject = spatialCtrl.expand(subjectBrief, { originX: 780, originY: 140, openCanvasCards: openCards });
  assert.equal(expSubject.ok, true);
  const subjectRefEdges = expSubject.plan.edges.filter(e => e.kind === 'card-ref' && e.targetCardId === promoted.frame.frameId);
  assert.ok(subjectRefEdges.length >= 1, 'Ontology Subject Brief draws live card-ref edge to .egd-entity-frame');
  const subjectSvgEdge = expSubject.svgEl.querySelectorAll('.egd-brief-spatial-edge-card-ref')
    .find(g => g.getAttribute('data-target-card-id') === promoted.frame.frameId);
  assert.ok(subjectSvgEdge, 'SVG DOM renders dashed card-ref arrow for Subject Brief');
  assert.equal(subjectSvgEdge.querySelector('.egd-brief-spatial-edge-path').getAttribute('stroke-dasharray'), '6 5');
  spatialCtrl.collapse(subjectBrief.id);
});

test('11. Live 60fps card & Entity Frame drag edge tracking: zero-expanded fast-path, rAF 1x/frame throttle, immediate end flush, and full surface drag wiring', () => {
  const hasExpSrc = extractFunctionSource(surfaceJs, 'hasExpandedSpatialBriefs');
  const flushSrc = extractFunctionSource(surfaceJs, 'flushSpatialBriefCardEdgesNow');
  const schedSrc = extractFunctionSource(surfaceJs, 'scheduleSpatialBriefCardEdgesRefresh');

  const rafQueue = [];
  let nextRafId = 1;
  const cancelledRafIds = [];
  const win = {
    requestAnimationFrame: (fn) => {
      const id = nextRafId++;
      rafQueue.push({ id, fn });
      return id;
    },
    cancelAnimationFrame: (id) => {
      cancelledRafIds.push(id);
      const idx = rafQueue.findIndex(item => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
  };

  let collectCalls = 0;
  let refreshCalls = 0;
  let expandedBriefIds = [];

  const { scheduleSpatialBriefCardEdgesRefresh } = runInNewContext(
    `let spatialCardEdgeRefreshRaf = 0;\n${hasExpSrc}\n${flushSrc}\n${schedSrc}\n({ scheduleSpatialBriefCardEdgesRefresh });`,
    {
      window: win,
      spatialBriefControllerInstance: {
        getState: () => ({ expandedBriefIds }),
        refreshCardEdges: () => { refreshCalls += 1; return true; },
      },
      collectOpenCardsForSpatialBrief: () => { collectCalls += 1; return []; },
    },
  );

  // Fast-path: ZERO overhead when no Spatial Brief is expanded
  assert.equal(scheduleSpatialBriefCardEdgesRefresh(), false);
  assert.equal(scheduleSpatialBriefCardEdgesRefresh({ immediate: true }), false);
  assert.equal(collectCalls, 0, 'zero DOM collection when no brief is expanded');
  assert.equal(refreshCalls, 0, 'zero refreshCardEdges calls when no brief is expanded');
  assert.equal(rafQueue.length, 0, 'zero rAF scheduling when no brief is expanded');

  // Expanded Spatial Brief: burst of 5 move events coalesces into 1 rAF call per frame
  expandedBriefIds = ['brief-live-1'];
  for (let i = 0; i < 5; i += 1) {
    assert.equal(scheduleSpatialBriefCardEdgesRefresh(), true);
  }
  assert.equal(rafQueue.length, 1, '5 rapid pointermove events schedule only 1 rAF');
  assert.equal(refreshCalls, 0, 'defers refreshCardEdges until animation frame');

  // Flush the single animation frame -> refreshes exactly once
  const frame = rafQueue.shift();
  frame.fn(16);
  assert.equal(collectCalls, 1);
  assert.equal(refreshCalls, 1);

  // Move then immediate drag-end flush cancels pending rAF and runs synchronously once
  assert.equal(scheduleSpatialBriefCardEdgesRefresh(), true);
  assert.equal(rafQueue.length, 1);
  assert.equal(scheduleSpatialBriefCardEdgesRefresh({ immediate: true }), true);
  assert.equal(cancelledRafIds.length, 1, 'immediate drag-end flush cancels stale pending rAF');
  assert.equal(rafQueue.length, 0);
  assert.equal(collectCalls, 2);
  assert.equal(refreshCalls, 2);

  // Verify surface drag handlers wire scheduleSpatialBriefCardEdgesRefresh cleanly
  const shellSrc = extractFunctionSource(surfaceJs, 'spawnDeskWindowShell');
  const chatSrc = extractFunctionSource(surfaceJs, 'spawnCodexChatCard');
  const dragSnapSrc = extractFunctionSource(surfaceJs, 'installCardDragSnapAndEdgePan');
  const entityFramesSrc = extractFunctionSource(surfaceJs, 'installEntityFrames');

  assert.ok(shellSrc.includes('scheduleSpatialBriefCardEdgesRefresh()'), 'spawnDeskWindowShell tracks drag/resize moves');
  assert.ok(shellSrc.includes('scheduleSpatialBriefCardEdgesRefresh({ immediate: true })'), 'spawnDeskWindowShell flushes on drag end');
  assert.ok(chatSrc.includes('scheduleSpatialBriefCardEdgesRefresh()'), 'spawnCodexChatCard tracks drag/resize moves');
  assert.ok(chatSrc.includes('scheduleSpatialBriefCardEdgesRefresh({ immediate: true })'), 'spawnCodexChatCard flushes on drag end');
  assert.ok(dragSnapSrc.includes('scheduleSpatialBriefCardEdgesRefresh()'), 'installCardDragSnapAndEdgePan tracks card drag & edge-pan moves');
  assert.ok(dragSnapSrc.includes('scheduleSpatialBriefCardEdgesRefresh({ immediate: true })'), 'installCardDragSnapAndEdgePan flushes on drop');
  assert.ok(entityFramesSrc.includes('scheduleSpatialBriefCardEdgesRefresh()'), 'installEntityFrames onFrameMove uses fast-path rAF refresh');
  assert.ok(entityFramesSrc.includes('scheduleSpatialBriefCardEdgesRefresh({ immediate: true })'), 'installEntityFrames onFramePointerUp flushes immediately');
});

test('12. Clicking [↗ 회사 서버] and [↗ The Internet] inside a Spatial Brief node resolves & spotlights live Entity Frame and Browser card with ZERO missing toast', () => {
  const { doc, root } = createStrictSurfaceDom();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  root.appendChild(canvasLayer);

  const framesLayer = doc.createElement('div');
  framesLayer.id = 'egd-entity-frames-layer';
  canvasLayer.appendChild(framesLayer);

  const spatialLayer = doc.createElement('div');
  spatialLayer.id = 'egd-spatial-brief-layer';
  canvasLayer.appendChild(spatialLayer);

  // Mount live Browser card ("The Internet")
  const browserCard = doc.createElement('div');
  browserCard.id = 'card-inet-live';
  browserCard.className = 'egd-canvas-card egd-browser-card';
  browserCard.dataset.deskWindowKind = 'browser';
  browserCard._windowTitle = 'The Internet';
  browserCard.style.left = '80px';
  browserCard.style.top = '120px';
  browserCard.style.width = '480px';
  browserCard.style.height = '340px';
  canvasLayer.appendChild(browserCard);

  // Mount live Entity Frame ("회사 서버")
  const frameStore = createEntityFrameStore({});
  const promoted = frameStore.promoteSubjectToFrame({
    subjectId: 'company-server',
    label: '회사 서버',
    bounds: { x: 120, y: 520, width: 620, height: 380 },
    factCount: 3,
  });
  const preziActiveCalls = [];
  const rawFrameCtrl = createEntityFrameController(doc, { store: frameStore, container: framesLayer });
  rawFrameCtrl.syncAll();
  const frameCtrl = {
    ...rawFrameCtrl,
    setPreziActive: (id, opts) => {
      preziActiveCalls.push({ id, opts });
      return rawFrameCtrl.setPreziActive(id, opts);
    },
  };

  const notices = [];
  const focusedCards = [];
  const playedArcs = [];
  const viewport = { left: 0, top: 48, width: 1280, height: 752 };
  const stateObj = { pan: { x: 0, y: 0 }, zoom: 0.8, cardFullscreen: null, setCanvasViewportTarget: () => {} };

  const geomSrc = extractFunctionSource(surfaceJs, 'visualBriefCardGeometry');
  const liveRectSrc = extractFunctionSource(surfaceJs, 'liveCanvasCardWorldRect');
  const collectSrc = extractFunctionSource(surfaceJs, 'collectOpenCardsForSpatialBrief');
  const findFrameSrc = extractFunctionSource(surfaceJs, 'findEntityFrameForPreziBrief');
  const glideSrc = extractFunctionSource(surfaceJs, 'glideCameraWithPreziArc');
  const spotlightSrc = extractFunctionSource(surfaceJs, 'spotlightSpatialBriefTarget');
  const ensureCtrlSrc = extractFunctionSource(surfaceJs, 'ensureSpatialBriefController');

  const { ensureSpatialBriefController } = runInNewContext(
    `let spatialBriefControllerInstance = null;
${geomSrc}
${liveRectSrc}
${collectSrc}
${findFrameSrc}
${glideSrc}
${spotlightSrc}
${ensureCtrlSrc}
({ ensureSpatialBriefController });`,
    {
      document: doc,
      BriefSpatialCanvas: { createSpatialBriefController, resolveBriefTargetCard },
      PreziTour: { computeRectFramingCamera, planPreziCameraArc },
      ensureSpatialBriefLayer: () => spatialLayer,
      renderSpatialBriefBlockNode: null,
      entityFramesRuntime: { store: frameStore, controller: frameCtrl },
      persistentEntityGeometry: (el) => ({
        x: Number.parseFloat(el.style.left) || 0,
        y: Number.parseFloat(el.style.top) || 0,
        width: Number.parseFloat(el.style.width) || 200,
        height: Number.parseFloat(el.style.height) || 120,
      }),
      safeViewportRect: () => viewport,
      state: stateObj,
      prefersReducedMotion: () => false,
      ensurePreziArcPlayer: () => ({ play: (arc) => playedArcs.push(arc) }),
      focusCanvasCard: (card) => focusedCards.push(card.id),
      exitCardFullscreen: () => {},
      refreshDeskMinimap: () => {},
      visualBriefHostInstance: {
        spotlight: () => { notices.push(VISUAL_BRIEF_HOST_TEXT.spotlightMissing); return false; },
      },
      deskVisualBriefHost: () => null,
      syncingSpatialChecklist: false,
    },
  );

  const ctrl = ensureSpatialBriefController();
  const expanded = ctrl.expand({
    id: 'brief-ref-chips',
    title: 'Reference Chips Brief',
    blocks: [
      {
        id: 'b-flow',
        type: 'flow',
        title: 'Live Targets',
        nodes: [
          {
            id: 'n-server',
            label: 'Server Frame',
            cardRef: { label: '회사 서버', cardType: 'ontology', titleMatch: '회사 서버', level: 'entity' },
          },
          {
            id: 'n-inet',
            label: 'Web Entry',
            cardRef: { label: 'The Internet', cardType: 'browser', titleMatch: 'The Internet' },
          },
        ],
        edges: [{ from: 'n-inet', to: 'n-server', label: 'proxy' }],
      },
    ],
  }, { originX: 820, originY: 120 });
  assert.equal(expanded.ok, true);

  const refButtons = spatialLayer.querySelectorAll('[data-testid="spatial-node-card-ref"]');
  const serverChip = refButtons.find(b => b.textContent.includes('회사 서버'));
  const inetChip = refButtons.find(b => b.textContent.includes('The Internet'));
  assert.ok(serverChip && inetChip, 'both [↗ 회사 서버] and [↗ The Internet] reference chips rendered');

  // Click [↗ 회사 서버] -> highlights live Entity Frame & glides camera with ZERO missing toast
  serverChip.dispatch('click');
  assert.equal(preziActiveCalls.length, 1);
  assert.equal(preziActiveCalls[0].id, promoted.frame.frameId);
  assert.equal(playedArcs.length, 1, 'glides camera via Prezi arc to Entity Frame');
  assert.equal(notices.length, 0, 'ZERO not-found toast when clicking [↗ 회사 서버]');

  // Click [↗ The Internet] -> focuses live Browser card & glides camera with ZERO missing toast
  inetChip.dispatch('click');
  assert.deepEqual(focusedCards, ['card-inet-live']);
  assert.equal(playedArcs.length, 2, 'glides camera via Prezi arc to Browser card');
  assert.equal(notices.length, 0, 'ZERO not-found toast when clicking [↗ The Internet]');

  ctrl.collapse('brief-ref-chips');
});

test('13. Right-edge Drag-to-Snap prefers KakaoTalk stack mode when another Side-Dock pane is already pinned, and top-edge snap triggers Focus Mode', () => {
  const { doc, root } = createStrictSurfaceDom();
  const viewport = doc.createElement('div');
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  root.appendChild(viewport);
  root.appendChild(layer);

  const makeCard = (id, title) => {
    const card = doc.createElement('div');
    card.id = id;
    card.className = 'egd-canvas-card egd-browser-card';
    card.dataset.deskWindowKind = 'browser';
    card._windowTitle = title;
    card.style.left = '200px';
    card.style.top = '180px';
    card.style.width = '480px';
    card.style.height = '340px';
    const header = doc.createElement('div');
    header.className = 'egd-desk-window-titlebar';
    card.appendChild(header);
    layer.appendChild(card);
    return { card, header };
  };

  const { card: cardA, header: headerA } = makeCard('card-snap-a', 'Docs');
  const { card: cardB, header: headerB } = makeCard('card-snap-b', 'The Internet');

  // Wire closest() helper on FakeEl prototype for installCardDragSnapAndEdgePan event delegation
  const FakeElProto = Object.getPrototypeOf(cardA);
  if (typeof FakeElProto.closest !== 'function') {
    FakeElProto.closest = function closest(selector) {
      let cur = this;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
        cur = cur.parentNode || null;
      }
      return null;
    };
  }

  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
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
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  const el = (tag, attrs = {}, ...children) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'data' && v && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          n.dataset[dk] = String(dv);
          n.setAttribute(`data-${dk.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)}`, String(dv));
        }
      } else if (k === 'style' && v && typeof v === 'object') Object.assign(n.style, v);
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'hidden') n.hidden = Boolean(v);
      else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === 'string' || typeof child === 'number') {
        const span = doc.createElement('span');
        span.textContent = String(child);
        n.appendChild(span);
      } else {
        n.appendChild(child);
      }
    }
    return n;
  };

  // Mount real EGDeskSideDock with 1 existing pane ("visual-brief") already pinned
  const dock = createSideDock({
    document: doc,
    window: win,
    el,
    onRequestCanvasHost: () => layer,
  });
  const briefPaneNode = doc.createElement('div');
  dock.mountCustomTab({ id: 'visual-brief', kind: 'brief', label: '브리프', node: briefPaneNode });
  assert.equal(dock.tabCount(), 1);
  assert.equal(dock.getLayoutMode(), 'tabs', 'starts in tabs mode with 1 pane');

  const focusCalls = [];
  const pinCalls = [];
  const stateObj = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    panModifier: false,
    canvasGroups: [],
    sideDock: {
      getSide: () => dock.getSide(),
      reservedWidth: () => dock.reservedWidth(),
      isVisible: () => dock.isVisible(),
      tabCount: () => dock.tabCount(),
      hasTabs: () => dock.hasTabs(),
    },
    entityFrames: {},
    agentCameraFollow: { onUserInput: () => {} },
  };

  const installSrc = extractFunctionSource(surfaceJs, 'installCardDragSnapAndEdgePan');
  const { installCardDragSnapAndEdgePan } = runInNewContext(
    `let cardDragSnapRuntime = null;\n${installSrc}\n({ installCardDragSnapAndEdgePan });`,
    {
      window: win,
      document: doc,
      state: stateObj,
      DragSnap,
      EdgePan: null,
      CanvasLayout: { expandCanvasGroupSelection: (_g, ids) => ids },
      isCardFullscreen: () => false,
      persistentEntityGeometry: (node) => ({
        x: Number.parseFloat(node.style.left) || 0,
        y: Number.parseFloat(node.style.top) || 0,
        width: Number.parseFloat(node.style.width) || 400,
        height: Number.parseFloat(node.style.height) || 300,
      }),
      applyPersistentEntityGeometry: (node, geom) => {
        if (geom.x !== undefined) node.style.left = `${geom.x}px`;
        if (geom.y !== undefined) node.style.top = `${geom.y}px`;
      },
      enterCardFocusView: (card) => focusCalls.push(card.id),
      pinCardToSideDock: (card, opts) => {
        pinCalls.push({ id: card.id, opts });
        return dock.pinCard(card, opts);
      },
    },
  );

  const rt = installCardDragSnapAndEdgePan(viewport, layer);

  // Drag cardB to right edge while visual-brief is already open in Side Space -> prefers KakaoTalk stack mode!
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: headerB, clientX: 400, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 1432, clientY: 300, altKey: false });
  assert.equal(stateObj.dragSnap.getCurrent()?.zone, 'side-dock');
  win.dispatchEvent({ type: 'pointerup', clientX: 1432, clientY: 300 });

  assert.equal(pinCalls.length, 1);
  assert.equal(pinCalls[0].id, 'card-snap-b');
  assert.equal(pinCalls[0].opts?.preferStack, true, 'right-edge snap passes preferStack: true when another pane is open');
  assert.equal(dock.tabCount(), 2, 'both existing brief pane and dragged card remain pinned');
  assert.equal(dock.getLayoutMode(), 'stack', 'Side Space automatically switches to stack mode so neither pane is lost');

  // Drag cardA to top edge -> cleanly triggers enterCardFocusView(cardA)
  win.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, target: headerA, clientX: 400, clientY: 300 });
  win.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 8, altKey: false });
  assert.equal(stateObj.dragSnap.getCurrent()?.zone, 'focus');
  win.dispatchEvent({ type: 'pointerup', clientX: 400, clientY: 8 });
  assert.deepEqual(focusCalls, ['card-snap-a'], 'top-edge drag-to-snap enters Focus Mode');

  rt.destroy();
  dock.dispose();
});

test('14. Spatial Brief collaborative co-editing wiring: onNodeNoteSave, onAddUserNote, SSE brief.note.updated, Space-pan guard, and VISUALBRIEF CSS', async () => {
  // 10a. Source wiring checks in eg-desk-surface.uc.js
  const ensureCtrlSrc = extractFunctionSource(surfaceJs, 'ensureSpatialBriefController');
  assert.match(ensureCtrlSrc, /onNodeNoteSave:\s*\(payload\)\s*=>/, 'ensureSpatialBriefController passes onNodeNoteSave');
  assert.match(ensureCtrlSrc, /host\.saveSpatialNodeNote\(payload\.briefId, payload\)/, 'onNodeNoteSave delegates to saveSpatialNodeNote');
  assert.match(ensureCtrlSrc, /onAddUserNote:\s*\(payload\)\s*=>/, 'ensureSpatialBriefController passes onAddUserNote');
  assert.match(ensureCtrlSrc, /host\.addSpatialUserNoteCard\(payload\.briefId, payload\)/, 'onAddUserNote delegates to addSpatialUserNoteCard');
  assert.match(ensureCtrlSrc, /onRemoveUserNoteCard:\s*\(payload\)\s*=>/, 'ensureSpatialBriefController passes onRemoveUserNoteCard');
  assert.match(ensureCtrlSrc, /host\.removeSpatialUserNoteCard\(payload\.briefId, payload\.blockId\)/, 'onRemoveUserNoteCard delegates to removeSpatialUserNoteCard');

  const expandSpatialSrc = extractFunctionSource(surfaceJs, 'expandSpatialBriefOnCanvas');
  assert.ok(expandSpatialSrc.includes('autoEditNodeId'), 'expandSpatialBriefOnCanvas forwards autoEditNodeId to ctrl.update');

  const bridgeEventSrc = extractFunctionSource(surfaceJs, 'handleVisualBriefBridgeEvent');
  assert.ok(bridgeEventSrc.includes("'brief.note.updated'"), 'handleVisualBriefBridgeEvent forwards brief.note.updated');
  assert.match(
    surfaceJs,
    /event\?\.type === 'brief\.presented'[\s\S]*?'brief\.note\.updated'/,
    'EventSource receive handler routes brief.note.updated to handleVisualBriefBridgeEvent',
  );

  const selMatch = surfaceJs.match(/const SPACE_PAN_BLOCKED_SELECTOR\s*=\s*'([^']+)'/);
  assert.ok(selMatch, 'SPACE_PAN_BLOCKED_SELECTOR exists');
  assert.ok(selMatch[1].includes('textarea'), 'SPACE_PAN_BLOCKED_SELECTOR blocks textarea');
  assert.ok(selMatch[1].includes('.egd-brief-spatial-note-editor'), 'SPACE_PAN_BLOCKED_SELECTOR blocks .egd-brief-spatial-note-editor');
  assert.ok(selMatch[1].includes('.egd-brief-spatial-node'), 'SPACE_PAN_BLOCKED_SELECTOR blocks .egd-brief-spatial-node');

  // 10b. Live integration of onNodeNoteSave + onAddUserNote + SSE brief.note.updated between Spatial Canvas & VisualBriefHost
  const { doc, root } = createStrictSurfaceDom();
  const spatialLayer = doc.createElement('div');
  spatialLayer.id = 'egd-spatial-brief-layer';
  root.appendChild(spatialLayer);

  const helperSrc = `${extractFunctionSource(surfaceJs, 'createSpatialHtmlEl')}\n${extractFunctionSource(surfaceJs, 'renderSpatialBriefBlockNode')}\n({ renderSpatialBriefBlockNode });`;
  const { renderSpatialBriefBlockNode } = runInNewContext(helperSrc, {
    SPATIAL_HTML_NS: HTML_NS,
    document: doc,
    deskVisualBriefHost: () => null,
  });

  const dockTabs = new Map();
  const sideDock = {
    mountCustomTab: ({ id, node }) => { dockTabs.set(id, node); return true; },
    removeTab: (id) => { dockTabs.delete(id); },
    isPinned: (id) => dockTabs.has(typeof id === 'string' ? id : id?.id),
    selectTab: () => {},
    setCollapsed: () => {},
    refreshTabLabel: () => {},
  };

  const bridgePosts = [];
  let host = null;
  let ctrl = null;

  // Track focus in createStrictSurfaceDom for instant inline editor focus assertion
  const FakeElProto = Object.getPrototypeOf(spatialLayer);
  if (typeof FakeElProto.focus !== 'function') {
    FakeElProto.focus = function focus() { doc.activeElement = this; };
  }

  ctrl = createSpatialBriefController({
    doc,
    worldLayer: spatialLayer,
    edgeLayer: spatialLayer,
    renderBlockNode: renderSpatialBriefBlockNode,
    onNodeNoteSave: (payload) => host?.saveSpatialNodeNote?.(payload.briefId, payload),
    onAddUserNote: (payload) => host?.addSpatialUserNoteCard?.(payload.briefId, payload),
    onRemoveUserNoteCard: (payload) => host?.removeSpatialUserNoteCard?.(payload.briefId, payload.blockId),
  });

  host = createVisualBriefHost({
    document: doc,
    window: { setTimeout, clearTimeout, requestAnimationFrame: (fn) => { fn(0); return 1; } },
    getSideDock: () => sideDock,
    listCanvasCards: () => [],
    getCardGeometry: () => ({ x: 0, y: 0, width: 320, height: 220 }),
    fetchJson: async (path, opts) => {
      bridgePosts.push({ path, opts });
      return { ok: false };
    },
    onSpatialExpand: (brief, ctx) => {
      if (ctx?.isUpdate) {
        ctrl.update(brief, {
          ...(ctx?.autoEditNodeId ? { autoEditNodeId: ctx.autoEditNodeId } : {}),
        });
      } else {
        ctrl.expand(brief, { originX: 80, originY: 80 });
      }
    },
    onSpatialCollapse: (briefId) => ctrl.collapse(briefId),
  });

  const presented = host.presentBrief({
    id: 'brief-collab-surface-1',
    title: '협업 브리프 테스트',
    displayMode: 'spatial-canvas',
    blocks: [
      { id: 'hero-1', type: 'hero', headline: '현황 요약', summary: '카드 메모 테스트' },
    ],
  });
  assert.equal(presented.ok, true);
  assert.equal(presented.spatialExpanded, true);

  // Atomic spatial content cards have ZERO ERP [메모]/[연결] buttons; openNoteEditor API -> Ctrl+Enter -> persists to host + renders in Shell & Canvas
  const heroNodeInitial = spatialLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'hero-1');
  assert.equal(heroNodeInitial.querySelector('.egd-brief-spatial-note-btn'), null, 'atomic spatial node omits ERP [메모] text button');
  assert.equal(heroNodeInitial.querySelector('.egd-brief-spatial-link-btn'), null, 'atomic spatial node omits ERP [연결] text button');
  assert.ok(heroNodeInitial.querySelector('.egd-brief-spatial-port'), 'atomic spatial node mounts tactile .egd-brief-spatial-port');
  ctrl.openNoteEditor(heroNodeInitial.dataset.nodeId, 'brief-collab-surface-1');
  const textarea = spatialLayer.querySelector('.egd-brief-spatial-note-input');
  assert.ok(textarea, 'openNoteEditor opens inline note editor textarea');
  textarea.value = '운영 점검 완료 메모';
  textarea.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    ctrlKey: true,
    metaKey: false,
    isComposing: false,
    preventDefault() {},
    stopPropagation() {},
  });
  await Promise.resolve();
  await Promise.resolve();

  assert.ok(bridgePosts.some(p => p.path === '/v1/brief/brief-collab-surface-1/note' && p.opts?.body?.action === 'upsert-note'));
  assert.equal(spatialLayer.querySelector('.egd-brief-spatial-user-note-text')?.textContent, '운영 점검 완료 메모');
  const shellPane = dockTabs.get('visual-brief');
  assert.equal(shellPane?.querySelector?.('.egd-vbrief-user-note-text')?.textContent, '운영 점검 완료 메모');

  // Click [+ 메모] button in frame header -> adds new user note card via host.addSpatialUserNoteCard AND immediately focuses inline editor
  const addNoteBtn = spatialLayer.querySelector('.egd-brief-spatial-add-note-btn');
  assert.ok(addNoteBtn, 'spatial frame header renders [+ 메모] button');
  addNoteBtn.dispatch('click');
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(bridgePosts.some(p => p.path === '/v1/brief/brief-collab-surface-1/note' && p.opts?.body?.action === 'add-card'));
  assert.equal(host.getActive().blocks.length, 2, '[+ 메모] appends a new callout block');

  const newUserNode = spatialLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId.startsWith('user-note-'));
  assert.ok(newUserNode, 'new user-note-* spatial card mounted');
  const instantTa = newUserNode.querySelector('.egd-brief-spatial-note-input');
  assert.ok(instantTa, '[+ 메모] immediately opens .egd-brief-spatial-note-input on new user-note-* card');
  assert.equal(doc.activeElement, instantTa, '[+ 메모] immediately focuses .egd-brief-spatial-note-input');

  // Agent block hero-1 NEVER has a delete button; user-note-* card DOES have × delete button
  const heroNode = spatialLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'hero-1');
  assert.equal(heroNode.querySelector('.egd-brief-spatial-remove-note-btn'), null, 'agent block must not have delete button');
  const removeBtn = newUserNode.querySelector('.egd-brief-spatial-remove-note-btn');
  assert.ok(removeBtn, 'user-note-* card renders × delete button');
  assert.equal(removeBtn.getAttribute('aria-label'), '내 메모 삭제');
  assert.equal(removeBtn.getAttribute('data-spatial-action'), 'remove-note-card');

  // Refusing delete on agent block hero-1
  const refusedDelete = await host.removeSpatialUserNoteCard('brief-collab-surface-1', 'hero-1');
  assert.equal(refusedDelete.ok, false);
  assert.equal(refusedDelete.code, 'PROTECTED_BLOCK');

  // Clicking × on user-note-* card posts action: 'remove-card' and removes card from Canvas + Shell!
  removeBtn.dispatch('click');
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(bridgePosts.some(p => p.path === '/v1/brief/brief-collab-surface-1/note' && p.opts?.body?.action === 'remove-card' && p.opts?.body?.blockId === newUserNode.dataset.blockId));
  assert.equal(host.getActive().blocks.length, 1, '× removes user-note-* block from host active brief');
  assert.equal(spatialLayer.querySelectorAll('.egd-brief-spatial-node').length, 1, '× removes user-note-* card from Canvas');
  assert.equal(shellPane?.querySelectorAll?.('.egd-vbrief-block').length, 1, '× removes user-note-* block from Shell');

  // SSE brief.note.updated updates both Shell and Spatial Canvas cleanly
  const sseOk = host.handleBridgeEvent({
    type: 'brief.note.updated',
    seq: 42,
    brief: {
      ...host.getActive(),
      userNotes: [{ nodeId: 'sb-brief-collab-surface-1-hero-1', blockIndex: 0, blockId: 'hero-1', text: 'SSE 동기화 메모' }],
    },
  });
  assert.equal(sseOk, true);
  assert.equal(spatialLayer.querySelector('.egd-brief-spatial-user-note-text')?.textContent, 'SSE 동기화 메모');
  assert.equal(shellPane?.querySelector?.('.egd-vbrief-user-note-text')?.textContent, 'SSE 동기화 메모');

  // 10c. Native macOS CSS inside EGD-DESIGN-V9-VISUALBRIEF
  const vbStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISUALBRIEF-BEGIN */');
  const vbEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISUALBRIEF-END */');
  assert.ok(vbStart > 0 && vbEnd > vbStart, 'VISUALBRIEF CSS block exists');
  const vbBlock = surfaceCss.slice(vbStart, vbEnd);

  for (const sel of [
    '.egd-brief-spatial-add-note-btn',
    '.egd-brief-spatial-note-btn',
    '.egd-brief-spatial-remove-note-btn',
    '.egd-brief-spatial-user-note',
    '.egd-brief-spatial-note-editor',
    '.egd-brief-spatial-note-input',
    '.egd-vbrief-user-note',
  ]) {
    assert.ok(vbBlock.includes(sel), `VISUALBRIEF styles ${sel}`);
  }
  assert.match(vbBlock, /:is\([^)]*\.egd-brief-spatial-add-note-btn[^)]*\.egd-brief-spatial-note-btn[^)]*\.egd-brief-spatial-remove-note-btn[^)]*\.egd-brief-spatial-note-input[^)]*\):focus-visible/, 'canonical :focus-visible on new interactive controls');
  assert.match(vbBlock, /@media \(prefers-contrast: more\), \(forced-colors: active\)[\s\S]*\.egd-vbrief-user-note[\s\S]*\.egd-brief-spatial-add-note-btn[\s\S]*\.egd-brief-spatial-note-btn[\s\S]*\.egd-brief-spatial-remove-note-btn[\s\S]*\.egd-brief-spatial-user-note[\s\S]*\.egd-brief-spatial-note-editor[\s\S]*\.egd-brief-spatial-note-input/);
  assert.match(vbBlock, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*\.egd-brief-spatial-add-note-btn[\s\S]*\.egd-brief-spatial-note-btn[\s\S]*\.egd-brief-spatial-remove-note-btn[\s\S]*\.egd-brief-spatial-note-input/);
  assert.doesNotMatch(vbBlock.replace(/\/\*[\s\S]*?\*\//g, ''), /!important|backdrop-filter|#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\u2014/);

  ctrl.clear();
  host.dispose();
});

test('11. Surface renderSpatialBriefBlockNode localizes flowNodeKind badges to Korean with data-flow-kind and renders 4 compare bullets cleanly', () => {
  const { doc } = createStrictSurfaceDom();
  const helperSrc = `${extractFunctionSource(surfaceJs, 'createSpatialHtmlEl')}\n${extractFunctionSource(surfaceJs, 'renderSpatialBriefBlockNode')}\n({ renderSpatialBriefBlockNode });`;
  const { renderSpatialBriefBlockNode } = runInNewContext(helperSrc, {
    SPATIAL_HTML_NS: HTML_NS,
    document: doc,
    deskVisualBriefHost: () => null,
  });

  const expectedKinds = [
    ['start', '시작'],
    ['process', '단계'],
    ['decision', '분기'],
    ['store', '저장'],
    ['agent', '에이전트'],
  ];
  for (const [kind, label] of expectedKinds) {
    const body = renderSpatialBriefBlockNode({
      isFlowSubNode: true,
      flowNodeKind: kind,
      summary: `${label} 설명`,
      block: { type: 'flow', activeFlowNode: { kind } },
    }, { doc });
    const pill = body.querySelector('.egd-brief-spatial-pill');
    assert.ok(pill, `flow kind pill rendered for ${kind}`);
    assert.equal(pill.textContent, label);
    assert.equal(pill.getAttribute('data-flow-kind'), kind);
  }
  const lastBox = renderSpatialBriefBlockNode({
    isFlowSubNode: true,
    flowNodeKind: 'end',
    summary: '12월 24일까지',
    block: { type: 'flow', activeFlowNode: { kind: 'end', group: '구매' } },
  }, { doc });
  assert.deepEqual([...lastBox.querySelectorAll('.egd-brief-spatial-pill')].map(p => p.textContent), ['구매'], 'the last box of a drawing does not say it is done');

  const compareBody = renderSpatialBriefBlockNode({
    isFlowSubNode: false,
    block: {
      type: 'compare',
      left: {
        heading: '이전',
        tone: 'warn',
        points: ['항목 A1', '항목 A2', '항목 A3', '항목 A4', '항목 A5'],
      },
      right: {
        heading: '이후',
        tone: 'good',
        points: ['항목 B1', '항목 B2', '항목 B3', '항목 B4'],
      },
      verdict: '4개 핵심 항목이 모두 표시됩니다.',
    },
  }, { doc });

  const cols = compareBody.querySelectorAll('.egd-brief-spatial-compare-col');
  assert.equal(cols.length, 2);
  assert.deepEqual(
    cols[0].querySelectorAll('.egd-brief-spatial-compare-point').map(el => el.textContent),
    ['• 항목 A1', '• 항목 A2', '• 항목 A3', '• 항목 A4']
  );
  assert.deepEqual(
    cols[1].querySelectorAll('.egd-brief-spatial-compare-point').map(el => el.textContent),
    ['• 항목 B1', '• 항목 B2', '• 항목 B3', '• 항목 B4']
  );
  assert.equal(compareBody.querySelector('.egd-brief-spatial-node-summary')?.textContent, '4개 핵심 항목이 모두 표시됩니다.');
});

test('15. Clicking [발표] Prezi Tour on a live Spatial Brief smoothly glides Overview -> each spatial node via ensureSpatialBriefController', () => {
  const ensureCtrlSrc = extractFunctionSource(surfaceJs, 'ensureSpatialBriefController');
  assert.ok(ensureCtrlSrc.includes('fromTour'), 'onNodeFocus and onFrameOverview accept tour context');
  assert.ok(ensureCtrlSrc.includes('zoomHint'), 'Prezi tour callbacks respect stop zoomHint');

  const { doc, root } = createStrictSurfaceDom();
  const spatialLayer = doc.createElement('div');
  spatialLayer.id = 'egd-spatial-brief-layer';
  root.appendChild(spatialLayer);

  const playedArcs = [];
  const state = { pan: { x: 0, y: 0 }, zoom: 1.0 };
  const viewport = { left: 0, top: 0, width: 1440, height: 900 };
  const player = {
    play(arc) {
      playedArcs.push(arc);
      return arc;
    },
    cancel() {},
  };

  let spatialBriefControllerInstance = null;
  const ensureSpatialBriefController = new Function(
    'BriefSpatialCanvas',
    'document',
    'ensureSpatialBriefLayer',
    'renderSpatialBriefBlockNode',
    'glideCameraWithPreziArc',
    'ensurePreziArcPlayer',
    'refreshDeskMinimap',
    'visualBriefHostInstance',
    'deskVisualBriefHost',
    'collapseSpatialBriefOnCanvas',
    'spotlightSpatialBriefTarget',
    'getCtrl',
    'setCtrl',
    `let spatialBriefControllerInstance = getCtrl();
    let syncingSpatialChecklist = false;
    ${ensureCtrlSrc}
    const out = ensureSpatialBriefController();
    setCtrl(out);
    return out;`
  );

  const ctrl = ensureSpatialBriefController(
    { createSpatialBriefController },
    doc,
    () => spatialLayer,
    null,
    (targetRect, opts) => {
      const toCamera = computeRectFramingCamera(targetRect, viewport, opts);
      const arc = planPreziCameraArc({
        fromCamera: { pan: { ...state.pan }, zoom: state.zoom },
        toCamera,
        viewport,
        durationMs: opts?.durationMs ?? null,
      });
      player.play(arc);
      state.pan = { ...toCamera.pan };
      state.zoom = toCamera.zoom;
      return arc;
    },
    () => player,
    () => {},
    null,
    () => null,
    () => {},
    () => {},
    () => spatialBriefControllerInstance,
    (v) => { spatialBriefControllerInstance = v; }
  );

  const expanded = ctrl.expand({
    id: 'brief-prezi-tour-surface',
    title: '배포 현황 브리프',
    blocks: [
      { id: 'hero-1', type: 'hero', headline: '핵심 요약', lead: '배포 전 최종 점검' },
      { id: 'metrics-1', type: 'metrics', title: '핵심 지표', items: [{ label: '메모리', value: '70', unit: '%' }] },
      { id: 'note-1', type: 'callout', title: '다음 조치', body: '모니터링 유지' },
    ],
  }, { originX: 140, originY: 120 });
  assert.equal(expanded.ok, true);

  // Click [발표] button -> enters overview stop and plays smooth Prezi overview glide
  const tourBtn = spatialLayer.querySelector('[data-testid="spatial-brief-start-tour"]');
  assert.ok(tourBtn, '[발표] tour button renders in spatial frame header');
  tourBtn.dispatch('click');
  assert.equal(ctrl.getTourState('brief-prezi-tour-surface').active, true);
  assert.equal(ctrl.getTourState('brief-prezi-tour-surface').stepIndex, 0);
  assert.equal(playedArcs.length, 1);
  assert.equal(playedArcs[0].durationMs, 560, 'tour overview glide uses smooth 560ms Prezi arc');
  assert.ok(playedArcs[0].toCamera.zoom <= 0.95);

  // Advance to Node 1 -> glides smoothly to first spatial node
  ctrl.nextTourStep('brief-prezi-tour-surface');
  assert.equal(ctrl.getTourState('brief-prezi-tour-surface').stepIndex, 1);
  assert.equal(playedArcs.length, 2);
  assert.equal(playedArcs[1].durationMs, 560);

  // Advance to Node 2 -> glides smoothly to second spatial node at 1.0x reading zoom
  ctrl.nextTourStep('brief-prezi-tour-surface');
  assert.equal(ctrl.getTourState('brief-prezi-tour-surface').stepIndex, 2);
  assert.equal(playedArcs.length, 3);
  assert.equal(playedArcs[2].toCamera.zoom, 1);

  ctrl.stopTour('brief-prezi-tour-surface');
  ctrl.dispose();
});

test('16. Physical-World Co-Creation Surface Wiring: viewport mousedown skips Spatial Brief, Drop-to-Discuss feeds host.askAboutBrief, and tactile port rubber-band binds collectOpenCardsForSpatialBrief', () => {
  assert.ok(
    surfaceJs.includes('listOpenCanvasCards: () => collectOpenCardsForSpatialBrief()'),
    'eg-desk-surface.uc.js wires listOpenCanvasCards into createSpatialBriefController',
  );
  assert.ok(
    surfaceJs.includes('onContinueInChat: (brief, prompt) =>'),
    'eg-desk-surface.uc.js wires onContinueInChat into createSpatialBriefController',
  );
  assert.ok(
    surfaceJs.includes('clientToWorld: (clientX, clientY) =>'),
    'eg-desk-surface.uc.js wires clientToWorld into createSpatialBriefController',
  );
  assert.ok(
    surfaceJs.includes('findChatDropTarget: ({ clientX, clientY }) =>'),
    'eg-desk-surface.uc.js wires findChatDropTarget into createSpatialBriefController',
  );
  const vpMouseDownIdx = surfaceJs.indexOf("viewport.addEventListener('mousedown', (ev) => {");
  assert.ok(vpMouseDownIdx > 0, 'viewport mousedown listener exists');
  const vpMouseDownSlice = surfaceJs.slice(vpMouseDownIdx, vpMouseDownIdx + 700);
  assert.ok(
    vpMouseDownSlice.includes('.egd-brief-spatial-frame') && vpMouseDownSlice.includes('.egd-brief-spatial-frame-header'),
    'viewport mousedown explicitly skips targets inside .egd-brief-spatial-frame and .egd-brief-spatial-frame-header',
  );

  // Evaluate the real production ensureSpatialBriefController with live host.askAboutBrief + open cards + #egd-side-dock
  const { doc, root } = createStrictSurfaceDom();
  const surfaceEl = doc.createElement('div');
  surfaceEl.id = 'egd-surface';
  root.appendChild(surfaceEl);
  const spatialLayer = doc.createElement('div');
  spatialLayer.id = 'egd-spatial-brief-layer';
  surfaceEl.appendChild(spatialLayer);

  const sideDockEl = doc.createElement('aside');
  sideDockEl.id = 'egd-side-dock';
  sideDockEl.getBoundingClientRect = () => ({ left: 1080, top: 0, right: 1440, bottom: 900, width: 360, height: 900 });
  const dockChatPane = doc.createElement('div');
  dockChatPane.className = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane';
  dockChatPane.getBoundingClientRect = () => ({ left: 1080, top: 40, right: 1440, bottom: 900, width: 360, height: 860 });
  sideDockEl.appendChild(dockChatPane);
  surfaceEl.appendChild(sideDockEl);

  const termCardEl = doc.createElement('div');
  termCardEl.id = 'card-term-1';
  termCardEl.className = 'egd-canvas-card egd-terminal-card';
  surfaceEl.appendChild(termCardEl);

  const askedInChat = [];
  let dockSyncs = 0;
  const host = createVisualBriefHost({
    document: doc,
    window: { setTimeout, clearTimeout },
    onAskAboutBrief: (brief, prompt) => {
      askedInChat.push({ briefId: brief?.id, prompt });
      return true;
    },
  });

  const liveOpenCards = [
    { id: 'card-term-1', type: 'terminal', kind: 'terminal', cardType: 'terminal', title: 'Deploy Logs', geometry: { x: 1180, y: 120, width: 460, height: 320 } },
    { id: 'entity-frame-api', type: 'entity', kind: 'entity-frame', cardType: 'entity', title: 'API 서버', geometry: { x: 1180, y: 500, width: 520, height: 340 } },
  ];

  const findDropTargetSrc = extractFunctionSource(surfaceJs, 'findSurfaceChatDropTarget');
  const ensureCtrlSrc = extractFunctionSource(surfaceJs, 'ensureSpatialBriefController');
  let spatialBriefControllerInstance = null;
  const ensureSpatialBriefController = new Function(
    'BriefSpatialCanvas',
    'document',
    'ensureSpatialBriefLayer',
    'renderSpatialBriefBlockNode',
    'collectOpenCardsForSpatialBrief',
    'glideCameraWithPreziArc',
    'ensurePreziArcPlayer',
    'refreshDeskMinimap',
    'visualBriefHostInstance',
    'deskVisualBriefHost',
    'collapseSpatialBriefOnCanvas',
    'spotlightSpatialBriefTarget',
    'syncSideDockTriggers',
    'getCtrl',
    'setCtrl',
    `let spatialBriefControllerInstance = getCtrl();
    let syncingSpatialChecklist = false;
    ${findDropTargetSrc}
    ${ensureCtrlSrc}
    const out = ensureSpatialBriefController();
    setCtrl(out);
    return out;`
  );

  const cameraGlideCalls = [];
  const ctrl = ensureSpatialBriefController(
    { createSpatialBriefController },
    doc,
    () => spatialLayer,
    null,
    () => liveOpenCards,
    (rect) => { cameraGlideCalls.push(rect); },
    () => {},
    () => {},
    host,
    () => host,
    () => {},
    () => {},
    () => { dockSyncs += 1; },
    () => spatialBriefControllerInstance,
    (v) => { spatialBriefControllerInstance = v; },
  );

  const brief = {
    id: 'brief-cocreate-surface-1',
    title: '코크리에이션 브리프',
    subtitle: '사람과 에이전트가 함께 메모하고 연결합니다',
    blocks: [
      { id: 'b-hero', type: 'hero', headline: '현황 요약', lead: '배포 로그와 API 서버 상태 확인' },
      {
        id: 'b-check',
        type: 'checklist',
        title: '체크리스트',
        items: [
          { id: 'c1', label: '로그 점검', status: 'done' },
          { id: 'c2', label: '롤아웃 승인', status: 'todo' },
        ],
      },
      { id: 'user-note-1', type: 'callout', tone: 'tip', title: '내 메모', body: '트래픽 피크 시간대 재확인 필요' },
    ],
    userNotes: [
      { nodeId: 'sb-brief-cocreate-surface-1-b-hero', blockIndex: 0, blockId: 'b-hero', text: 'API 지연 스파이크 원인 문의' },
    ],
  };

  host.present(brief, { hostMode: 'canvas' });
  ctrl.expand(brief, { originX: 100, originY: 100 });

  // 1. ZERO ERP [이어서 대화] text button in header; drag Spatial Brief header onto #egd-side-dock -> Drop-to-Discuss!
  assert.equal(spatialLayer.querySelector('[data-spatial-action="continue-in-chat"]'), null);
  const frameEl = spatialLayer.querySelector('.egd-brief-spatial-frame');
  const headerEl = frameEl.querySelector('.egd-brief-spatial-frame-header');
  const origFrameX = Number(frameEl.dataset.x);
  headerEl.dispatchEvent({ type: 'mousedown', button: 0, clientX: 200, clientY: 120, target: headerEl, bubbles: true, preventDefault() {}, stopPropagation() {} });
  doc.dispatch('mousemove', { clientX: 1180, clientY: 260 });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), true, '#egd-side-dock glows .egd-chat-drop-active during drag');
  doc.dispatch('mouseup', { clientX: 1180, clientY: 260 });

  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false);
  assert.equal(Number(frameEl.dataset.x), origFrameX, 'frame snaps back gently after Drop-to-Discuss');
  assert.equal(askedInChat.length, 1);
  assert.equal(askedInChat[0].briefId, 'brief-cocreate-surface-1');
  assert.ok(askedInChat[0].prompt.includes('코크리에이션 브리프'));
  assert.ok(askedInChat[0].prompt.includes('체크리스트 (1/2 완료)'));
  assert.ok(askedInChat[0].prompt.includes('API 지연 스파이크 원인 문의'));
  assert.ok(askedInChat[0].prompt.includes('트래픽 피크 시간대 재확인 필요'));
  assert.equal(askedInChat[0].prompt.includes('\u2014'), false);
  assert.ok(dockSyncs >= 1);

  // 2. Drag tactile .egd-brief-spatial-port on hero node onto live card-term-1 -> rubber-band -> highlight -> snap dashed arrow!
  const heroNode = spatialLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'b-hero');
  assert.equal(heroNode.querySelector('[data-spatial-action="link-card"]'), null);
  const portEl = heroNode.querySelector('.egd-brief-spatial-port');
  assert.ok(portEl);
  portEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 500, clientY: 200, target: portEl, bubbles: true, preventDefault() {}, stopPropagation() {} });
  doc.dispatch('pointermove', { clientX: 1280, clientY: 200 });
  assert.ok(spatialLayer.querySelector('.egd-brief-spatial-rubber-edge'), 'live rubber-band SVG curve renders');
  assert.equal(termCardEl.classList.contains('egd-card-link-drop-target'), true, 'target card highlights .egd-card-link-drop-target');
  doc.dispatch('pointerup', { clientX: 1280, clientY: 200 });

  assert.equal(termCardEl.classList.contains('egd-card-link-drop-target'), false);
  assert.equal(spatialLayer.querySelector('.egd-brief-spatial-rubber-edge'), null);
  assert.equal(spatialLayer.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 1);
  assert.equal(spatialLayer.querySelector('.egd-brief-spatial-edge-card-ref').getAttribute('data-target-card-id'), 'card-term-1');

  // Detach via programmatic API
  ctrl.detachExternalCardRef('brief-cocreate-surface-1', heroNode.dataset.nodeId, 'card-term-1');
  assert.equal(spatialLayer.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 0);

  // 3. When Side-Dock switches to Brief/Ontology tab (hiding Chat tab), dragging Spatial Brief over Side-Dock MUST NOT glow or hijack to Chat
  dockChatPane.hidden = true;
  dockChatPane.setAttribute('hidden', '');
  dockChatPane.className = 'egd-canvas-card egd-chat-card egd-side-dock-card';
  const dockOntologyPane = doc.createElement('div');
  dockOntologyPane.className = 'egd-ontology-card egd-side-dock-card egd-side-dock-active-pane';
  dockOntologyPane.getBoundingClientRect = () => ({ left: 1080, top: 40, right: 1440, bottom: 900, width: 360, height: 860 });
  sideDockEl.appendChild(dockOntologyPane);
  headerEl.dispatchEvent({ type: 'mousedown', button: 0, clientX: 200, clientY: 120, target: headerEl, bubbles: true, preventDefault() {}, stopPropagation() {} });
  doc.dispatch('mousemove', { clientX: 1180, clientY: 260 });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'Side-Dock showing Ontology tab must NOT glow .egd-chat-drop-active');
  doc.dispatch('mouseup', { clientX: 1180, clientY: 260 });
  assert.equal(askedInChat.length, 1, 'Dropping on Side-Dock Ontology tab must NOT invoke askAboutBrief');

  // 4. Clicking or double-clicking a Post-it node NEVER invokes glideCameraWithPreziArc
  const postItNode = spatialLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'user-note-1');
  assert.ok(postItNode);
  const glidesBeforePostIt = cameraGlideCalls.length;
  postItNode.dispatchEvent({ type: 'click', detail: 1, target: postItNode, bubbles: true, preventDefault() {}, stopPropagation() {} });
  postItNode.dispatchEvent({ type: 'click', detail: 2, target: postItNode, bubbles: true, preventDefault() {}, stopPropagation() {} });
  postItNode.dispatchEvent({ type: 'dblclick', target: postItNode, bubbles: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(cameraGlideCalls.length, glidesBeforePostIt, 'Post-it click/dblclick must NEVER trigger camera glide');

  // Clean dispose
  ctrl.dispose();
  host.dispose();
});

test('Sim 6 polish: Spatial Brief mount/dismiss syncs empty-desk guide hints AND SPACE_PAN_BLOCKED_SELECTOR blocks .egd-minimized-tile', () => {
  // 1. expandSpatialBriefOnCanvas & collapseSpatialBriefOnCanvas both invoke syncEmptyCanvasHint()
  const expandSrc = extractFunctionSource(surfaceJs, 'expandSpatialBriefOnCanvas');
  const collapseSrc = extractFunctionSource(surfaceJs, 'collapseSpatialBriefOnCanvas');
  assert.ok(expandSrc.includes('syncEmptyCanvasHint'), 'expandSpatialBriefOnCanvas syncs empty-desk hints on mount/update');
  assert.ok(collapseSrc.includes('syncEmptyCanvasHint'), 'collapseSpatialBriefOnCanvas syncs empty-desk hints on dismiss');

  let syncCalls = 0;
  const expandedIds = [];
  const fakeCtrl = {
    expand: (brief) => {
      expandedIds.push(brief.id);
      return { ok: true, plan: { frame: { x: 0, y: 0, width: 640, height: 420 } } };
    },
    update: (brief) => ({ ok: true, updated: true, briefId: brief.id }),
    collapse: (id) => {
      const idx = expandedIds.indexOf(id);
      if (idx >= 0) expandedIds.splice(idx, 1);
      return { collapsed: true, briefId: id };
    },
  };
  const lifecycleApi = new Function(
    'ensureSpatialBriefController',
    'collectOpenCardsForSpatialBrief',
    'computeSpatialBriefOrigin',
    'glideCameraWithPreziArc',
    'syncEmptyCanvasHint',
    'state',
    'window',
    'preziArcPlayerInstance',
    'spatialBriefControllerInstance',
    `let syncingSpatialChecklist = false;
     let spatialCardEdgeRefreshRaf = 0;
     ${expandSrc}
     ${collapseSrc}
     return { expandSpatialBriefOnCanvas, collapseSpatialBriefOnCanvas };`,
  )(
    () => fakeCtrl,
    () => [],
    () => ({ originX: 120, originY: 120 }),
    () => {},
    () => { syncCalls += 1; },
    { zoom: 1 },
    { cancelAnimationFrame() {} },
    { cancel() {} },
    fakeCtrl,
  );

  lifecycleApi.expandSpatialBriefOnCanvas({ id: 'brief-standalone-1', title: 'Resource Brief', blocks: [] });
  assert.equal(syncCalls, 1, 'mounting a Spatial Brief calls syncEmptyCanvasHint() once');
  lifecycleApi.expandSpatialBriefOnCanvas({ id: 'brief-standalone-1', title: 'Resource Brief', blocks: [] }, { isUpdate: true });
  assert.equal(syncCalls, 2, 'updating a Spatial Brief calls syncEmptyCanvasHint()');
  lifecycleApi.collapseSpatialBriefOnCanvas('brief-standalone-1');
  assert.equal(syncCalls, 3, 'dismissing a Spatial Brief calls syncEmptyCanvasHint() so empty-desk hints restore');

  // 2. SPACE_PAN_BLOCKED_SELECTOR includes .egd-minimized-tile so Space restore does not transiently set state.panModifier
  const selMatch = surfaceJs.match(/const SPACE_PAN_BLOCKED_SELECTOR\s*=\s*'([^']+)'/);
  assert.ok(selMatch, 'SPACE_PAN_BLOCKED_SELECTOR exists');
  const selectorTokens = selMatch[1].split(',').map(s => s.trim());
  assert.ok(selectorTokens.includes('.egd-minimized-tile'), 'SPACE_PAN_BLOCKED_SELECTOR includes .egd-minimized-tile');
});
