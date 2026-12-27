import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const decl = name => {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
};
const compile = (names, result, deps) => new Function(...Object.keys(deps), `${names.map(decl).join('\n')}\nreturn ${result};`)(...Object.values(deps));
function fixture() {
  let document;
  class Node {
    constructor(tag, props = {}, ...children) {
      this.tag = tag; this.children = children.filter(Boolean); this.props = props; this.listeners = {};
      this.dataset = props.data || {}; this.id = props.id; this.isConnected = true; this.style = {};
      this.value = props.value || ''; this.checked = false;
      const classes = new Set((props.class || '').split(' '));
      this.classList = { contains: id => classes.has(id), add: id => classes.add(id) };
    }
    appendChild(node) { this.children.push(node); }
    replaceChildren(...nodes) { this.children = nodes; if (this.tag === 'select') this.value = nodes[0]?.value || ''; }
    focus() { document.activeElement = this; }
    remove() { this.isConnected = false; }
    setAttribute(k, v) { this.props[k] = v; }
    removeAttribute(k) { delete this.props[k]; }
    insertBefore(node) { this.children.unshift(node); }
    addEventListener(k, f) { (this.listeners[k] ||= []).push(f); }
    removeEventListener() {}
    matches(s) { return s.replace(':scope > ', '').split('.').slice(1).every(c => this.classList.contains(c)); }
    querySelectorAll(s) { return this.children.filter(n => n instanceof Node && n.isConnected && n.matches(s)); }
    querySelector(s) { return this.querySelectorAll(s)[0] || null; }
    all(f) { return this.children.flatMap(n => n instanceof Node ? [...(n.isConnected && f(n) ? [n] : []), ...n.all(f)] : []); }
    fire(type, fields = {}) { const e = { target: this, preventDefault() {}, stopPropagation() {}, ...fields }; this.props[`on${type}`]?.(e); for (const f of this.listeners[type] || []) f(e); }
    closest(s) { return s.split(', ').some(p => this.matches(p)) ? this : null; }
  }
  const el = (...args) => new Node(...args);
  const root = el('root'), layer = el('layer'), viewport = el('viewport');
  root.appendChild(layer);
  document = { documentElement: root, getElementById: id => root.all(n => n.id === id)[0], querySelectorAll: s => layer.querySelectorAll(s) };
  const card = (id, kind = 'memo', selected = false, data = {}) => {
    const node = el('div', { id, class: `egd-canvas-card egd-${kind}-card${selected ? ' egd-entity-selected' : ''}`, data });
    layer.appendChild(node); return node;
  };
  const by = id => root.all(n => n.dataset.testid === id).at(-1);
  return { document, el, root, layer, viewport, card, by, Node };
}

