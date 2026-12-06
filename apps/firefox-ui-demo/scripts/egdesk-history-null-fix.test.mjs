import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const BASE_OUTPUT_REV = '15a033e0';
const BASE_COMMIT_REV = 'e0311904';
const SURFACE_REL = 'overlay/JS/eg-desk-surface.uc.js';
const APP_URL = new URL('../', import.meta.url);
const CURRENT_SOURCE = readFileSync(new URL(SURFACE_REL, APP_URL), 'utf8');

const gitShow = (rev, rel = SURFACE_REL) => execFileSync(
  'git',
  ['show', `${rev}:apps/firefox-ui-demo/${rel}`],
  { cwd: APP_URL, encoding: 'utf8', maxBuffer: 16 << 20 },
);

function withGit(t, check) {
  try {
    return check();
  } catch (error) {
    if (error?.code !== 'EGUARD') throw error;
    t.skip('git blocked by test guard');
    return undefined;
  }
}

function extractTopLevelFunction(source, name) {
  const marker = `  function ${name}(`;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `function ${name} not found`);
  const end = source.indexOf('\n  }\n', start);
  assert.ok(end >= 0, `end of function ${name} not found`);
  return source.slice(start, end + 4);
}

// Minimal WHATWG-faithful DOM where replaceChildren converts non-Node values
// (including null and undefined) to Text nodes via String(arg).
function createHistoryDom() {
  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentNode = null;
    }
  }

  class FakeText extends FakeNode {
    constructor(data) {
      super(3);
      this.data = String(data);
    }
    get textContent() {
      return this.data;
    }
  }

  function toKebab(key) {
    return key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  }

  class FakeElement extends FakeNode {
    constructor(tagName) {
      super(1);
      this.tagName = String(tagName).toUpperCase();
      this.className = '';
      this.style = { cssText: '' };
      this.attributes = Object.create(null);
      this.listeners = Object.create(null);
      this.childNodes = [];
      this.focused = false;
      this.dataset = new Proxy(Object.create(null), {
        set: (target, prop, value) => {
          target[prop] = String(value);
          this.attributes[`data-${toKebab(String(prop))}`] = String(value);
          return true;
        },
        get: (target, prop) => target[prop],
      });
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name === 'class') this.className = String(value);
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    appendChild(node) {
      node.parentNode = this;
      this.childNodes.push(node);
      return node;
    }
    replaceChildren(...nodes) {
      this.childNodes = [];
      for (const item of nodes) {
        const node = item instanceof FakeNode ? item : new FakeText(String(item));
        node.parentNode = this;
        this.childNodes.push(node);
      }
    }
    get children() {
      return this.childNodes.filter((node) => node.nodeType === 1);
    }
    get textContent() {
      return this.childNodes.map((node) => node.textContent).join('');
    }
    focus() {
      this.focused = true;
      document.activeElement = this;
    }
    matches(selector) {
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        return this.className.split(/\s+/).filter(Boolean).includes(cls);
      }
      const attrMatch = /^\[([a-z0-9-]+)="([^"]*)"\]$/.exec(selector);
      if (attrMatch) {
        return this.attributes[attrMatch[1]] === attrMatch[2];
      }
      return false;
    }
    querySelector(selector) {
      for (const child of this.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child.matches(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }
  }

  const panel = new FakeElement('div');
  panel.setAttribute('id', 'egd-desk-history');

  const document = {
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(text),
    getElementById: (id) => (id === 'egd-desk-history' ? panel : null),
  };

  return { document, panel, FakeElement, FakeText };
}

function serializeNode(node) {
  if (node.nodeType === 3) return { type: 'text', value: node.data };
  return {
    type: 'element',
    tag: node.tagName,
    className: node.className,
    attributes: Object.fromEntries(Object.entries(node.attributes).sort(([a], [b]) => a.localeCompare(b))),
    children: node.childNodes.map(serializeNode),
  };
}

function collectTextNodes(node, out = []) {
  if (node.nodeType === 3) {
    out.push(node.data);
    return out;
  }
  for (const child of node.childNodes || []) collectTextNodes(child, out);
  return out;
}

