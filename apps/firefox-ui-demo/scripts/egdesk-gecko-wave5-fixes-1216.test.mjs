// 임시 이름(승인 대기): Cycle Q Wave 5 Spatial Visual Brief, Ontology Map V2, Marquee Multi-Drag & Top-Notice Regression Suite
// Covers W5-01, W5-02, W5-03, W5-04, W5-05, W5-06, W5-07, W5-08a with positive & negative/mutation controls.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createVisualBriefView } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as CardChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as Connectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(appDir, '..', '..');

const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

function rectOverlapArea(a, b) {
  const ox = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return ox * oy;
}

// Creates a true Gecko-style NodeList (iterable + indexed + length, ZERO Array.prototype methods like .find/.filter/.map!)
function makeStrictNodeList(items) {
  const nl = Object.create(null);
  for (let i = 0; i < items.length; i += 1) nl[i] = items[i];
  nl.length = items.length;
  nl.item = (i) => (i >= 0 && i < items.length ? items[i] : null);
  nl[Symbol.iterator] = function* () {
    for (let i = 0; i < items.length; i += 1) yield items[i];
  };
  return nl;
}

class MiniEl {
  constructor(tag, { strictNodeList = false } = {}) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.parentElement = null;
    this.attrs = new Map();
    this.dataset = {};
    this.style = {};
    this.listeners = new Map();
    this.hidden = false;
    this.value = '';
    this.id = '';
    this.className = '';
    this._text = '';
    this._strictNodeList = strictNodeList;
    this._rect = null;
  }

  get isConnected() {
    let cur = this;
    while (cur.parentElement) cur = cur.parentElement;
    return cur.tagName === 'HTML' || cur.tagName === 'BODY' || cur.tagName === '#ROOT';
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(v) {
    this._text = String(v ?? '');
    this.children = [];
  }

  get classList() {
    const self = this;
    const list = () => String(self.className || '').split(/\s+/).filter(Boolean);
    return {
      add: (...cls) => {
        const s = new Set(list());
        for (const c of cls) if (c) s.add(c);
        self.className = [...s].join(' ');
      },
      remove: (...cls) => {
        const drop = new Set(cls);
        self.className = list().filter((c) => !drop.has(c)).join(' ');
      },
      contains: (c) => list().includes(c),
      toggle: (c, force) => {
        const has = list().includes(c);
        const next = force === undefined ? !has : Boolean(force);
        if (next) self.classList.add(c);
        else self.classList.remove(c);
        return next;
      },
    };
  }

  setAttribute(k, v) {
    const val = String(v);
    this.attrs.set(k, val);
    if (k === 'id') this.id = val;
    if (k === 'class') this.className = val;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
  }

  getAttribute(k) {
    if (k === 'id' && this.id) return this.id;
    if (k === 'class' && this.className) return this.className;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (camel in this.dataset) return String(this.dataset[camel]);
    }
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }

  hasAttribute(k) {
    return this.getAttribute(k) !== null;
  }

  removeAttribute(k) {
    this.attrs.delete(k);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  appendChild(child) {
    if (!child) return child;
    if (child.parentElement) child.remove();
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
    this.parentNode = null;
  }

  replaceChildren(...nodes) {
    for (const c of [...this.children]) c.remove();
    for (const n of nodes) this.appendChild(n);
  }

  addEventListener(type, fn) {
    const arr = this.listeners.get(type) || [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((f) => f !== fn));
  }

  dispatchEvent(ev) {
    const e = ev || {};
    if (!e.target) e.target = this;
    if (!e.currentTarget) e.currentTarget = this;
    for (const fn of this.listeners.get(e.type) || []) fn(e);
    return true;
  }

  matches(sel) {
    const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
    return parts.some((p) => {
      if (p.startsWith(':scope > ')) return this.matches(p.slice(9));
      if (p.startsWith('#')) return this.id === p.slice(1);
      if (p.startsWith('.')) {
        const classes = p.split('.').filter(Boolean);
        return classes.every((c) => this.classList.contains(c));
      }
      const attrMatch = /^\[([a-z0-9-]+)="([^"]*)"\]$/i.exec(p);
      if (attrMatch) return this.getAttribute(attrMatch[1]) === attrMatch[2];
      return this.tagName.toLowerCase() === p.toLowerCase();
    });
  }

  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(sel) {
    const directOnly = String(sel || '').trim().startsWith(':scope > ');
    const cleanSel = directOnly ? String(sel).trim().slice(9) : sel;
    const out = [];
    const walk = (node, depth) => {
      for (const child of node.children) {
        if (child.matches(cleanSel)) out.push(child);
        if (!directOnly || depth === 0) {
          if (!directOnly) walk(child, depth + 1);
        }
      }
    };
    walk(this, 0);
    return this._strictNodeList ? makeStrictNodeList(out) : out;
  }

  querySelector(sel) {
    const list = this.querySelectorAll(sel);
    return list[0] || null;
  }

  getBoundingClientRect() {
    if (this._rect) return { ...this._rect };
    const left = parseFloat(this.style.left) || 0;
    const top = parseFloat(this.style.top) || 0;
    const width = parseFloat(this.style.width) || this.offsetWidth || 0;
    const height = parseFloat(this.style.height) || this.offsetHeight || 0;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }

  focus() {}
  blur() {}
  scrollIntoView() {}
}

