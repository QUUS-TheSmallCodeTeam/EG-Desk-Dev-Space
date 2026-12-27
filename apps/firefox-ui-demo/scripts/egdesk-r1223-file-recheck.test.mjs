// A new file can reach the disk without a change event: macOS drops some under
// load, and the watcher publishes at most a fixed number per second. Here the
// real folder, File service, watcher, event bus, File card and File view run
// together while the operating system stays silent, as it does then.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEGDeskFileService } from '../helper/egdesk-file-service.mjs';
import { createConnectedRootWatcher } from '../helper/egdesk-file-watch.mjs';
import { createWorkflowEventBus } from '../helper/egdesk-event-bus.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';

// Unit DOM: real listeners run, and every write a screen would notice is counted.
class Element {
  constructor(document, tag) {
    Object.assign(this, { ownerDocument: document, tagName: tag, children: [], parentElement: null, attributes: {}, listeners: [],
      dataset: {}, style: {}, className: '', value: '', disabled: false, scrollTop: 0, _hidden: false, rect: null });
    this.classList = {
      contains: name => this.className.split(' ').includes(name),
      toggle: (name, on) => { const names = new Set(this.className.split(' ').filter(Boolean)); if (on) names.add(name); else names.delete(name); this.className = [...names].join(' '); },
    };
  }
  wrote() { this.ownerDocument.writes += 1; }
  get hidden() { return this._hidden; }
  set hidden(value) { this.wrote(); this._hidden = !!value; }
  set textContent(text) { this.text = String(text); this.replaceChildren(); }
  get textContent() { return (this.text || '') + this.children.map(child => child.textContent).join(''); }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentElement?.isConnected; }
  append(...children) { this.wrote(); for (const child of children) { child.remove(); child.parentElement = this; this.children.push(child); } }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) { this.wrote(); for (const child of this.children) child.parentElement = null; this.children = []; this.append(...children); }
  remove() { this.wrote(); if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
  setAttribute(key, value) { this.wrote(); this.attributes[key] = String(value); if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { this.wrote(); delete this.attributes[key]; }
  addEventListener(type, callback, options) { this.listeners.push({ type, callback, capture: options === true || options?.capture === true }); }
  matches(selector) {
    if (selector === '[hidden]') return this.hidden;
    const attr = /^\[([^=]+)="([^"]+)"\]$/.exec(selector);
    if (attr) return this.getAttribute(attr[1]) === attr[2];
    return selector.startsWith('.') ? this.className.split(' ').includes(selector.slice(1)) : this.tagName === selector;
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  contains(child) { for (let node = child; node; node = node.parentElement) if (node === this) return true; return false; }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return this.rect || this.ownerDocument.place?.(this) || { left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400 }; }
  focus() {
    const from = this.ownerDocument.activeElement;
    this.ownerDocument.activeElement = this;
    if (from !== this) this.fire('focusin', { relatedTarget: from });
  }
  fire(type, properties = {}) {
    const event = { type, target: this, preventDefault() {}, stopPropagation() { this.stopped = true; }, ...properties };
    const chain = []; for (let node = this; node; node = node.parentElement) chain.push(node);
    const run = (node, capture) => { for (const entry of node.listeners) if (entry.type === type && entry.capture === capture) entry.callback(event); };
    for (const node of [...chain].reverse()) { if (event.stopped) return; run(node, true); }
    for (const node of chain) { if (event.stopped) return; run(node, false); }
  }
  click() { if (!this.disabled) this.fire('click'); }
}
function screen() {
  const document = { writes: 0, activeElement: null, hidden: false, addEventListener() {} };
  document.createElement = tag => new Element(document, tag);
  document.body = document.createElement('body');
  document.querySelector = selector => document.body.querySelector(selector);
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  return document;
}
const until = async (predicate, what) => {
  const end = Date.now() + 3000;
  while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), what);
};
// Longer than the view waits before it re-lists a folder it heard about.
const quiet = () => new Promise(resolve => setTimeout(resolve, 400));

