import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import {
  buildOntologyResourceNodes,
  projectResourceNodesIntoOntologyGraph,
} from '../helper/resource-utilization.mjs';
import * as BriefSchema from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

function makeNode(id, label, extra = {}) {
  return {
    id,
    label,
    type: 'world_subject',
    layer: 'virtual',
    summary: label,
    aliases: [],
    abbreviations: {},
    path: `ontology/concepts/${id}.md`,
    ontologyPath: `concepts/${id}.md`,
    relations: {},
    relationEdges: [],
    viewCells: [],
    subjectId: null,
    snapshotId: null,
    timeSlice: null,
    snapshotStatus: null,
    continuesFrom: null,
    rootRef: null,
    occurrences: [],
    referenceEdges: [],
    wikiLinks: [],
    body: `# ${label}`,
    ...extra,
  };
}

function makeFact(id, subjectId, value, extra = {}) {
  return {
    id,
    type: 'fact',
    layer: 'virtual',
    label: value,
    value,
    about: subjectId,
    subjectId,
    timeSlice: 'present',
    path: `ontology/facts/${id}.md`,
    ontologyPath: `facts/${id}.md`,
    body: value,
    aliases: [],
    relations: {},
    relationEdges: [],
    occurrences: [],
    referenceEdges: [],
    ...extra,
  };
}

function openFixtureStore(t, graph) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-onto-o7-'));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.importGraph(graph, { rawGraphJson: JSON.stringify(graph), sourceDocuments: [] });
  return store;
}

function makeFakeDomHarness({ width = 840 } = {}) {
  const makeFakeEl = (tag, opts = {}) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const clsSet = new Set(String(opts.class || '').split(/\s+/).filter(Boolean));
    let _text = opts.textContent || '';
    const elObj = {
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      dataset: { ...(opts.data || {}) },
      style: {},
      children,
      parentNode: null,
      ownerDocument: null,
      isConnected: true,
      hidden: false,
      disabled: false,
      clientWidth: width,
      scrollTop: 0,
      scrollLeft: 0,
      get textContent() {
        if (!children.length) return _text;
        return children.map((c) => (c.nodeType === 3 ? c.textContent : c.textContent)).join('');
      },
      set textContent(v) {
        _text = String(v ?? '');
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
      },
      value: opts.value || '',
      classList: {
        add: (...c) => c.forEach((x) => clsSet.add(x)),
        remove: (...c) => c.forEach((x) => clsSet.delete(x)),
        contains: (c) => clsSet.has(c),
      },
      get className() { return [...clsSet].join(' '); },
      set className(v) { clsSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((x) => clsSet.add(x)); },
      appendChild(child) {
        if (child == null || child === false) return child;
        if (typeof child === 'string' || typeof child === 'number') {
          children.push({ nodeType: 3, textContent: String(child), parentNode: elObj });
          return child;
        }
        child.parentNode = elObj;
        child.ownerDocument = elObj.ownerDocument;
        children.push(child);
        return child;
      },
      append(...nodes) { for (const n of nodes) this.appendChild(n); },
      replaceChildren(...nodes) { children.length = 0; for (const n of nodes) this.appendChild(n); },
      remove() {
        if (this.parentNode && Array.isArray(this.parentNode.children)) {
          const i = this.parentNode.children.indexOf(this);
          if (i >= 0) this.parentNode.children.splice(i, 1);
          this.parentNode = null;
        }
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'hidden') this.hidden = true; },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); if (k === 'hidden') this.hidden = false; },
      closest(sel) {
        let cur = elObj;
        const clsList = sel.split(',').map((s) => s.trim());
        while (cur) {
          for (const s of clsList) {
            if (s.startsWith('#') && cur.id === s.slice(1)) return cur;
            if (s.startsWith('.') && cur.classList?.contains?.(s.slice(1))) return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === elObj) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
        if (ev.type === 'click' && typeof elObj.onclick === 'function') elObj.onclick(ev);
        return true;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const matchOne = (node, s) => {
          if (!node || node.nodeType === 3) return false;
          const t = s.trim();
          const mTest = t.match(/^\[data-testid="([^"]+)"\]$/);
          if (mTest) return node.dataset?.testid === mTest[1];
          if (t.startsWith('.')) return node.classList?.contains?.(t.slice(1));
          return node.tagName?.toLowerCase() === t.toLowerCase();
        };
        const selectors = sel.split(',').map((s) => s.trim());
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (ch.nodeType === 3) continue;
            if (selectors.some((s) => {
              const tail = s.includes('>') ? s.split('>').pop().trim() : s;
              return matchOne(ch, tail);
            })) out.push(ch);
            walk(ch);
          }
        };
        walk(elObj);
        return out;
      },
      focus() { if (elObj.ownerDocument) elObj.ownerDocument.activeElement = elObj; },
    };
    return elObj;
  };

  const fakeDoc = {
    activeElement: null,
    createElement: (tag) => { const n = makeFakeEl(tag); n.ownerDocument = fakeDoc; return n; },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
    defaultView: { CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } },
  };

  const cardEl = makeFakeEl('div', {
    id: 'card-onto-o7',
    class: 'egd-canvas-card egd-ontology-card',
  });
  const cardBody = makeFakeEl('div', { class: 'egd-card-body' });
  const identitySlot = makeFakeEl('div');
  for (const n of [cardEl, cardBody, identitySlot]) n.ownerDocument = fakeDoc;
  cardEl.appendChild(cardBody);

  const el = (tag, props = {}, ...children) => {
    const node = fakeDoc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null) continue;
      if (k === 'class') node.className = v;
      else if (k === 'data' && v) Object.assign(node.dataset, v);
      else if (k === 'onclick') node.onclick = v;
      else if (k === 'onkeydown') node.onkeydown = v;
      else if (k === 'disabled') node.disabled = Boolean(v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'style' && v && typeof v === 'object') Object.assign(node.style, v);
      else if (typeof v === 'string') node.setAttribute(k, v);
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      node.appendChild(ch);
    }
    return node;
  };

  return { fakeDoc, cardEl, cardBody, identitySlot, el };
}

function clickEl(node) {
  assert.ok(node, 'target element must exist before clicking');
  node.dispatchEvent({
    type: 'click',
    target: node,
    currentTarget: node,
    stopPropagation() {},
    preventDefault() {},
  });
}

async function settled(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((r) => setTimeout(r, 8));
  }
}

function okJson(data, headers = {}) {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name) => {
        const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === String(name).toLowerCase());
        return hit ? hit[1] : null;
      },
    },
    json: async () => data,
  };
}

// ---- O7-01: Pure buildResourceTimelineModel & buildResourceTimelineVisualBrief ----