function makeFakeDoc({ strictNodeList = false } = {}) {
  const html = new MiniEl('html', { strictNodeList });
  html.className = 'egd-design-virtual';
  const body = new MiniEl('body', { strictNodeList });
  html.appendChild(body);
  const doc = {
    documentElement: html,
    body,
    createElement: (tag) => new MiniEl(tag, { strictNodeList }),
    createElementNS: (_ns, tag) => new MiniEl(tag, { strictNodeList }),
    createTextNode: (t) => {
      const n = new MiniEl('#text', { strictNodeList });
      n._text = String(t ?? '');
      return n;
    },
    getElementById: (id) => {
      const find = (node) => {
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = find(c);
          if (hit) return hit;
        }
        return null;
      };
      return find(html);
    },
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    querySelector: (sel) => html.querySelector(sel),
  };
  return doc;
}

// =============================================================================
// 1. W5-01 [P1]: Visual Brief TOC Filter strict Gecko NodeList + single × button
// =============================================================================
test('W5-01 [P1]: Visual Brief TOC filter works with non-Array Gecko NodeList (0 TypeError) and renders single clear button (type=text role=searchbox)', () => {
  // Negative control: prove our strictNodeList really lacks .find (just like live Gecko NodeList)
  const rawList = makeStrictNodeList([{ id: 'a' }]);
  assert.equal(typeof rawList.find, 'undefined', 'strict Gecko-style NodeList has no .find method');
  assert.throws(() => rawList.find(() => true), TypeError, 'calling .find directly on NodeList throws TypeError');

  const doc = makeFakeDoc({ strictNodeList: true });
  const brief = {
    id: 'brief-w5-01',
    title: '결제·인증 아키텍처 전환 브리프',
    summary: '요약',
    blocks: [
      { id: 'b1', type: 'hero', headline: '결제API v2 · 하이브리드 인증 무중단 전환', body: 'JWT+Redis 인증 구조' },
      { id: 'b2', type: 'metrics', title: '핵심 성능 지표', items: [{ label: 'P95', value: '42ms' }] },
      { id: 'b3', type: 'compare', title: '인증 방식 아키텍처 비교', left: { title: '기존', points: ['Sticky'] }, right: { title: '신규', points: ['JWT 인증'] } },
      { id: 'b4', type: 'timeline', title: '단계별 카나리 배포 타임라인', items: [{ label: '12/18', title: '카나리 10%' }] },
      { id: 'b5', type: 'checklist', title: '릴리스 게이트 체크리스트', items: [{ label: '인증 지연 회귀 통과', checked: true }] },
    ],
  };

  const view = createVisualBriefView({ document: doc, brief, hostMode: 'side-dock' });
  doc.body.appendChild(view.element);

  const filterInput = view.element.querySelector('[data-testid="vbrief-toc-filter"]');
  const clearBtn = view.element.querySelector('[data-testid="vbrief-toc-filter-clear"]');
  assert.ok(filterInput && clearBtn, 'TOC filter input and single custom clear button rendered');

  // Prevents Firefox native <input type="search"> double × × button while keeping searchbox semantics
  assert.equal(filterInput.getAttribute('type'), 'text', 'TOC filter uses type="text" to avoid Gecko native search cancel ×');
  assert.equal(filterInput.getAttribute('role'), 'searchbox', 'TOC filter retains ARIA role="searchbox"');
  assert.equal(clearBtn.hidden, true, 'clear button starts hidden when query is empty');

  // Typing Korean query '인증' with strict non-Array NodeList must NOT throw TypeError
  filterInput.value = '인증';
  assert.doesNotThrow(() => {
    filterInput.dispatchEvent({ type: 'input' });
  }, 'TOC filter input event handles non-Array NodeList cleanly without TypeError');

  const chips = Array.from(view.element.querySelectorAll('[data-testid="vbrief-toc-chip"]'));
  const visibleChips = chips.filter((c) => !c.hidden);
  assert.equal(chips.length, 5);
  assert.equal(visibleChips.length, 3, 'exactly 3 of 5 blocks match Korean query "인증"');
  assert.deepEqual(visibleChips.map((c) => c.dataset.targetBlockId), ['b1', 'b3', 'b5']);
  assert.equal(clearBtn.hidden, false, 'custom clear × button becomes visible when query is non-empty');

  const blocks = Array.from(view.element.querySelectorAll('.egd-vbrief-block'));
  assert.equal(blocks.filter((b) => b.dataset.filterMatch === 'true').length, 3, '3 blocks marked filterMatch=true');
  assert.equal(blocks.filter((b) => b.dataset.filterDim === 'true').length, 2, '2 blocks marked filterDim=true');

  // Escape resets cleanly without throwing on NodeList
  let escStopped = false;
  assert.doesNotThrow(() => {
    filterInput.dispatchEvent({
      type: 'keydown',
      key: 'Escape',
      preventDefault() {},
      stopPropagation() { escStopped = true; },
    });
  });
  assert.equal(escStopped, true);
  assert.equal(filterInput.value, '');
  assert.equal(clearBtn.hidden, true);
  assert.equal(chips.filter((c) => !c.hidden).length, 5, 'all 5 TOC chips restored after Escape');
});