function draftStore() {
  const records = new Map();
  return {
    async create(record) { records.set(record.id, structuredClone(record)); },
    async get(id) { return structuredClone(records.get(id) || null); },
    async compareAndSwap(id, head, next) { assert.equal(records.get(id)?.head, head); records.set(id, structuredClone(next)); return structuredClone(next); },
  };
}

async function desk(t, { board = false } = {}) {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-recheck-')));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await fs.mkdir(path.join(folder, 'docs'));
  await fs.mkdir(path.join(folder, 'other'));
  for (const name of ['a.txt', 'm.txt', 'docs/one.txt', 'other/two.txt']) await fs.writeFile(path.join(folder, name), `${name}\n`);

  // The watcher is on, but the operating system never tells it anything.
  const bus = createWorkflowEventBus(), watched = [];
  const watcher = createConnectedRootWatcher({ bus, owner: 'recheck-test', watch: () => ({ close() {}, on() {} }) });
  t.after(() => watcher.close());
  let handles = 0;
  const helper = createEGDeskFileService({ draftStore: draftStore(), makeId: () => { handles += 1; return randomUUID(); },
    onRootRegistered: value => { watched.push(watcher.watchRoot(value)); } });
  const root = await helper.registerRoot(folder);
  assert.deepEqual(watched, [true], 'the folder is watched');

  const document = screen(), windowListeners = [], sizeObservers = [], asked = [], dirty = [];
  const connection = { live: true, answer: null, refusal: null }, git = { reads: 0 };
  const reads = [];
  const service = { ...helper,
    readFile: async input => { const read = await helper.readFile(input); reads.push(read.unchanged ? 'same' : 'text'); return read; },
    listDirectory: async input => { asked.push(input); const listed = await helper.listDirectory(input); await connection.answer; return listed; },
    gitStatus: async () => { git.reads += 1; return { available: false }; },
    openProject: async () => {
      if (!connection.live) return { source: null, project: null };
      if (connection.refusal) throw connection.refusal;
      return { source: 'board', project: { ...root, projectId: 'project', status: 'connected', title: '보드', scripts: [] } };
    } };
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value;
      else if (key === 'data') Object.assign(node.dataset, value);
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'style' || key === 'hidden' || key === 'id') node[key] = value;
      else node.setAttribute(key, value);
    }
    for (const child of children) { if (typeof child === 'string') node.textContent += child; else if (child) node.append(child); }
    return node;
  };
  const globals = { document,
    window: { AbortController, setTimeout, clearTimeout, innerWidth: 1200, innerHeight: 800,
      addEventListener: (type, callback) => windowListeners.push({ type, callback }) },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; sizeObservers.push(this); }
      observe() {} disconnect() {}
      width(width) { this.callback([{ contentRect: { width } }]); }
    },
    ChromeUtils: { importESModule: () => ({ ...FileView, createEGDeskFileServiceCallbacks: () => service }) } };
  const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(async () => {
    // A closed card leaves the Desk, which is what ends its look at the open file.
    for (const card of document.querySelectorAll('.egd-file-card')) { await card._fileView?.close(); card.remove(); }
    for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  });
  const zone = createFileCardZone({ FileCardState, allocCardSeq: () => 1, boardNotice() {}, chatBindingNonce: () => 'nonce', chatInputSourceForView() {},
    cloneJson: structuredClone, el, focusCanvasCard() {}, getCodexThreadById() {}, getProjectTarget: () => null, markAgendaDirty: reason => dirty.push(reason),
    openChatInputPanel() {}, resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 600, height: 400 }), revealPlacedCanvasCard() {}, spawnTerminalCard() {},
    spawnDeskWindowShell: options => {
      const card = el('article', { class: options.className, id: options.id }), slots = { identity: el('header'), actions: el('nav'), content: el('main') };
      card.append(slots.identity, slots.actions, slots.content); document.body.append(card); return { root: card, slots };
    },
    state: { codex: {} } });
  bus.subscribe({ owner: 'recheck-test', topics: ['file.changed'] }, event => { void zone.onWorkflowEvent({ type: 'workflow.event', v: 1, event }, () => true); });
  const card = zone.spawnFileCard(board
    ? { openMode: 'new', project: (await service.openProject()).project, projectTarget: { boardId: 'board', title: '보드' } }
    : { openMode: 'new', record: { root: { ...root, name: 'folder' } } });
  assert.equal(await card._fileReady, true);
  const items = () => card.querySelectorAll('[role="treeitem"]');
  const rows = () => items().map(item => item.dataset.relativePath);
  const row = name => items().find(item => item.dataset.relativePath === name);
  assert.deepEqual(rows(), ['a.txt', 'docs', 'm.txt', 'other']);
  sizeObservers[0].width(600);
  await quiet();
  asked.length = 0; git.reads = 0;
  return { folder, reads, bus, root, document, card, rows, row, asked, git, dirty, connection, sizeObservers, handles: () => handles,
    write: name => fs.writeFile(path.join(folder, name), 'new\n'),
    front: () => { for (const entry of windowListeners) if (entry.type === 'focus') entry.callback({ type: 'focus' }); } };
}