test('O7-01: buildResourceTimelineModel builds 3-band chronological stream with live machine/quota nodes, P4/P15 filtering, and schema-valid brief', () => {
  const nowMs = Date.parse('2026-12-10T10:00:00.000Z');
  const baseGraph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      makeNode('company-server', '회사 서버'),
      makeFact('f-srv-ram', 'company-server', '메모리는 64GB로 확정됨', {
        timeSlice: 'present',
        humanDecision: true,
        at: '2026-12-10T09:30:00.000Z',
      }),
      makeFact('f-srv-old', 'company-server', '예전에는 32GB였다', {
        timeSlice: 'past',
        at: '2026-12-08T09:00:00.000Z',
      }),
      makeFact('f-srv-plan', 'company-server', '다음 주 금요일 SSD 증설 예정', {
        timeSlice: 'future',
        time: '다음 주 금요일',
      }),
      makeFact('f-srv-secret', 'company-server', '비밀 비밀번호 절대 노출 금지', {
        timeSlice: 'present',
        prohibited: true,
        humanDecision: true,
      }),
      {
        id: 'goal-1',
        type: 'goal',
        subjectId: 'company-server',
        timeSlice: 'future',
        statement: '연말까지 무중단 배포 전환 완료',
        label: '연말까지 무중단 배포 전환 완료',
      },
    ],
    edges: [
      { id: 'e1', source: 'f-srv-ram', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-srv-old', target: 'company-server', relation: 'about' },
      { id: 'e3', source: 'f-srv-plan', target: 'company-server', relation: 'about' },
      { id: 'e4', source: 'f-srv-secret', target: 'company-server', relation: 'about' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      {
        changeId: 'chg-ram',
        kind: 'person_record',
        at: '2026-12-10T09:30:00.000Z',
        subjectId: 'company-server',
        added: [{ collection: 'nodes', key: 'f-srv-ram', record: {} }],
      },
    ],
  };

  // Mocked resource-machine-* & resource-quota-* graph (plus real projection format check below)
  const resourceGraph = {
    ...baseGraph,
    nodes: [
      ...baseGraph.nodes,
      {
        id: 'resource-machine-workstation',
        type: 'resource',
        label: '작업 맥북',
        layer: 'physical',
        timeSlice: 'present',
        observedAt: '2026-12-10T09:59:00.000Z',
        summary: '기기 상태 보통 · 저장 공간 여유 185GB · 전원 연결됨',
        metrics: { cpuPct: 24, memUsedRatio: 0.62, diskFreeGb: 185 },
        ephemeralResourceProjection: true,
      },
      {
        id: 'resource-quota-codex',
        type: 'resource',
        label: 'Codex 주간 한도',
        layer: 'virtual',
        timeSlice: 'future',
        summary: '남은 사용량 65% (사용 35%) · 주기 초기화 대상',
        resetsAt: '2026-12-10T12:30:00.000Z',
        capacity: { usedRatio: 0.35, remainingRatio: 0.65, resetsAt: '2026-12-10T12:30:00.000Z' },
        perishable: true,
        ephemeralResourceProjection: true,
      },
      {
        id: 'resource-quota-claude',
        type: 'resource',
        label: 'Claude 5시간 한도',
        layer: 'virtual',
        timeSlice: 'future',
        resetsAt: '2026-12-10T10:45:00.000Z',
        remainingPct: 28,
        perishable: true,
        ephemeralResourceProjection: true,
      },
    ],
  };

  const model = MapV2.buildResourceTimelineModel(baseGraph, { resourceGraph, nowMs });
  assert.equal(model.hasLiveResources, true);
  assert.equal(model.machineCount, 1);
  assert.equal(model.quotaResetCount, 2);
  assert.equal(model.bands.length, 3);

  const [bandPresent, bandUpcoming, bandRecent] = model.bands;
  assert.equal(bandPresent.id, 'present_physical');
  assert.equal(bandPresent.title, '현재 실물 상태');
  assert.equal(bandUpcoming.id, 'upcoming_resets_goals');
  assert.equal(bandUpcoming.title, '다가오는 초기화 · 목표');
  assert.equal(bandRecent.id, 'recent_memories');
  assert.equal(bandRecent.title, '최근 기록된 기억');

  // Band 1: live physical machine/system telemetry ONLY (zero duplicate memory fact cards from Band 3!)
  const machineItem = bandPresent.items.find((i) => i.kind === 'machine');
  assert.ok(machineItem, 'machine node appears in Band 1');
  assert.equal(machineItem.title, '작업 맥북');
  assert.match(machineItem.summary, /CPU 24%/);
  assert.match(machineItem.summary, /RAM 62%/);
  assert.match(machineItem.summary, /디스크 여유 185GB/);
  assert.equal(machineItem.detail, '기기 상태 보통 · 전원 연결됨', 'deduplicates 저장 공간 여유 when 디스크 여유 is already in summary');
  assert.equal(bandPresent.items.some((i) => i.kind === 'confirmed_fact'), false, 'zero duplicate confirmed fact cards in Band 1');
  assert.equal(model.confirmedFactCount, 1, 'still tracks confirmedFactCount on model');

  // Band 2: expiring quota resets sorted soonest first (no duplicated 남은 사용량) + future goal/schedule
  const quotaItems = bandUpcoming.items.filter((i) => i.kind === 'quota_reset');
  assert.equal(quotaItems.length, 2);
  assert.equal(quotaItems[0].id, 'resource-quota-claude', 'soonest reset (45m) comes first');
  assert.match(quotaItems[0].summary, /45분 후 초기화/);
  assert.match(quotaItems[0].summary, /남은 사용량 28%/);
  assert.equal(quotaItems[1].id, 'resource-quota-codex');
  assert.match(quotaItems[1].summary, /2시간 30분 후 초기화/);
  assert.match(quotaItems[1].summary, /남은 사용량 65%/);
  assert.equal(quotaItems[1].detail, undefined, 'deduplicates repeated 남은 사용량 / 주기 초기화 대상 in quota detail');
  assert.ok(bandUpcoming.items.some((i) => i.kind === 'future_goal' && i.title.includes('SSD 증설')), 'future schedule fact appears in Band 2');
  assert.ok(bandUpcoming.items.some((i) => i.kind === 'future_goal' && i.title.includes('무중단 배포')), 'future goal appears in Band 2');

  // Band 3: recent past/present recorded memories (including confirmed present fact, without duplicating into Band 1)
  assert.ok(bandRecent.items.some((i) => i.title.includes('64GB')));
  assert.ok(bandRecent.items.some((i) => i.title.includes('32GB')));

  // P4/P15 prohibition: zero trace anywhere in timeline or brief
  const serializedModel = JSON.stringify(model);
  assert.equal(serializedModel.includes('비밀번호'), false, 'prohibited fact never appears in timeline model');
  assert.doesNotMatch(serializedModel, /\u2014|1급 시민|백로그|\bAgent\b/);

  // Visual Brief v2 schema validation (0 errors, 0 warnings)
  const brief = MapV2.buildResourceTimelineVisualBrief(model, { nowMs });
  const checked = BriefSchema.validateVisualBrief(brief);
  assert.equal(checked.ok, true, `brief should be schema-valid: ${JSON.stringify(checked.errors)}`);
  assert.deepEqual(checked.warnings, [], `brief should have 0 warnings: ${JSON.stringify(checked.warnings)}`);
  assert.equal(JSON.stringify(brief).includes('비밀번호'), false);
  assert.doesNotMatch(JSON.stringify(brief), /\u2014|1급 시민|백로그|\bAgent\b/);
});