// =============================================================================
// 2. W5-02 [P1]: Layer-2 Chrome Bar Drag Preserves Marquee Multi-Selection (+ Negative Control)
// =============================================================================
test('W5-02 [P1]: Layer-2 Chrome Bar drag preserves marquee multi-selection on selected card and clears selection on unselected card', () => {
  const doc = makeFakeDoc();
  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(t, fn) {
      const arr = winListeners.get(t) || [];
      arr.push(fn);
      winListeners.set(t, arr);
    },
    removeEventListener(t, fn) {
      winListeners.set(t, (winListeners.get(t) || []).filter((f) => f !== fn));
    },
    fire(t, ev) {
      for (const fn of winListeners.get(t) || []) fn(ev);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame: () => {},
  };
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport._rect = { left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900 };
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.body.appendChild(viewport);

  const makeCard = (id, left, top, selected) => {
    const c = doc.createElement('section');
    c.id = id;
    c.className = `egd-canvas-card egd-browser-card${selected ? ' egd-entity-selected' : ''}`;
    Object.assign(c.style, { left: `${left}px`, top: `${top}px`, width: '310px', height: '200px', zIndex: '40010' });
    c.offsetLeft = left;
    c.offsetTop = top;
    c.offsetWidth = 310;
    c.offsetHeight = 200;
    const hdr = doc.createElement('div');
    hdr.className = 'egd-card-header';
    c.appendChild(hdr);
    layer.appendChild(c);
    return c;
  };

  const c1 = makeCard('c1', 160, 110, true);
  const c2 = makeCard('c2', 510, 110, true);
  const c3 = makeCard('c3', 860, 110, true);
  const c4 = makeCard('c4', 160, 400, false);

  const focusCalls = [];
  const state = { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: 'c1', panModifier: false, cardFullscreen: null };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state,
    getCamera: () => ({ pan: state.pan, zoom: state.zoom }),
    focusCard: (card, opts) => {
      focusCalls.push({ id: card.id, opts: { ...(opts || {}) } });
      if (opts?.preserveMultiSelection === true && card.classList.contains('egd-entity-selected')) {
        state.activeEntityId = card.id;
        card.classList.add('egd-entity-active');
      } else {
        for (const n of [c1, c2, c3, c4]) n.classList.remove('egd-entity-selected', 'egd-entity-active');
        card.classList.add('egd-entity-selected', 'egd-entity-active');
        state.activeEntityId = card.id;
      }
    },
    initialEnabled: true,
  });
  ctrl.syncNow();

  // Positive control: mousedown on c1's Layer-2 chrome bar while [c1, c2, c3] are selected preserves multi-selection!
  const item1 = ctrl.getItemForCard('c1');
  const bar1 = item1.querySelector('.egd-card-chrome-bar');
  const title1 = item1.querySelector('.egd-card-chrome-title');
  bar1.dispatchEvent({ type: 'mousedown', button: 0, clientX: 250, clientY: 94, target: title1, preventDefault() {} });
  assert.equal(focusCalls.length, 1);
  assert.equal(focusCalls[0].id, 'c1');
  assert.equal(focusCalls[0].opts.preserveMultiSelection, true, 'dragging co-selected card passes preserveMultiSelection: true');
  assert.deepEqual(
    [c1, c2, c3, c4].filter((n) => n.classList.contains('egd-entity-selected')).map((n) => n.id),
    ['c1', 'c2', 'c3'],
    'all 3 marquee-selected cards retain .egd-entity-selected across Layer-2 drag start',
  );
  win.fire('mouseup', { button: 0 });

  // Negative control: dragging UNSELECTED card c4 clears old 3-card selection and selects ONLY c4!
  const item4 = ctrl.getItemForCard('c4');
  const bar4 = item4.querySelector('.egd-card-chrome-bar');
  const title4 = item4.querySelector('.egd-card-chrome-title');
  bar4.dispatchEvent({ type: 'mousedown', button: 0, clientX: 250, clientY: 384, target: title4, preventDefault() {} });
  assert.equal(focusCalls.length, 2);
  assert.equal(focusCalls[1].id, 'c4');
  assert.equal(focusCalls[1].opts.preserveMultiSelection, undefined, 'dragging unselected card omits preserveMultiSelection');
  assert.deepEqual(
    [c1, c2, c3, c4].filter((n) => n.classList.contains('egd-entity-selected')).map((n) => n.id),
    ['c4'],
    'dragging unselected card clears previous multi-selection and selects only dragged card',
  );
  win.fire('mouseup', { button: 0 });
  ctrl.destroy();

  // Production surface wiring checks: focusCanvasCard preserves multi-selection AND capture mousedown starts gesture on Layer-2 drag handle
  assert.match(surfaceJs, /function focusCanvasCard\(card, options = \{\}\) \{\n    if \(!card \|\| !card\.isConnected \|\| state\.panModifier\) return;/, 'focusCanvasCard keeps exact pinned first body line');
  assert.match(surfaceJs, /options\?\.preserveMultiSelection === true && card\.classList\?\.contains\?\.\('egd-entity-selected'\)/, 'focusCanvasCard honors preserveMultiSelection option');
  assert.match(surfaceJs, /if \(chromeHit\.isDragHandle && \(!gesture \|\| gesture\.card !== card \|\| gesture\.mode !== 'move'\)\)/, 'surface capture mousedown starts move gesture for synthetic/direct Layer-2 drags');
});