test('new Board submit checks chosen local members, rejects empty name, and writes the scrubbed subset', () => {
  const f = fixture();
  f.card('suggested', 'memo', true); f.card('kept-chat', 'chat', true); f.card('added', 'browser');
  f.card('restricted', 'memo', true, { jointManaged: 'card' });
  const privateBrowser = f.card('private-browser', 'browser', true);
  privateBrowser._xulBrowser = { browsingContext: { originAttributes: { privateBrowsingId: 1 } } };
  const store = { agendas: {}, meta: {} }, state = { boards: { projections: {} }, agenda: {} };
  const writes = [], versions = [];
  const open = compile(['canSaveLocalBoardView', 'cardKindForPersistence', 'showBoardScopeChooser', 'createNewAgenda',
    'saveCurrentAgendaState', 'serializeAgendaSnapshot', 'safeLocalBoardSnapshot', 'boardStoredChatRuntime', 'boardGroupsForMembers'], 'createNewAgenda', {
    ...f, state, CanvasLayout, RecoveryState, cardLabelForViewportRail: node => node.id, newAgendaId: () => 'test-board',
    serializeCardState: node => ({ id: node.id, type: node.id === 'kept-chat' ? 'chat' : node.id === 'added' ? 'browser' : 'memo',
      runtimeState: node.id === 'kept-chat' ? { activeThreadId: 'fake-room', threadBinding: { clientThreadId: 'fake-room' } } : { uri: 'https://example.invalid/page?fixture=private#session', credentials: { value: 'fake' } } }),
    coerceAgendaStore: () => structuredClone(store), writeAgendaStoreAndSync: next => (writes.push(next), true),
    syncBoardToStore: (...args) => versions.push(args), syncViewportAgendaRail() {}, scheduleDeskSessionSave() {},
    bindSavedBoardInPlace() {}, boardNotice() {}, boardDoneNotice() {},
  });
  const dialog = open();
  const inputs = dialog.all(n => n.tag === 'input'), name = inputs[0];
  assert.equal(f.document.activeElement, name);
  assert.deepEqual(inputs.slice(1).map(n => [n.dataset.viewId, n.checked]), [['suggested', true], ['kept-chat', true], ['added', false]]);
  const form = dialog.all(n => n.tag === 'form')[0];
  form.fire('submit'); assert.equal(name.props['aria-invalid'], 'true'); assert.equal(writes.length, 0);
  inputs[1].checked = false; inputs[1].fire('change'); inputs[3].checked = true; inputs[3].fire('change');
  name.value = ' Chosen '; form.fire('submit'); assert.equal(writes.length, 1);
  const saved = writes[0].agendas['test-board'];
  assert.deepEqual(saved.agenda.memberCardIds, ['kept-chat', 'added']); assert.equal(saved.agenda.title, 'Chosen');
  assert.deepEqual(saved.cards[0].runtimeState, {}); assert.equal(saved.cards[1].runtimeState.uri, 'https://example.invalid/page');
  assert.doesNotMatch(JSON.stringify(saved), /fake|private|restricted/);
  assert.deepEqual(versions[0][1], saved); assert.equal(dialog.isConnected, false);
});

test('placement menu and group controls attach and detach existing groups, reject cycles and undo without moving Views', () => {
  const f = fixture(), state = { boards: { projections: {} }, canvasGroups: [] };
  for (const id of ['a','b','c','d']) f.card(id, 'memo', true);
  f.card('fixed', 'memo', true, { layoutFixed: 'true' });
  const poses = new Map([...f.layer.children].map((node, i) => [node.id, { x: i * 100, y: 0, width: 80, height: 60 }]));
  const before = structuredClone(poses);
  const install = compile(['installCanvasPlacementOps'], 'installCanvasPlacementOps', { ...f, state, CanvasLayout,
    Element: f.Node, MutationObserver: class {observe() {} disconnect() {}}, window: { innerWidth: 900, innerHeight: 700,
      addEventListener() {}, removeEventListener() {}, requestAnimationFrame: () => 1 },
    registerEscapeLayer() {}, isCardFullscreen: () => false, cardLabelForViewportRail: n => n.id,
    markAgendaDirty() {}, scheduleDeskSessionSave() {}, boardNotice() {}, persistentEntityGeometry: n => poses.get(n.id),
    applyPersistentEntityGeometry: (n, p) => poses.set(n.id, p),
    ViewportExtras: { snapToggleView: () => ({}) },
  });
  install(f.viewport, f.layer);
  state.restoreCanvasGroups([{ id: 'inner', viewIds: ['a','b','fixed'] }, { id: 'outer', viewIds: ['c','d'] }], new Map());
  assert.deepEqual(state.canvasGroups[0].viewIds, ['a','b']);
  f.viewport.fire('contextmenu', { target: f.layer, clientX: 20, clientY: 20 });
  f.by('placement-parent-group').fire('click');
  assert.equal(f.document.getElementById('egd-placement-dialog').dataset.ofDesk, 'true', 'what is pressed there is not done to the card that happens to be chosen');
  const child = f.by('canvas-group-child'), parent = f.by('canvas-group-parent');
  child.value = 'inner'; parent.value = 'outer'; f.by('canvas-group-attach').fire('click');
  assert.deepEqual(state.canvasGroups[1].groupIds, ['inner']);
  child.value = 'outer'; parent.value = 'inner'; f.by('canvas-group-attach').fire('click');
  assert.deepEqual(state.canvasGroups[1].groupIds, ['inner']);
  child.value = 'inner'; parent.value = 'outer'; f.by('canvas-group-detach').fire('click');
  assert.equal(state.canvasGroups[1].groupIds, undefined);
  assert.equal(state.undoCanvasLayout(), true); assert.deepEqual(state.canvasGroups[1].groupIds, ['inner']);
  assert.deepEqual(poses, before);
});