test('a new file whose change event never came shows once the window comes to the front', { timeout: 10000 }, async t => {
  const h = await desk(t);
  await h.write('d-new.txt');
  await quiet();
  assert.ok(!h.rows().includes('d-new.txt'), 'nothing told the card');
  h.front();
  await until(() => h.rows().includes('d-new.txt'), 'the new file is in the list');
  assert.deepEqual(h.rows(), ['a.txt', 'd-new.txt', 'docs', 'm.txt', 'other'], 'in its place');
});

test('pressing the card, moving the focus into it, unfolding it, seeing it again and a finished turn each find a missed file', { timeout: 20000 }, async t => {
  const h = await desk(t);
  const moments = {
    pressed: () => h.row('a.txt').fire('pointerdown'),
    focused: () => { h.document.activeElement = h.document.body; h.row('m.txt').focus(); },
    unfolded: () => { h.sizeObservers[0].width(0); h.sizeObservers[0].width(600); },
    'in sight again': () => {
      h.card.rect = { left: -900, top: 0, right: -300, bottom: 400, width: 600, height: 400 }; h.card._cameraSettled?.();
      h.card.rect = null; h.card._cameraSettled?.();
    },
    'turn ended': () => { h.card._recheckFolders?.(); },
  };
  for (const [moment, happen] of Object.entries(moments)) {
    const name = `new ${moment}.txt`;
    await h.write(name); await quiet();
    assert.ok(!h.rows().includes(name), `before: ${moment}`);
    happen();
    await until(() => h.rows().includes(name), moment);
  }
});

test('with nothing new, looking again changes nothing on screen, issues no handle and reads names only', { timeout: 10000 }, async t => {
  const h = await desk(t);
  h.row('docs').click(); await until(() => h.rows().includes('docs/one.txt'), 'opened');
  await quiet();
  h.asked.length = 0; h.git.reads = 0; h.dirty.length = 0;
  const writes = h.document.writes, handles = h.handles();
  h.front(); await h.card._recheckFolders();
  h.row('a.txt').fire('pointerdown'); await h.card._recheckFolders();
  h.card._cameraSettled(); await h.card._recheckFolders();
  const read = h.asked.length;
  h.card._cameraSettled(); h.card._cameraSettled();
  await quiet();
  assert.equal(h.asked.length, read, 'a card that stays in sight is not read again when the camera moves');
  assert.ok(h.asked.length >= 4 && h.asked.every(input => input.handles === false), 'both open folders, by name only');
  assert.equal(h.document.writes, writes, 'no element was touched');
  assert.equal(h.handles(), handles, 'no handle was issued');
  assert.equal(h.git.reads, 0, 'Git was not asked');
  assert.deepEqual(h.dirty, [], 'nothing was announced or saved');
});