test('O7 paid credit dates stay visible without counting as resets, including standalone facts', async () => {
  const { extractBridgeQuotas } = await import('../helper/resource-utilization.mjs');
  const nowMs = Date.UTC(2026, 11, 12);
  const resetsAtMs = nowMs + 75 * 60 * 1000;
  const base = { nodes: [], edges: [] };
  const quotas = extractBridgeQuotas({ nowMs, localQuotas: [
    { engineId: 'paid', label: '유료 크레딧', isPaidCredit: true, usedRatio: 0.32, resetsAtMs },
    { engineId: 'sub', perishable: true, usedRatio: 0.1, resetsAtMs: resetsAtMs + 60 * 60000 },
  ] });
  const projection = buildOntologyResourceNodes({ nowMs, quotas });
  const resourceGraph = projectResourceNodesIntoOntologyGraph(base, projection.nodes);
  const fact = resourceGraph.nodes.find(n => n.isPaidCredit && n.predicate === 'resets_at');
  assert.equal(fact.perishable, false);
  const original = structuredClone(resourceGraph);
  const model = MapV2.buildResourceTimelineModel(base, { resourceGraph, nowMs });
  const [paid, sub] = model.bands[1].items;
  const standalone = MapV2.buildResourceTimelineModel(base, { resourceGraph: { nodes: [fact] }, nowMs });
  for (const item of [paid, standalone.bands[1].items[0]]) {
    assert.equal(item.perishable, false);
    assert.equal(item.resetsAt, fact.at);
    assert.equal(item.resetsAtMs, resetsAtMs);
    assert.equal(item.countdownText, '');
    assert.equal(item.badge, '만료 없음');
    assert.doesNotMatch([item.title, item.summary, item.detail].join(' '), /초기화/);
    assert.ok(item.summary.includes(fact.time));
  }
  assert.equal(paid.remainingPct, 68);
  assert.equal(model.quotaResetCount, 1);
  assert.equal(standalone.quotaResetCount, 0);
  assert.equal(sub.perishable, true);
  assert.equal(sub.countdownText, '2시간 15분 후 초기화');
  const unknown = { id: 'resource:quota:unknown', type: 'resource', resetsAt: fact.at };
  const legacy = MapV2.buildResourceTimelineModel(base, { resourceGraph: { nodes: [unknown] }, nowMs });
  assert.equal(legacy.bands[1].items[0].countdownText, '1시간 15분 후 초기화');
  assert.equal(legacy.bands[1].items[0].badge, '', 'the countdown right above already says it');
  const brief = MapV2.buildResourceTimelineVisualBrief(model, { nowMs });
  assert.equal(BriefSchema.validateVisualBrief(brief).ok, true);
  assert.ok(brief.blocks[0].badges.includes('초기화 예정 1건'));
  assert.deepEqual(resourceGraph, original);
});

test('O7 current reset facts and persisted quotas sharing the same ID do not mix paid and subscription guidance', () => {
  const nowMs = Date.UTC(2026, 11, 12);
  const base = { nodes: [], edges: [] };
  const project = (isPaidCredit, graph = base) => projectResourceNodesIntoOntologyGraph(graph,
    buildOntologyResourceNodes({ nowMs, quotas: [{ engineId: 'shared', label: '내 한도', usedRatio: 0.32,
      resetsAtMs: nowMs + 75 * 60000, isPaidCredit, perishable: !isPaidCredit }] }).nodes);
  for (const paid of [false, true]) {
    const prior = project(!paid).nodes.find(n => n.id === 'resource:quota:shared');
    const saved = { ...prior, ephemeralResourceProjection: false };
    const mixed = project(paid, { ...base, nodes: [saved] });
    const fact = mixed.nodes.find(n => n.subjectId === saved.id && n.predicate === 'resets_at');
    assert.equal(fact.isPaidCredit, paid);
    assert.equal(mixed.nodes.find(n => n.id === saved.id).isPaidCredit, !paid);
    const resourceGraph = { nodes: [saved, fact] };
    const original = structuredClone(resourceGraph);
    const model = MapV2.buildResourceTimelineModel(base, { resourceGraph, nowMs });
    const item = model.bands[1].items[0];
    assert.equal(model.quotaResetCount, paid ? 0 : 1);
    assert.equal(item.badge, paid ? '만료 없음' : '');
    assert.equal(item.resetsAt, fact.at);
    assert.equal(item.remainingPct, 68);
    assert.match(item.summary, paid ? /사용량 기준일/ : /1시간 15분 후 초기화/);
    assert.doesNotMatch([item.summary, item.detail].join(' '), paid ? /초기화/ : /만료 없음|기준일/);
    assert.deepEqual(resourceGraph, original);
  }
});

test('O7 changed paid reference dates cannot inherit stale numbers when current capacity is missing or unrelated', () => {
  const nowMs = Date.UTC(2026, 11, 12);
  const base = { nodes: [], edges: [] };
  const project = (paid, minutes, usedPct) => projectResourceNodesIntoOntologyGraph(base,
    buildOntologyResourceNodes({ nowMs, quotas: [{ engineId: 'shared', isPaidCredit: paid, perishable: !paid,
      usedPct, resetsAtMs: nowMs + minutes * 60000 }] }).nodes);
  const prior = project(false, 240, 92).nodes.find(n => n.id === 'resource:quota:shared');
  const saved = { ...prior, ephemeralResourceProjection: false, summary: prior.summary + ' · 보존할 메모' };
  const current = project(true, 75, 32);
  const reset = current.nodes.find(n => n.predicate === 'resets_at');
  const capacity = current.nodes.find(n => n.predicate === 'has_quota_capacity');
  for (const patch of [null, { subjectId: 'other' }, { ephemeralResourceProjection: false },
    { isPaidCredit: false }, { value: '남은 사용량 68% 추정' }, { value: '남은 사용량 101% (사용 0%) · 만료 없음' }]) {
    const nodes = patch ? [saved, reset, { ...capacity, ...patch }] : [saved, reset];
    const opts = { nowMs, resourceGraph: { nodes } };
    const timeline = MapV2.buildResourceTimelineModel(base, opts);
    const item = timeline.bands[1].items[0];
    const graph = MapV2.buildOntologyVisualGraphModel(base, opts).nodes.find(n => n.id === saved.id);
    assert.equal(timeline.quotaResetCount, 0);
    assert.equal(graph.resetsAt, reset.at);
    assert.equal(item.resetsAt, reset.at);
    assert.equal(graph.remainingPct, null);
    assert.equal(item.remainingPct, null);
    assert.equal(item.detail, '보존할 메모');
    assert.equal(graph.liveDetail, '보존할 메모');
    assert.doesNotMatch([item.summary, graph.liveStatus, graph.subLabel].join(' '), /%|초기화/);
    assert.doesNotMatch(JSON.stringify(MapV2.buildResourceTimelineVisualBrief(timeline, { nowMs })), /8%|92%/);
  }
});