test('group depth is capped; valid deep graph round-trips with separate group and View identities', () => {
  const groups = [{ id: 'g1', viewIds: ['g1', 'b'] }];
  for (let i = 2; i <= CanvasLayout.CANVAS_GROUP_MAX_DEPTH; i++) groups.push({ id: `g${i}`, viewIds: [`v${i}`], groupIds: [`g${i - 1}`] });
  const depth = CanvasLayout.CANVAS_GROUP_MAX_DEPTH;
  const root = `g${depth}`;
  const over = CanvasLayout.createCanvasGroup(groups, ['outside'], { id: 'too-deep', groupIds: [root] });
  assert.equal(over.changed, false);
  assert.equal(CanvasLayout.changeCanvasGroupParent(groups, root, 'g1').changed, false);
  assert.equal(CanvasLayout.changeCanvasGroupParent(groups, 'g1', 'g2').changed, false);
  const restored = CanvasLayout.remapCanvasGroups(JSON.parse(JSON.stringify(groups)), new Map([['g1', 'live-member']]), id => `restored-${id}`);
  assert.deepEqual(restored[1].groupIds, ['restored-g1']);
  assert.deepEqual(restored[0].viewIds, ['live-member', 'b']);
  const move = CanvasLayout.expandCanvasGroupSelection(restored, ['live-member', 'b', `v${depth}`]);
  assert.equal(move.length, depth + 1);
  assert.equal(move.length, new Set(move).size);
});

function boardRequests() {
  let sent = Promise.withResolvers();
  const pending = [], notices = [];
  const sync = RecoveryState.createDeskStoreSync({
    onNotice: message => notices.push(message),
    request(method, path, body) {
      const reply = Promise.withResolvers();
      sent.resolve();
      sent = Promise.withResolvers();
      pending.push({ route: `${method} ${path}`, body, ...reply });
      return reply.promise;
    },
  });
  const take = route => {
    const request = pending.shift();
    assert.equal(request?.route, route);
    return request;
  };
  const next = async route => {
    if (!pending.length) await sent.promise;
    return take(route);
  };
  const observe = () => sync.observeBridge({ deskStorageReady: true });
  const connect = async headRevision => {
    const connecting = observe();
    take('GET /v1/desk/current').resolve({ status: 200, body: { generation: 1 } });
    const boards = [{ boardId: 'B', headRevision: 70 }];
    if (headRevision != null) boards.push({ boardId: 'A', headRevision });
    (await next('GET /v1/boards')).resolve({ status: 200, body: { boards } });
    assert.equal((await connecting).connected, true);
  };
  return { sync, notices, pending, take, next, observe, connect };
}

test('Board head: late pages and import lists cannot lower the next save or revert', async () => {
  const { sync, connect, take } = boardRequests();
  await connect(4);
  const history = sync.boardRevisions('A', { before: 3 });
  const page = take('GET /v1/boards/A/revisions?limit=50&before=3');
  const reload = sync.reloadAfterImport({ desk: false });
  const list = take('GET /v1/boards');
  const save = sync.saveBoard('A', {});
  const put = take('PUT /v1/boards/A');
  assert.equal(put.body.expectedRevision, 4);
  put.resolve({ status: 200, body: { revision: 5 } });
  assert.equal((await save).headRevision, 5);
  page.resolve({ status: 200, body: { headRevision: 4, revisions: [{ revision: 2 }] } });
  assert.equal((await history).headRevision, 4);
  assert.equal(sync.knownHead('A'), 5);
  list.resolve({ status: 200, body: { boards: [{ boardId: 'A', headRevision: 4 }, { boardId: 'B', headRevision: 71 }] } });
  assert.equal((await reload).reloaded, true);
  assert.equal(sync.knownHead('B'), 71);
  const revert = sync.revertBoard('A', 2);
  const post = take('POST /v1/boards/A/revert');
  assert.deepEqual(post.body, { revision: 2, expectedRevision: 5 });
  post.resolve({ status: 409, body: { code: 'BOARD_REVISION_CONFLICT', headRevision: 6 } });
  assert.deepEqual(await revert, { conflict: true, headRevision: 6 });
  const next = sync.saveBoard('A', {});
  const follow = take('PUT /v1/boards/A');
  assert.equal(follow.body.expectedRevision, 5, 'built on the version this window has seen');
  follow.resolve({ status: 409, body: { code: 'BOARD_REVISION_CONFLICT', headRevision: 9 } });
  assert.equal((await next).headRevision, 9);
  assert.equal(sync.knownHead('A'), 6);
});