function compileHistoryHarness(source, {
  deskHistory,
  earlierRecords = [],
  drawerReuse = false,
  overridePreviewView = null,
  overrideListView = null,
} = {}) {
  const dom = createHistoryDom();
  const code = [
    extractTopLevelFunction(source, 'el'),
    extractTopLevelFunction(source, 'deskHistoryListView'),
    extractTopLevelFunction(source, 'deskHistoryPreviewView'),
    extractTopLevelFunction(source, 'renderDeskHistoryPanel'),
    '({ renderDeskHistoryPanel })',
  ].join('\n');

  const context = {
    document: dom.document,
    deskHistory,
    RecoveryState,
    drawerReuseOn: () => drawerReuse,
    recoveryStore: () => ({ list: () => earlierRecords }),
    deskIcon: (name) => {
      const icon = dom.document.createElement('span');
      icon.className = `egd-icon egd-icon-${name}`;
      return icon;
    },
    closeDeskHistoryPanel() {},
    loadDeskHistoryPage() {},
    selectDeskHistoryRow() {},
    restoreDeskGeneration() {},
    mergeDeskGeneration() {},
    renderDeskRecoveryNotice() {},
  };

  let wrappedCode = code;
  if (overridePreviewView) {
    context.__overridePreviewView = overridePreviewView;
    wrappedCode = wrappedCode.replace(
      '({ renderDeskHistoryPanel })',
      'deskHistoryPreviewView = __overridePreviewView; ({ renderDeskHistoryPanel })',
    );
  }
  if (overrideListView) {
    context.__overrideListView = overrideListView;
    wrappedCode = wrappedCode.replace(
      '({ renderDeskHistoryPanel })',
      'deskHistoryListView = __overrideListView; ({ renderDeskHistoryPanel })',
    );
  }

  const { renderDeskHistoryPanel } = runInNewContext(wrappedCode, context);
  return { ...dom, renderDeskHistoryPanel };
}

function sampleRows() {
  return [
    {
      generation: 2,
      time: '12/06 09:20',
      reason: '자동 저장',
      current: true,
      counts: '카드 2개 · 도형 1개',
      boards: 'Board 1개',
      changes: '카드 1개 추가',
      note: '',
    },
    {
      generation: 1,
      time: '12/06 09:10',
      reason: '직접 저장',
      current: false,
      counts: '카드 1개 · 도형 1개',
      boards: 'Board 1개',
      changes: '',
      note: '초기 시점',
    },
  ];
}

function sampleRecord() {
  return {
    generation: 1,
    createdAt: Date.UTC(2026, 11, 6, 0, 10, 0),
    preview: {
      cardCount: 1,
      shapeCount: 1,
      kinds: 'Browser 1',
      boardsText: 'Board 주간 보고',
    },
  };
}

test('null and undefined conditions produce no null/undefined text nodes in #egd-desk-history', () => {
  for (const drawerReuse of [false, true]) {
    const h = compileHistoryHarness(CURRENT_SOURCE, {
      deskHistory: {
        rows: sampleRows(),
        page: { retention: null, hasMore: false },
        message: null,
        failed: false,
        selected: null,
        record: null,
        busy: false,
        confirming: false,
      },
      earlierRecords: [],
      drawerReuse,
    });

    h.renderDeskHistoryPanel();
    const directTextNodes = h.panel.childNodes.filter((n) => n.nodeType === 3);
    assert.deepEqual(directTextNodes, [], `drawerReuse=${drawerReuse}: no direct text nodes`);
    assert.ok(!h.panel.textContent.includes('null'), `drawerReuse=${drawerReuse}: no "null" in textContent`);
    assert.ok(!h.panel.textContent.includes('undefined'), `drawerReuse=${drawerReuse}: no "undefined" in textContent`);
    assert.deepEqual(
      h.panel.children.map((c) => c.className),
      ['egd-store-panel-head', 'egd-store-panel-copy', 'egd-store-list'],
    );

    // Re-render to cover drawerReuse node preservation path as well.
    const headBefore = h.panel.querySelector('.egd-store-panel-head');
    const copyBefore = h.panel.querySelector('.egd-store-panel-copy');
    h.renderDeskHistoryPanel('close');
    const directTextNodesAfter = h.panel.childNodes.filter((n) => n.nodeType === 3);
    assert.deepEqual(directTextNodesAfter, [], `drawerReuse=${drawerReuse}: no direct text nodes after re-render`);
    assert.ok(!h.panel.textContent.includes('null'));
    if (drawerReuse) {
      assert.equal(h.panel.querySelector('.egd-store-panel-head'), headBefore);
      assert.equal(h.panel.querySelector('.egd-store-panel-copy'), copyBefore);
    }
    assert.equal(h.document.activeElement?.dataset?.focusKey, 'close');
  }
});