test('the chosen row, open folders, scroll position, focus and typed text stay as they were', { timeout: 10000 }, async t => {
  const h = await desk(t);
  h.row('docs').click(); await until(() => h.rows().includes('docs/one.txt'), 'opened');
  h.row('m.txt').click(); await until(() => !!h.card._fileView.snapshot().draftId, 'file open');
  const editor = h.card.querySelector('.egdesk-file-editor'), tree = h.card.querySelector('.egdesk-file-tree');
  editor.value = '쓰던 글'; editor.fire('input'); await h.card._fileView.flush();
  editor.focus(); tree.scrollTop = 37;
  const kept = ['docs', 'docs/one.txt', 'm.txt'].map(h.row);
  await h.write('b-new.txt'); await h.write('docs/zero.txt');
  h.front();
  await until(() => h.rows().includes('b-new.txt') && h.rows().includes('docs/zero.txt'), 'both new files');
  assert.deepEqual(['docs', 'docs/one.txt', 'm.txt'].map(name => kept.indexOf(h.row(name))), [0, 1, 2], 'the same rows, not new ones');
  assert.equal(h.row('docs').getAttribute('aria-expanded'), 'true');
  assert.equal(h.row('m.txt').getAttribute('aria-selected'), 'true');
  assert.ok(h.document.activeElement === editor, 'the person is still typing');
  assert.equal(tree.scrollTop, 37);
  assert.equal(editor.value, '쓰던 글');
});

for (const zoom of [1, 0.5]) test(`rows that appear above do not move the row being read (Desk at ${zoom * 100}%)`, { timeout: 10000 }, async t => {
  const h = await desk(t);
  h.row('docs').click(); await until(() => h.rows().includes('docs/one.txt'), 'opened');
  // Rows of 25 px in a list 300 px high, drawn at the Desk's zoom.
  const panel = h.card.querySelector('.egdesk-file-tree-panel');
  panel.offsetHeight = 300;
  h.document.place = node => node === panel ? { top: 80 * zoom, bottom: 380 * zoom, height: 300 * zoom }
    : node.getAttribute('role') !== 'treeitem' ? null : { top: (80 + h.rows().indexOf(node.dataset.relativePath) * 25 - panel.scrollTop) * zoom };
  panel.scrollTop = 74;
  const place = () => h.row('m.txt').getBoundingClientRect().top;
  const before = place();
  await h.write('b-new.txt'); await h.write('c-new.txt'); await h.write('docs/zero.txt');
  h.front();
  await until(() => h.rows().length === 8, 'three new files');
  assert.equal(place(), before);
  assert.equal(panel.scrollTop, 74 + (h.rows().indexOf('m.txt') - 3) * 25);
});

test('only folders open on screen are compared; one folded away is compared when it is opened again', { timeout: 10000 }, async t => {
  const h = await desk(t);
  h.row('docs').click(); await until(() => h.rows().includes('docs/one.txt'), 'opened');
  h.row('docs').click(); await until(() => h.row('docs').getAttribute('aria-expanded') === 'false', 'folded');
  h.asked.length = 0;
  await h.write('docs/later.txt');
  await h.card._recheckFolders();
  assert.equal(h.asked.length, 1, 'neither the folded folder nor the one never opened was read');
  h.row('docs').click();
  await until(() => h.rows().includes('docs/later.txt'), 'opened again');
});

test('a folder deleted and made again under the same name shows what it holds now', { timeout: 10000 }, async t => {
  const h = await desk(t);
  h.row('docs').click(); await until(() => h.rows().includes('docs/one.txt'), 'opened');
  const old = `${h.folder}-old`;
  t.after(() => fs.rm(old, { recursive: true, force: true }));
  await fs.rename(path.join(h.folder, 'docs'), old);
  await fs.mkdir(path.join(h.folder, 'docs')); await h.write('docs/rebuilt.txt');
  h.front();
  await until(() => h.rows().includes('docs/rebuilt.txt') && !h.rows().includes('docs/one.txt'), 'the new folder');
  assert.equal(h.row('docs').getAttribute('aria-expanded'), 'true');
});

test('nothing is read while nobody looks, while the window is hidden or while the card is folded', { timeout: 10000 }, async t => {
  const h = await desk(t);
  await h.write('d-new.txt');
  await new Promise(resolve => setTimeout(resolve, 1500));
  h.document.hidden = true; h.front(); await h.card._recheckFolders(); h.document.hidden = false;
  h.card.classList.toggle('egd-card-collapsed', true); await h.card._recheckFolders();
  assert.deepEqual(h.asked, []);
});