// =============================================================================
// 3. W5-03 [P1]: Ontology Map V2 Satellite Fact Labels Zero Overlap With Subject Labels
// =============================================================================
test('W5-03 [P1]: Ontology Map V2 dense hub satellite fact pills have 0 px² overlap with neighboring Korean subject labels', () => {
  const mkSubj = (id, label, layer = 'virtual') => ({
    id, label, type: 'concept', layer, summary: label, aliases: [], abbreviations: {},
    path: `ontology/concepts/${id}.md`, ontologyPath: `concepts/${id}.md`,
    relations: {}, relationEdges: [], viewCells: [], occurrences: [], referenceEdges: [], wikiLinks: [], body: label,
  });
  const mkFact = (id, subjectId, value, timeSlice = 'present') => ({
    id, label: value, value, displayFact: value, type: 'fact', layer: 'virtual',
    summary: value, subjectId, about: subjectId, timeSlice,
    aliases: [], abbreviations: {}, relations: {}, relationEdges: [], viewCells: [], occurrences: [], referenceEdges: [], wikiLinks: [], body: value,
  });

  const subjNames = [
    ['subj.pay-api', '결제API'],
    ['subj.pay-api-dup', '결제 API'],
    ['subj.deploy-schedule', '배포 일정'],
    ['subj.kim-minsu', '김민수'],
    ['subj.auth-server', '인증서버'],
    ['subj.postgresql', 'PostgreSQL'],
    ['subj.redis-cache', 'Redis 캐시'],
    ['subj.api-gateway', 'API 게이트웨이'],
    ['subj.obs-dashboard', '관측 대시보드'],
    ['subj.settlement', '정산 배치'],
    ['subj.qa-gate', 'QA 게이트'],
    ['subj.design-system', '디자인 시스템'],
    ['subj.ios-app', 'iOS 앱'],
    ['subj.android-app', 'Android 앱'],
    ['subj.ontology-graph', '온톨로지 그래프'],
    ['subj.docs-portal', '문서 포털'],
  ];
  const nodes = [
    ...subjNames.map(([id, label]) => mkSubj(id, label, id === 'subj.kim-minsu' || id === 'subj.postgresql' ? 'physical' : 'virtual')),
    ...subjNames.slice(1).map(([id, label], idx) => mkFact(`nf-${idx}`, id, `${label} 운영 기준 확인`, 'present')),
    mkFact('f1', 'subj.pay-api', '결제API v2는 멱등성 키 검증과 비동기 정산 큐 도입으로 P95 42ms를 달성했다', 'present'),
    mkFact('f2', 'subj.pay-api', '결제API 멱등성 키 보관 TTL은 24시간으로 설정되어 있다', 'present'),
    mkFact('f3', 'subj.pay-api', '결제API 멱등성 키 보관 TTL은 72시간으로 유지해야 한다', 'present'),
    mkFact('f4', 'subj.pay-api', '결제API v1 엔드포인트는 2026-12-22 전량 트래픽 전환 후 읽기 전용으로 동결 예정', 'future'),
  ];
  const edges = subjNames.slice(1).map(([id], idx) => ({
    id: `e-${idx}`,
    source: 'subj.pay-api',
    target: id,
    relation: idx === 0 ? 'similar_to' : 'depends_on',
  }));
  const graph = { schemaVersion: 3, mapV2: true, windowLog: true, nodes, edges, snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [] };

  const gvm = MapV2.buildOntologyVisualGraphModel(graph, {
    focusedSubjectId: 'subj.pay-api',
    selectedNodeId: 'subj.pay-api',
    width: 1080,
    height: 554,
  });

  const M = MapV2.ONTOLOGY_GRAPH_LAYOUT_METRICS;
  const est = (text, fs) => {
    let px = 0;
    for (const ch of String(text || '')) {
      if (/[\u1100-\u11FF\u3000-\u9FFF\uAC00-\uD7AF]/.test(ch)) px += fs * 1.02;
      else if (/[A-Z0-9%]/.test(ch)) px += fs * 0.78;
      else px += fs * 0.62;
    }
    return px;
  };
  const labelBoxOf = (n) => {
    const fs = n.kind === 'subject' ? M.subjectFontSize : M.defaultFontSize;
    const w = Math.ceil(est(n.shortLabel, fs) + 18);
    const lx = Number.isFinite(n.labelDx) ? n.labelDx : 0;
    const ly = MapV2.resolveOntologyGraphLabelY(n);
    const anc = n.labelAnchor || 'middle';
    const bgX = anc === 'start' ? Math.round(lx - 7) : (anc === 'end' ? Math.round(lx - w + 7) : Math.round(lx - w / 2));
    const bgTop = Math.round(ly - fs - 2);
    const bgH = Math.max(16, Math.ceil(ly + 5) - bgTop);
    return { x: n.x + bgX, y: n.y + bgTop, width: w, height: bgH };
  };

  const hub = gvm.nodes.find((n) => n.id === 'subj.pay-api');
  const sats = gvm.nodes.filter((n) => n.kind === 'fact' || n.kind === 'part');
  const subjects = gvm.nodes.filter((n) => n.kind === 'subject');
  assert.ok(subjects.length >= 15, `dense constellation renders all Korean subjects (got ${subjects.length})`);
  assert.equal(sats.length, 4, 'all 4 satellites of 결제API rendered');

  const collisions = [];
  for (const sat of sats) {
    const sb = labelBoxOf(sat);
    // Outward radial invariant preserved
    const dot = (sat.x - hub.x) * sat.labelDx + (sat.y - hub.y) * sat.labelDy;
    assert.ok(dot > 0, `satellite ${sat.shortLabel} keeps outward radial orientation (dot=${dot})`);
    for (const subj of subjects) {
      const area = rectOverlapArea(sb, labelBoxOf(subj));
      if (area > 0) collisions.push({ sat: sat.shortLabel, subj: subj.shortLabel, area });
    }
  }
  assert.deepEqual(collisions, [], '0 px² overlap between satellite fact pills and all Korean subject labels');

  // Negative/mutation control: forcing a satellite onto 배포 일정's label coordinates IS caught by the same detector
  const deployNode = subjects.find((s) => s.label === '배포 일정' || s.id === 'subj.deploy-schedule') || subjects.find((s) => s !== hub);
  assert.ok(deployNode, 'neighboring subject node exists for mutation control');
  const mutatedSat = { ...sats[0], x: deployNode.x, y: deployNode.y + 18, labelAnchor: 'middle', labelDx: 0, labelDy: 14 };
  assert.ok(rectOverlapArea(labelBoxOf(mutatedSat), labelBoxOf(deployNode)) > 100, 'mutation control catches overlapping satellite pill');
});

