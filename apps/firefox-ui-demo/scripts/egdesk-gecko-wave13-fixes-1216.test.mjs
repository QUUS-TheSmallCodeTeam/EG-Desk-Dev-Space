// 임시 이름(승인 대기): Wave 13 Live Headless Gecko P0/P1/P2 Fixes Regression Suite (W13-D1..W13-D7)
// Pure-Node regression suite (0 browser launches; supports EGDESK_W13_APP_DIR for positive vs negative control against bfacb6ad).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = process.env.EGDESK_W13_APP_DIR
  ? path.resolve(process.env.EGDESK_W13_APP_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const surfaceJs = readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

const SurfaceState = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskSurfaceState.sys.mjs')).href);
const Connectors = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs')).href);
const RecoveryState = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskRecoveryState.sys.mjs')).href);
const AccountSettingsView = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskAccountSettingsView.sys.mjs')).href);
const ChatState = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskChatState.sys.mjs')).href);
const DisplaySettings = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskDisplaySettings.sys.mjs')).href);
const ContextSuggestSettings = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskContextSuggestSettings.sys.mjs')).href);

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

function createMiniDom() {
  const allNodes = [];
  const doc = {
    activeElement: null,
    documentElement: null,
    body: null,
    createElement(tag) { return makeEl(tag); },
    createElementNS(_ns, tag) { return makeEl(tag); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text ?? ''), parentNode: null, parentElement: null }; },
    getElementById(id) { return allNodes.find(n => n.isConnected && n.id === id) || null; },
    querySelector(sel) { return doc.documentElement?.querySelector(sel) || null; },
    querySelectorAll(sel) { return doc.documentElement?.querySelectorAll(sel) || []; },
    addEventListener() {},
    removeEventListener() {},
  };

  function matchesSingle(node, raw) {
    if (!node || node.nodeType !== 1) return false;
    const sel = String(raw || '').trim();
    if (!sel) return false;
    const notMatches = [];
    const base = sel.replace(/:not\(([^)]+)\)/g, (_, inner) => { notMatches.push(inner.trim()); return ''; });
    for (const neg of notMatches) {
      if (matchesSingle(node, neg)) return false;
    }
    const parts = base.match(/(\[[^\]]+\]|\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g);
    if (!parts || parts.join('') !== base) return false;
    for (const part of parts) {
      if (part.startsWith('.')) { if (!node.classList.contains(part.slice(1))) return false; }
      else if (part.startsWith('#')) { if (node.id !== part.slice(1)) return false; }
      else if (part.startsWith('[')) {
        const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
        if (!m) return false;
        const val = node.getAttribute(m[1]);
        if (m[2] === undefined ? val == null : val !== m[2]) return false;
      } else if (node.localName !== part.toLowerCase()) {
        return false;
      }
    }
    return true;
  }

  function matchesSelector(node, selector) {
    return String(selector || '').split(',').map(s => s.trim()).filter(Boolean).some((branch) => {
      const tokens = branch.split(/\s+/).filter(Boolean);
      if (!tokens.length) return false;
      if (!matchesSingle(node, tokens[tokens.length - 1])) return false;
      let cur = node.parentNode;
      for (let i = tokens.length - 2; i >= 0; i -= 1) {
        let found = false;
        while (cur && cur.nodeType === 1) {
          if (matchesSingle(cur, tokens[i])) { found = true; cur = cur.parentNode; break; }
          cur = cur.parentNode;
        }
        if (!found) return false;
      }
      return true;
    });
  }

  function makeEl(tag) {
    const attrs = new Map();
    const classSet = new Set();
    const listeners = new Map();
    const styleProps = new Map();
    const childNodes = [];
    const style = new Proxy({
      cssText: '',
      setProperty(k, v) { styleProps.set(String(k), String(v)); },
      getPropertyValue(k) { return styleProps.get(String(k)) || ''; },
      removeProperty(k) { styleProps.delete(String(k)); },
    }, {
      get(target, prop) {
        if (prop === 'cssText') return target.cssText;
        if (prop in target) return target[prop];
        return styleProps.get(String(prop)) ?? '';
      },
      set(target, prop, value) {
        if (prop === 'cssText') { target.cssText = String(value ?? ''); return true; }
        if (prop in target) { target[prop] = value; return true; }
        styleProps.set(String(prop), String(value));
        return true;
      },
    });
    const datasetObj = {};
    const dataset = new Proxy(datasetObj, {
      set(target, prop, value) {
        const sv = String(value);
        target[prop] = sv;
        attrs.set(`data-${String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, sv);
        return true;
      },
      deleteProperty(target, prop) {
        delete target[prop];
        attrs.delete(`data-${String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`);
        return true;
      },
    });

    const node = {
      nodeType: 1,
      localName: String(tag || 'div').toLowerCase(),
      tagName: String(tag || 'div').toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      parentElement: null,
      childNodes,
      style,
      dataset,
      hidden: false,
      disabled: false,
      value: '',
      type: '',
      _rect: { left: 0, top: 0, width: 120, height: 28, right: 120, bottom: 28 },
      get children() { return childNodes.filter(c => c.nodeType === 1); },
      get firstChild() { return childNodes[0] || null; },
      get isConnected() {
        let cur = node;
        while (cur) {
          if (cur === doc.documentElement) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get id() { return attrs.get('id') || ''; },
      set id(v) { attrs.set('id', String(v ?? '')); },
      get className() { return [...classSet].join(' '); },
      set className(v) {
        classSet.clear();
        for (const cls of String(v ?? '').split(/\s+/).filter(Boolean)) classSet.add(cls);
        attrs.set('class', [...classSet].join(' '));
      },
      get textContent() {
        return childNodes.map(c => c.textContent ?? '').join('');
      },
      set textContent(v) {
        for (const c of childNodes) {
          if (c && typeof c === 'object') { c.parentNode = null; c.parentElement = null; }
        }
        childNodes.length = 0;
        if (doc.activeElement && !doc.activeElement.isConnected) doc.activeElement = doc.getElementById('egd-canvas-viewport') || doc.documentElement;
        if (v !== '' && v != null) childNodes.push(doc.createTextNode(String(v)));
      },
      classList: {
        add: (...cs) => { for (const c of cs) if (c) classSet.add(c); attrs.set('class', [...classSet].join(' ')); },
        remove: (...cs) => { for (const c of cs) classSet.delete(c); attrs.set('class', [...classSet].join(' ')); },
        contains: c => classSet.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !classSet.has(c) : !!force;
          if (on) classSet.add(c); else classSet.delete(c);
          attrs.set('class', [...classSet].join(' '));
          return on;
        },
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'class') node.className = val;
        if (key === 'disabled') node.disabled = true;
        if (key === 'type') node.type = val;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          datasetObj[camel] = val;
        }
      },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      getAttributeNames() { return [...attrs.keys()]; },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key === 'disabled') node.disabled = false;
      },
      appendChild(c) {
        if (!c) return c;
        if (c.parentNode && typeof c.remove === 'function') c.remove();
        c.parentNode = node;
        c.parentElement = node;
        childNodes.push(c);
        return c;
      },
      insertBefore(c, ref) {
        if (!c) return c;
        if (c.parentNode && typeof c.remove === 'function') c.remove();
        c.parentNode = node;
        c.parentElement = node;
        const idx = ref ? childNodes.indexOf(ref) : -1;
        if (idx < 0) childNodes.push(c); else childNodes.splice(idx, 0, c);
        return c;
      },
      removeChild(c) {
        const idx = childNodes.indexOf(c);
        if (idx >= 0) {
          childNodes.splice(idx, 1);
          c.parentNode = null;
          c.parentElement = null;
        }
        return c;
      },
      replaceChildren(...items) {
        node.textContent = '';
        for (const item of items) {
          if (item == null || item === false) continue;
          node.appendChild(typeof item === 'string' ? doc.createTextNode(item) : item);
        }
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
        if (doc.activeElement && !doc.activeElement.isConnected) doc.activeElement = doc.getElementById('egd-canvas-viewport') || doc.documentElement;
      },
      contains(target) {
        let cur = target;
        while (cur) { if (cur === node) return true; cur = cur.parentNode; }
        return false;
      },
      closest(sel) {
        let cur = node;
        while (cur && cur.nodeType === 1) { if (matchesSelector(cur, sel)) return cur; cur = cur.parentNode; }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (cur) => {
          for (const c of cur.children) {
            if (matchesSelector(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      addEventListener(type, fn) {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type, fn) {
        listeners.set(type, (listeners.get(type) || []).filter(f => f !== fn));
      },
      dispatchEvent(ev) {
        const e = {
          defaultPrevented: false,
          propagationStopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.propagationStopped = true; },
          target: node,
          currentTarget: node,
          ...ev,
        };
        for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
        if (e.type === 'keydown' && typeof node.onkeydown === 'function') node.onkeydown(e);
        if (e.type === 'click' && typeof node.onclick === 'function') node.onclick(e);
        return e;
      },
      focus() {
        if (node.isConnected) doc.activeElement = node;
      },
      click() {
        node.focus();
        return node.dispatchEvent({ type: 'click' });
      },
      getBoundingClientRect() { return { ...node._rect }; },
      scrollIntoView() {},
    };
    allNodes.push(node);
    return node;
  }

  doc.documentElement = makeEl('html');
  doc.body = makeEl('body');
  doc.documentElement.appendChild(doc.body);
  const vp = makeEl('div');
  vp.id = 'egd-canvas-viewport';
  doc.body.appendChild(vp);
  const layer = makeEl('div');
  layer.id = 'egd-canvas-layer';
  vp.appendChild(layer);
  return { doc, vp, layer };
}

function makeElHelper(doc) {
  return function el(tag, attrs = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node[k] = v;
      } else {
        node.setAttribute(k, String(v));
      }
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    }
    return node;
  };
}

// ============================================================================
// W13-D1 (P0): state.boards._saveSeq Map survives JSON serialization/restore
//              and self-heals corrupted {} snapshots across save/rollback/rename
// ============================================================================
test('W13-D1 (P0): _saveSeq stays non-enumerable Map across serializeDeskSnapshot, restoreDeskSession, syncBoardToStore, applyBoardBodyLocally, and renameAgenda', async () => {
  const cloneJson = v => JSON.parse(JSON.stringify(v));
  const serializeSrc = sliceBetween(surfaceJs, '  function serializeDeskSnapshot() {', '  // A notice that only reports finished work');
  const syncSrc = sliceBetween(surfaceJs, '  async function syncBoardToStore(', '  // Put a stored Board version');
  const applySrc = sliceBetween(surfaceJs, '  async function applyBoardBodyLocally(', '  // A restore advances its own view');
  const renameSrc = sliceBetween(surfaceJs, '  function renameAgenda(', '  // Saved Board lifecycle');
  const restoreSrc = sliceBetween(surfaceJs, '  function restoreDeskSession(', '  function saveCurrentAgendaState(');

  const store = {
    activeAgendaId: 'board-w13-1',
    agendas: {
      'board-w13-1': { agenda: { id: 'board-w13-1', title: '원래 보드' }, cards: [], shapes: [], savedAt: 100 },
    },
    meta: {
      'board-w13-1': { id: 'board-w13-1', title: '원래 보드', createdAt: 100, updatedAt: 100 },
    },
  };
  const state = {
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    canvasSnapEnabled: true,
    activeEntityId: null,
    canvasGroups: [],
    surface: { mode: 'canvas', browserCardId: null, initialBrowserFocus: false },
    agenda: { activeAgendaId: 'board-w13-1', activeTitle: '원래 보드', restoreInProgress: false, suppressDirty: false },
    boards: { projections: {}, activeProjectionId: null },
    codex: { threads: [], activeThreadId: null, chatProtocol: {}, threadDrafts: {}, hudView: 'conversation', localHistoryStatus: 'idle' },
  };
  const { doc } = createMiniDom();
  const savedBodies = [];

  const api = new Function(
    'state', 'document', 'cloneJson', 'serializeCardState', 'serializeShapeState', 'currentViewportAgendaLabel',
    'CanvasLayout', 'ChatState', 'BoardAgentAsk', 'deskStoreSync', 'syncBoardCanvasExport', 'showBoardConflict',
    'loadBoardHistory', 'coerceAgendaStore', 'safeLocalBoardSnapshot', 'writeAgendaStoreAndSync', 'captureBoardReveal',
    'completeAgendaClose', 'boardReopening', 'boardRestoreByClose', 'currentBoardRestoreView', 'boardCloseActiveRevision',
    'switchAgenda', 'normalizeAgendaTitle', 'refreshBoardRegion', 'syncViewportAgendaRail', 'RecoveryState',
    'canRestoreDeskSnapshotIdentity', 'invalidateReviewContext', 'mountBoardMember', 'restoreShapeFromState',
    'remapRestoredProjectionIds', 'MinimapLayout', 'syncRestoredMemoReferences', 'scheduleDeskSessionSave',
    'activeBoardProjection', 'refreshDeskMinimap', 'setActiveEntity',
    `${serializeSrc}\n${syncSrc}\n${applySrc}\n${renameSrc}\n${restoreSrc}\nreturn { serializeDeskSnapshot, syncBoardToStore, applyBoardBodyLocally, renameAgenda, restoreDeskSession };`,
  )(
    state, doc, cloneJson, () => null, () => null, () => '보드',
    { pruneCanvasGroups: () => ({ groups: [] }) },
    { compactDeskChatForRecord: s => s, chatSpeechOnly: m => m || [], detachNativeThread: t => t, reconcileNativeThread: t => t, draftsForRecord: c => c.threadDrafts },
    { trackBoardAskLifecycleSave: (_id, fn) => fn(), boardAskLifecycleBusy: () => false },
    () => ({ saveBoard: async (id, body, opts) => { savedBodies.push({ id, opts }); return { stored: 'both', revision: 1 }; } }),
    () => {}, () => {}, () => {},
    () => cloneJson(store),
    b => cloneJson(b),
    (next) => { Object.assign(store, cloneJson(next)); return true; },
    () => ({ order: 1, activation: { order: 0 }, canReveal: () => false }),
    () => Promise.resolve(true), new Map(), new Map(), () => ({ activation: { order: 0 } }), new WeakMap(),
    () => false,
    (next, fb) => (typeof next === 'string' && next.trim() ? next.trim() : fb),
    () => {}, () => {},
    { hydrateCompactedDeskSnapshot: s => s, missingDeskRecoveryViews: s => s },
    () => true, () => {}, () => null, () => null, () => {},
    { owningProjectionByView: () => new Map(), normalizeCollapsedIds: () => [] },
    () => {}, () => {},
    () => null, () => {}, () => {},
  );

  // 1) Initial syncBoardToStore creates non-enumerable Map _saveSeq that NEVER leaks into JSON / serializeDeskSnapshot
  await api.syncBoardToStore('board-w13-1', store.agendas['board-w13-1'], '원래 보드');
  assert.ok(state.boards._saveSeq instanceof Map, '_saveSeq must be a Map');
  assert.equal(Object.keys(state.boards).includes('_saveSeq'), false, '_saveSeq must be non-enumerable');
  const snap = api.serializeDeskSnapshot();
  assert.equal(Object.hasOwn(snap.boardProjections, '_saveSeq'), false, 'serializeDeskSnapshot must never serialize _saveSeq into {}');

  // 2) Legacy corrupted snapshot carrying _saveSeq: {} is self-healed by restoreDeskSession
  const legacyCorrupted = {
    version: 1,
    savedAt: 200,
    desk: { pan: { x: 0, y: 0 }, zoom: 1, snap: true, activeAgendaId: 'board-w13-1', activeCardId: null },
    agenda: { id: 'board-w13-1', title: '원래 보드', memberCardIds: [], contextBindings: [] },
    cards: [],
    shapes: [],
    annotations: [],
    groups: [],
    surface: { mode: 'canvas', browserCardId: null, initialBrowserFocus: false },
    boardProjections: { projections: {}, activeProjectionId: null, _saveSeq: {} },
  };
  assert.equal(api.restoreDeskSession(legacyCorrupted), true);
  assert.equal(Object.hasOwn(state.boards, '_saveSeq'), false, 'restoreDeskSession strips corrupted plain-object _saveSeq');

  // 3) Even if _saveSeq is forcibly corrupted to {} on state.boards directly, ALL 3 mutation paths self-heal with 0 TypeError!
  state.boards._saveSeq = {};
  await assert.doesNotReject(() => api.syncBoardToStore('board-w13-1', store.agendas['board-w13-1'], '원래 보드'));
  assert.ok(state.boards._saveSeq instanceof Map);

  state.boards._saveSeq = {};
  const renamed = api.renameAgenda('board-w13-1', '가져오기 후 이름 변경');
  assert.equal(renamed, '가져오기 후 이름 변경');
  assert.ok(state.boards._saveSeq instanceof Map);

  state.boards._saveSeq = {};
  const applied = await api.applyBoardBodyLocally('board-w13-1', { agenda: { id: 'board-w13-1', title: '버전 1' }, cards: [], shapes: [] });
  assert.equal(applied, true);
  assert.ok(state.boards._saveSeq instanceof Map);
  assert.equal(savedBodies.length, 2);
});

// ============================================================================
// W13-D2 (P0): Portable .egdesk Import awaits loadLocalHistory, hydrates
//              Korean NFC+NFD threadDrafts, and auto-heals .egd-board-missing chat
// ============================================================================
test('W13-D2 (P0): applyPortableImport awaits chat history load, preserves Korean NFC+NFD threadDrafts, and heals .egd-board-missing chat cards', async () => {
  const applyImportSrc = sliceBetween(surfaceJs, '  async function applyPortableImport(', "  // '폴더에서 보기'");
  const { doc, layer } = createMiniDom();
  const el = makeElHelper(doc);

  const importedThreadId = 'thread-import-a1b2c3d4e5f6';
  const koreanDraft = '결제API v2 배포 검토(NFC) · ' + '장애대응_매뉴얼(NFD)'.normalize('NFD');
  const orderLog = [];
  let historyResolved = false;
  let retryClicks = 0;
  let memoResynced = 0;
  let connectorsSynced = 0;
  let chromeSynced = 0;

  const state = {
    boards: { projections: {}, activeProjectionId: null },
    codex: {
      activeThreadId: null,
      draft: '',
      threadDrafts: { 'existing-thread': '기존 초안' },
      threads: [],
    },
    codexBridge: {
      loadLocalHistory: async (...args) => {
        orderLog.push(['history-start', ...args]);
        await new Promise(r => setTimeout(r, 15));
        state.codex.threads.push({ id: importedThreadId, title: '가져온 대화' });
        historyResolved = true;
        orderLog.push(['history-done']);
        return true;
      },
      loadProfiles: () => orderLog.push(['profiles']),
    },
    canvasConnectors: { syncAll: () => { connectorsSynced += 1; } },
    cardChromeLayer: { syncNow: () => { chromeSynced += 1; } },
  };

  const sync = {
    reloadAfterImport: async () => ({
      reloaded: true,
      state: {
        agenda: { id: 'board-import-1', title: '복사본' },
        cards: [],
        chat: {
          threadDrafts: {
            [importedThreadId]: koreanDraft,
            '__proto__': 'evil',
            constructor: 'evil',
          },
        },
      },
    }),
    latestBoard: async id => ({ title: '복사본', body: { agenda: { id, title: '복사본' }, cards: [] } }),
  };

  // Mount a simulated .egd-board-missing chat card + memo card during redrawDeskFromState
  const redrawDeskFromState = async () => {
    orderLog.push(['redraw']);
    const missing = el('div', { id: 'egd-chat-card-28', class: 'egd-canvas-card egd-board-missing' });
    missing._savedBoardMember = { type: 'chat', runtimeState: { threadBinding: { clientThreadId: importedThreadId } } };
    const retryBtn = el('button', {
      type: 'button',
      data: { testid: 'board-member-retry' },
      onclick: () => {
        retryClicks += 1;
        assert.equal(historyResolved, true, 'board-member-retry must run AFTER loadLocalHistory populates imported threads');
        assert.equal(state.codex.threadDrafts[importedThreadId], koreanDraft, 'imported Korean NFC+NFD draft must be hydrated before chat card mounts');
        missing.remove();
        state.codex.activeThreadId = importedThreadId;
        const liveChat = el('div', { id: 'egd-chat-card-28', class: 'egd-canvas-card egd-chat-card' });
        const textarea = el('textarea', { class: 'egd-codex-input' });
        textarea.value = state.codex.threadDrafts[importedThreadId] || '';
        liveChat.appendChild(textarea);
        layer.appendChild(liveChat);
      },
    }, '다시 확인');
    missing.appendChild(retryBtn);
    layer.appendChild(missing);
    const memo = el('div', { id: 'egd-memo-card-30', class: 'egd-canvas-card egd-memo-card' });
    layer.appendChild(memo);
    return true;
  };

  const applyPortableImport = new Function(
    'invalidateReviewContext', 'forgetReviewBoards', 'deskStoreSync', 'coerceAgendaStore', 'cloneJson',
    'writeAgendaStoreAndSync', 'redrawDeskFromState', 'state', 'document', 'syncRestoredMemoReferences',
    'syncViewportAgendaRail',
    `${applyImportSrc}\nreturn applyPortableImport;`,
  )(
    () => {}, () => {}, () => sync, () => ({ agendas: {}, meta: {} }), v => JSON.parse(JSON.stringify(v)),
    () => true, redrawDeskFromState, state, doc,
    (views) => { memoResynced = views.length; },
    () => orderLog.push(['rail']),
  );

  const out = await applyPortableImport({
    desk: { generation: 2 },
    boards: [{ boardId: 'board-import-1', title: '복사본' }],
    chats: [{ clientThreadId: importedThreadId, sourceThreadId: 'thread-orig-1', idChanged: true }],
    profiles: [{ status: 'imported' }],
  });

  assert.deepEqual(out, { redrawn: true });
  assert.equal(orderLog[0][0], 'redraw', 'preserves redraw -> history order');
  assert.equal(orderLog[1][0], 'history-start', 'loadLocalHistory runs right after redraw');
  assert.equal(orderLog[2][0], 'history-done', 'loadLocalHistory is awaited before returning');
  assert.equal(retryClicks, 1, 'auto-heals .egd-board-missing chat card with 0 manual clicks');
  assert.equal(doc.querySelectorAll('.egd-board-missing').length, 0, '0 broken placeholders remain');
  assert.equal(doc.querySelector('.egd-chat-card .egd-codex-input')?.value, koreanDraft, 'exact Korean NFC+NFD draft appears live in DOM');
  assert.equal(state.codex.threadDrafts['existing-thread'], '기존 초안', 'existing local drafts preserved');
  assert.equal(Object.hasOwn(state.codex.threadDrafts, '__proto__'), false, 'proto keys blocked');
  assert.equal(Object.hasOwn(state.codex.threadDrafts, 'constructor'), false, 'constructor key blocked');
  assert.equal(memoResynced, 1, 're-syncs memo anchor references after healing chat card');
  assert.equal(connectorsSynced, 1, 're-syncs connectors after healing chat card');
  assert.equal(chromeSynced, 1, 're-syncs chrome layer after healing chat card');
});

// ============================================================================
// W13-D3 (P1): Settings card tab click preserves focus (click -> ArrowRight works)
//              and viewport resize / spawn at 1024x640 clamps height above dock
// ============================================================================
test('W13-D3 (P1): Settings card preserves focus on tab click for click->ArrowRight and fits inside 1024x640 safe viewport', () => {
  // 1) EGDeskSurfaceState.sys.mjs sizing contract
  assert.deepEqual(SurfaceState.CANVAS_VIEW_SIZES.settings, { width: 600, height: 600, minWidth: 420, minHeight: 320 });
  assert.deepEqual(SurfaceState.canvasViewSize('settings', { width: 1200, height: 740 }), { width: 600, height: 600, minWidth: 420, minHeight: 320 });
  assert.deepEqual(SurfaceState.canvasViewSize('settings', { width: 880, height: 484 }), { width: 600, height: 484, minWidth: 420, minHeight: 320 });
  assert.deepEqual(SurfaceState.canvasViewSize('settings', { width: 300, height: 250 }), { width: 420, height: 320, minWidth: 420, minHeight: 320 });

  // 2) Real spawnSettingsCard tab focus + 1024x640 resize clamping
  const settingsSrc = sliceBetween(surfaceJs, '  function spawnSettingsCard(', '  function resolveBrowserCard(');
  const { doc, layer } = createMiniDom();
  const el = makeElHelper(doc);
  const winListeners = new Map();
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, fn) { const list = winListeners.get(type) || []; list.push(fn); winListeners.set(type, list); },
    removeEventListener(type, fn) { winListeners.set(type, (winListeners.get(type) || []).filter(f => f !== fn)); },
    dispatch(type) { for (const fn of [...(winListeners.get(type) || [])]) fn({ type }); },
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: cb => { cb(); return 1; },
  };
  let safeRectNow = { left: 112, top: 76, right: 1416, bottom: 814, width: 1304, height: 738 };
  let chromeSyncs = 0;

  const state = {
    codex: {
      connected: false,
      authStatus: {},
      engines: {},
      chatCapabilities: [],
      threads: [],
      activeThreadId: null,
      chatProtocol: { runs: {} },
    },
    codexBridge: {
      subscribe: () => () => {},
      profileCatalog: () => ({ profiles: [], status: 'idle' }),
      loadProfiles: async () => {},
      refreshAuthStatus: async () => {},
      onChange: () => () => {},
    },
    cardFullscreen: null,
    cardChromeLayer: { syncNow: () => { chromeSyncs += 1; } },
    canvasConnectors: { syncAll: () => {} },
    entityFrames: null,
  };

  const spawnSettingsCard = new Function(
    'singletonSourceRef', 'focusOpenSourceCard', 'cardSeq', 'resolveCanvasCardPlacement', 'safeViewportRect',
    'safeViewportWorldRect', 'el', 'cardZ', 'closeCanvasCard', 'toggleCardFullscreen', 'isCardFullscreen',
    'syncCardMinimizedTile', 'state', 'document', 'window', 'deskIcon', 'AccountSettingsView', 'ChatState',
    'DisplaySettings', 'ContextSuggestSettings', 'SurfaceState', 'readDisplaySettings', 'saveDisplaySettings',
    'keycastSettingsViews', 'readKeycastMode', 'setKeycastMode', 'registerSourceRefCard',
    'bindCardSourceRef', 'installCardHeaderFullscreenToggle', 'focusCanvasCard', 'canvasZoom',
    'markAgendaDirty', 'revealPlacedCanvasCard', 'createSettingsProfileTransfer', 'spawnTerminalCard',
    'openHostActivityCard', 'settingsProfileAccountKey', 'setActiveEntity', 'codexBridgeNotice',
    'codexProfileAvatar', 'boardNotice',
    `${settingsSrc}\nreturn spawnSettingsCard;`,
  )(
    (k, v) => ({ kind: k, ...v }), () => null, 0,
    () => ({ x: 419, y: 72, width: 600, height: 600, inView: true }),
    () => safeRectNow,
    () => ({ left: safeRectNow.left, top: safeRectNow.top, right: safeRectNow.right, bottom: safeRectNow.bottom }),
    el, 10, () => {}, () => {}, () => false, () => {}, state, doc, win,
    name => el('svg', { data: { icon: name } }),
    AccountSettingsView,
    ChatState,
    DisplaySettings,
    ContextSuggestSettings,
    SurfaceState,
    () => ({ theme: 'system', motion: 'system', keycast: 'off' }),
    next => DisplaySettings.normalizeDisplaySettings(next),
    new Set(), () => 'off', () => {},
    () => {}, () => {}, () => {}, () => {}, () => 1, () => {}, () => {},
    () => ({ mount: () => {}, sync: () => {}, dispose: () => {}, view: () => ({}), render: () => el('div') }),
    () => null, () => {}, () => '', () => {},
    () => ({ state: 'online', text: '' }),
    () => el('span'),
    () => {},
  );

  const card = spawnSettingsCard();
  if (!card.isConnected) layer.appendChild(card);

  // At 1440x900: stays 600x600
  assert.equal(card.style.height, '600px');

  // Click each tab -> focus MUST stay on the clicked tab (not drop to #egd-canvas-viewport!)
  for (const tid of ['account', 'agents', 'display', 'data']) {
    const btn = card.querySelector(`[data-testid="settings-tab-${tid}"]`);
    assert.ok(btn, `tab ${tid} exists`);
    btn.click();
    const liveBtn = card.querySelector(`[data-testid="settings-tab-${tid}"]`);
    assert.strictEqual(doc.activeElement, liveBtn, `clicking settings-tab-${tid} keeps focus on live tab button`);
    assert.equal(liveBtn.getAttribute('aria-selected'), 'true');
  }

  // Click account -> immediately press ArrowRight -> MUST advance to settings-tab-agents
  card.querySelector('[data-testid="settings-tab-account"]').click();
  assert.equal(doc.activeElement?.dataset?.testid, 'settings-tab-account');
  doc.activeElement.dispatchEvent({ type: 'keydown', key: 'ArrowRight', isComposing: false, keyCode: 39 });
  assert.equal(card.querySelector('[role="tab"][aria-selected="true"]')?.dataset?.testid, 'settings-tab-agents');
  assert.equal(doc.activeElement?.dataset?.testid, 'settings-tab-agents');

  // Spawn at 1024x640 safe viewport height (478px): initial height clamps cleanly without adding any window resize listener!
  assert.equal((winListeners.get('resize') || []).length, 0, 'spawnSettingsCard must NOT register a window resize listener (Desk-Keep rule)');
  safeRectNow = { left: 112, top: 76, right: 1000, bottom: 554, width: 888, height: 478 };
  const card1024 = spawnSettingsCard({ openMode: 'new' });
  const h1024 = Number.parseFloat(card1024.style.height);
  assert.equal(h1024, 476, 'Settings card clamps initial spawned height to safe viewport height minus border at 1024x640');
  assert.ok(72 + h1024 + 2 <= safeRectNow.bottom, `top (72) + height (${h1024}) + 2px border stays clear above dock (${safeRectNow.bottom})`);
  card1024._cleanup();
  card._cleanup();

  // Pure-CSS viewport max-height guard sits cleanly after frozen CSS line 17856 (handles live window resize with 0 JS geometry writes)
  const cssLines = surfaceCss.split('\n');
  const ruleLine = cssLines.findIndex(line => line.includes('.egd-canvas-card.egd-settings-card:not(.egd-card-fullscreen, .egd-card-collapsed, .egd-side-dock-card)'));
  assert.ok(ruleLine >= 17856, 'Settings viewport max-height CSS rule sits after frozen line 17856');
  assert.match(surfaceCss.slice(surfaceCss.indexOf('/* -- Wave 13 Live Gecko Settings Viewport Fit BEGIN -- */')), /max-height:\s*max\(320px,\s*calc\(100vh - 156px\)\);/);
});

// ============================================================================
// W13-D4 (P1): Board version rollback preserves projection.offset (0px drift)
// ============================================================================
test('W13-D4 (P1): applyBoardBodyLocally preserves existing projection.offset so rolled-back cards restore at exact 0px drift', async () => {
  const applySrc = sliceBetween(surfaceJs, '  async function applyBoardBodyLocally(', '  // A restore advances its own view');
  const switchSrc = sliceBetween(surfaceJs, '  function switchAgenda(', '  function canSaveLocalBoardView(');
  const openSrc = sliceBetween(surfaceJs, '  function openBoardSnapshot(', '  function retargetRestoredEntityId(');
  const { doc } = createMiniDom();

  const v1Body = {
    agenda: { id: 'board-w13-rollback', title: '결제 게이트 롤백 보드' },
    cards: [
      { id: 'c1', type: 'chat', geometry: { x: 120, y: 110, width: 340, height: 380 } },
      { id: 'c2', type: 'browser', geometry: { x: 520, y: 110, width: 390, height: 260 } },
      { id: 'c3', type: 'memo', geometry: { x: 520, y: 410, width: 240, height: 164 } },
    ],
    shapes: [],
  };

  const store = {
    activeAgendaId: 'board-w13-rollback',
    agendas: { 'board-w13-rollback': structuredClone(v1Body) },
    meta: { 'board-w13-rollback': { id: 'board-w13-rollback', title: '결제 게이트 롤백 보드', createdAt: 1, updatedAt: 1 } },
  };

  const state = {
    boardSelectionRevision: 1,
    boardRoomSelectionRevision: 1,
    canvasSelectionRevision: 0,
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    agenda: { suppressDirty: false, activeAgendaId: 'board-w13-rollback' },
    codex: { activeThreadId: 't1', boardDrawUi: false },
    boards: {
      activeProjectionId: 'egd-board-6',
      projections: {
        'egd-board-6': { id: 'egd-board-6', boardId: 'board-w13-rollback', title: '결제 게이트 롤백 보드', offset: { x: 0, y: 0 }, members: [] },
      },
    },
  };

  const mountedCoords = [];
  const api = new Function(
    'state', 'document', 'coerceAgendaStore', 'safeLocalBoardSnapshot', 'writeAgendaStoreAndSync',
    'captureBoardReveal', 'completeAgendaClose', 'boardReopening', 'boardRestoreByClose',
    'currentBoardRestoreView', 'boardCloseActiveRevision', 'BoardLifecycle', 'boardNotice',
    'closeAgendaSwitcher', 'SurfaceState', 'persistentEntityGeometry', 'safeViewportWorldRect',
    'safeViewportRect', 'BoardDraw', 'mountBoardMember', 'restoreBoardGroups', 'syncRestoredMemoReferences',
    'refreshBoardRegion', 'bindActiveBoardProjection', 'syncViewportAgendaRail', 'selectBoardProjection',
    'scheduleDeskSessionSave', 'cardSeq',
    `${applySrc}\n${switchSrc}\n${openSrc}\nreturn { applyBoardBodyLocally, openBoardSnapshot };`,
  )(
    state, doc,
    () => structuredClone(store),
    b => structuredClone(b),
    next => { Object.assign(store, structuredClone(next)); return true; },
    () => ({ order: 1, activation: { order: 0 }, canReveal: () => false }),
    async ({ projectionId }) => { delete state.boards.projections[projectionId]; return true; },
    new Map(), new Map(), () => ({ activation: { order: 0 } }), new WeakMap(),
    { isBoardTrashed: () => false }, () => {}, () => {},
    {
      ...SurfaceState,
      // Simulate auto-placement shifting by (+215, +54) if offset wasn't preserved!
      placeCanvasView: ({ size }) => ({ x: (size.x || 0) + 215, y: (size.y || 0) + 54, width: size.width, height: size.height, inView: true }),
    },
    () => ({ x: 0, y: 0, width: 100, height: 100 }),
    () => ({ left: 100, top: 76, right: 1400, bottom: 820 }),
    () => ({ left: 100, top: 76, right: 1400, bottom: 820, width: 1300, height: 744 }),
    { drawnOpenOffset: () => ({ x: 999, y: 888 }) },
    (proj, member) => {
      const g = member.record.geometry;
      mountedCoords.push({ id: member.sourceId, x: g.x + proj.offset.x, y: g.y + proj.offset.y });
    },
    () => {}, () => {},
    () => ({ x: 0, y: 0, width: 900, height: 500 }),
    () => {}, () => {}, () => {}, () => {}, 7,
  );

  const ok = await api.applyBoardBodyLocally('board-w13-rollback', v1Body);
  assert.equal(ok, true);
  assert.deepEqual(mountedCoords, [
    { id: 'c1', x: 120, y: 110 },
    { id: 'c2', x: 520, y: 110 },
    { id: 'c3', x: 520, y: 410 },
  ], 'rolled-back cards MUST keep exact V1 world coordinates (dx=0, dy=0)');
  assert.equal(state.boards._restoreOffsets?.size ?? 0, 0, 'temporary _restoreOffsets map cleaned up after reopen');
  assert.equal(Object.keys(state.boards).includes('_restoreOffsets'), false, '_restoreOffsets must be non-enumerable');
});

// ============================================================================
// W13-D5 (P1): Connector pill left-rail/left-edge guard & 2.00x zoom maxWidthPx
// ============================================================================
test('W13-D5 (P1): Narrow-gap connector pill avoids #egd-preset-bag / left edge (x>=safeLeftWorldX) and 2.00x zoom widens screen maxWidthPx', () => {
  // Part A: Wave 13 S1 exact narrow-gap geometry where bottom is blocked by Memo and top hits top rail (safeTopWorldY=58)
  const chatRect = { x: 112, y: 88, width: 360, height: 420 };
  const browserRect = { x: 510, y: 88, width: 410, height: 290 };
  const memoRect = { x: 510, y: 410, width: 240, height: 164 };
  const geom = Connectors.computeCanvasConnectorPath(chatRect, browserRect);
  const rawPlacement = Connectors.resolveConnectorPillPlacement(geom, geom.midpoint, {
    label: '실시간 지표 확인',
    cardRects: [chatRect, browserRect, memoRect],
    zoom: 1,
  });
  const resolved = Connectors.resolveConnectorPillClearOfObstacles(rawPlacement, geom, {
    fromRect: chatRect,
    toRect: browserRect,
    cardRects: [chatRect, browserRect, memoRect],
    obstacleRects: [
      { x: 112, y: 56, width: 360, height: 32 },
      { x: 510, y: 56, width: 410, height: 32 },
    ],
    label: '실시간 지표 확인',
    zoom: 1,
    screenLabels: true,
    safeTopWorldY: 58,
    safeLeftWorldX: 106,
  });
  const pillBox = Connectors.computeConnectorPillWorldBox(resolved, {
    label: '실시간 지표 확인',
    zoom: 1,
    screenLabels: true,
  });
  assert.ok(pillBox.x - pillBox.halfWidth >= 106, `pill left (${pillBox.x - pillBox.halfWidth}) must clear #egd-preset-bag safeLeftWorldX=106`);
  assert.ok(pillBox.x - pillBox.halfWidth >= 0, 'pill must never clip off left viewport edge (x < 0)');
  assert.notEqual(resolved.outerSide, 'left', 'must not pick left outer-escape behind board rail');

  // Controller integration with #egd-preset-bag in DOM
  const { doc, layer } = createMiniDom();
  const bag = doc.createElement('div');
  bag.id = 'egd-preset-bag';
  bag._rect = { left: 14, top: 64, width: 84, height: 400, right: 98, bottom: 464 };
  doc.body.appendChild(bag);
  const rail = doc.createElement('div');
  rail.id = 'egd-desk-rail';
  rail._rect = { left: 0, top: 0, width: 1440, height: 52, right: 1440, bottom: 52 };
  doc.body.appendChild(rail);
  const rectMap = new Map([['chat', chatRect], ['browser', browserRect], ['memo', memoRect]]);
  const ctrl = Connectors.createCanvasConnectorController({
    document: doc,
    window: { innerWidth: 1440, innerHeight: 900 },
    canvasLayer: layer,
    getTargetRect: (_k, id) => rectMap.get(id) || null,
    listTargets: () => [...rectMap.entries()].map(([id, rect]) => ({ kind: 'card', id, rect })),
    getZoom: () => 1,
    clientToWorld: (x, y) => ({ x, y }),
  });
  ctrl.store.addConnector({ id: 'c-s1', from: { kind: 'card', id: 'chat' }, to: { kind: 'card', id: 'browser' }, label: '실시간 지표 확인', state: 'active' });
  ctrl.syncAll();
  const renderedPill = layer.querySelector('.egd-desk-connector-pill');
  assert.ok(renderedPill);
  const renderedLeft = Number.parseFloat(renderedPill.style.left);
  assert.ok(renderedLeft >= 160, `controller pill center (${renderedLeft}) must clear left rail (bag right=98 + halfWidth)`);
  ctrl.dispose();

  // Part B: 2.00x zoom screen-space maxWidthPx avoids over-truncation in a 200px screen corridor
  const zoomGeom = {
    from: { x: 460, y: 260, side: 'right' },
    to: { x: 560, y: 260, side: 'left' },
    axis: 'horizontal',
    midpoint: { x: 510, y: 260 },
  };
  const at1x = Connectors.resolveConnectorPillPlacement(zoomGeom, zoomGeom.midpoint, { label: '운영 지표 검증', zoom: 1 });
  const at15x = Connectors.resolveConnectorPillPlacement(zoomGeom, zoomGeom.midpoint, { label: '운영 지표 검증', zoom: 1.5 });
  const at2x = Connectors.resolveConnectorPillPlacement(zoomGeom, zoomGeom.midpoint, { label: '운영 지표 검증', zoom: 2 });
  assert.equal(at1x.maxWidthPx, 81, '1.00x baseline maxWidthPx unchanged');
  assert.ok(at15x.maxWidthPx >= 120, `1.50x maxWidthPx (${at15x.maxWidthPx}) widens for 150px screen corridor`);
  assert.equal(at2x.maxWidthPx, 160, '2.00x widens screen maxWidthPx to 160px inside 200px screen corridor');

  // Verify controller passes live zoom into resolveConnectorPillPlacement
  const zoomDom = createMiniDom();
  const zRects = new Map([
    ['a', { x: 100, y: 100, width: 360, height: 320 }],
    ['b', { x: 560, y: 100, width: 360, height: 320 }],
  ]);
  const zCtrl = Connectors.createCanvasConnectorController({
    document: zoomDom.doc,
    window: { innerWidth: 1440, innerHeight: 900 },
    canvasLayer: zoomDom.layer,
    getTargetRect: (_k, id) => zRects.get(id) || null,
    listTargets: () => [...zRects.entries()].map(([id, rect]) => ({ kind: 'card', id, rect })),
    getZoom: () => 2,
    clientToWorld: (x, y) => ({ x: x / 2, y: y / 2 }),
  });
  zCtrl.store.addConnector({ id: 'c-z2', from: { kind: 'card', id: 'a', side: 'right' }, to: { kind: 'card', id: 'b', side: 'left' }, label: '운영 지표 검증', state: 'active' });
  zCtrl.syncAll();
  const zPill = zoomDom.layer.querySelector('.egd-desk-connector-pill');
  assert.equal(zPill.style.maxWidth, '160px', 'rendered pill maxWidth widens to 160px at 2.00x zoom');
  zCtrl.dispose();
});

// ============================================================================
// W13-D6 (P2): Board Version History summary includes memo & widget labels
// ============================================================================
test('W13-D6 (P2): EGDeskRecoveryState board/desk preview counts memo and widget cards honestly', () => {
  const threeCardPreview = RecoveryState.boardBodyPreview({
    agenda: { id: 'b1', title: '결제 게이트 롤백 보드' },
    cards: [
      { id: 'c1', type: 'chat' },
      { id: 'c2', type: 'browser' },
      { id: 'c3', type: 'memo' },
    ],
    shapes: [],
  });
  assert.equal(threeCardPreview.cardCount, 3);
  assert.equal(threeCardPreview.kinds, '대화 1 · 브라우저 1 · 메모 1');

  const fourCardPreview = RecoveryState.boardBodyPreview({
    agenda: { id: 'b2', title: '위젯 포함 보드' },
    cards: [
      { id: 'c1', type: 'chat' },
      { id: 'c2', type: 'browser' },
      { id: 'c3', type: 'memo' },
      { id: 'c4', type: 'widget' },
    ],
    shapes: [],
  });
  assert.equal(fourCardPreview.cardCount, 4);
  assert.equal(fourCardPreview.kinds, '대화 1 · 브라우저 1 · 메모 1 · 위젯 1');

  const deskPreview = RecoveryState.deskStatePreview({
    agenda: { id: 'd1', title: '데스크' },
    cards: [{ id: 'c1', type: 'memo' }, { id: 'c2', type: 'widget' }],
    shapes: [],
    boardProjections: { projections: {} },
  });
  assert.equal(deskPreview.cardCount, 2);
  assert.equal(deskPreview.kinds, '메모 1 · 위젯 1');
});

// ============================================================================
// W13-D7 (P2): #egd-board-history sets aria-modal="true" and traps Tab focus
// ============================================================================
test('W13-D7 (P2): #egd-board-history sets aria-modal="true" and traps Tab / Shift+Tab cleanly without hijacking IME', async () => {
  const openSrc = sliceBetween(surfaceJs, '  async function openBoardHistoryPanel(', '  async function loadBoardHistory(');
  const { doc } = createMiniDom();
  const el = makeElHelper(doc);
  const boardHistory = { boardId: null, title: '', rows: [], page: null, selected: null, record: null, confirming: false, busy: false, loading: false, message: null, failed: false };
  let btns = [];

  const openBoardHistoryPanel = new Function(
    'closeBoardHistoryPanel', 'dismissTransientDeskPopovers', 'document', 'closeJointPanelIfOpen',
    'boardHistory', 'boardTitleFor', 'el', 'renderBoardHistoryPanel', 'loadBoardHistory',
    `${openSrc}\nreturn openBoardHistoryPanel;`,
  )(
    () => doc.getElementById('egd-board-history')?.remove(),
    () => {},
    doc,
    () => {},
    boardHistory,
    () => '결제 게이트 롤백 보드',
    el,
    () => {
      const panel = doc.getElementById('egd-board-history');
      if (!panel) return;
      const b1 = el('button', { type: 'button', data: { testid: 'board-history-close' } }, '닫기');
      const b2 = el('button', { type: 'button', data: { testid: 'board-history-row' } }, '버전 2');
      const b3 = el('button', { type: 'button', data: { testid: 'board-history-revert' } }, '이 버전으로 되돌리기');
      btns = [b1, b2, b3];
      panel.replaceChildren(b1, b2, b3);
    },
    async () => {},
  );

  const panel = await openBoardHistoryPanel('board-w13-rollback');
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.getAttribute('aria-modal'), 'true', '#egd-board-history MUST have aria-modal="true"');
  assert.equal(btns.length, 3);

  // Tab on last button wraps to first button
  btns[2].focus();
  const evForward = panel.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, isComposing: false, keyCode: 9 });
  assert.equal(evForward.defaultPrevented, true, 'Tab on last button prevents default');
  assert.strictEqual(doc.activeElement, btns[0], 'Tab wraps focus from last button to first button');

  // Shift+Tab on first button wraps to last button
  btns[0].focus();
  const evBack = panel.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true, isComposing: false, keyCode: 9 });
  assert.equal(evBack.defaultPrevented, true, 'Shift+Tab on first button prevents default');
  assert.strictEqual(doc.activeElement, btns[2], 'Shift+Tab wraps focus from first button to last button');

  // IME composing Tab is NOT hijacked
  btns[2].focus();
  const evIme = panel.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, isComposing: true, keyCode: 229 });
  assert.equal(evIme.defaultPrevented, false, 'IME composing Tab is ignored');
  assert.strictEqual(doc.activeElement, btns[2]);
});