test('O7 projected reset without a capacity fact uses only an explicit remaining amount, never inferred from stale usage', () => {
  const nowMs = Date.UTC(2026, 11, 12);
  const base = { nodes: [], edges: [] };
  const project = (paid, minutes, usedPct) => projectResourceNodesIntoOntologyGraph(base,
    buildOntologyResourceNodes({ nowMs, quotas: [{ engineId: 'shared', isPaidCredit: paid, perishable: !paid,
      usedPct, resetsAtMs: nowMs + minutes * 60000 }] }).nodes);
  for (const paid of [true, false]) for (const minutes of [75, 240]) {
    const old = project(!paid, minutes, 92).nodes.find(n => n.id === 'resource:quota:shared');
    const saved = { ...old, ephemeralResourceProjection: false, capacity: { ...old.capacity, remainingRatio: undefined } };
    const fact = project(paid, 75, 32).nodes.find(n => n.predicate === 'resets_at');
    const opts = { nowMs, resourceGraph: { nodes: [saved, fact] } };
    const item = MapV2.buildResourceTimelineModel(base, opts).bands[1].items[0];
    const graph = MapV2.buildOntologyVisualGraphModel(base, opts).nodes.find(n => n.id === saved.id);
    assert.equal(item.remainingPct, paid ? null : 68);
    assert.equal(graph.remainingPct, item.remainingPct);
    assert.equal(graph.liveStatus, item.summary);
    assert.equal(item.detail, undefined);
    assert.equal(item.resetsAt, fact.at);
  }
});

test('O7 incomplete projected resets never inherit a saved date, balance or generated detail', () => {
  const nowMs = Date.UTC(2026, 11, 12);
  const base = { nodes: [], edges: [] };
  const project = (paid, minutes, remainingPct) => projectResourceNodesIntoOntologyGraph(base,
    buildOntologyResourceNodes({ nowMs, quotas: [{ engineId: 'shared', isPaidCredit: paid, perishable: !paid,
      remainingPct, resetsAtMs: nowMs + minutes * 60000 }] }).nodes);
  for (const paid of [true, false]) {
    const prior = project(!paid, 240, 8).nodes.find(n => n.id === 'resource:quota:shared');
    const saved = { ...prior, ephemeralResourceProjection: false, summary: prior.summary + ' · 보존할 메모' };
    const current = project(paid, 75, 68);
    const reset = current.nodes.find(n => n.predicate === 'resets_at');
    const capacity = current.nodes.find(n => n.predicate === 'has_quota_capacity');
    for (const at of ['2026-12-12T01:15:00.000Z', '2026-12-12T10:15:00+09:00']) {
      const resourceGraph = { nodes: [saved, { ...reset, at }, capacity] };
      const item = MapV2.buildResourceTimelineModel(base, { nowMs, resourceGraph }).bands[1].items[0];
      assert.equal(item.resetsAt, at);
      assert.equal(item.resetsAtMs, nowMs + 75 * 60000);
      assert.equal(item.remainingPct, 68);
    }
    const unknownDates = [undefined, null, '', 'not-known', '0', '2026', '2026-12-12', '2026-02-30T01:15:00.000Z'];
    for (const at of unknownDates) for (const withReading of [false, true]) {
      const incomplete = { ...reset, at, time: undefined, value: undefined, summary: undefined,
        body: undefined, displayFact: undefined };
      const resourceGraph = { nodes: withReading ? [capacity, saved, incomplete] : [saved, incomplete] };
      const original = structuredClone(resourceGraph);
      const model = MapV2.buildResourceTimelineModel(base, { nowMs, resourceGraph });
      const item = model.bands[1].items.find(n => n.id === saved.id);
      assert.equal(item.resetsAt, null);
      assert.equal(item.resetsAtMs, Number.MAX_SAFE_INTEGER);
      assert.equal(item.remainingPct, withReading ? 68 : null);
      assert.equal(item.countdownText, '');
      assert.equal(item.perishable, !paid);
      assert.equal(item.badge, paid ? '만료 없음' : '');
      assert.match(item.summary, /미상/);
      assert.equal(item.detail, '보존할 메모');
      const brief = MapV2.buildResourceTimelineVisualBrief(model, { nowMs });
      assert.equal(BriefSchema.validateVisualBrief(brief).ok, true);
      assert.doesNotMatch(JSON.stringify(brief), /(?:^|\D)8%|92%|4시간|04:00|Invalid Date|NaN/);
      assert.deepEqual(resourceGraph, original);
    }
  }
});

// ---- O7-02: 5th Pill "실물 · 시간축" UI + onLoadResourceTimeline + [현황 브리프] / [브리프로 요약] ----