// =============================================================================
// 4. W5-05a [P2]: Offscreen Card Quickbar Hidden + Top-Notice Collision Avoidance
// =============================================================================
test('W5-05a [P2]: Quickbar hides when active card has <48px visible intersection and avoids visible #egd-first-entry-notice', () => {
  // Offscreen left sliver (12px visible out of 360px card) -> hidden!
  assert.equal(
    CardChromeOverlays.isCardVisibleEnoughForQuickbar({ left: -348, top: 90, right: 12, bottom: 330, width: 360, height: 240 }, 1440, 900),
    false,
    '12px sliver offscreen card suppresses quickbar',
  );
  // Completely outside viewport inside legacy 64px offscreen margin -> hidden!
  assert.equal(
    CardChromeOverlays.isCardVisibleEnoughForQuickbar({ left: -390, top: 90, right: -30, bottom: 330, width: 360, height: 240 }, 1440, 900),
    false,
    'fully offscreen card inside 64px margin suppresses quickbar',
  );
  // Normal on-screen card -> visible!
  assert.equal(
    CardChromeOverlays.isCardVisibleEnoughForQuickbar({ left: 120, top: 110, right: 480, bottom: 350, width: 360, height: 240 }, 1440, 900),
    true,
    'on-screen card shows quickbar',
  );
  // Tiny zoomed-out card fully inside viewport (36x20px) -> still visible!
  assert.equal(
    CardChromeOverlays.isCardVisibleEnoughForQuickbar({ left: 200, top: 200, right: 236, bottom: 220, width: 36, height: 20 }, 1440, 900),
    true,
    'zoomed-out small card fully inside viewport keeps quickbar visible',
  );

  // Top-notice collision avoidance at 800x600: above quickbar (y=79..115) would collide with #egd-first-entry-notice (y=60..96)
  const cardAt800 = { left: 235, top: 155, right: 545, bottom: 355, width: 310, height: 200 };
  const notice800 = { left: 305, top: 60, right: 495, bottom: 96, width: 190, height: 36 };
  const withoutNotice = CardChromeOverlays.computeQuickbarPlacement(cardAt800, { viewportWidth: 800, viewportHeight: 600, hasChromeBar: true });
  assert.equal(withoutNotice.placement, 'above', 'negative control: without topNoticeRect, placement stays above');
  const withNotice = CardChromeOverlays.computeQuickbarPlacement(cardAt800, {
    viewportWidth: 800,
    viewportHeight: 600,
    hasChromeBar: true,
    topNoticeRect: notice800,
  });
  assert.equal(withNotice.placement, 'below', 'with colliding topNoticeRect, quickbar moves cleanly below card');
  assert.equal(
    rectOverlapArea(
      { x: withNotice.left, y: withNotice.top, width: 212, height: 36 },
      { x: notice800.left, y: notice800.top, width: notice800.width, height: notice800.height },
    ),
    0,
    'repositioned quickbar has 0 px² overlap with #egd-first-entry-notice',
  );
});