test('a card whose Board let go of the folder is not compared', { timeout: 10000 }, async t => {
  const h = await desk(t, { board: true });
  await h.write('d-new.txt');
  h.connection.live = false;
  assert.equal(await h.card._recheckFolders(), false);
  assert.deepEqual(h.asked, []);
  h.connection.live = true;
  assert.equal(await h.card._recheckFolders(), true);
  await until(() => h.rows().includes('d-new.txt'), 'the Board holds it again');
});

for (const board of [false, true]) test(`a connected folder that is gone is said once, its rows stay, and so is its return (${board ? 'a Board project' : 'a folder picked by hand'})`, { timeout: 10000 }, async t => {
  const h = await desk(t, { board });
  const status = h.card.querySelector('.egdesk-file-status'), said = [];
  const say = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(status), 'textContent');
  Object.defineProperty(status, 'textContent', { get() { return say.get.call(this); }, set(text) { said.push(text); say.set.call(this, text); } });
  const rows = h.rows(), away = `${h.folder}-away`;
  t.after(() => fs.rm(away, { recursive: true, force: true }));
  await h.card._recheckFolders();
  assert.deepEqual(said, [], 'nothing to say while the folder is there');
  await fs.rename(h.folder, away);
  // What the helper answers for it (egdesk-r1223-silent-disk.test.mjs asks the real one).
  const refused = reason => { h.connection.refusal = Object.assign(new Error('Board root changed'), { code: 'PROJECT_WORKSPACE_CHANGED', status: 409, details: { reason } }); };
  refused('missing');
  h.front(); await h.card._recheckFolders(); h.row('a.txt').fire('pointerdown'); await h.card._recheckFolders();
  const gone = board ? '보드 폴더를 다시 골라 주세요.' : 'folder 폴더를 다시 골라 주세요.';
  assert.deepEqual(said, [gone]);
  assert.deepEqual(h.rows(), rows, 'what was read last is still there');
  await fs.rename(away, h.folder); h.connection.refusal = null;
  h.front(); await h.card._recheckFolders(); await h.card._recheckFolders();
  assert.deepEqual(said.slice(1), ['폴더가 연결되었습니다.']);
  // Another folder under the same name is not the connected one.
  await fs.rename(h.folder, away); await fs.mkdir(h.folder); refused('identity-changed');
  h.front(); await h.card._recheckFolders(); await h.card._recheckFolders();
  assert.deepEqual(said.slice(2), [gone]);
  assert.deepEqual(h.rows(), rows);
});

test('a disk that does not answer is not said to be gone', { timeout: 10000 }, async t => {
  const h = await desk(t, { board: true });
  const before = h.card.querySelector('.egdesk-file-status').textContent;
  h.connection.refusal = Object.assign(new Error('An earlier look at this folder has not finished'), { code: 'DISK_NOT_ANSWERING', status: 503, details: {} });
  assert.equal(await h.card._recheckFolders(), false);
  assert.equal(h.card.querySelector('.egdesk-file-status').textContent, before);
});

test('a network folder that fails for a moment, as right after wake, is not said to be gone', { timeout: 10000 }, async t => {
  const h = await desk(t), status = h.card.querySelector('.egdesk-file-status');
  const before = status.textContent, rows = h.rows(), builtin = fs.default, lstat = builtin.lstat;
  const answer = code => {
    builtin.lstat = !code ? lstat : async (target, ...rest) => {
      if (target === h.folder) throw Object.assign(new Error(code), { code });
      return lstat(target, ...rest);
    };
    syncBuiltinESMExports();
  };
  t.after(() => answer(null));
  for (const code of ['EIO', 'ETIMEDOUT', 'EACCES', 'EMFILE']) {
    answer(code); h.front();
    assert.equal(await h.card._recheckFolders(), false);
    assert.equal(status.textContent, before, code);
  }
  assert.deepEqual(h.rows(), rows);
  answer(null); await h.write('d-new.txt'); h.front();
  await until(() => h.rows().includes('d-new.txt'), 'compared again once the disk answers');
});