test('O7-02: Human Map renders 5th pill 실물 · 시간축 alongside 전체/과거/현재/미래, calls onLoadResourceTimeline, and wires [현황 브리프] & [브리프로 요약]', async (t) => {
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
  const baseGraph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      makeNode('company-server', '회사 서버'),
      makeFact('f-past', 'company-server', '작년엔 32GB 서버를 썼다', { timeSlice: 'past' }),
      makeFact('f-present', 'company-server', '현재 RAM 64GB 운영 중이다', { timeSlice: 'present', humanDecision: true }),
      makeFact('f-future', 'company-server', '내달 GPU 노드 추가 예정', { timeSlice: 'future', time: '내달' }),
    ],
    edges: [
      { id: 'e1', source: 'f-past', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-present', target: 'company-server', relation: 'about' },
      { id: 'e3', source: 'f-future', target: 'company-server', relation: 'about' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [
      { changeId: 'chg-pres', kind: 'person_record', at: '2026-12-10T09:00:00.000Z', subjectId: 'company-server', added: [{ collection: 'nodes', key: 'f-present', record: {} }] },
    ],
  };

  let loaderCalls = 0;
  const resourceBriefCalls = [];
  const mountWith = async ({ withResourceBrief = true, withVisualBrief = false } = {}) => {
    const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 860 });
    const oldFetch = globalThis.fetch;
    const oldDoc = globalThis.document;
    const cleanups = [];
    globalThis.document = fakeDoc;
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('egdesk-ontology-binding.json')) {
        return okJson({ version: 1, profileId: binding.profileId, token: binding.token });
      }
      return okJson(baseGraph, { 'X-EGDesk-Ontology-Profile': binding.profileId });
    };
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
      allocCardSeq: () => 1,
      bridgeUrl: (u) => u,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      onOpenVisualBrief: withVisualBrief ? (payload) => resourceBriefCalls.push({ kind: 'visual', payload }) : undefined,
      onLoadResourceTimeline: async () => {
        loaderCalls += 1;
        return {
          ...baseGraph,
          nodes: [
            ...baseGraph.nodes,
            {
              id: 'resource-machine-local',
              type: 'resource',
              label: '개발 맥북 프로',
              layer: 'physical',
              timeSlice: 'present',
              metrics: { cpuPct: 19, memUsedRatio: 0.55, diskFreeGb: 240 },
              ephemeralResourceProjection: true,
            },
            {
              id: 'resource-quota-codex',
              type: 'resource',
              label: 'Codex 주간 사용량',
              layer: 'virtual',
              timeSlice: 'future',
              resetsAt: new Date(Date.now() + 90 * 60 * 1000).toISOString(),
              capacity: { usedRatio: 0.4, remainingRatio: 0.6 },
              perishable: true,
              ephemeralResourceProjection: true,
            },
          ],
        };
      },
      onOpenResourceBrief: withResourceBrief ? (payload, model) => resourceBriefCalls.push({ kind: 'resource', payload, model }) : undefined,
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        mapV2On: () => true,
        humanMapOn: () => true,
        worldLoopOn: () => true,
        designOn: () => true,
      },
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 860, height: 600 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({ kind: 'ontology-map' }),
      spawnDeskWindowShell: () => ({
        root: cardEl,
        slots: { identity: identitySlot, content: cardBody },
        onResize() {},
        registerCleanup: (fn) => cleanups.push(fn),
      }),
      svgEl: el,
      syncOntologyPresentationState() {},
    });
    zone.spawnOntologyMapCard();
    await settled();
    return {
      cardBody,
      cleanup: () => {
        for (const fn of cleanups) try { fn(); } catch {}
        globalThis.fetch = oldFetch;
        globalThis.document = oldDoc;
      },
    };
  };

  // 1. With onOpenResourceBrief -> renders [현황 브리프]
  const m1 = await mountWith({ withResourceBrief: true, withVisualBrief: true });
  t.after(m1.cleanup);

  // Exact 4 time-slice buttons + 5th 실물 · 시간축 button right alongside
  const sliceBtns = m1.cardBody.querySelectorAll('[data-testid="ontology-human-slice-filter"]');
  assert.equal(sliceBtns.length, 4, 'preserves exact 4 전체/과거/현재/미래 slice buttons');
  const rtToggle = m1.cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]');
  assert.ok(rtToggle, 'renders 5th pill 실물 · 시간축');
  assert.equal(rtToggle.tagName, 'BUTTON');
  assert.equal(rtToggle.textContent, '실물 · 시간축');
  assert.equal(rtToggle.getAttribute('aria-pressed'), 'false');

  const humanRootBefore = m1.cardBody.querySelector('[data-testid="ontology-human-map"]');
  assert.equal(humanRootBefore.getAttribute('data-resource-timeline-active'), null, 'data-resource-timeline-active omitted before activation');
  assert.equal(humanRootBefore.dataset.resourceTimelineActive, undefined);

  // Activate 실물 · 시간축
  clickEl(rtToggle);
  await settled();
  assert.equal(loaderCalls, 1, 'calls onLoadResourceTimeline once on activation');

  const rtRoot = m1.cardBody.querySelector('[data-testid="ontology-resource-timeline"]');
  assert.ok(rtRoot, 'renders unified 3-band stream container');
  assert.equal(rtRoot.dataset.hasLiveResources, 'true');

  const humanRoot = m1.cardBody.querySelector('[data-testid="ontology-human-map"]');
  assert.equal(humanRoot.getAttribute('data-resource-timeline-active'), 'true', 'sets data-resource-timeline-active="true" on .egd-ontology-human');
  assert.equal(humanRoot.dataset.resourceTimelineActive, 'true');
  const activeTopicTabsDuringRt = m1.cardBody
    .querySelectorAll('[data-testid="ontology-human-topic"]')
    .filter((btn) => btn.getAttribute('aria-selected') === 'true' || btn.classList.contains('egd-ontology-human-topic-active'));
  assert.equal(activeTopicTabsDuringRt.length, 0, 'clears active topic highlight while global 실물 · 시간축 is active');

  const bands = m1.cardBody.querySelectorAll('[data-testid="ontology-resource-timeline-band"]');
  assert.equal(bands.length, 3);
  assert.deepEqual(
    bands.map((b) => b.querySelector('[data-testid="ontology-resource-timeline-band-title"]').textContent),
    ['현재 실물 상태', '다가오는 초기화 · 목표', '최근 기록된 기억'],
  );
  assert.match(bands[0].textContent, /개발 맥북 프로/);
  assert.match(bands[0].textContent, /CPU 19% · RAM 55% · 디스크 여유 240GB/);
  assert.doesNotMatch(bands[0].textContent, /현재 RAM 64GB 운영 중이다/, 'Band 1 does not duplicate Band 3 confirmed memory cards');
  assert.match(bands[1].textContent, /Codex 주간 사용량/);
  assert.match(bands[1].textContent, /후 초기화/);
  assert.match(bands[1].textContent, /내달 GPU 노드 추가 예정/);
  assert.match(bands[2].textContent, /현재 RAM 64GB 운영 중이다/);
  assert.match(bands[2].textContent, /작년엔 32GB 서버를 썼다/);

  // Zero <form>, <textarea>, or <select> inside .egd-ontology-human
  assert.equal(humanRoot.querySelectorAll('form, textarea, select').length, 0, 'zero forms/selects inside .egd-ontology-human');

  // Click [현황 브리프] button
  const briefBtn = m1.cardBody.querySelector('[data-testid="ontology-resource-timeline-brief"]');
  assert.ok(briefBtn, 'renders [현황 브리프] when onOpenResourceBrief is provided');
  assert.equal(briefBtn.textContent, '현황 브리프');
  // The style puts this button on the line of the first part, and finds it by this order.
  const timelineHead = m1.cardBody.querySelector('[data-testid="ontology-resource-timeline-head"]');
  const afterHead = timelineHead.parentNode.children[timelineHead.parentNode.children.indexOf(timelineHead) + 1];
  assert.equal(afterHead.dataset.testid, 'ontology-resource-timeline');
  clickEl(briefBtn);
  assert.equal(resourceBriefCalls.length, 1);
  assert.equal(resourceBriefCalls[0].kind, 'resource');
  assert.equal(BriefSchema.validateVisualBrief(resourceBriefCalls[0].payload).ok, true);

  // Clicking a memory entry in Band 3 jumps straight back to that subject/fact in Human Map and clears data-resource-timeline-active
  const factJumpItem = m1.cardBody
    .querySelectorAll('[data-testid="ontology-resource-timeline-item"]')
    .find((n) => n.dataset.kind === 'recent_fact');
  assert.ok(factJumpItem);
  clickEl(factJumpItem);
  assert.equal(m1.cardBody.querySelector('[data-testid="ontology-resource-timeline"]'), null, 'exits timeline view on memory click');
  assert.equal(m1.cardBody.querySelector('[data-testid="ontology-human-map"]').getAttribute('data-resource-timeline-active'), null, 'removes data-resource-timeline-active after exiting timeline');
  assert.equal(m1.cardBody.querySelector('[data-testid="ontology-human-topic-title"]')?.textContent, '회사 서버');

  // 2. Without onOpenResourceBrief, with onOpenVisualBrief -> renders [브리프로 요약]
  const m2 = await mountWith({ withResourceBrief: false, withVisualBrief: true });
  t.after(m2.cleanup);
  clickEl(m2.cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  await settled();
  const fallbackBriefBtn = m2.cardBody.querySelector('[data-testid="ontology-resource-timeline-brief"]');
  assert.ok(fallbackBriefBtn, 'falls back to [브리프로 요약] when onOpenVisualBrief is wired');
  assert.equal(fallbackBriefBtn.textContent, '브리프로 요약');
  clickEl(fallbackBriefBtn);
  assert.equal(resourceBriefCalls.length, 2);
  assert.equal(resourceBriefCalls[1].kind, 'visual');

  // 3. Without either brief callback -> omits brief button cleanly
  const m3 = await mountWith({ withResourceBrief: false, withVisualBrief: false });
  t.after(m3.cleanup);
  clickEl(m3.cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  await settled();
  assert.equal(m3.cardBody.querySelector('[data-testid="ontology-resource-timeline-brief"]'), null, 'omits brief button when no callback is provided');
});