// =============================================================================
// 5. W5-06 [P2]: Entity Frame Non-1.0x (0.85x) Multi-Step Drag 0px Rounding Drift
// =============================================================================
test('W5-06 [P2]: Entity Frame multi-step drag at 0.85x zoom keeps 0px drift between frame and integer-rounded member cards', () => {
  // Negative control: reproduce the legacy unanchored per-step float rounding bug (47 vs 45 -> 2px drift)
  let legacyFrameX = 120;
  let legacyCardX = 150;
  for (let s = 1; s <= 5; s += 1) {
    const stepDelta = 8 / 0.85;
    legacyFrameX += stepDelta;
    legacyCardX = Math.round(legacyCardX + stepDelta);
  }
  assert.equal(Math.round(legacyFrameX) - 120, 47);
  assert.equal(legacyCardX - 150, 45);
  assert.equal(Math.abs((Math.round(legacyFrameX) - 120) - (legacyCardX - 150)), 2, 'negative control reproduces 2px drift');

  // Positive control: patched EntityFrames controller rounds cumulative world displacement once per step
  const doc = makeFakeDoc();
  const rects = new Map([
    ['card-1', { x: 150, y: 150, width: 320, height: 220 }],
    ['card-2', { x: 510, y: 150, width: 320, height: 220 }],
    ['card-3', { x: 330, y: 415, width: 310, height: 185 }],
  ]);
  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (id) => rects.get(id) || null,
    // Match production applyPersistentEntityGeometry integer Math.round behavior!
    setCardPosition: (id, x, y) => {
      const r = rects.get(id);
      if (r) rects.set(id, { ...r, x: Math.round(x), y: Math.round(y) });
    },
  });
  const promoted = store.promoteSubjectToFrame({
    subjectId: 'subj.pay-api',
    label: '결제API 핵심 작업',
    cardIds: ['card-1', 'card-2', 'card-3'],
  });
  const frameId = promoted.frame.frameId;
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();

  const startFrame = { ...store.getFrame(frameId).bounds };
  const startCards = new Map([...rects.entries()].map(([id, r]) => [id, { ...r }]));

  assert.equal(ctrl.beginFrameDrag(frameId, 200, 200), true);
  for (let s = 1; s <= 5; s += 1) {
    ctrl.stepFrameDrag(200 + s * 8, 200 + s * 5, { zoom: 0.85 });
    const fNow = store.getFrame(frameId).bounds;
    const fDx = Math.round(fNow.x) - Math.round(startFrame.x);
    const fDy = Math.round(fNow.y) - Math.round(startFrame.y);
    for (const [id, sc] of startCards.entries()) {
      const now = rects.get(id);
      assert.equal(now.x - sc.x, fDx, `step ${s} ${id} dx matches frame dx (${fDx}) with 0px drift`);
      assert.equal(now.y - sc.y, fDy, `step ${s} ${id} dy matches frame dy (${fDy}) with 0px drift`);
    }
  }
  const finalFrame = store.getFrame(frameId).bounds;
  assert.equal(Math.round(finalFrame.x) - Math.round(startFrame.x), 47);
  assert.equal(Math.round(finalFrame.y) - Math.round(startFrame.y), 29);

  // Dragging back to origin restores exact 0px delta
  ctrl.stepFrameDrag(200, 200, { zoom: 0.85 });
  assert.equal(Math.round(store.getFrame(frameId).bounds.x), Math.round(startFrame.x));
  assert.equal(Math.round(store.getFrame(frameId).bounds.y), Math.round(startFrame.y));
  for (const [id, sc] of startCards.entries()) {
    assert.equal(rects.get(id).x, sc.x);
    assert.equal(rects.get(id).y, sc.y);
  }
  ctrl.endFrameDrag();
  ctrl.destroy();
});