test('Board head: late writes keep their own results without replacing newer history', async () => {
  const { sync, connect, take } = boardRequests();
  await connect(4);
  const save = sync.saveBoard('A', {}), put = take('PUT /v1/boards/A');
  const explicit = sync.saveBoardAsNewVersion('A', {}, { headRevision: 5 });
  const chosen = take('PUT /v1/boards/A');
  assert.equal(chosen.body.expectedRevision, 5);
  const revert = sync.revertBoard('A', 2), post = take('POST /v1/boards/A/revert');
  const conflict = sync.revertBoard('A', 1), stale = take('POST /v1/boards/A/revert');
  const history = sync.boardRevisions('A');
  take('GET /v1/boards/A/revisions?limit=50').resolve({ status: 200, body: { headRevision: 7 } });
  await history;
  put.resolve({ status: 200, body: { revision: 4, unchanged: true } });
  assert.equal((await save).unchanged, true);
  chosen.resolve({ status: 200, body: { revision: 6 } });
  assert.equal((await explicit).headRevision, 6);
  post.resolve({ status: 200, body: { revision: 5, revertedFrom: 2 } });
  assert.equal((await revert).revision, 5);
  stale.resolve({ status: 409, body: { code: 'BOARD_REVISION_CONFLICT', headRevision: 5 } });
  assert.deepEqual(await conflict, { conflict: true, headRevision: 5 });
  assert.equal(sync.knownHead('A'), 7);
});

test('Board head: a new connection accepts lower or absent heads and ignores old save outcomes', async () => {
  const { sync, connect, take, notices } = boardRequests();
  await connect(4);
  const save = sync.saveBoard('A', {}), old = take('PUT /v1/boards/A');
  const error = sync.saveBoard('A', {}), bad = take('PUT /v1/boards/A');
  const lost = sync.saveBoard('B', {}), reject = take('PUT /v1/boards/B');
  sync.markOffline();
  await connect(2);
  const active = sync.saveBoard('A', {}), put = take('PUT /v1/boards/A');
  assert.equal(put.body.expectedRevision, 2);
  const before = sync.status();
  old.resolve({ status: 200, body: { revision: 5 } });
  bad.resolve({ status: 400, body: { code: 'INVALID' } });
  reject.reject(new Error('offline'));
  assert.equal((await save).revision, 5);
  assert.equal((await error).error, 'INVALID');
  assert.equal((await lost).offline, true);
  assert.equal(sync.pendingBoardSave('A'), active);
  assert.deepEqual(sync.status(), before);
  assert.deepEqual(notices, []);
  assert.equal(sync.knownHead('A'), 2);
  put.resolve({ status: 200, body: { revision: 3 } });
  await active;
  await sync.observeBridge(null);
  await connect(null);
  assert.equal(sync.knownHead('A'), null);
});

test('Board head: obsolete handshake cannot publish ready or clear a replacement handshake', async () => {
  const { sync, observe, take, next, pending } = boardRequests();
  const old = observe(), current = take('GET /v1/desk/current');
  await sync.observeBridge(null);
  const fresh = observe();
  assert.notEqual(fresh, old);
  const replacement = take('GET /v1/desk/current');
  current.resolve({ status: 200, body: { generation: 1 } });
  assert.equal((await old).ready, false);
  assert.equal(sync.status().mode, 'connecting');
  assert.equal(observe(), fresh);
  assert.equal(pending.length, 0);
  replacement.resolve({ status: 200, body: { generation: 1 } });
  const list = await next('GET /v1/boards');
  sync.markOffline();
  list.resolve({ status: 200, body: { boards: [{ boardId: 'A', headRevision: 8 }] } });
  assert.equal((await fresh).ready, false);
  assert.equal(sync.status().mode, 'offline');
  assert.equal(sync.knownHead('A'), null);
});
