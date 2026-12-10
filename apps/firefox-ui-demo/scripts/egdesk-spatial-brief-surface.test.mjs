import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import {
  createSpatialBriefController,
} from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import {
  createEntityFrameController,
  createEntityFrameStore,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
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
  const mergeEnd = ontologyJs.indexOf('const sliceNodes = hvm.focusedTopic.slices.map', mergeStart);
  assert.ok(mergeStart > 0 && mergeEnd > mergeStart);
  const mergeSlice = ontologyJs.slice(mergeStart, mergeEnd);
  assert.doesNotMatch(mergeSlice, /el\(['"](?:form|input|select)['"]/i, 'zero inline form/input/select in merge bar');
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
    '.egd-brief-spatial-node',
    '.egd-brief-spatial-node[data-spatial-active="true"]',
    '.egd-brief-spatial-edges',
    '.egd-brief-spatial-edge-card-ref',
    '.egd-vbrief-spatial-toggle-btn',
  ]) {
    assert.ok(briefBlock.includes(sel), `VISUALBRIEF styles ${sel}`);
  }

  assert.match(briefBlock, /prefers-contrast:\s*more[\s\S]*\.egd-vbrief-spatial-toggle-btn/);
  assert.match(briefBlock, /prefers-contrast:\s*more[\s\S]*\.egd-brief-spatial-node\[data-spatial-active="true"\]/);
  assert.match(briefBlock, /prefers-reduced-motion:\s*no-preference[\s\S]*\.egd-brief-spatial-node/);

  const codeOnly = briefBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(codeOnly, /!important/, 'zero !important');
  assert.doesNotMatch(codeOnly, /backdrop-filter/, 'zero backdrop-filter');
  assert.doesNotMatch(briefBlock, /#[0-9a-fA-F]{3,8}\b/, 'zero raw hex or #NNN in comments');
  assert.doesNotMatch(codeOnly, /\brgba?\s*\(/, 'zero raw rgb/rgba');
  assert.doesNotMatch(codeOnly, /\bhsla?\s*\(/, 'zero raw hsl/hsla');
});