// =============================================================================
// 6. W5-07 [P2]: Narrow-Gap (<64px) Connector Pill Outer-Arc Clearance (+ Negative Control)
// =============================================================================
test('W5-07 [P2]: Narrow-gap (<64px) connector pills clear both endpoints with 0 px² overlap while wide gaps stay untouched', () => {
  const browser = { x: 277, y: 234, width: 320, height: 220 };
  const file = { x: 637, y: 234, width: 320, height: 220 }; // 40px horizontal gap (<64px)
  const bars = [
    { x: 277, y: 202, width: 320, height: 32 },
    { x: 637, y: 202, width: 320, height: 32 },
  ];
  const geomNarrow = Connectors.computeCanvasConnectorPath(browser, file);
  const basePill = Connectors.resolveConnectorPillPlacement(geomNarrow, geomNarrow.midpoint, {
    label: '초기 규격',
    cardRects: [browser, file],
  });
  const baseBox = Connectors.computeConnectorPillWorldBox(basePill, { label: '초기 규격', zoom: 1 });
  const baseRect = { x: baseBox.x - baseBox.halfWidth, y: baseBox.y - baseBox.halfHeight, width: baseBox.halfWidth * 2, height: baseBox.halfHeight * 2 };
  // Negative control: raw tight midpoint overlaps BOTH endpoints
  assert.ok(rectOverlapArea(baseRect, browser) > 0 && rectOverlapArea(baseRect, file) > 0, 'negative control: raw tight pill overlaps both cards');

  const resolved = Connectors.resolveConnectorPillClearOfObstacles(basePill, geomNarrow, {
    fromRect: browser,
    toRect: file,
    cardRects: [browser, file],
    obstacleRects: bars,
    label: '초기 규격',
    zoom: 1,
  });
  const resBox = Connectors.computeConnectorPillWorldBox(resolved, { label: '초기 규격', zoom: 1 });
  const resRect = { x: resBox.x - resBox.halfWidth, y: resBox.y - resBox.halfHeight, width: resBox.halfWidth * 2, height: resBox.halfHeight * 2 };
  assert.equal(rectOverlapArea(resRect, browser), 0, 'resolved narrow-gap pill has 0 px² overlap with browser card');
  assert.equal(rectOverlapArea(resRect, file), 0, 'resolved narrow-gap pill has 0 px² overlap with file card');
  for (const bar of bars) {
    assert.equal(rectOverlapArea(resRect, bar), 0, 'resolved narrow-gap pill clears Layer-2 chrome bars');
  }

  // Wide corridor (>=64px) stays at original placement untouched
  const farFile = { x: 760, y: 234, width: 320, height: 220 }; // 163px gap
  const geomWide = Connectors.computeCanvasConnectorPath(browser, farFile);
  const widePill = Connectors.resolveConnectorPillPlacement(geomWide, geomWide.midpoint, {
    label: '초기 규격',
    cardRects: [browser, farFile],
  });
  const wideResolved = Connectors.resolveConnectorPillClearOfObstacles(widePill, geomWide, {
    fromRect: browser,
    toRect: farFile,
    cardRects: [browser, farFile],
    label: '초기 규격',
    zoom: 1,
  });
  assert.deepEqual(wideResolved, widePill, 'wide corridor (>=64px) leaves pill placement untouched');
});