test('a moment that comes during a comparison is not lost', { timeout: 10000 }, async t => {
  const h = await desk(t);
  let answer;
  h.connection.answer = new Promise(resolve => { answer = resolve; });
  const first = h.card._recheckFolders();
  await until(() => h.asked.length === 1, 'the first comparison is reading');
  await quiet(); // It has read the folder; only its answer is still on the way.
  await h.write('d-new.txt');
  assert.ok(h.card._recheckFolders() === first, 'one comparison at a time');
  h.connection.answer = null; answer();
  assert.equal(await first, true, 'the later request was honored');
  assert.equal(h.asked.filter(input => input.handles === false).length, 2);
  await until(() => h.rows().includes('d-new.txt'), 'the new file is in the list');
});

test('names without handles match the full listing', async t => {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-names-')));
  const locked = path.join(folder, 'dir');
  t.after(async () => { await fs.chmod(locked, 0o755); await fs.rm(folder, { recursive: true, force: true }); });
  await fs.mkdir(locked); await fs.writeFile(path.join(locked, 'inside.txt'), ''); await fs.chmod(locked, 0o444);
  await fs.symlink('/tmp', path.join(folder, 'link'));
  for (const name of ['나.txt', 'z.txt', '10.txt', '9.txt', 'B.txt', 'a.txt']) await fs.writeFile(path.join(folder, name), '');
  let handles = 0;
  const service = createEGDeskFileService({ draftStore: draftStore(), makeId: () => { handles += 1; return randomUUID(); } });
  const { directoryId } = await service.registerRoot(folder);
  const plain = ({ name, kind }) => ({ name, kind });
  const full = await service.listDirectory({ directoryId }), issued = handles;
  assert.deepEqual(await service.listDirectory({ directoryId, handles: false }), { entries: full.entries.map(plain), nextCursor: null, total: full.total });
  assert.deepEqual((await service.listDirectory({ directoryId, limit: 3, cursor: 2, handles: false })).entries, full.entries.slice(2, 5).map(plain));
  assert.equal((await service.listDirectory({ directoryId, limit: 3, handles: false })).nextCursor, 3);
  // A folder whose names can be read but whose files cannot be reached.
  const lockedId = full.entries.find(entry => entry.name === 'dir').id, closed = (await service.listDirectory({ directoryId: lockedId })).entries;
  assert.deepEqual(closed.map(plain), [{ name: 'inside.txt', kind: 'blocked' }]);
  assert.deepEqual((await service.listDirectory({ directoryId: lockedId, handles: false })).entries, closed.map(plain));
  assert.equal(handles, issued);
  await assert.rejects(service.listDirectory({ directoryId, handles: 'no' }), { code: 'INVALID_HANDLES' });
});

test('the Desk tells File cards when an Agent turn ends and when the camera comes to rest', async () => {
  const source = await fs.readFile(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const from = source.indexOf("            if (event.event === 'run.completed' || event.event === 'run.unavailable') {\n              const leaseThread");
  const to = source.indexOf('\n          }\n          return;', from);
  assert.ok(from > 0 && to > from);
  const ended = new Function('event', 'run', 'state', 'ChatState', 'document', source.slice(from, to));
  const told = name => {
    let asked = 0;
    ended({ event: name }, null, { codex: { threads: [] } }, { clientThreadBinding: () => null },
      { querySelectorAll: selector => selector === '.egd-file-card' ? [{ _recheckFolders: () => { asked += 1; } }, {}] : [] });
    return asked;
  };
  assert.deepEqual(['run.completed', 'run.unavailable', 'message.delta', 'run.started'].map(told), [1, 1, 0, 0]);
  const settled = /  function fileCardsCameraSettled\(\) \{[\s\S]*?\n  \}/.exec(source)?.[0];
  assert.ok(settled);
  let seen = 0;
  new Function('document', `${settled}\nfileCardsCameraSettled();`)({ querySelectorAll: () => [
    { _cameraSettled: () => { throw new Error('one card'); } }, { _cameraSettled: () => { seen += 1; } }] });
  assert.equal(seen, 1, 'one card failing does not keep the next from hearing');
  assert.equal(source.split("if (typeof fileCardsCameraSettled === 'function') fileCardsCameraSettled();").length,
    source.split('cardScrollRail?.onCameraSettled?.()').length, 'at every place the camera comes to rest');
});

// The operating system says nothing here, so what follows is the card's own look.
const editorOf = h => h.card.querySelector('textarea');
const openRow = async (h, name) => { h.row(name).click(); await until(() => editorOf(h).value === `${name}\n`, 'opened'); };
const lookedAgain = async (h, times = 2) => { const from = h.reads.length; const end = Date.now() + 9000; while (h.reads.length < from + times && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20)); assert.ok(h.reads.length >= from + times, 'the card looked again'); };
const within = async (predicate, what) => { const end = Date.now() + 6000; while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20)); assert.ok(predicate(), what); };