test('explicit undefined children are also filtered out without leaking "undefined" into the DOM', () => {
  const h = compileHistoryHarness(CURRENT_SOURCE, {
    deskHistory: {
      rows: [],
      page: undefined,
      message: undefined,
      failed: false,
      selected: 1,
      record: undefined,
      busy: false,
      confirming: false,
    },
    earlierRecords: [],
    overridePreviewView: () => undefined,
  });

  h.renderDeskHistoryPanel();
  const allTexts = collectTextNodes(h.panel);
  assert.ok(!allTexts.some((t) => t.includes('null') || t.includes('undefined')), allTexts.join(' | '));
  assert.deepEqual(
    h.panel.children.map((c) => c.className),
    ['egd-store-panel-head', 'egd-store-panel-copy', 'egd-store-list'],
  );
});

test('baseline 15a033e0 reproduces the null/nullnull text node defect while current fixes it', (t) => withGit(t, () => {
  const baseSource = gitShow(BASE_OUTPUT_REV);
  const state = () => ({
    rows: sampleRows(),
    page: { retention: null, hasMore: false },
    message: null,
    failed: false,
    selected: null,
    record: null,
    busy: false,
    confirming: false,
  });

  const before = compileHistoryHarness(baseSource, { deskHistory: state(), earlierRecords: [] });
  before.renderDeskHistoryPanel();
  assert.ok(before.panel.textContent.includes('nullnull'), 'baseline 15a033e0 exposes nullnull text');
  assert.ok(before.panel.childNodes.some((n) => n.nodeType === 3 && n.data === 'null'));

  const after = compileHistoryHarness(CURRENT_SOURCE, { deskHistory: state(), earlierRecords: [] });
  after.renderDeskHistoryPanel();
  assert.ok(!after.panel.textContent.includes('null'), 'current build removes all null text nodes');
  assert.equal(after.panel.childNodes.filter((n) => n.nodeType === 3).length, 0);
}));

test('non-null normal cases match git show 15a033e0 and e0311904 output byte-for-byte', (t) => withGit(t, () => {
  const base15 = gitShow(BASE_OUTPUT_REV);
  const baseE0 = gitShow(BASE_COMMIT_REV);

  const makeFullState = (confirming) => ({
    rows: sampleRows(),
    page: {
      retention: { recent: 20, dailyDays: 14, maxBytes: 100 * 1024 * 1024 },
      hasMore: true,
    },
    message: '이전 기록을 확인하는 중입니다.',
    failed: true,
    selected: 1,
    record: sampleRecord(),
    busy: false,
    confirming,
  });

  for (const [revName, baseSource] of [[BASE_OUTPUT_REV, base15], [BASE_COMMIT_REV, baseE0]]) {
    for (const confirming of [false, true]) {
      for (const drawerReuse of [false, true]) {
        const baseHarness = compileHistoryHarness(baseSource, {
          deskHistory: makeFullState(confirming),
          earlierRecords: [{ id: 'old-1' }],
          drawerReuse,
        });
        const curHarness = compileHistoryHarness(CURRENT_SOURCE, {
          deskHistory: makeFullState(confirming),
          earlierRecords: [{ id: 'old-1' }],
          drawerReuse,
        });

        baseHarness.renderDeskHistoryPanel('restore');
        curHarness.renderDeskHistoryPanel('restore');

        assert.deepEqual(
          serializeNode(curHarness.panel),
          serializeNode(baseHarness.panel),
          `DOM tree must match ${revName} (confirming=${confirming}, drawerReuse=${drawerReuse})`,
        );
        assert.equal(
          curHarness.panel.textContent,
          baseHarness.panel.textContent,
          `textContent must match ${revName} (confirming=${confirming}, drawerReuse=${drawerReuse})`,
        );
        assert.equal(curHarness.panel.childNodes.filter((n) => n.nodeType === 3).length, 0);
      }
    }
  }
}));