// =============================================================================
// 7. W5-04, W5-05b, W5-08a + Frozen Contracts & VISQAFIX Hygiene
// =============================================================================
test('W5-04, W5-05b, W5-08a CSS contracts live strictly inside VISQAFIX with approved tokens only & 0B diff on frozen files', () => {
  // Frozen L1..17856 CSS & frozen helpers (checked via git diff hunk headers, without git show)
  const cssDiff = execFileSync('git', ['diff', '-U0', '--', 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  for (const m of cssDiff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const oldStart = Number(m[1]);
    assert.ok(oldStart > 17856, `frozen CSS lines 1..17856 remain byte-for-byte identical (diff hunk starts at ${oldStart})`);
  }
  for (const frozen of [
    'apps/firefox-ui-demo/helper/egdesk-desk-http.mjs',
    'apps/firefox-ui-demo/helper/egdesk-mcp-stdio.mjs',
  ]) {
    const diff = execFileSync('git', ['diff', '--', frozen], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(diff, '', `${frozen} remains untouched`);
  }

  const visStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  assert.ok(visStart > 0 && visEnd > visStart, 'VISQAFIX block exists');
  const visBlock = surfaceCss.slice(visStart, visEnd);

  const w5Start = visBlock.indexOf('/* -- Wave 5 Spatial & Ontology Fixes BEGIN -- */');
  const w5End = visBlock.indexOf('/* -- Wave 5 Spatial & Ontology Fixes END -- */');
  assert.ok(w5Start > 0 && w5End > w5Start, 'Wave 5 CSS subsection sits strictly inside VISQAFIX');
  const w5Css = visBlock.slice(w5Start, w5End);
  const w5NoComments = w5Css.replace(/\/\*[\s\S]*?\*\//g, '');

  // Strict CSS static hygiene pins
  assert.doesNotMatch(w5NoComments, /@container\b/, 'zero @container');
  assert.doesNotMatch(w5NoComments, /data-egd-semantic-level/, 'zero [data-egd-semantic-level]');
  assert.doesNotMatch(w5NoComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'zero raw hex/rgb/rgba/hsl color literals');
  assert.doesNotMatch(w5NoComments, /!important\b/i, 'zero !important');
  assert.doesNotMatch(w5NoComments, /outline\s*:\s*(?:none|0)\b/i, 'zero outline: none');
  assert.doesNotMatch(w5NoComments, /prefers-color-scheme|data-egd-theme/, 'zero theme selectors');

  const rules = readCssRules(w5Css);
  // W5-04: quick-add selected chip & tense slice fill
  const qaActive = rules.find((r) => r.selectors.some((s) => s.includes('#egd-ontology-quick-add-modal') && s.includes('[aria-pressed="true"]')));
  assert.ok(qaActive, 'W5-04 quick-add active chip/slice rule declared');
  const qaDecl = Object.fromEntries(qaActive.declarations);
  assert.equal(qaDecl.background, 'var(--egd-primary-container)');
  assert.equal(qaDecl.color, 'var(--egd-on-surface)');
  assert.equal(qaDecl['border-color'], 'var(--egd-primary)');

  // W5-05b: #egd-first-entry-notice Side-Dock lane centering (right & left) + #egd-board-notice stack clearance
  const firstEntryRight = rules.find((r) => r.selectors.some((s) => s.includes('.egd-side-dock-open:not(.egd-side-dock-collapsed, .egd-side-dock-left) #egd-first-entry-notice')));
  const firstEntryLeft = rules.find((r) => r.selectors.some((s) => s.includes('.egd-side-dock-open.egd-side-dock-left:not(.egd-side-dock-collapsed) #egd-first-entry-notice')));
  assert.ok(firstEntryRight && firstEntryLeft, 'W5-05b Side-Dock right & left lane centering declared for #egd-first-entry-notice');
  const boardNoticeStack = rules.filter((r) => r.selectors.some((s) => s.includes(':has(> #egd-first-entry-notice:not([hidden])) #egd-board-notice')));
  assert.ok(boardNoticeStack.length >= 2, 'W5-05b #egd-board-notice vertical stack clearance declared for Side-Dock and <=1180px narrow viewports');

  // W5-08a: Ontology list filter bar subtle divider between conflict and tense filter groups
  const filterDivider = rules.find((r) => r.media.length === 0 && r.selectors.some((s) => s.includes('ontology-human-filter-conflicts') && s.includes('ontology-human-slice-filter') && s.endsWith('::before')));
  assert.ok(filterDivider, 'W5-08a subtle vertical divider ::before rule declared');
  assert.equal(Object.fromEntries(filterDivider.declarations).background, 'var(--egdv-onto-outline-variant)');
});