test('an open file follows a change made outside with no file event, written in place or put in its place', { timeout: 20000 }, async t => {
  const h = await desk(t), target = path.join(h.folder, 'a.txt');
  await openRow(h, 'a.txt');
  editorOf(h).scrollTop = 40;
  await fs.writeFile(target, 'outside 1\n');
  await within(() => editorOf(h).value === 'outside 1\n', 'written in place');
  assert.equal(editorOf(h).scrollTop, 40);
  await fs.writeFile(`${target}.new`, 'outside 2\n'); await fs.rename(`${target}.new`, target);
  await within(() => editorOf(h).value === 'outside 2\n', 'another file put in its place');
  assert.equal(h.card._fileView.snapshot().originalDirty, false);
});

test('text typed here is not replaced by the change outside, and the card says the original changed', { timeout: 20000 }, async t => {
  const h = await desk(t);
  await openRow(h, 'a.txt');
  editorOf(h).value = 'a.txt\nmine\n'; editorOf(h).fire('input');
  await fs.writeFile(path.join(h.folder, 'a.txt'), 'outside\n');
  await until(() => h.card._fileView.snapshot().bufferRevision === 1, 'kept');
  const status = h.card.querySelector('.egdesk-file-status');
  await within(() => /원본이 열 때와 다릅니다\.$/.test(status.textContent), 'said');
  assert.equal(editorOf(h).value, 'a.txt\nmine\n');
  h.reads.length = 0;
  await lookedAgain(h);
  assert.equal(h.reads.filter(read => read === 'text').length, 0, 'the same change is not read twice');
});

test('a change the event did tell is read once, not once more by the look', { timeout: 20000 }, async t => {
  const h = await desk(t);
  await openRow(h, 'a.txt');
  await fs.writeFile(path.join(h.folder, 'a.txt'), 'told\n');
  h.reads.length = 0;
  h.bus.publish({ topic: 'file.changed', owner: 'recheck-test', payload: { rootId: h.root.rootId, relativePath: 'a.txt', change: 'change' } });
  await within(() => editorOf(h).value === 'told\n', 'followed');
  const writes = h.document.writes, draft = h.card._fileView.snapshot().draftId;
  await lookedAgain(h);
  assert.deepEqual([h.reads.filter(read => read === 'text').length, h.card._fileView.snapshot().draftId, h.document.writes], [1, draft, writes]);
});

test('no open file, a hidden window, a window behind or a card out of sight: the disk is not asked', { timeout: 20000 }, async t => {
  const h = await desk(t);
  h.reads.length = 0;
  await openRow(h, 'a.txt');
  const opened = h.reads.length;
  h.document.hidden = true;
  await new Promise(resolve => setTimeout(resolve, 2300));
  assert.equal(h.reads.length, opened);
  h.document.hidden = false; h.document.hasFocus = () => false;
  await new Promise(resolve => setTimeout(resolve, 2300));
  assert.equal(h.reads.length, opened, 'behind another window');
  delete h.document.hasFocus; h.card.rect = { left: 5000, top: 0, right: 5600, bottom: 400, width: 600, height: 400 };
  await new Promise(resolve => setTimeout(resolve, 2300));
  assert.equal(h.reads.length, opened);
});
