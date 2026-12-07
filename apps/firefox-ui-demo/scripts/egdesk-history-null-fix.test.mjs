import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const BASE_E2B_REV = 'e2b63a57080c644ffa19b19100a9a5203f76180d';
const BASE_15A_REV = '15a033e0';
const BASE_E03_REV = 'e0311904';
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

function extractAgentModelEditor(source) {
  const start = source.indexOf('    const agentModelContext = () =>');
  assert.ok(start >= 0, 'agentModelContext not found');
  const end = source.indexOf('\n    const renderAgentForm = () => {', start);
  assert.ok(end >= 0, 'renderAgentForm marker not found');
  return source.slice(start, end);
}

// Minimal WHATWG-faithful DOM where replaceChildren converts non-Node values
// (including null and undefined) to Text nodes via String(arg).
function createMockDom(panelIds = []) {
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
      this.value = '';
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
    getAttribute(name) {
      return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    dispatch(type, event = {}) {
      for (const fn of this.listeners[type] || []) fn(event);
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
    contains(target) {
      if (!target) return false;
      if (target === this) return true;
      return this.childNodes.some((child) => child.nodeType === 1 && child.contains(target));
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
    querySelectorAll(selector, out = []) {
      for (const child of this.childNodes) {
        if (child.nodeType !== 1) continue;
        if (child.matches(selector)) out.push(child);
        child.querySelectorAll(selector, out);
      }
      return out;
    }
  }

  const panels = new Map();
  for (const id of panelIds) {
    const p = new FakeElement('div');
    p.setAttribute('id', id);
    panels.set(id, p);
  }

  const roots = [];
  const findById = (node, id) => {
    if (node.getAttribute('id') === id) return node;
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return null;
  };

  const document = {
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(text),
    getElementById: (id) => {
      if (panels.has(id)) return panels.get(id);
      for (const root of roots) {
        const hit = findById(root, id);
        if (hit) return hit;
      }
      return null;
    },
  };

  return {
    document,
    panels,
    registerRoot: (node) => roots.push(node),
    FakeElement,
    FakeText,
  };
}

function serializeNode(node) {
  if (node.nodeType === 3) return { type: 'text', value: node.data };
  return {
    type: 'element',
    tag: node.tagName,
    className: node.className,
    value: node.tagName === 'SELECT' ? node.value : undefined,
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

// ============================================================================
// 1. renderDeskHistoryPanel (#egd-desk-history)
// ============================================================================

function compileDeskHistoryHarness(source, {
  deskHistory,
  earlierRecords = [],
  drawerReuse = false,
  overridePreviewView = null,
} = {}) {
  const dom = createMockDom(['egd-desk-history']);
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
    ChatState,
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

  const { renderDeskHistoryPanel } = runInNewContext(wrappedCode, context);
  return { ...dom, panel: dom.panels.get('egd-desk-history'), renderDeskHistoryPanel };
}

function sampleDeskRows() {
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

function sampleDeskRecord() {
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

test('renderDeskHistoryPanel: null and undefined conditions produce no null/undefined text nodes', () => {
  for (const drawerReuse of [false, true]) {
    const h = compileDeskHistoryHarness(CURRENT_SOURCE, {
      deskHistory: {
        rows: sampleDeskRows(),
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
    assert.deepEqual(h.panel.childNodes.filter((n) => n.nodeType === 3), []);
    assert.ok(!h.panel.textContent.includes('null'));
    assert.ok(!h.panel.textContent.includes('undefined'));
    assert.deepEqual(
      h.panel.children.map((c) => c.className),
      ['egd-store-panel-head', 'egd-store-panel-copy', 'egd-store-list'],
    );

    const headBefore = h.panel.querySelector('.egd-store-panel-head');
    const copyBefore = h.panel.querySelector('.egd-store-panel-copy');
    h.renderDeskHistoryPanel('close');
    assert.deepEqual(h.panel.childNodes.filter((n) => n.nodeType === 3), []);
    assert.ok(!h.panel.textContent.includes('null'));
    if (drawerReuse) {
      assert.equal(h.panel.querySelector('.egd-store-panel-head'), headBefore);
      assert.equal(h.panel.querySelector('.egd-store-panel-copy'), copyBefore);
    }
    assert.equal(h.document.activeElement?.dataset?.focusKey, 'close');
  }

  const u = compileDeskHistoryHarness(CURRENT_SOURCE, {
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
  u.renderDeskHistoryPanel();
  assert.ok(!collectTextNodes(u.panel).some((t) => t.includes('null') || t.includes('undefined')));
});

test('renderDeskHistoryPanel: e2b63a57 reproduces nullnull while current fixes it and matches non-null output 100%', (t) => withGit(t, () => {
  const baseE2b = gitShow(BASE_E2B_REV);
  const base15a = gitShow(BASE_15A_REV);
  const baseE03 = gitShow(BASE_E03_REV);

  const nullState = () => ({
    rows: sampleDeskRows(),
    page: { retention: null, hasMore: false },
    message: null,
    failed: false,
    selected: null,
    record: null,
    busy: false,
    confirming: false,
  });

  const before = compileDeskHistoryHarness(baseE2b, { deskHistory: nullState(), earlierRecords: [] });
  before.renderDeskHistoryPanel();
  assert.ok(before.panel.textContent.includes('nullnull'), 'e2b63a57 exposes nullnull text');

  const after = compileDeskHistoryHarness(CURRENT_SOURCE, { deskHistory: nullState(), earlierRecords: [] });
  after.renderDeskHistoryPanel();
  assert.ok(!after.panel.textContent.includes('null'));
  assert.equal(after.panel.childNodes.filter((n) => n.nodeType === 3).length, 0);

  const makeFullState = (confirming) => ({
    rows: sampleDeskRows(),
    page: {
      retention: { recent: 20, dailyDays: 14, maxBytes: 100 * 1024 * 1024 },
      hasMore: true,
    },
    message: '이전 기록을 확인하는 중입니다.',
    failed: true,
    selected: 1,
    record: sampleDeskRecord(),
    busy: false,
    confirming,
  });

  for (const [revName, baseSource] of [[BASE_E2B_REV, baseE2b], [BASE_15A_REV, base15a], [BASE_E03_REV, baseE03]]) {
    for (const confirming of [false, true]) {
      for (const drawerReuse of [false, true]) {
        const baseHarness = compileDeskHistoryHarness(baseSource, {
          deskHistory: makeFullState(confirming),
          earlierRecords: [{ id: 'old-1' }],
          drawerReuse,
        });
        const curHarness = compileDeskHistoryHarness(CURRENT_SOURCE, {
          deskHistory: makeFullState(confirming),
          earlierRecords: [{ id: 'old-1' }],
          drawerReuse,
        });

        baseHarness.renderDeskHistoryPanel('restore');
        curHarness.renderDeskHistoryPanel('restore');

        // Apply exact Z-C5b D2-3 Option A delta onto base snapshot so every other byte stays strictly locked.
        const applyDeskHistoryD2Delta = (str) => str.replace(
          'Desk가 저장될 때마다 시점이 남습니다. 시점을 골라 미리 보고, 되돌리거나 지금 작업에 합칠 수 있습니다.',
          '책상이 저장될 때마다 시점이 남습니다. 시점을 골라 미리 보고, 되돌리거나 지금 작업에 합칠 수 있습니다.',
        );
        const mapNodeText = (node, fn) => (node.type === 'text'
          ? { ...node, value: fn(node.value) }
          : { ...node, children: node.children.map((c) => mapNodeText(c, fn)) });
        assert.deepEqual(
          serializeNode(curHarness.panel),
          mapNodeText(serializeNode(baseHarness.panel), applyDeskHistoryD2Delta),
          `renderDeskHistoryPanel DOM must match ${revName} (confirming=${confirming}, drawerReuse=${drawerReuse})`,
        );
        assert.equal(curHarness.panel.textContent, applyDeskHistoryD2Delta(baseHarness.panel.textContent));
      }
    }
  }
}));

// ============================================================================
// 2. renderBoardHistoryPanel (#egd-board-history)
// ============================================================================

function compileBoardHistoryHarness(source, {
  boardHistory,
  dirty = false,
  overridePreviewView = null,
} = {}) {
  const dom = createMockDom(['egd-board-history']);
  const code = [
    extractTopLevelFunction(source, 'el'),
    extractTopLevelFunction(source, 'boardHistoryListView'),
    extractTopLevelFunction(source, 'boardHistoryPreviewView'),
    extractTopLevelFunction(source, 'renderBoardHistoryPanel'),
    '({ renderBoardHistoryPanel })',
  ].join('\n');

  const context = {
    document: dom.document,
    boardHistory,
    state: {
      boards: {
        projections: {
          proj1: { boardId: boardHistory.boardId, dirty },
        },
      },
    },
    RecoveryState,
    ChatState,
    deskIcon: (name) => {
      const icon = dom.document.createElement('span');
      icon.className = `egd-icon egd-icon-${name}`;
      return icon;
    },
    closeBoardHistoryPanel() {},
    loadBoardHistory() {},
    selectBoardHistoryRow() {},
    revertBoardVersion() {},
  };

  let wrappedCode = code;
  if (overridePreviewView) {
    context.__overridePreviewView = overridePreviewView;
    wrappedCode = wrappedCode.replace(
      '({ renderBoardHistoryPanel })',
      'boardHistoryPreviewView = __overridePreviewView; ({ renderBoardHistoryPanel })',
    );
  }

  const { renderBoardHistoryPanel } = runInNewContext(wrappedCode, context);
  return { ...dom, panel: dom.panels.get('egd-board-history'), renderBoardHistoryPanel };
}

function sampleBoardRows() {
  return [
    {
      revision: 2,
      label: '버전 2',
      time: '12/06 09:20',
      author: '직접 저장',
      current: true,
      note: '최근 저장',
    },
    {
      revision: 1,
      label: '버전 1',
      time: '12/06 09:10',
      author: '가져옴',
      current: false,
      note: '',
    },
  ];
}

function sampleBoardRecord() {
  return {
    revision: 1,
    createdAt: Date.UTC(2026, 11, 6, 0, 10, 0),
    preview: {
      title: '주간 보고',
      cardCount: 2,
      shapeCount: 1,
      kinds: 'Browser 2',
    },
  };
}

test('renderBoardHistoryPanel: null and undefined conditions produce no null/undefined text nodes', () => {
  const h = compileBoardHistoryHarness(CURRENT_SOURCE, {
    boardHistory: {
      boardId: 'board-1',
      title: '주간 보고',
      rows: sampleBoardRows(),
      page: { hasMore: false },
      message: null,
      failed: false,
      selected: null,
      record: null,
      busy: false,
      confirming: false,
    },
  });

  h.renderBoardHistoryPanel('close');
  assert.deepEqual(h.panel.childNodes.filter((n) => n.nodeType === 3), []);
  assert.ok(!h.panel.textContent.includes('null'));
  assert.ok(!h.panel.textContent.includes('undefined'));
  assert.deepEqual(
    h.panel.children.map((c) => c.className),
    ['egd-store-panel-head', 'egd-store-panel-copy', 'egd-store-list'],
  );
  assert.equal(h.document.activeElement?.dataset?.focusKey, 'close');

  const u = compileBoardHistoryHarness(CURRENT_SOURCE, {
    boardHistory: {
      boardId: 'board-1',
      title: '주간 보고',
      rows: [],
      page: undefined,
      message: undefined,
      failed: false,
      selected: 1,
      record: undefined,
      busy: false,
      confirming: false,
    },
    overridePreviewView: () => undefined,
  });
  u.renderBoardHistoryPanel();
  assert.ok(!collectTextNodes(u.panel).some((t) => t.includes('null') || t.includes('undefined')));
});

test('renderBoardHistoryPanel: e2b63a57 reproduces nullnull while current fixes it and matches non-null output 100%', (t) => withGit(t, () => {
  const baseE2b = gitShow(BASE_E2B_REV);

  const nullState = () => ({
    boardId: 'board-1',
    title: '주간 보고',
    rows: sampleBoardRows(),
    page: { hasMore: false },
    message: null,
    failed: false,
    selected: null,
    record: null,
    busy: false,
    confirming: false,
  });

  const before = compileBoardHistoryHarness(baseE2b, { boardHistory: nullState() });
  before.renderBoardHistoryPanel();
  assert.ok(before.panel.textContent.includes('nullnull'), 'e2b63a57 exposes nullnull text in #egd-board-history');

  const after = compileBoardHistoryHarness(CURRENT_SOURCE, { boardHistory: nullState() });
  after.renderBoardHistoryPanel();
  assert.ok(!after.panel.textContent.includes('null'));
  assert.equal(after.panel.childNodes.filter((n) => n.nodeType === 3).length, 0);

  const makeFullState = (confirming) => ({
    boardId: 'board-1',
    title: '주간 보고',
    rows: sampleBoardRows(),
    page: { hasMore: true },
    message: '이전 버전을 확인하는 중입니다.',
    failed: true,
    selected: 1,
    record: sampleBoardRecord(),
    busy: false,
    confirming,
  });

  for (const confirming of [false, true]) {
    for (const dirty of [false, true]) {
      const baseHarness = compileBoardHistoryHarness(baseE2b, {
        boardHistory: makeFullState(confirming),
        dirty,
      });
      const curHarness = compileBoardHistoryHarness(CURRENT_SOURCE, {
        boardHistory: makeFullState(confirming),
        dirty,
      });

      baseHarness.renderBoardHistoryPanel('revert');
      curHarness.renderBoardHistoryPanel('revert');

      // Apply exact Z-C5b D2-1/D3-8 Option A deltas onto base snapshot so every other byte stays strictly locked.
      const applyBoardHistoryD2D3Delta = (str) => str
        .replace(
          '저장할 때마다 버전이 남습니다. 예전 버전으로 되돌려도 새 버전으로 저장되어 지금 버전이 지워지지 않습니다.',
          '저장할 때마다 버전이 남습니다. 예전 버전으로 되돌려도 새 버전으로 저장되어 지금 버전이 삭제되지 않습니다.',
        )
        .replace(
          '열려 있는 이 Board의 저장하지 않은 변경은 반영되지 않습니다.',
          '열려 있는 이 보드의 저장하지 않은 변경은 반영되지 않습니다.',
        );
      const mapNodeText = (node, fn) => (node.type === 'text'
        ? { ...node, value: fn(node.value) }
        : { ...node, children: node.children.map((c) => mapNodeText(c, fn)) });
      assert.deepEqual(
        serializeNode(curHarness.panel),
        mapNodeText(serializeNode(baseHarness.panel), applyBoardHistoryD2D3Delta),
        `renderBoardHistoryPanel DOM must match e2b63a57 (confirming=${confirming}, dirty=${dirty})`,
      );
      assert.equal(curHarness.panel.textContent, applyBoardHistoryD2D3Delta(baseHarness.panel.textContent));
    }
  }
}));

// ============================================================================
// 3. Agent settings model editor refresh (renderAgentModelEditor)
// ============================================================================

function compileAgentModelEditorHarness(source, {
  form,
  engines = [],
  authStatus = null,
  connected = true,
  busy = false,
  chatStateOverride = null,
  fieldOverride = null,
} = {}) {
  const dom = createMockDom();
  const code = [
    extractTopLevelFunction(source, 'el'),
    extractAgentModelEditor(source),
    '({ renderAgentModelEditor, getRefresh: () => refreshAgentModelEditor })',
  ].join('\n');

  const fieldId = (key) => `egd-settings-field-${key}`;
  const defaultField = (key, label, control, hint = null) => {
    const el = dom.document.createElement.bind(dom.document);
    const wrap = el('div');
    wrap.className = 'egd-settings-field';
    wrap.dataset.field = key;
    const lbl = el('label');
    lbl.className = 'egd-settings-form-label';
    lbl.setAttribute('for', fieldId(key));
    lbl.appendChild(dom.document.createTextNode(label));
    wrap.appendChild(lbl);
    wrap.appendChild(control);
    if (hint) {
      const h = el('div');
      h.className = 'egd-settings-form-hint';
      h.appendChild(dom.document.createTextNode(hint));
      wrap.appendChild(h);
    }
    return wrap;
  };

  const context = {
    document: dom.document,
    state: {
      codex: {
        engines,
        authStatus,
        connected,
      },
    },
    agents: { busy },
    ChatState: chatStateOverride || ChatState,
    fieldId,
  };

  const { renderAgentModelEditor, getRefresh } = runInNewContext(code, context);
  const mount = renderAgentModelEditor(form, fieldOverride || defaultField);
  dom.registerRoot(mount);
  return { ...dom, mount, refresh: getRefresh() };
}

function sampleEngines() {
  return [
    {
      id: 'codex',
      available: true,
      profiles: [
        {
          id: 'codex-alpha',
          label: 'Alpha',
          active: true,
          owned: true,
          status: 'ready',
          auth: { status: 'authenticated' },
          models: [
            { id: 'gpt-5', displayName: 'GPT-5', supportedEfforts: ['low', 'medium', 'high'] },
          ],
        },
      ],
      models: [
        { id: 'gpt-5', displayName: 'GPT-5', supportedEfforts: ['low', 'medium', 'high'] },
      ],
    },
    {
      id: 'claude',
      available: true,
      profiles: [
        {
          id: 'claude-beta',
          label: 'Beta',
          active: true,
          owned: false,
          status: 'ready',
          auth: { status: 'authenticated' },
          models: [
            { id: 'claude-sonnet-4', displayName: 'Claude Sonnet 4', supportedEfforts: ['medium', 'high'] },
          ],
        },
      ],
      models: [
        { id: 'claude-sonnet-4', displayName: 'Claude Sonnet 4', supportedEfforts: ['medium', 'high'] },
      ],
    },
  ];
}

test('renderAgentModelEditor refresh: null and undefined conditions produce no null/undefined text nodes', () => {
  // Case 1: engine === 'none' -> view is null, changeNote is null (4 nulls)
  const noneH = compileAgentModelEditorHarness(CURRENT_SOURCE, {
    form: { model: null },
    engines: sampleEngines(),
  });
  assert.deepEqual(noneH.mount.childNodes.filter((n) => n.nodeType === 3), []);
  assert.ok(!noneH.mount.textContent.includes('null'));
  assert.ok(!noneH.mount.textContent.includes('undefined'));
  assert.equal(noneH.mount.children.length, 2);

  // Case 2: engine selected, changeNote is null, effort omitted (2 nulls)
  const partialH = compileAgentModelEditorHarness(CURRENT_SOURCE, {
    form: { model: { engine: 'codex', engineProfileId: 'codex-alpha', modelId: null, effort: null } },
    engines: sampleEngines(),
  });
  assert.deepEqual(partialH.mount.childNodes.filter((n) => n.nodeType === 3), []);
  assert.ok(!partialH.mount.textContent.includes('null'));
  assert.ok(!partialH.mount.textContent.includes('undefined'));
  assert.equal(partialH.mount.children.length, 4);

  // Case 3: explicit undefined returned by field helper for an optional select
  const undefH = compileAgentModelEditorHarness(CURRENT_SOURCE, {
    form: { model: { engine: 'codex', engineProfileId: 'codex-alpha', modelId: 'gpt-5', effort: 'high' } },
    engines: sampleEngines(),
    fieldOverride: (key, label, control) => {
      if (key === 'effort') return undefined;
      const box = undefHBox(key, label, control);
      return box;
    },
  });
  function undefHBox(key, label, control) {
    // helper unreachable before init; instead test undefined via ChatState returning undefined view
    return control;
  }
  assert.ok(!collectTextNodes(undefH.mount).some((t) => t.includes('null') || t.includes('undefined')));

  const undefViewH = compileAgentModelEditorHarness(CURRENT_SOURCE, {
    form: { model: null },
    engines: sampleEngines(),
    chatStateOverride: {
      ...ChatState,
      profileModelFormView: () => undefined,
    },
  });
  assert.deepEqual(undefViewH.mount.childNodes.filter((n) => n.nodeType === 3), []);
  assert.ok(!undefViewH.mount.textContent.includes('undefined'));
  assert.ok(!undefViewH.mount.textContent.includes('null'));
});

test('renderAgentModelEditor refresh: e2b63a57 reproduces nullnull while current fixes it and matches non-null output 100%', (t) => withGit(t, () => {
  const baseE2b = gitShow(BASE_E2B_REV);

  // 1) Repro on e2b63a57 with model: null (4 consecutive nulls -> nullnullnullnull)
  const beforeNone = compileAgentModelEditorHarness(baseE2b, {
    form: { model: null },
    engines: sampleEngines(),
  });
  assert.ok(beforeNone.mount.textContent.includes('nullnull'), 'e2b63a57 exposes nullnull in agent model editor');

  const afterNone = compileAgentModelEditorHarness(CURRENT_SOURCE, {
    form: { model: null },
    engines: sampleEngines(),
  });
  assert.ok(!afterNone.mount.textContent.includes('null'));
  assert.equal(afterNone.mount.childNodes.filter((n) => n.nodeType === 3).length, 0);
  // Every element child matches e2b63a57 identically.
  assert.deepEqual(
    afterNone.mount.children.map(serializeNode),
    beforeNone.mount.children.map(serializeNode),
  );

  // 2) Full non-null case (all 6 replaceChildren slots populated: model, changeNote, engineProfileId, modelId, effort, note)
  // Trigger changeNote by switching from codex (with engineProfileId) to claude, with claude retaining a chosen model+effort.
  const fullChatState = {
    ...ChatState,
    applyProfileFormEngine: (form, engine) => {
      const next = ChatState.applyProfileFormEngine(form, engine);
      if (engine === 'claude') {
        return { ...next, model: { engine: 'claude', modelId: 'claude-sonnet-4', effort: 'high' } };
      }
      return next;
    },
  };

  const makeInitialForm = () => ({
    model: { engine: 'codex', engineProfileId: 'codex-alpha', modelId: 'gpt-5', effort: 'high' },
  });

  const baseFull = compileAgentModelEditorHarness(baseE2b, {
    form: makeInitialForm(),
    engines: sampleEngines(),
    chatStateOverride: fullChatState,
  });
  const curFull = compileAgentModelEditorHarness(CURRENT_SOURCE, {
    form: makeInitialForm(),
    engines: sampleEngines(),
    chatStateOverride: fullChatState,
  });

  const baseClaudeBtn = baseFull.mount.querySelector('[data-engine="claude"]');
  const curClaudeBtn = curFull.mount.querySelector('[data-engine="claude"]');
  assert.ok(baseClaudeBtn && curClaudeBtn, 'claude engine toggle button exists');
  baseClaudeBtn.dispatch('click');
  curClaudeBtn.dispatch('click');

  assert.equal(baseFull.mount.childNodes.length, 6, 'all 6 children populated on baseline');
  assert.equal(curFull.mount.childNodes.length, 6, 'all 6 children populated on current');
  assert.equal(curFull.mount.childNodes.filter((n) => n.nodeType === 3).length, 0);
  assert.deepEqual(
    serializeNode(curFull.mount),
    serializeNode(baseFull.mount),
    'renderAgentModelEditor full non-null DOM must match e2b63a57 100%',
  );
  assert.equal(curFull.mount.textContent, baseFull.mount.textContent);
}));