// ---- O7-03: Real GET /ontology/graph?includeResources=1 wiring + Offline Fallback ----

test('O7-03: default 실물 · 시간축 loader fetches GET /ontology/graph?includeResources=1 and gracefully falls back when offline', async (t) => {
  const store = openFixtureStore(t, {
    schemaVersion: 3,
    nodes: [makeNode('company-server', '회사 서버')],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  });
  store.recordPersonFact({ subjectId: 'company-server', factText: 'SSH 포트는 2222번이다' });

  const binding = { profileId: 'c'.repeat(64), token: 'd'.repeat(64) };
  const requestedUrls = [];
  let offlineMode = false;

  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 820 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = fakeDoc;
  globalThis.fetch = async (urlStr, init = {}) => {
    requestedUrls.push(String(urlStr));
    if (String(urlStr).endsWith('egdesk-ontology-binding.json')) {
      return okJson({ version: 1, profileId: binding.profileId, token: binding.token });
    }
    if (offlineMode && String(urlStr).includes('includeResources=1')) {
      throw new Error('ECONNREFUSED');
    }
    const parsed = new URL(String(urlStr));
    const req = Readable.from([]);
    req.method = (init.method || 'GET').toUpperCase();
    req.url = parsed.pathname + parsed.search;
    req.headers = {
      host: parsed.host,
      ...Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
    };
    req.socket = { remoteAddress: '127.0.0.1' };
    let out = null;
    await handleOntologyHttp(req, parsed, {
      binding,
      store,
      runtime: {},
      port: 39218,
      windowLog: () => true,
      mapV2: () => true,
      readResourceNodes: async () => buildOntologyResourceNodes({
        telemetry: { cpuPct: 31, memUsedRatio: 0.71, diskFreeGb: 95, batteryPct: 82 },
        quotas: [
          {
            engineId: 'codex',
            label: 'Codex 주간 한도',
            usedRatio: 0.25,
            perishable: true,
            resetsAtMs: Date.now() + 3 * 60 * 60 * 1000,
          },
        ],
      }),
      send: (status, data, headers) => { out = { status, data, headers: headers || {} }; },
    });
    return {
      ok: out.status >= 200 && out.status < 300,
      status: out.status,
      headers: {
        get: (name) => {
          const hit = Object.entries(out.headers).find(([k]) => k.toLowerCase() === String(name).toLowerCase());
          return hit ? hit[1] : null;
        },
      },
      json: async () => out.data,
    };
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    bridgeUrl: (u) => u,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 820, height: 600 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard({ humanMode: true });
  await settled();
  // List-mode (목록) default load must NOT request includeResources=1 until 실물 · 시간축 is activated
  assert.equal(requestedUrls.some((u) => u.includes('includeResources=1')), false);

  // Click 실물 · 시간축 -> calls GET /ontology/graph?includeResources=1
  clickEl(cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  await settled();
  assert.equal(requestedUrls.some((u) => u.endsWith('/ontology/graph?includeResources=1')), true, 'requests ?includeResources=1');

  const liveBands = cardBody.querySelectorAll('[data-testid="ontology-resource-timeline-band"]');
  assert.equal(liveBands.length, 3);
  assert.match(liveBands[0].textContent, /로컬 컴퓨터/);
  assert.match(liveBands[0].textContent, /CPU 31% · RAM 71% · 디스크 여유 95GB/);
  assert.doesNotMatch(liveBands[0].textContent, /저장 공간 여유/, 'deduplicates 저장 공간 여유 in live machine Band 1');
  assert.doesNotMatch(liveBands[0].textContent, /SSH 포트는 2222번이다/, 'zero duplicate fact cards in Band 1');
  assert.match(liveBands[1].textContent, /Codex 주간 한도/);
  assert.match(liveBands[1].textContent, /후 초기화/);
  assert.equal((liveBands[1].textContent.match(/남은 사용량 75%/g) || []).length, 1, '남은 사용량 appears once in Band 2 quota card');
  assert.match(liveBands[2].textContent, /SSH 포트는 2222번이다/);

  // Now verify offline fallback on a fresh mount without ephemeral nodes -> calm offline note + stored facts intact
  offlineMode = true;
  const { fakeDoc: doc2, cardEl: card2, cardBody: body2, identitySlot: id2, el: el2 } = makeFakeDomHarness({ width: 820 });
  globalThis.document = doc2;
  const zone2 = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 2,
    bridgeUrl: (u) => u,
    el: el2,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
    },
    raiseCardZ: () => 2,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 820, height: 600 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-offline' }),
    spawnDeskWindowShell: () => ({
      root: card2,
      slots: { identity: id2, content: body2 },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el2,
    syncOntologyPresentationState() {},
  });
  zone2.spawnOntologyMapCard();
  await settled();
  clickEl(body2.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  await settled();

  const offlineNote = body2.querySelector('[data-testid="ontology-resource-timeline-offline"]');
  assert.ok(offlineNote, 'shows calm offline fallback note when bridge resource fetch fails');
  assert.equal(offlineNote.textContent, MapV2.ONTOLOGY_AGENCY_TEXT.resourceTimelineOfflineNote);
  assert.match(body2.querySelector('[data-testid="ontology-resource-timeline"]').textContent, /SSH 포트는 2222번이다/);

  // And when ephemeral resource nodes already live in the initial graph while onLoadResourceTimeline rejects,
  // they remain cleanly rendered without showing an empty offline note!
  const embeddedGraph = projectResourceNodesIntoOntologyGraph(
    { ...store.readGraph(), mapV2: true, windowLog: true },
    buildOntologyResourceNodes({
      telemetry: { cpuPct: 14, memUsedRatio: 0.42, diskFreeGb: 310 },
      quotas: [{ engineId: 'claude', label: 'Claude 사용량', usedRatio: 0.3, perishable: true, resetsAtMs: Date.now() + 2 * 60 * 60 * 1000 }],
    }),
  );
  const { fakeDoc: doc3, cardEl: card3, cardBody: body3, identitySlot: id3, el: el3 } = makeFakeDomHarness({ width: 820 });
  globalThis.document = doc3;
  globalThis.fetch = async (urlStr) => (String(urlStr).endsWith('egdesk-ontology-binding.json')
    ? okJson({ version: 1, profileId: binding.profileId, token: binding.token })
    : okJson(embeddedGraph, { 'X-EGDesk-Ontology-Profile': binding.profileId }));
  const zone3 = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 3,
    bridgeUrl: (u) => u,
    el: el3,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    onLoadResourceTimeline: async () => { throw new Error('offline'); },
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
    },
    raiseCardZ: () => 3,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 820, height: 600 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-embedded' }),
    spawnDeskWindowShell: () => ({
      root: card3,
      slots: { identity: id3, content: body3 },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el3,
    syncOntologyPresentationState() {},
  });
  zone3.spawnOntologyMapCard();
  await settled();
  clickEl(body3.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  await settled();
  assert.equal(body3.querySelector('[data-testid="ontology-resource-timeline-offline"]'), null);
  assert.match(body3.querySelector('[data-testid="ontology-resource-timeline"]').textContent, /CPU 14% · RAM 42% · 디스크 여유 310GB/);
  assert.match(body3.querySelector('[data-testid="ontology-resource-timeline"]').textContent, /Claude 사용량/);
});

// ---- O7-04: Proactive Cleanup Candidate Jump Pill (정리 후보 N건) -> Lands Directly on [합치기] ----

test('O7-04: 정리 후보 N건 pill appears next to stats row, jumps directly to first merge candidate banner, and updates live across merge & undo', async (t) => {
  const store = openFixtureStore(t, {
    schemaVersion: 3,
    nodes: [
      makeNode('pay-sys', '결제 시스템'),
      makeNode('company-server', '회사 서버'),
      makeNode('company-server-dup', '회사서버'),
      makeNode('orion-qa', '오리온-QA'),
      makeNode('orion-qa-dup', '오리온 QA'),
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  });
  // Record facts so pay-sys is the most recently updated topic (focused first!) while company-server & orion-qa have duplicates
  store.recordPersonFact({ subjectId: 'company-server', factText: 'GPU는 RTX 4090이다' });
  store.recordPersonFact({ subjectId: 'company-server-dup', factText: 'SSH 포트는 2222번이다' });
  store.recordPersonFact({ subjectId: 'orion-qa', factText: '배포는 목요일이다' });
  store.recordPersonFact({ subjectId: 'orion-qa-dup', factText: '테스트 계정은 QA-01이다' });
  store.recordPersonFact({ subjectId: 'pay-sys', factText: '결제 점검은 일요일 새벽 2시다' });

  // Pure model contract check (overviewSummary keeps exact 4 keys!)
  const wlm = MapV2.buildOntologyWorldLoopModel({ ...store.readGraph(), mapV2: true, windowLog: true }, {});
  assert.deepEqual(Object.keys(wlm.overviewSummary).sort(), ['conflictCount', 'factCount', 'label', 'subjectCount']);
  assert.equal(wlm.duplicateCandidateCount, 2);
  assert.ok(wlm.firstDuplicateSubjectId);

  const binding = { profileId: 'e'.repeat(64), token: 'f'.repeat(64) };
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 860 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = fakeDoc;
  globalThis.fetch = async (urlStr, init = {}) => {
    if (String(urlStr).endsWith('egdesk-ontology-binding.json')) {
      return okJson({ version: 1, profileId: binding.profileId, token: binding.token });
    }
    const parsed = new URL(String(urlStr));
    const bodyBuf = typeof init.body === 'string' && init.body ? [Buffer.from(init.body, 'utf8')] : [];
    const req = Readable.from(bodyBuf);
    req.method = (init.method || 'GET').toUpperCase();
    req.url = parsed.pathname + parsed.search;
    req.headers = {
      host: parsed.host,
      ...Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
    };
    req.socket = { remoteAddress: '127.0.0.1' };
    let out = null;
    await handleOntologyHttp(req, parsed, {
      binding,
      store,
      runtime: {},
      port: 39218,
      windowLog: () => true,
      mapV2: () => true,
      send: (status, data, headers) => { out = { status, data, headers: headers || {} }; },
    });
    return {
      ok: out.status >= 200 && out.status < 300,
      status: out.status,
      headers: {
        get: (name) => {
          const hit = Object.entries(out.headers).find(([k]) => k.toLowerCase() === String(name).toLowerCase());
          return hit ? hit[1] : null;
        },
      },
      json: async () => out.data,
    };
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    bridgeUrl: (u) => u,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 860, height: 600 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await settled();

  // Initially focused on '결제 시스템' (no merge banner yet), stats row shows '5개 주제 · 5개 사실' + '정리 후보 2건'
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-topic-title"]')?.textContent, '결제 시스템');
  assert.equal(cardBody.querySelector('[data-testid="ontology-merge-suggestion"]'), null);
  const summaryEl = cardBody.querySelector('[data-testid="ontology-human-summary"]');
  const dupJumpBtn = cardBody.querySelector('[data-testid="ontology-human-duplicate-jump"]');
  assert.ok(summaryEl && dupJumpBtn, 'summary and 정리 후보 N건 pill both render in stats bar');
  assert.equal(dupJumpBtn.textContent, '정리 후보 2건');
  assert.equal(dupJumpBtn.dataset.count, '2');

  // Verify clicking 정리 후보 2건 even while inside 실물 · 시간축 jumps directly to the first duplicate subject's [합치기] banner!
  clickEl(cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  await settled();
  assert.ok(cardBody.querySelector('[data-testid="ontology-resource-timeline"]'));

  clickEl(cardBody.querySelector('[data-testid="ontology-human-duplicate-jump"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-resource-timeline"]'), null);
  const mergeBanner1 = cardBody.querySelector('[data-testid="ontology-merge-suggestion"]');
  assert.ok(mergeBanner1, 'landing subject immediately shows [합치기] suggestion banner');

  // Click [합치기] for first duplicate pair -> count drops from 2 -> 1
  clickEl(cardBody.querySelector('[data-testid="ontology-merge-subject-btn"]'));
  await settled();
  const dupJumpAfter1 = cardBody.querySelector('[data-testid="ontology-human-duplicate-jump"]');
  assert.ok(dupJumpAfter1, 'pill remains for remaining 1 duplicate pair');
  assert.equal(dupJumpAfter1.textContent, '정리 후보 1건');

  // Jump to second duplicate pair and merge -> count drops to 0 and pill hides cleanly
  clickEl(dupJumpAfter1);
  assert.ok(cardBody.querySelector('[data-testid="ontology-merge-suggestion"]'));
  clickEl(cardBody.querySelector('[data-testid="ontology-merge-subject-btn"]'));
  await settled();
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-duplicate-jump"]'), null, 'pill hides when 0 cleanup candidates remain');

  // Undo last merge -> 정리 후보 1건 reappears cleanly!
  const undoBtn = cardBody.querySelector('[data-testid="ontology-human-banner-undo"]');
  assert.ok(undoBtn);
  clickEl(undoBtn);
  await settled();
  const dupJumpAfterUndo = cardBody.querySelector('[data-testid="ontology-human-duplicate-jump"]');
  assert.ok(dupJumpAfterUndo);
  assert.equal(dupJumpAfterUndo.textContent, '정리 후보 1건');
});

// ---- O7-05: Pinned Contracts & Plain-Korean Hygiene Guard ----

test('O7-05: pinned 18-key ONTOLOGY_WORLD_LOOP_COPY contract and zero dev-jargon / zero em-dash across O7 copy', () => {
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
  const o7Keys = [
    'duplicateJumpPill',
    'duplicateJumpHint',
    'resourceTimelinePill',
    'resourceTimelinePillHint',
    'resourceTimelineTitle',
    'resourceTimelineSubtitle',
    'resourceTimelineLoading',
    'resourceTimelineOfflineNote',
    'resourceTimelineEmptyBand',
    'resourceTimelineBriefBtn',
    'resourceTimelineBriefHint',
    'resourceTimelineBandPresent',
    'resourceTimelineBandUpcoming',
    'resourceTimelineBandRecent',
    'resourceTimelineMachineDefaultLabel',
    'resourceTimelineQuotaDefaultLabel',
    'resourceTimelineRemainingPct',
    'resourceTimelinePerishableBadge',
    'resourceTimelineResetImminent',
    'resourceTimelineLiveBadge',
    'resourceTimelineGoalBadge',
    'resourceTimelineBriefTitle',
    'resourceTimelineBriefEyebrow',
    'resourceTimelineBriefTag',
  ];
  for (const key of o7Keys) {
    const val = MapV2.ONTOLOGY_AGENCY_TEXT[key];
    const sample = typeof val === 'function' ? val(2) : val;
    assert.equal(typeof sample, 'string', `${key} must resolve to string`);
    assert.ok(sample.length > 0, `${key} must be non-empty`);
    assert.doesNotMatch(sample, /\u2014|1급 시민|백로그|\bAgent\b/, `${key} must be jargon-free and em-dash-free`);
  }
});

test('O7-06: Band 2 goal cards display actual goal label & distinct summary (attached & standalone) and omit bare subject-repeating future snapshots', async (t) => {
  const nowMs = Date.parse('2026-12-10T10:00:00.000Z');
  const graph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      makeNode('company-server', '회사 서버'),
      {
        id: 'snapshot.company_server.future',
        type: 'composite_snapshot',
        label: '회사 서버 · 미래',
        timeSlice: 'future',
        subjectId: 'company-server',
        summary: 'Planned future composition of the same company-server subject',
      },
      {
        id: 'goal-server-release',
        type: 'goal',
        subjectId: null,
        layer: 'virtual',
        timeSlice: 'future',
        label: '회사 서버 22시 배포 최종 점검',
        summary: '회사 서버 정기 배포 전 포트 5432 헬스체크 및 백업 일정 점검 목표',
        body: '# 회사 서버 22시 배포 최종 점검\n\n회사 서버 정기 배포 전 포트 5432 헬스체크 및 백업 일정 점검 목표',
      },
      {
        id: 'goal-attached',
        type: 'goal',
        subjectId: 'company-server',
        layer: 'virtual',
        timeSlice: 'future',
        label: '자동 백업 복구 훈련',
        summary: '분기별 백업 스냅샷 복구 절차 검증',
        body: '# 자동 백업 복구 훈련\n\n분기별 백업 스냅샷 복구 절차 검증',
      },
    ],
    edges: [],
    snapshots: [
      {
        id: 'snapshot.company_server.future',
        subjectId: 'company-server',
        label: '회사 서버 · 미래',
        timeSlice: 'future',
      },
    ],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };

  const model = MapV2.buildResourceTimelineModel(graph, { nowMs });
  const bandUpcoming = model.bands.find((b) => b.id === 'upcoming_resets_goals');
  assert.ok(bandUpcoming, 'Band 2 exists');

  // Standalone goal appears with its actual label as title and distinct summary (not markdown body, not duplicated subject)
  const standalone = bandUpcoming.items.find((i) => i.id === 'goal-server-release');
  assert.ok(standalone, 'standalone goal node appears in Band 2');
  assert.equal(standalone.title, '회사 서버 22시 배포 최종 점검');
  assert.equal(standalone.summary, '회사 서버 정기 배포 전 포트 5432 헬스체크 및 백업 일정 점검 목표');
  assert.notEqual(standalone.title, standalone.summary);
  assert.doesNotMatch(standalone.title, /^#/);

  // Subject-attached goal also displays its actual label + distinct summary (prefixing subject when not already in summary)
  const attached = bandUpcoming.items.find((i) => i.id === 'goal-attached');
  assert.ok(attached, 'subject-attached goal node appears in Band 2');
  assert.equal(attached.title, '자동 백업 복구 훈련');
  assert.equal(attached.summary, '회사 서버 · 분기별 백업 스냅샷 복구 절차 검증');
  assert.notEqual(attached.title, attached.summary);

  // Bare structural future snapshot without planText/plannedTime does NOT emit duplicate 회사 서버 / 회사 서버 item
  assert.equal(
    bandUpcoming.items.some((i) => i.title === '회사 서버' && i.summary === '회사 서버'),
    false,
    'must never emit repeated subject/subject card in Band 2',
  );

  // Direct open via spawnOntologyMapCard({ openResourceTimeline: true }) opens directly on 실물 · 시간축
  // both when spawning fresh and when switching an already-open Human Map card.
  const binding = { profileId: 'c'.repeat(64), token: 'd'.repeat(64) };
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 860 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  let loaderCalls = 0;
  let openCard = null;
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) {
      return okJson({ version: 1, profileId: binding.profileId, token: binding.token });
    }
    return okJson(graph, { 'X-EGDesk-Ontology-Profile': binding.profileId });
  };
  t.after(() => {
    for (const fn of cleanups) { try { fn(); } catch {} }
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    bridgeUrl: (u) => u,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => openCard,
    onLoadResourceTimeline: async () => {
      loaderCalls += 1;
      return { nodes: [] };
    },
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 860, height: 600 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  openCard = zone.spawnOntologyMapCard({ openResourceTimeline: true });
  await settled();
  await settled();
  assert.ok(openCard);
  assert.equal(loaderCalls, 1, 'direct fresh openResourceTimeline triggers onLoadResourceTimeline once');
  const rtView = cardBody.querySelector('[data-testid="ontology-resource-timeline"]');
  assert.ok(rtView, 'direct open renders 실물 · 시간축 immediately');
  assert.ok(rtView.textContent.includes('회사 서버 22시 배포 최종 점검'), 'DOM renders seeded goal label in Band 2');
  assert.ok(rtView.textContent.includes('포트 5432 헬스체크'), 'DOM renders distinct goal summary in Band 2');

  // Toggle back to normal view, then re-invoke spawnOntologyMapCard({ openResourceTimeline: true }) on existing card
  clickEl(cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-resource-timeline"]'), null);
  zone.spawnOntologyMapCard({ openResourceTimeline: true });
  await settled();
  assert.equal(loaderCalls, 2, 're-opening existing card with openResourceTimeline loads timeline');
  assert.ok(cardBody.querySelector('[data-testid="ontology-resource-timeline"]'), 'existing card switches directly to 실물 · 시간축');
});
