/**
 * Wave 66: Figma-Style Pure Zoom (A1) & Action-Only Abstraction Layer Access (A2)
 *
 * Certifies CEO design directives (2026-12-17):
 *   1. A1 EntityFrames Pure Zoom (`autoMacroFold: false` live default):
 *      - Zooming to 0.2x / 0.42x / 0.50x / 1.0x / 1.25x / 2.0x NEVER auto-folds frames,
 *        NEVER hides cards, keeps `macroStackEl.hidden === true`, hides `pinOpenBtn`,
 *        and preserves Wave 38 expanded header lift (`syncHeaderZoomOffset`).
 *   2. Higher-Layer `layerDescription` (distinct layer explanation, NOT redundant child preview):
 *      - Store create/update/serialize/hydrate + 280-char / `.toWellFormed()` sanitization.
 *      - Collapsed DOM renders `layerDescription` (fallback `factSummary`), shows subtle
 *        `expandHintEl` when cards exist, NEVER duplicates child titles via `macroStackEl`,
 *        and keeps bare collapsed frames at exact 240x84 dimensions.
 *      - `validateDeskArrangePayload` accepts optional `layerDescription` (<= 280 chars).
 *   3. A2 Action-Only Expand/Collapse + Drag Guard + LIFO Escape Priority:
 *      - Click / dblclick / Enter / Space / 펼치기 expand; drag >= 4px moves without expanding;
 *        IME / modified keys / child buttons never spuriously toggle.
 *      - Production `installEscapeLayers` + real `EGDeskLayerStack`: LIFO multi-frame Escape
 *        unwinds one frame per press, strictly AFTER menu/confirm/panel/peek/fullscreen, and
 *        NEVER steals Escape from text fields, editors, terminals, browsers, or Korean IME.
 *   4. A1 Semantic Zoom Pure Zoom (`state.pureZoom === true` live default):
 *      - Production `installSemanticZoom` + `cameraBatchLevel`: zooming cards down to 0.15x / 30px
 *        keeps `data-egd-semantic-level="detail"`, hides `.egd-semantic-proxy`, creates 0
 *        `.egd-semantic-cluster` dots, keeps original card children interactive (0 `inert`/`aria-hidden`),
 *        skips `zoomLandmarksDetailTick`, and preserves active Briefing markers.
 *   5. CSS Hygiene & Frozen Contract #1 (L1..17856 exact SHA-256 parity).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';

import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import { validateDeskArrangePayload } from '../helper/egdesk-desk-tools-http.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const SURFACE_CSS = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `start marker missing: ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, `end marker missing: ${endMarker}`);
  return src.slice(start, end);
}

function functionSource(src, name) {
  const match = src.match(new RegExp(`  (?:async )?function ${name}\\([^]*?\\n  \\}`));
  assert.ok(match, `function ${name} must exist in eg-desk-surface.uc.js`);
  return match[0];
}

function createFakeDom() {
  const byId = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      localName: String(tag || 'div').toLowerCase(),
      id: '',
      type: '',
      hidden: false,
      style: {},
      dataset: {},
      children: [],
      parentNode: null,
      get parentElement() { return this.parentNode; },
      isConnected: true,
      ownText: '',
      get firstChild() { return this.children[0] || null; },
      get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); },
      set textContent(v) { this.children = []; this.ownText = String(v ?? ''); },
      get className() { return Array.from(classes).join(' '); },
      set className(v) {
        classes.clear();
        for (const p of String(v || '').split(/\s+/).filter(Boolean)) classes.add(p);
      },
      classList: {
        add: (...cs) => { for (const c of cs) if (c) classes.add(c); },
        remove: (...cs) => { for (const c of cs) classes.delete(c); },
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      get inert() { return this.hasAttribute('inert'); },
      set inert(v) { if (v) this.setAttribute('inert', ''); else this.removeAttribute('inert'); },
      setAttribute(k, v) {
        const s = String(v);
        attrs.set(k, s);
        if (k === 'id') { this.id = s; byId.set(s, this); }
        if (k === 'class') this.className = s;
        if (k === 'hidden') this.hidden = true;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = s;
        }
      },
      getAttribute(k) {
        if (k === 'id') return this.id || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'hidden') this.hidden = false;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete this.dataset[camel];
        }
      },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      append(...items) { for (const it of items) this.appendChild(it); },
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      replaceChildren(...items) {
        for (const c of [...this.children]) c.parentNode = null;
        this.children.length = 0;
        this.ownText = '';
        for (const it of items) this.appendChild(it);
      },
      contains(node) { return this === node || this.children.some((c) => c.contains?.(node)); },
      matches(sel) {
        return sel.split(',').some((rawPart) => {
          const part = rawPart.trim();
          if (!part) return false;
          if (/^[a-z]+$/i.test(part)) return this.tagName === part.toUpperCase();
          if (part.startsWith('.')) {
            const m = part.match(/^\.([a-zA-Z0-9_-]+)(?:\[([^=\]]+)="([^"]+)"\])?$/);
            if (!m) return classes.has(part.slice(1));
            if (!classes.has(m[1])) return false;
            return m[2] ? this.getAttribute(m[2]) === m[3] : true;
          }
          if (part.startsWith('#')) return this.id === part.slice(1);
          const attrM = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrM) {
            return this.hasAttribute(attrM[1]) && (attrM[2] === undefined || this.getAttribute(attrM[1]) === attrM[2]);
          }
          return false;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches?.(sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const c of node.children || []) {
            if (c.matches?.(sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const event = {
          bubbles: true,
          defaultPrevented: false,
          _stopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this._stopped = true; },
          ...ev,
          target: ev.target || this,
        };
        let cur = this;
        while (cur) {
          event.currentTarget = cur;
          for (const fn of [...(cur._listeners?.get(event.type) || [])]) {
            fn(event);
          }
          if (!event.bubbles || event._stopped) break;
          cur = cur.parentNode;
        }
        return event;
      },
      focus() { doc.activeElement = this; },
      getClientRects() { return this.isConnected ? [{}] : []; },
      _listeners: listeners,
    };
    return el;
  };

  const documentElement = makeEl('html');
  const body = makeEl('body');
  documentElement.appendChild(body);
  const doc = {
    documentElement,
    body,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    getElementById: (id) => byId.get(id) || documentElement.querySelector(`#${id}`),
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    register(el) { if (el?.id) byId.set(el.id, el); return el; },
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, body, documentElement, makeEl };
}

// ============================================================================
// 1. A1 EntityFrames Pure Zoom (autoMacroFold: false default)
// ============================================================================

test('W66-1 [A1]: Live default EntityFrames (autoMacroFold: false) never auto-folds across 0.2x..2.0x, hides pinOpenBtn & macroStackEl, and preserves header lift', () => {
  const { doc, body } = createFakeDom();
  const container = doc.createElement('div');
  body.appendChild(container);

  const cardRects = {
    'card-web': { x: 120, y: 520, width: 320, height: 220 },
    'card-memo': { x: 480, y: 520, width: 320, height: 220 },
  };
  const visibilityEvents = [];
  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (cid) => cardRects[cid] || null,
  });
  const { frame } = store.promoteSubjectToFrame({
    frameId: 'ef-w66-pure',
    subjectId: 'subj-architecture',
    label: '결제 파이프라인 아키텍처',
    cardIds: ['card-web', 'card-memo'],
    bounds: { x: 96, y: 424, width: 728, height: 340 },
    layerDescription: '외부 PG 웹훅 수신부터 내부 원장 정산까지의 상위 시스템 경계입니다.',
  });

  // Live runtime default: autoMacroFold omitted (defaults to false)
  const ctrl = EntityFrames.createEntityFrameController(doc, {
    store,
    container,
    getCardRect: (cid) => cardRects[cid] || null,
    onCardVisibilityChange: (cid, hidden) => visibilityEvents.push({ cid, hidden }),
  });
  ctrl.syncAll();

  const rootEl = ctrl.getElement(frame.frameId);
  const headerEl = rootEl.querySelector('[data-testid="entity-frame-header"]');
  const pinOpenBtn = rootEl.querySelector('[data-testid="entity-frame-pin-open"]');
  const macroStackEl = rootEl.querySelector('[data-testid="entity-frame-macro-stack"]');
  const collapseBtn = rootEl.querySelector('[data-testid="entity-frame-collapse-toggle"]');

  assert.equal(pinOpenBtn.hidden, true, 'live default hides auto-macro pinOpenBtn');
  assert.equal(macroStackEl.hidden, true, 'macroStackEl stays hidden on expanded frame');

  for (const zoom of [0.2, 0.42, 0.50, 0.55, 1.0, 1.25, 2.0]) {
    const res = ctrl.syncZoomLod(zoom, {
      resolveMemberCards: () => [
        { id: 'card-web', kind: 'browser', title: 'Stripe Webhook Spec' },
        { id: 'card-memo', kind: 'memo', title: '정산 지연 메모' },
      ],
    });
    assert.equal(res.length, 1);
    assert.equal(res[0].lod, 'meso', `zoom ${zoom}x keeps LOD at meso`);
    assert.equal(res[0].macroFolded, false, `zoom ${zoom}x never auto-folds`);
    assert.equal(ctrl.getZoomLod(frame.frameId), 'meso');
    assert.equal(ctrl.isMacroFolded(frame.frameId), false);
    assert.equal(rootEl.getAttribute('data-zoom-lod'), 'meso');
    assert.equal(rootEl.classList.contains('egd-entity-frame-macro-folded'), false);
    assert.equal(pinOpenBtn.hidden, true, `zoom ${zoom}x keeps pinOpenBtn hidden`);
    assert.equal(macroStackEl.hidden, true, `zoom ${zoom}x keeps redundant macroStackEl hidden`);
    assert.equal(collapseBtn.textContent, '접기', `zoom ${zoom}x keeps expanded button label`);
  }

  assert.equal(visibilityEvents.length, 0, 'zoom sweeps NEVER hide or toggle member cards');

  // Wave 38 header lift STILL works at low zoom (0.42x) and clears at 1.0x!
  ctrl.syncZoomLod(0.42);
  assert.match(headerEl.style.transform || '', /^translateY\(-\d+px\)$/, 'low zoom lifts expanded frame header above member chrome bar');
  ctrl.syncZoomLod(1.0);
  assert.equal(headerEl.style.transform || '', '', '1.0x clears expanded frame header offset');

  ctrl.destroy();
});

// ============================================================================
// 2. Higher-Layer layerDescription (Distinct Layer, Zero Redundant Summary)
// ============================================================================

test('W66-2 [Higher Layer]: layerDescription serializes/hydrates cleanly, renders without child preview duplication, preserves 240x84 bare collapsed tile, and validates in desk_arrange', () => {
  const { doc, body } = createFakeDom();
  const container = doc.createElement('div');
  body.appendChild(container);

  const store = EntityFrames.createEntityFrameStore();
  const overlong = '상위 레이어 설명 '.repeat(40); // > 280 chars
  const { frame: rich } = store.promoteSubjectToFrame({
    frameId: 'ef-rich',
    subjectId: 'subj-rich',
    label: '결제 도메인',
    cardIds: ['c1', 'c2'],
    factSummary: '구형 요약',
    layerDescription: `  ${overlong}\r\n  `,
    bounds: { x: 100, y: 100, width: 600, height: 340 },
  });
  assert.ok(rich.layerDescription.length > 0 && rich.layerDescription.length <= 280, 'layerDescription capped at 280 chars');
  assert.ok(!rich.layerDescription.includes('\r'), 'carriage returns stripped');

  // Update metadata cleanly
  const distinctDesc = '하위 카드 2장의 세부 로그를 요약하지 않고, 이 계층이 전체 장애 복구 흐름에서 맡는 역할과 SLA 경계를 설명합니다.';
  const updated = store.updateFrameMetadata('ef-rich', { layerDescription: distinctDesc });
  assert.equal(updated.layerDescription, distinctDesc);

  // Bare frame with NO layerDescription and NO factSummary
  store.promoteSubjectToFrame({
    frameId: 'ef-bare',
    subjectId: 'subj-bare',
    label: '빈 설명 프레임',
    cardIds: ['c3'],
    bounds: { x: 800, y: 100, width: 400, height: 260 },
  });

  // Fallback frame with factSummary only
  store.promoteSubjectToFrame({
    frameId: 'ef-fallback',
    subjectId: 'subj-fallback',
    label: '레거시 요약 폴백',
    cardIds: [],
    factSummary: '기존 factSummary 폴백 텍스트',
    bounds: { x: 1300, y: 100, width: 400, height: 260 },
  });

  // Serialize + Hydrate roundtrip
  const snapshot = store.serialize();
  const store2 = EntityFrames.createEntityFrameStore();
  const hydrated = store2.hydrate(JSON.stringify(snapshot));
  assert.equal(hydrated.ok, true);
  assert.equal(store2.getFrame('ef-rich').layerDescription, distinctDesc);
  assert.equal(store2.getFrame('ef-bare').layerDescription, '');
  assert.equal(store2.getFrame('ef-fallback').factSummary, '기존 factSummary 폴백 텍스트');

  // DOM rendering check
  const ctrl = EntityFrames.createEntityFrameController(doc, { store: store2, container });
  ctrl.syncAll();

  // Collapse all three
  ctrl.toggleCollapse('ef-rich', true);
  ctrl.toggleCollapse('ef-bare', true);
  ctrl.toggleCollapse('ef-fallback', true);

  const richEl = ctrl.getElement('ef-rich');
  const richSummary = richEl.querySelector('[data-testid="entity-frame-summary"]');
  const richHint = richEl.querySelector('[data-testid="entity-frame-expand-hint"]');
  const richMacro = richEl.querySelector('[data-testid="entity-frame-macro-stack"]');
  assert.equal(richEl.getAttribute('data-has-layer-desc'), 'true');
  assert.equal(richEl.getAttribute('tabindex'), '0');
  assert.equal(richSummary.hidden, false);
  assert.equal(richSummary.textContent, distinctDesc, 'renders layerDescription (priority over factSummary)');
  assert.equal(richHint.hidden, false, 'shows subtle click-to-expand cue when cardIds > 0 and layerDescription present');
  assert.equal(richHint.textContent, '클릭하여 하위 레이어 펼치기');
  assert.equal(richMacro.hidden, true, 'NEVER duplicates child card list via macroStackEl');
  assert.equal(richEl.style.width, '', 'clears inline width so CSS 320px rule applies');
  assert.equal(richEl.style.height, '', 'clears inline height so CSS height:auto rule applies');

  const bareEl = ctrl.getElement('ef-bare');
  assert.equal(bareEl.getAttribute('data-has-layer-desc'), 'false');
  assert.equal(bareEl.querySelector('[data-testid="entity-frame-summary"]').hidden, true);
  assert.equal(bareEl.querySelector('[data-testid="entity-frame-expand-hint"]').hidden, true);
  assert.equal(bareEl.style.width, '240px', 'bare collapsed tile keeps exact 240px width');
  assert.equal(bareEl.style.height, '84px', 'bare collapsed tile keeps exact 84px height');

  const fallbackEl = ctrl.getElement('ef-fallback');
  assert.equal(fallbackEl.getAttribute('data-has-layer-desc'), 'true');
  assert.equal(fallbackEl.querySelector('[data-testid="entity-frame-summary"]').textContent, '기존 factSummary 폴백 텍스트');
  assert.equal(fallbackEl.querySelector('[data-testid="entity-frame-expand-hint"]').hidden, true, 'empty frame hides expand hint');

  // Helper validateDeskArrangePayload accepts optional layerDescription (<= 280 chars)
  const valid = validateDeskArrangePayload({
    frames: [{
      action: 'create',
      frameId: 'ef-api-1',
      label: '상위 개념',
      layerDescription: '가'.repeat(320),
      cardIds: ['card-1'],
    }],
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.payload.frames.length, 1);
  assert.ok(valid.payload.frames[0].layerDescription.length <= 280, 'desk_arrange caps layerDescription at 280 chars');

  ctrl.destroy();
});

// ============================================================================
// 3. A2 Action-Only Expand/Collapse, Drag Guard & LIFO Escape Priority
// ============================================================================

test('W66-3 [A2]: Click, dblclick, Enter/Space, and button expand/collapse; >=4px drag never expands; IME & child controls never spuriously toggle', () => {
  const { doc, body } = createFakeDom();
  const container = doc.createElement('div');
  body.appendChild(container);

  const rects = new Map([['c1', { x: 120, y: 120, width: 320, height: 220 }]]);
  const toggleLog = [];
  const inspected = [];
  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (cid) => rects.get(cid) || null,
    setCardPosition: (cid, x, y) => {
      const cur = rects.get(cid);
      if (cur && Number.isFinite(x) && Number.isFinite(y)) rects.set(cid, { ...cur, x, y });
    },
  });
  const { frame } = store.promoteSubjectToFrame({
    frameId: 'ef-action',
    subjectId: 'subj-action',
    label: '액션 레이어',
    cardIds: ['c1'],
    factCount: 2,
    layerDescription: '명시적 액션으로만 열리는 상위 레이어',
  });
  const ctrl = EntityFrames.createEntityFrameController(doc, {
    store,
    container,
    onToggleCollapse: (f, collapsed, meta) => toggleLog.push({ id: f.frameId, collapsed, reason: meta?.reason }),
    onInspectSubject: (f) => inspected.push(f.subjectId),
  });
  ctrl.syncAll();

  const rootEl = ctrl.getElement(frame.frameId);
  const summaryEl = rootEl.querySelector('[data-testid="entity-frame-summary"]');
  const collapseBtn = rootEl.querySelector('[data-testid="entity-frame-collapse-toggle"]');
  const factBadge = rootEl.querySelector('[data-testid="entity-frame-fact-count"]');

  // Collapse via button
  collapseBtn.dispatchEvent({ type: 'click' });
  assert.equal(store.getFrame('ef-action').collapsed, true);
  assert.equal(rootEl.getAttribute('tabindex'), '0');
  assert.equal(toggleLog.at(-1).reason, 'action-collapse');

  // Clicking factBadge inside collapsed frame inspects subject and does NOT expand frame
  factBadge.dispatchEvent({ type: 'click' });
  assert.deepEqual(inspected, ['subj-action']);
  assert.equal(store.getFrame('ef-action').collapsed, true, 'fact badge click does not expand frame');

  // IME composing / modified Enter & Space NEVER expand collapsed frame
  for (const ev of [
    { type: 'keydown', key: 'Enter', isComposing: true },
    { type: 'keydown', key: 'Enter', keyCode: 229 },
    { type: 'keydown', key: ' ', which: 229 },
    { type: 'keydown', key: 'Process' },
    { type: 'keydown', key: 'Enter', metaKey: true },
    { type: 'keydown', key: ' ', ctrlKey: true },
  ]) {
    rootEl.dispatchEvent(ev);
    assert.equal(store.getFrame('ef-action').collapsed, true, `guarded keydown must not expand (${JSON.stringify(ev)})`);
  }

  // Click on summary body (non-drag) expands frame
  summaryEl.dispatchEvent({ type: 'click' });
  assert.equal(store.getFrame('ef-action').collapsed, false, 'clicking collapsed frame expands it');
  assert.equal(rootEl.hasAttribute('tabindex'), false, 'expanded frame removes tabindex');
  assert.equal(toggleLog.at(-1).reason, 'action-expand-click');

  // Re-collapse, then dblclick expands
  ctrl.toggleCollapse('ef-action', true);
  summaryEl.dispatchEvent({ type: 'dblclick' });
  assert.equal(store.getFrame('ef-action').collapsed, false, 'dblclick expands collapsed frame');
  assert.equal(toggleLog.at(-1).reason, 'action-expand-dblclick');

  // Re-collapse, then Enter expands
  ctrl.toggleCollapse('ef-action', true);
  const enterEv = rootEl.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(enterEv.defaultPrevented, true);
  assert.equal(store.getFrame('ef-action').collapsed, false, 'Enter expands focused collapsed frame');
  assert.equal(toggleLog.at(-1).reason, 'action-expand-key');

  // Re-collapse, then Space expands
  ctrl.toggleCollapse('ef-action', true);
  const spaceEv = rootEl.dispatchEvent({ type: 'keydown', key: ' ' });
  assert.equal(spaceEv.defaultPrevented, true);
  assert.equal(store.getFrame('ef-action').collapsed, false, 'Space expands focused collapsed frame');

  // Production drag guard: dragging >= 4px moves collapsed frame WITHOUT expanding on trailing click!
  ctrl.toggleCollapse('ef-action', true);
  const frameDragSlice = sliceBetween(
    SURFACE_JS,
    '    let draggingFrame = null;',
    "\n    framesLayer.addEventListener('pointerdown', onFramePointerDown);",
  );
  const state = { zoom: 1, canvasConnectors: null, cardDragToChat: null, canvasLayoutHistory: null };
  const dragApi = new Function(
    'document', 'state', 'store', 'controller', 'CanvasLayout',
    'persistentEntityGeometry', 'persistEntityFrames', 'scheduleSpatialBriefCardEdgesRefresh',
    `let destroyed = false;\n${frameDragSlice}\nreturn { onFramePointerDown, onFramePointerMove, onFramePointerUp };`,
  )(doc, state, store, ctrl, null, () => ({ x: 120, y: 120, width: 320, height: 220 }), () => {}, () => {});

  const startX = store.getFrame('ef-action').bounds.x;
  dragApi.onFramePointerDown({ button: 0, clientX: 200, clientY: 200, target: summaryEl, altKey: false, preventDefault() {}, stopPropagation() {} });
  dragApi.onFramePointerMove({ clientX: 240, clientY: 225, altKey: false });
  dragApi.onFramePointerUp({ type: 'pointerup' });
  assert.equal(store.getFrame('ef-action').bounds.x, startX + 40, 'collapsed frame dragged cleanly by +40px');
  assert.equal(rootEl.dataset.egdJustDragged, '1', 'drag >= 4px marks egdJustDragged');
  // Immediate synthetic click right after pointerup is ignored
  summaryEl.dispatchEvent({ type: 'click' });
  assert.equal(store.getFrame('ef-action').collapsed, true, 'trailing click after >= 4px drag NEVER expands frame');

  // Clearing egdJustDragged (as macrotask does) lets a genuine < 4px click expand!
  delete rootEl.dataset.egdJustDragged;
  dragApi.onFramePointerDown({ button: 0, clientX: 240, clientY: 225, target: summaryEl, altKey: false, preventDefault() {}, stopPropagation() {} });
  dragApi.onFramePointerMove({ clientX: 242, clientY: 226, altKey: false }); // < 4px travel
  dragApi.onFramePointerUp({ type: 'pointerup' });
  assert.equal(rootEl.dataset.egdJustDragged, undefined, '< 4px click does not mark egdJustDragged');
  summaryEl.dispatchEvent({ type: 'click' });
  assert.equal(store.getFrame('ef-action').collapsed, false, 'genuine < 4px click expands collapsed frame');

  ctrl.destroy();
});

test('W66-4 [A2 Escape LIFO]: Production installEscapeLayers unwinds expanded frames LIFO after menus/dialogs/fullscreen and never steals Escape from inputs or Korean IME', () => {
  assert.equal(
    EscapeLayerStack.escapeRank('entity-frame-expand'),
    EscapeLayerStack.ESCAPE_ORDER.length,
    'entity-frame-expand sits strictly below menu -> confirm -> panel -> peek -> fullscreen',
  );
  assert.equal(
    EscapeLayerStack.escapeRoute({ key: 'Escape', phase: 'bubble', zone: 'field', kind: 'entity-frame-expand' }).act,
    false,
    'escapeRoute refuses field zone for entity-frame-expand',
  );
  assert.equal(
    EscapeLayerStack.escapeRoute({ key: 'Escape', phase: 'bubble', zone: 'content', kind: 'entity-frame-expand' }).act,
    false,
    'escapeRoute refuses content zone for entity-frame-expand',
  );
  assert.equal(
    EscapeLayerStack.escapeRoute({ key: 'Escape', phase: 'bubble', zone: 'chrome', composing: true, kind: 'entity-frame-expand' }).act,
    false,
    'escapeRoute refuses IME composition for entity-frame-expand',
  );

  // Mount production installEscapeLayers + canvasEscSelectionZone
  const escStart = SURFACE_JS.indexOf('  function installEscapeLayers() {');
  const escEnd = SURFACE_JS.indexOf('\n  installEscapeLayers();', escStart);
  const zoneSrc = functionSource(SURFACE_JS, 'canvasEscSelectionZone');
  assert.ok(escStart > 0 && escEnd > escStart);

  const listeners = [];
  const win = { addEventListener: (type, fn, capture = false) => listeners.push({ type, fn, capture: capture === true }) };
  const ids = new Map();
  const doc = {
    activeElement: null,
    getElementById: (id) => ids.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const makeTarget = (localName = 'div', extra = {}) => ({
    localName,
    ownerDocument: doc,
    isConnected: true,
    dataset: {},
    isContentEditable: false,
    getAttribute: () => null,
    closest: () => null,
    ...extra,
  });

  const frames = new Map([
    ['f1', { frameId: 'f1', collapsed: false }],
    ['f2', { frameId: 'f2', collapsed: false }],
  ]);
  const collapsedLog = [];
  const menuClosed = [];
  const state = {
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    railSearch: { open: false },
    agenda: { switcherOpen: false },
    codex: { threadMenu: null, memberMenu: null, engineMenu: null, messageMenu: null, agentPeek: null },
    codexBridge: {
      closeThreadMenu() { if (state.codex.threadMenu) menuClosed.push('thread-menu'); state.codex.threadMenu = null; },
      closeMemberMenu() { state.codex.memberMenu = null; },
      closeEngineMenu() { state.codex.engineMenu = null; },
      closeMessageMenu() { state.codex.messageMenu = null; },
      closeAgentPeek() { state.codex.agentPeek = null; },
    },
    expandedByActionFrameIds: ['f1', 'f2'],
    entityFrames: {
      getFrame: (fid) => frames.get(fid) || null,
      toggleCollapse: (fid, force, opts) => {
        const f = frames.get(fid);
        if (f) f.collapsed = Boolean(force);
        collapsedLog.push({ fid, force, reason: opts?.reason });
      },
    },
  };

  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  const registerEscapeLayer = (layer) => {
    const id = escapeLayers.push(layer);
    return () => escapeLayers.remove(id);
  };
  const noop = () => {};
  new Function(
    'window', 'document', 'state', 'EscapeLayerStack', 'escapeLayers', 'registerEscapeLayer',
    'boardRegionMenu', 'deskMenu', 'closeBoardRegionMenu', 'closeDeskMenu', 'closeMinimapStack',
    'closeAgendaCloseGuard', 'closeRailSearchPanel', 'closeAgendaSwitcher', 'closeBoardHistoryPanel',
    'closeDeskHistoryPanel', 'closeDeskMinimap', 'setHudPresentationHidden', 'exitCardFullscreen',
    'SurfaceKeys', 'closeMaximizeHudPeek', 'memoRelink', 'forwardingEscape', 'closeBoardAgentAsk',
    'KeyboardEvent', 'closeReviewDialog',
    `${zoneSrc}\n${SURFACE_JS.slice(escStart, escEnd)}\ninstallEscapeLayers();`,
  )(
    win, doc, state, EscapeLayerStack, escapeLayers, registerEscapeLayer,
    null, null, noop, noop, noop,
    noop, noop, noop, noop,
    noop, noop, noop, noop,
    SurfaceKeys, noop, null, false, noop,
    class { constructor(t, i) { Object.assign(this, { type: t, ...i }); } }, noop,
  );

  const pressEscape = (target, extra = {}) => {
    const ev = {
      key: 'Escape',
      target,
      defaultPrevented: false,
      stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      ...extra,
    };
    for (const l of listeners) if (l.type === 'keydown' && l.capture) l.fn(ev);
    if (!ev.stopped) for (const l of listeners) if (l.type === 'keydown' && !l.capture) l.fn(ev);
    return ev;
  };

  const canvas = makeTarget('div');

  // 1) Guarded targets NEVER collapse expanded frames
  const inputField = makeTarget('input');
  const textareaField = makeTarget('textarea');
  const contentEditable = makeTarget('div', { isContentEditable: true });
  const cmEditor = makeTarget('div', { closest: (sel) => (sel.includes('.cm-editor') ? {} : null) });
  const browserEl = makeTarget('browser');
  for (const guarded of [inputField, textareaField, contentEditable, cmEditor, browserEl]) {
    const ev = pressEscape(guarded);
    assert.equal(ev.defaultPrevented, false, `must not steal Escape from ${guarded.localName}`);
  }
  assert.equal(pressEscape(canvas, { isComposing: true }).defaultPrevented, false, 'IME isComposing guarded');
  assert.equal(pressEscape(canvas, { keyCode: 229 }).defaultPrevented, false, 'IME keyCode=229 guarded');
  assert.equal(pressEscape(canvas, { which: 229 }).defaultPrevented, false, 'IME which=229 guarded');
  assert.equal(collapsedLog.length, 0, 'no frame collapsed during guarded Escape presses');

  // 2) Higher-priority menu closes BEFORE expanded frame!
  state.codex.threadMenu = { threadId: 't1' };
  const evMenu = pressEscape(canvas);
  assert.equal(evMenu.defaultPrevented, true);
  assert.deepEqual(menuClosed, ['thread-menu']);
  assert.equal(collapsedLog.length, 0, 'higher-priority menu closed before expanded frame');

  // 3) Next Escape collapses LIFO top frame (f2), keeping f1 expanded!
  const evF2 = pressEscape(canvas);
  assert.equal(evF2.defaultPrevented, true);
  assert.deepEqual(collapsedLog, [{ fid: 'f2', force: true, reason: 'escape' }]);
  assert.equal(frames.get('f2').collapsed, true);
  assert.equal(frames.get('f1').collapsed, false);

  // 4) Next Escape collapses remaining expanded frame (f1)!
  const evF1 = pressEscape(canvas);
  assert.equal(evF1.defaultPrevented, true);
  assert.deepEqual(collapsedLog, [
    { fid: 'f2', force: true, reason: 'escape' },
    { fid: 'f1', force: true, reason: 'escape' },
  ]);
  assert.equal(frames.get('f1').collapsed, true);
  assert.deepEqual(state.expandedByActionFrameIds, []);

  // 5) Further Escape when nothing expanded is NOT consumed
  const evIdle = pressEscape(canvas);
  assert.equal(evIdle.defaultPrevented, false);
});

// ============================================================================
// 4. A1 Live Default installSemanticZoom (state.pureZoom === true)
// ============================================================================

test('W66-5 [A1 Semantic Zoom]: Live default pureZoom=true keeps cards at detail at 0.15x/30px, hides proxies, creates 0 clusters, keeps children interactive, skips landmark tick, and keeps Briefing markers functional', () => {
  const { doc, body } = createFakeDom();
  const viewport = doc.createElement('div');
  const layer = doc.createElement('div');
  viewport.appendChild(layer);
  body.appendChild(viewport);

  const elHelper = compileFunction(`${functionSource(SURFACE_JS, 'el')}; return el;`, ['document'])(doc);
  const state = {
    zoom: 0.15,
    zoomTarget: 0.15,
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    pureZoom: true,
    codex: { activeThreadId: 'room-w66' },
  };

  let landmarkTickCalls = 0;
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: (n) => ({ display: n.hidden ? 'none' : 'block', visibility: 'visible', opacity: '1', fontSize: '14px' }),
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
  };
  class MutationObserver { observe() {} disconnect() {} }

  const makeCard = (id, kind, x, y, w = 200, h = 160) => {
    const card = doc.createElement('div');
    card.setAttribute('id', id);
    card.className = `egd-canvas-card egd-${kind}-card`;
    card.dataset.deskWindowKind = kind;
    Object.assign(card.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, zIndex: '10' });
    const cardBody = doc.createElement('div');
    cardBody.className = 'egd-card-body';
    const btn = doc.createElement('button');
    btn.textContent = `Action ${id}`;
    cardBody.appendChild(btn);
    card.appendChild(cardBody);
    layer.appendChild(card);
    return { card, cardBody, btn };
  };

  // Three tightly packed cards at 0.15x => screen box is 30x24px (would become marker + cluster without Pure Zoom!)
  const c1 = makeCard('card-b1', 'browser', 100, 100, 200, 160);
  const c2 = makeCard('card-m1', 'memo', 120, 110, 200, 160);
  const c3 = makeCard('card-brief', 'browser', 400, 100, 200, 160);

  const deps = {
    document: doc,
    window: win,
    state,
    el: elHelper,
    deskIcon: () => elHelper('i'),
    SurfaceState,
    BriefingState: { currentBriefingStep: (s) => s.briefing.steps[s.index] },
    briefingResolvedTargets: (_s, step) => step.targets,
    MutationObserver,
    Node: { ELEMENT_NODE: 1 },
    ZOOM_MIN: 0.01,
    ZOOM_MAX: 4,
    CHAT_ZOOM_GAP: 10,
    parsePxNumber: (v, fb = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fb; },
    safeViewportRect: () => ({ left: 0, top: 44, width: 1440, height: 856 }),
    isCardFullscreen: () => false,
    visibleChatZoomRect: () => null,
    focusCanvasCard: () => {},
    setActiveEntity: () => {},
    fitCodexChatCardToReadableViewport: () => false,
    browserPresentationMayNeedMetrics: () => false,
    browserDisplayHost: () => 'example.com',
    persistentEntityGeometry: (card) => ({
      x: Number.parseFloat(card.style.left) || 0,
      y: Number.parseFloat(card.style.top) || 0,
      width: Number.parseFloat(card.style.width) || 200,
      height: Number.parseFloat(card.style.height) || 160,
    }),
    zoomLandmarksDetailTick: () => { landmarkTickCalls += 1; },
    installSemanticOutlineDrag: () => () => {},
  };

  const semanticFn = compileFunction(
    `${functionSource(SURFACE_JS, 'installSemanticZoom')}\nreturn installSemanticZoom;`,
    Object.keys(deps),
  )(...Object.values(deps));

  const semantic = semanticFn(viewport, layer);
  state.renderSemanticProjections();

  // Ordinary cards at 0.15x (30x24px screen box!) stay 100% pure detail
  for (const { card, cardBody, btn } of [c1, c2, c3]) {
    assert.equal(card.dataset.egdSemanticLevel, 'detail', `${card.id} must stay detail at 0.15x`);
    const proxy = card.querySelector('.egd-semantic-proxy');
    assert.ok(proxy, `${card.id} proxy exists`);
    assert.equal(proxy.hidden, true, `${card.id} proxy stays hidden under pureZoom`);
    assert.equal(cardBody.inert, false, `${card.id} body is NOT inert`);
    assert.equal(cardBody.getAttribute('aria-hidden'), null, `${card.id} body has NO aria-hidden`);
    assert.equal(btn.getAttribute('tabindex'), null, `${card.id} interactive child stays keyboard-reachable`);
  }
  assert.equal(layer.querySelectorAll('.egd-semantic-cluster').length, 0, '0 .egd-semantic-cluster dots created at 0.15x');
  assert.equal(landmarkTickCalls, 0, 'zoomLandmarksDetailTick skipped when state.pureZoom !== false');

  // Verify cameraBatchLevel also enforces 'detail' when state.pureZoom !== false
  const batchLevel = compileFunction(
    `const cameraBatchLevels = new Map();\n${functionSource(SURFACE_JS, 'cameraBatchLevel')}\nreturn cameraBatchLevel;`,
    ['state', 'SurfaceState'],
  )(state, SurfaceState);
  assert.equal(
    batchLevel({ card: c1.card, kind: 'browser', level: 'detail' }, { width: 24, height: 18 }, 0.15, 2.0, 240, 180),
    'detail',
    'cameraBatchLevel returns detail under pureZoom=true',
  );

  // Active Briefing marker STILL displays its navigation proxy cleanly even when pureZoom=true!
  const briefSession = {
    threadId: 'room-w66',
    presentationId: 'pres-w66',
    index: 0,
    semanticOverview: false,
    preparationScope: { current: () => true },
    briefing: {
      steps: [{
        id: 'step-1',
        targets: [{ status: 'available', view: c3.card }],
      }],
    },
  };
  const briefPanel = doc.createElement('div');
  briefPanel.setAttribute('id', 'egd-answer-briefing');
  briefPanel._briefingSession = briefSession;
  briefPanel._briefingSemanticIdentity = () => '핵심 근거 1';
  body.appendChild(briefPanel);
  state.codex.briefingSession = briefSession;

  state.renderSemanticProjections();
  const briefProxy = c3.card.querySelector('.egd-semantic-proxy');
  assert.equal(briefProxy.hidden, false, 'active Briefing marker proxy remains visible under pureZoom=true');
  assert.equal(briefProxy.dataset.briefingActive, 'true');
  assert.equal(c1.card.querySelector('.egd-semantic-proxy').hidden, true, 'non-briefing card proxy stays hidden');
  assert.equal(layer.querySelectorAll('.egd-semantic-cluster').length, 0, 'still 0 semantic cluster dots');

  semantic.dispose();
});

// ============================================================================
// 5. Frozen Contract #1 & CSS Hygiene
// ============================================================================

test('W66-6 [CSS & Frozen Contract]: Frozen Contract #1 (L1..17856) has 0B diff vs 03443a69 and Wave 66 CSS is DSN-03 compliant', () => {
  const currentFrozen = SURFACE_CSS.split('\n').slice(0, 17856).join('\n');
  const baselineRaw = execFileSync('git', ['show', '03443a69:apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }).replace(/\r\n/g, '\n');
  const baselineFrozen = baselineRaw.split('\n').slice(0, 17856).join('\n');
  const hash = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
  assert.equal(hash(currentFrozen), hash(baselineFrozen), 'Frozen Contract #1 L1..17856 must have 0B diff');

  const marker = '/* Round 2026-12-17 Wave 66 A1/A2:';
  const start = SURFACE_CSS.indexOf(marker);
  const end = SURFACE_CSS.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */', start);
  assert.ok(start > 0 && end > start, 'Wave 66 CSS block sits inside EGD-DESIGN-V9-VISQAFIX');
  const block = SURFACE_CSS.slice(start, end);
  assert.match(block, /\[data-has-layer-desc="true"\]/, 'targets collapsed frames with higher-layer description only');
  assert.match(block, /width:\s*320px;/);
  assert.match(block, /min-height:\s*112px;/);
  assert.match(block, /height:\s*auto;/);
  assert.match(block, /\.egd-entity-frame-expand-hint/);
  assert.match(block, /outline:\s*var\(--egd-focus-outline\);/);
  assert.match(block, /outline-offset:\s*var\(--egd-focus-outline-offset\);/);
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(block), false, 'zero raw hex');
  assert.equal(/\brgba?\s*\(/i.test(block), false, 'zero raw rgb/rgba');
  assert.equal(/prefers-color-scheme|@container|!important|overflow\s*:\s*hidden/i.test(block), false, 'zero forbidden CSS constructs');
});
