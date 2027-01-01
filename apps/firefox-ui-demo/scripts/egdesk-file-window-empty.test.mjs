import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEGDeskFileView, egdeskFileViewRegions } from '../overlay/resources/EGDeskFileView.sys.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

// The real File view listeners run against a small unit DOM. No browser,
// helper or OS picker is involved.
class Element {
  constructor(document, tag) {
    this.ownerDocument = document; this.tagName = tag; this.children = []; this.parentElement = null;
    this.attributes = {}; this.listeners = new Map(); this.dataset = {}; this.style = {};
    this.className = ''; this.value = ''; this.hidden = false; this.disabled = false; this.scrollTop = 0;
  }
  set textContent(text) { this.text = String(text); this.replaceChildren(); }
  get textContent() { return (this.text || '') + this.children.map(child => child.textContent).join(''); }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentElement?.isConnected; }
  append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...children); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
  setAttribute(key, value) {
    this.attributes[key] = String(value);
    if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { delete this.attributes[key]; }
  toggleAttribute(key, on) { if (on) this.setAttribute(key, ''); else this.removeAttribute(key); }
  addEventListener(type, callback) { const listeners = this.listeners.get(type) || []; listeners.push(callback); this.listeners.set(type, listeners); }
  matches(selector) {
    if (selector === '[hidden]') return this.hidden;
    const attr = /^\[([^=]+)="([^"]+)"\]$/.exec(selector);
    if (attr) return this.getAttribute(attr[1]) === attr[2];
    if (selector.startsWith('.')) return this.className.split(' ').includes(selector.slice(1));
    return this.tagName === selector;
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  contains(child) { for (let node = child; node; node = node.parentElement) if (node === this) return true; return false; }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { this.ownerDocument.activeElement = this; }
  input(value) {
    this.value = value;
    for (const callback of this.listeners.get('input') || []) callback({ target: this });
  }
  click() {
    if (this.disabled) return;
    const event = { type: 'click', target: this, preventDefault() {}, stopPropagation() {} };
    for (let node = this; node; node = node.parentElement) for (const callback of node.listeners.get('click') || []) callback(event);
  }
}
function fakeDocument() {
  const document = { createElement: tag => new Element(document, tag), activeElement: null };
  document.body = document.createElement('body');
  return document;
}
const settle = async (turns = 4) => { for (let index = 0; index < turns; index++) await new Promise(resolve => setImmediate(resolve)); };
function fakeService() {
  const drafts = new Map();
  return {
    listDirectory: async ({ directoryId }) => ({ entries: [
      { id: `text-${directoryId}`, name: 'notes.txt', kind: 'file' }, { id: `image-${directoryId}`, name: 'photo.png', kind: 'file' }], nextCursor: null }),
    search: async () => ({ matches: [], truncated: false }),
    readFile: async ({ fileId }) => fileId.startsWith('image-')
      ? { id: fileId, name: 'photo.png', size: 9, sha256: 'b'.repeat(64), diskRevision: 'source-0', kind: 'binary' }
      : { id: fileId, name: 'notes.txt', size: 5, sha256: 'a'.repeat(64), diskRevision: 'source-0', kind: 'text', text: 'start' },
    createDraft: async ({ fileId }) => {
      const id = `draft-${fileId}`;
      if (!drafts.has(id)) drafts.set(id, { id, fileId, rootId: 'root-a', name: 'notes.txt', head: 'h0', text: 'start', baseText: 'start',
        bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64), sourceRevision: 'source-0', saveAsAvailable: true });
      return { ...drafts.get(id) };
    },
    readDraft: async ({ draftId }) => ({ ...drafts.get(draftId) }),
    updateDraft: async ({ draftId, text }) => {
      const draft = drafts.get(draftId);
      draft.text = text;
      draft.bufferRevision++;
      return { ...draft };
    },
    saveDraft: async ({ draftId, bufferRevision }) => {
      const draft = drafts.get(draftId);
      draft.savedRevision = bufferRevision;
      return { draft: { ...draft }, receipt: {} };
    },
    saveAs: async () => ({}), diffDraft: async () => ({ hunks: [] }),
  };
}
function viewFixture(t, options = {}) {
  const document = fakeDocument();
  const view = createEGDeskFileView({ document, service: fakeService(), parts: { diffView: null, runResult: null, changeReview: null },
    chooseRoot: async () => ({ rootId: 'root-a', directoryId: 'dir-a', name: '보고서 폴더' }), chooseSaveAs: async () => null, ...options });
  document.body.append(view.element); t.after(() => view.close());
  return { view, find: selector => view.element.querySelector(selector) };
}
const shown = (h, selector) => { const node = h.find(selector); assert.ok(node, `${selector} exists`); return !node.closest('[hidden]'); };

test('File window regions: nothing but the connect prompt before a folder, save and compare only for an editable file', () => {
  assert.deepEqual({ ...egdeskFileViewRegions() },
    { state: 'empty', empty: true, search: false, treePanel: false, workspace: false, details: false, actions: false });
  assert.deepEqual({ ...egdeskFileViewRegions({ connected: true }) },
    { state: 'connected', empty: false, search: true, treePanel: true, workspace: true, details: false, actions: false });
  assert.deepEqual({ ...egdeskFileViewRegions({ connected: true, hasFile: true, editable: true }) },
    { state: 'connected', empty: false, search: true, treePanel: true, workspace: true, details: true, actions: true });
  assert.equal(egdeskFileViewRegions({ connected: true, hasFile: true, editable: false }).actions, false, 'a read-only format has nothing to save');
  assert.equal(egdeskFileViewRegions({ connected: true, hasFile: false, editable: true }).actions, false, 'no file, no save or compare');
  // A restored working copy whose folder is not connected again: the copy stays
  // usable and the connect buttons stay reachable, but there is nothing to find.
  assert.deepEqual({ ...egdeskFileViewRegions({ connected: false, hasFile: true, editable: true }) },
    { state: 'unconnected', empty: false, search: false, treePanel: false, workspace: true, details: true, actions: true });
  assert.ok(Object.isFrozen(egdeskFileViewRegions()));
});

test('a new File window shows one prompt and the connect buttons, with no search, tabs, save or compare', async t => {
  const h = viewFixture(t, { getProjectTarget: () => ({ boardId: 'board-a', title: '보고서' }), chooseProject: async () => null });
  assert.equal(h.view.element.dataset.fileState, 'empty');
  assert.equal(shown(h, '.egdesk-file-empty'), true);
  assert.equal(h.find('.egdesk-file-empty-hint').textContent, '폴더를 연결하면 이 창에서 파일을 찾아 열고 고칠 수 있습니다.');
  assert.equal(h.find('.egdesk-file-empty').getAttribute('role'), null, 'a static prompt is not announced as a status');
  assert.equal(shown(h, '.egdesk-file-connect'), true);
  assert.equal(shown(h, '.egdesk-file-project-connect'), true);
  for (const selector of ['.egdesk-file-search', '.egdesk-file-tabs', '.egdesk-file-tree-panel', '.egdesk-file-workspace', '.egdesk-file-title',
    '.egdesk-file-details', '.egdesk-file-actions', '.egdesk-file-review-button', '.egdesk-file-save-button', '.egdesk-file-save-as-button']) {
    assert.equal(shown(h, selector), false, `${selector} is not shown before a folder is connected`);
  }
  // The Desk names the window from this title; an instruction is not a name.
  assert.equal(h.find('.egdesk-file-title').textContent, '');
  // Order in the document follows the reading order: prompt, then its buttons.
  assert.deepEqual(h.view.element.children.slice(0, 2).map(node => node.className), ['egdesk-file-empty', 'egdesk-file-toolbar']);
});

test('with no Board open the File window does not offer to connect a Board project, and offers it once one opens', t => {
  let open = false, reads = 0;
  const h = viewFixture(t, { getProjectTarget: () => { reads++; return open ? { boardId: 'board-a', title: '보고서' } : null; }, chooseProject: async () => null, hasOpenBoard: () => open });
  assert.equal(shown(h, '.egdesk-file-project-connect'), false, 'it could only say to select a Board first');
  assert.equal(reads, 0);
  assert.equal(shown(h, '.egdesk-file-connect'), true, 'a plain folder needs no Board');
  open = true; h.view.refreshProjectTarget();
  assert.equal(shown(h, '.egdesk-file-project-connect'), true);
  assert.match(h.find('.egdesk-file-project-connect').textContent, /보고서/);
  open = false; h.view.refreshProjectTarget();
  assert.equal(shown(h, '.egdesk-file-project-connect'), false);
});

test('a connected folder puts the file list first, looks in this folder on demand, and goes to another in one press', async t => {
  let picks = 0;
  const folders = ['보고서 폴더', '견적 폴더'];
  const h = viewFixture(t, { chooseRoot: async () => ({ rootId: `root-${picks}`, directoryId: `dir-${picks}`, name: folders[picks++] }) });
  h.find('.egdesk-file-connect').click(); await settle();
  assert.match(h.view.element.textContent, /목록에서 파일 이름을 누르세요/);
  assert.match(h.find('.egdesk-file-status').className, /egdesk-file-visually-hidden/);
  assert.equal(shown(h, '.egdesk-file-connect'), false);
  assert.equal(shown(h, '.egdesk-file-search-find'), true);
  assert.equal(shown(h, '.egdesk-file-search-input'), false);
  assert.equal(shown(h, '.egdesk-file-search-modes'), false);
  assert.equal(shown(h, '.egdesk-file-search-button'), false);
  const folder = h.find('.egdesk-file-folder-options');
  assert.equal(folder.textContent, '다른 폴더 열기');
  assert.equal(folder.getAttribute('aria-expanded'), null, 'it opens a folder, not more buttons');
  folder.click(); await settle();
  assert.equal(picks, 2, 'one press, and the folder picker is there');
  assert.equal(h.find('.egdesk-file-title').textContent, '견적 폴더');
  assert.equal(shown(h, '.egdesk-file-connect'), false);
  const find = h.find('.egdesk-file-search-find');
  assert.equal(find.textContent, '이 폴더에서 찾기');
  find.click();
  assert.equal(find.getAttribute('aria-expanded'), 'true');
  assert.equal(h.find('.egdesk-file-search-input').ownerDocument.activeElement, h.find('.egdesk-file-search-input'));
  assert.equal(shown(h, '.egdesk-file-search-modes'), true);
  assert.equal(shown(h, '.egdesk-file-search-button'), true);
  find.click();
  assert.equal(shown(h, '.egdesk-file-search-modes'), false);
});

// The list of a narrow card steps back for the words of the file that is open. The view says when; the style does it.
const has = (h, name, selector) => (selector ? h.find(selector) : h.view.element).getAttribute(name) !== null;
const folds = h => has(h, 'data-folds', '.egdesk-file-tree-panel');
const row = (h, name) => h.find('.egdesk-file-tree').querySelectorAll('[role="treeitem"]').find(item => item.dataset.name === name);
test('the list may step back once a file is open, and not while a file is being chosen from it', async t => {
  const service = fakeService(), readFile = service.readFile;
  let gone = false;
  service.readFile = async input => { if (gone) throw new Error('gone'); return readFile(input); };
  const h = viewFixture(t, { service });
  h.find('.egdesk-file-connect').click(); await settle();
  assert.deepEqual([has(h, 'data-file-open'), folds(h)], [false, false], 'a folder alone is for choosing a file');
  row(h, 'notes.txt').click(); await settle(12);
  assert.deepEqual([has(h, 'data-file-open'), folds(h)], [true, true]);

  // The row that was pressed is done with the list, though the hand is still there. The hand that comes back has it again.
  const panel = h.find('.egdesk-file-tree-panel');
  assert.equal(has(h, 'data-picked', '.egdesk-file-tree-panel'), true);
  for (const back of panel.listeners.get('pointerenter')) back({ target: panel });
  assert.equal(has(h, 'data-picked', '.egdesk-file-tree-panel'), false);
  gone = true; row(h, 'photo.png').click(); await settle(12);
  assert.equal(has(h, 'data-picked', '.egdesk-file-tree-panel'), false, 'a file that did not open leaves the list, to choose another');

  h.find('.egdesk-file-search-find').click();
  assert.equal(folds(h), false, 'the results are in the list');
  h.find('.egdesk-file-search-find').click();
  assert.equal(folds(h), true);
  h.find('.egdesk-file-folder-options').click(); await settle();
  assert.deepEqual([has(h, 'data-file-open'), folds(h)], [false, false], 'another folder: a file is to be chosen again');
});

test('the list stays where it says what changed, and where the original is looked for', async t => {
  const git = viewFixture(t, { service: { ...fakeService(), gitStatus: async () => ({ available: true, isRepo: true, entries: [] }) } });
  git.find('.egdesk-file-connect').click(); await settle();
  row(git, 'notes.txt').click(); await settle(12);
  assert.deepEqual([has(git, 'data-file-open'), folds(git)], [true, false]);

  const again = viewFixture(t, { service: { ...fakeService(), reconnectDraft: async () => { throw new Error('not in this test'); } } });
  await again.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: '보고서 폴더' });
  await again.view.openFile('text-dir-a');
  assert.equal(folds(again), true);
  again.find('.egdesk-file-reconnect-button').click(); await settle(12);
  assert.equal(folds(again), false);
});

test('the row of the open file is marked in the list however the file was opened', async t => {
  // A listing, a search and a path give the same file different handles.
  const service = { ...fakeService(), resolvePath: async ({ path }) => ({ id: `text-asked-${path}`, kind: 'file', relativePath: path }) };
  const marked = h => h.find('.egdesk-file-tree').querySelectorAll('[role="treeitem"]').filter(item => item.getAttribute('aria-current') === 'true').map(item => item.dataset.relativePath);
  const h = viewFixture(t, { service });
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: '보고서 폴더' });
  assert.deepEqual(marked(h), []);
  assert.equal(await h.view.openAt({ relativePath: 'notes.txt' }), true);
  assert.deepEqual(marked(h), ['notes.txt'], 'an Agent, a link or a search that names the file');
  row(h, 'photo.png').click(); await settle(12);
  assert.deepEqual(marked(h), ['photo.png']);
  await h.view.openAt({ relativePath: 'notes.txt' });
  assert.deepEqual(marked(h), ['notes.txt']);
  // The same name in another folder is not that file.
  await h.view.openRoot({ rootId: 'root-b', directoryId: 'dir-b', name: '견적 폴더' }, { preserveDraft: true });
  assert.deepEqual(marked(h), []);
});

test('the button for another folder stays where it was when the search opens beside it', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  assert.match(css, /\.egd-file-card \.egdesk-file-toolbar > \.egdesk-file-connections \{ align-self: flex-start; \}/);
});

test('with a Board open there are two things to open, and the button shows both before it opens either', async t => {
  let picks = 0, open = true;
  const h = viewFixture(t, { chooseRoot: async () => { picks++; return { rootId: 'root-a', directoryId: 'dir-a', name: '보고서 폴더' }; },
    chooseProject: async () => null, getProjectTarget: () => ({ boardId: 'board-a', title: '보고서' }), hasOpenBoard: () => open });
  h.find('.egdesk-file-connect').click(); await settle();
  const folder = h.find('.egdesk-file-folder-options');
  assert.equal(folder.getAttribute('aria-expanded'), 'false');
  folder.click(); await settle();
  assert.equal(picks, 1, 'nothing is opened yet');
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
  assert.equal(shown(h, '.egdesk-file-connect'), true);
  assert.equal(h.find('.egdesk-file-connect').textContent, '폴더 고르기');
  assert.equal(shown(h, '.egdesk-file-project-connect'), true);
  folder.click();
  assert.equal(shown(h, '.egdesk-file-connect'), false);
  // The Board is closed: one thing is left to open, so the next press opens it.
  open = false; h.view.refreshProjectTarget();
  assert.equal(folder.getAttribute('aria-expanded'), null);
  folder.click(); await settle();
  assert.equal(picks, 2);
});

test('the folder search names both scopes and keeps them with the search field', async t => {
  const service = { ...fakeService(), searchContents: async () => ({ matches: [], truncated: false }) };
  const h = viewFixture(t, { service });
  h.find('.egdesk-file-connect').click(); await settle();
  const form = h.find('.egdesk-file-search');
  const group = h.find('.egdesk-file-search-modes');
  const input = h.find('.egdesk-file-search-input');
  const [names, contents] = group.children;
  assert.equal(form.getAttribute('role'), 'search');
  assert.ok(form.contains(group) && form.contains(input));
  assert.equal(group.getAttribute('aria-label'), '검색 범위');
  assert.deepEqual([names.textContent, contents.textContent], ['이름 검색', '내용 검색']);
  assert.equal(input.placeholder, '파일 이름 검색');
  contents.click();
  assert.equal(contents.getAttribute('aria-checked'), 'true');
  assert.equal(contents.tabIndex, 0);
  assert.equal(names.tabIndex, -1);
  assert.equal(input.placeholder, '파일 내용 검색');
  assert.equal(h.find('.egdesk-file-search-label-text').textContent, input.placeholder);
});

// The unit DOM has no form submission or native button activation.
function searchEvent(target, type, properties = {}) {
  const event = { target, ...properties, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  for (let node = target; node && !event.stopped; node = node.parentElement) {
    for (const listener of node.listeners.get(type) || []) listener(event);
  }
  if (type === 'keydown' && event.key === 'Enter' && !event.defaultPrevented) {
    if (target.tagName === 'button') target.click();
    if (target.tagName === 'input') searchEvent(target.closest('form'), 'submit');
  }
  return event;
}

test('a folder found by name opens by handle with paging, nested folders and a way back to the very same result', async t => {
  const service = fakeService(), list = service.listDirectory, calls = [];
  service.search = async args => {
    assert.deepEqual(args, { rootId: 'root-a', query: '문서/견적', limit: 50 });
    return { matches: [{ kind: 'directory', id: 'found-dir', relativePath: '문서/견적' },
      { kind: 'file', id: 'other', relativePath: '다른 견적.txt' }] };
  };
  service.listDirectory = async args => {
    if (args.directoryId === 'dir-a') return list(args);
    calls.push(args);
    if (args.directoryId === 'inner') return { entries: [] };
    if (!args.cursor) return { entries: [{ name: '바로가기', kind: 'blocked' }, { id: 'inner', name: '보관', kind: 'directory' }], nextCursor: 2 };
    return { entries: [{ id: 'text-page', name: 'notes.txt', kind: 'file' }] };
  };
  const h = fileCopyFixture(t, { service, loadCodeEditor: async () => null });
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: '자료', displayPath: '/project' });
  const input = h.find('.egdesk-file-search-input'), results = h.find('.egdesk-file-search-results');
  const active = () => input.ownerDocument.activeElement;
  const press = (key, extra) => searchEvent(active(), 'keydown', { key, ...extra });
  h.find('.egdesk-file-search-find').click();
  input.input(' 문서/견적 ');
  press('Enter'); await settle();
  assert.equal(input.getAttribute('aria-controls'), results.id);
  assert.equal(active(), input);
  assert.equal(h.view.element.dataset.search, 'found');
  assert.equal(press('ArrowDown', { isComposing: true }).defaultPrevented, undefined);
  assert.equal(press('ArrowDown', { keyCode: 229 }).defaultPrevented, undefined);
  assert.equal(press('ArrowDown', { shiftKey: true }).defaultPrevented, undefined);
  assert.equal(active(), input);
  press('ArrowUp');
  assert.equal(active().textContent, '다른 견적.txt (파일)');
  press('Home');
  const original = active();
  assert.equal(original.textContent, '문서/견적 (폴더)');
  results.scrollTop = 24;
  press('Enter'); await settle();
  assert.equal(h.find('.egdesk-file-search-heading').textContent, '문서/견적');
  assert.equal(results.children[2].disabled, true);
  const inner = active();
  assert.equal(inner.textContent, '보관 (폴더)');
  press('Enter'); await settle();
  assert.equal(active().textContent, '상위 폴더로');
  assert.equal(h.find('.egdesk-file-status').textContent, '빈 폴더입니다.');
  press('Escape');
  assert.equal(active(), inner);
  press('End');
  assert.equal(active().textContent, '더 보기');
  press('Enter'); await settle();
  const file = active();
  assert.equal(file.title, '문서/견적/notes.txt');
  h.find('.egdesk-file-search-copy').click(); await settle();
  assert.deepEqual(h.writes, ['문서/견적/notes.txt']);
  assert.equal(h.view.snapshot().fileId, null);
  assert.deepEqual(calls, [{ directoryId: 'found-dir', cursor: 0, limit: 100 },
    { directoryId: 'inner', cursor: 0, limit: 100 }, { directoryId: 'found-dir', cursor: 2, limit: 100 }]);
  press('ArrowLeft');
  assert.equal(active(), original);
  assert.equal(results.scrollTop, 24);
  press('Escape');
  assert.equal(active(), input);
  press('ArrowDown'); press('Enter'); await settle();
  press('ArrowDown'); press('Enter'); await settle();
  press('Enter'); await settle();
  assert.equal(h.view.snapshot().fileId, 'text-page');
  assert.equal(h.view.openFilePath(), '/project/문서/견적/notes.txt');
  assert.equal(active(), h.find('.egdesk-file-editor'));
});

test('a late folder response cannot replace a changed query or take focus after search closes', async t => {
  const service = fakeService(), list = service.listDirectory;
  const pending = [];
  service.search = async () => ({ matches: [{ id: 'dir-found', relativePath: '견적', kind: 'directory' }] });
  service.listDirectory = args => args.directoryId === 'dir-found' ? new Promise((resolve, reject) => pending.push({ resolve, reject })) : list(args);
  const h = viewFixture(t, { service });
  h.find('.egdesk-file-connect').click(); await settle();
  const toggle = h.find('.egdesk-file-search-find'), input = h.find('.egdesk-file-search-input');
  const results = h.find('.egdesk-file-search-results');
  toggle.click();
  input.input('견적');
  searchEvent(input, 'keydown', { key: 'Enter' }); await settle();
  const original = h.find('.egdesk-file-search-result');
  original.focus(); original.click();
  assert.equal(results.getAttribute('aria-busy'), 'true');
  toggle.click();
  pending.shift().resolve({ entries: [{ kind: 'file', name: 'old.txt', id: 'old' }] }); await settle();
  assert.equal(input.ownerDocument.activeElement, toggle);
  assert.equal(results.hidden, true);
  assert.equal(results.getAttribute('aria-busy'), null);
  toggle.click();
  assert.equal(h.find('.egdesk-file-search-result'), original);
  original.focus(); original.click();
  searchEvent(original, 'keydown', { key: 'Escape' });
  pending.shift().resolve({ entries: [] }); await settle();
  assert.equal(input.ownerDocument.activeElement, input);
  assert.equal(h.find('.egdesk-file-search-result'), original);
  original.focus(); original.click();
  pending.shift().reject({ code: 'EACCES' }); await settle();
  assert.equal(input.ownerDocument.activeElement, original, 'a failed request leaves the row available for retry');
  assert.match(h.find('.egdesk-file-error').textContent, /권한/);
  input.focus();
  original.click();
  input.input('새 검색');
  pending.shift().reject(new Error('old request')); await settle();
  assert.equal(results.children.length, 0);
  assert.equal(h.view.element.dataset.search, 'open');
  assert.equal(h.find('.egdesk-file-error').hidden, true);
  assert.equal(h.find('.egdesk-file-status').textContent, '');
  searchEvent(input, 'keydown', { key: 'Escape' });
  assert.equal(input.ownerDocument.activeElement, toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
});

test('switching to contents drops name results, keeps whitespace and opens the chosen line from the keyboard', async t => {
  const service = fakeService();
  service.search = async () => ({ matches: [{ id: 'a', relativePath: '가', kind: 'file' }] });
  service.searchContents = async ({ query }) => {
    assert.equal(query, ' 가 ');
    return { matches: [{ fileId: 'text-dir-a', relativePath: 'notes.txt', lineNumber: 1, lineContent: ' 가 ', matchRanges: [] }] };
  };
  const h = viewFixture(t, { service, loadCodeEditor: async () => null });
  h.find('.egdesk-file-connect').click(); await settle();
  h.find('.egdesk-file-search-find').click();
  const input = h.find('.egdesk-file-search-input');
  input.input(' 가 ');
  searchEvent(input, 'keydown', { key: 'Enter' }); await settle();
  assert.ok(h.find('.egdesk-file-search-result'));
  h.find('.egdesk-file-search-modes').children[1].click();
  assert.equal(h.find('.egdesk-file-search-result'), null);
  searchEvent(input, 'keydown', { key: 'Enter' }); await settle();
  searchEvent(input, 'keydown', { key: 'ArrowDown' });
  assert.equal(input.ownerDocument.activeElement, h.find('.egdesk-file-content-result'));
  searchEvent(input.ownerDocument.activeElement, 'keydown', { key: 'Enter' }); await settle();
  assert.equal(input.ownerDocument.activeElement, h.find('.egdesk-file-editor'));
  assert.equal(h.find('.egdesk-file-status').textContent, '1행으로 이동했습니다.');
});

test('search copies a file path or an exact line without reading the file or moving the list', async t => {
  const service = fakeService(), reads = [];
  service.readFile = async args => { reads.push(args); throw new Error('unexpected read'); };
  const relativePath = '자료/견적 1.txt';
  service.search = async () => ({ matches: [{ id: 'a', relativePath, kind: 'file' }, { id: 'b', relativePath: '견적.txt', kind: 'file' }] });
  service.searchContents = async () => ({ matches: [7, 12].map(lineNumber => ({ fileId: 'a', relativePath, lineNumber, lineContent: '견적 금액' })) });
  const h = fileCopyFixture(t, { service });
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', displayPath: '/private/work' });
  h.find('.egdesk-file-search-find').click();
  const input = h.find('.egdesk-file-search-input'), results = h.find('.egdesk-file-search-results');
  const press = (key, extra) => searchEvent(input.ownerDocument.activeElement, 'keydown', { key, ...extra });
  input.input('견적');
  press('Enter'); await settle();
  const before = h.view.snapshot(), copy = h.find('.egdesk-file-search-copy');
  assert.equal(copy.type, 'button');
  assert.match(copy.getAttribute('aria-label'), /상대 경로 복사.*자료\/견적 1\.txt/);
  results.scrollTop = 37;
  copy.focus();
  press('Enter', { isComposing: true }); press('Enter', { keyCode: 229 });
  press('ArrowDown', { isComposing: true });
  assert.equal(input.ownerDocument.activeElement, copy);
  assert.deepEqual(h.writes, []);
  press('Enter'); await settle();
  assert.deepEqual(h.writes, [relativePath]);
  assert.match(h.find('.egdesk-file-status').textContent, /복사됨/);
  assert.equal(results.scrollTop, 37);
  assert.equal(input.ownerDocument.activeElement, copy);
  press('ArrowDown');
  assert.equal(input.ownerDocument.activeElement, results.querySelectorAll('.egdesk-file-search-result')[1]);
  press('ArrowUp');
  assert.equal(input.ownerDocument.activeElement, h.find('.egdesk-file-search-result'));
  h.find('.egdesk-file-search-modes').children[1].click();
  copy.click();
  searchEvent(input, 'keydown', { key: 'Enter' }); await settle();
  const copies = results.querySelectorAll('.egdesk-file-search-copy');
  assert.match(copies[1].getAttribute('aria-label'), /줄 번호.*자료\/견적 1\.txt:12/);
  copies[1].click(); await settle();
  assert.deepEqual(h.writes, [relativePath, '자료/견적 1.txt:12']);
  assert.deepEqual(reads, []);
  assert.deepEqual(h.view.snapshot(), before);
});

test('search copy excludes unsafe paths, blocked entries and invalid line numbers and suppresses stale feedback', async t => {
  const service = fakeService();
  service.search = async () => ({ matches: [
    ...['/private/note', '../note', 'x//y', 'C:/note', '~/note', 'a\nb', ' a', 'a:1', 'a\u2028b', 'a\u202eb'].map(relativePath => ({ id: 'a', kind: 'file', relativePath })),
    { kind: 'blocked', relativePath: 'link' }, { kind: 'directory', id: 'folder', relativePath: 'docs' },
    { kind: 'file', id: 'other', rootId: 'root-b', relativePath: 'other.txt' },
  ] });
  service.searchContents = async () => ({ matches: [undefined, null, 0, -1, '2', 1.5, 2 ** 53, 3].map(lineNumber => ({ fileId: 'a', relativePath: '가.txt', lineNumber, lineContent: '가' })) });
  const h = fileCopyFixture(t, { service });
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a' });
  h.find('.egdesk-file-search-find').click();
  const input = h.find('.egdesk-file-search-input'), status = h.find('.egdesk-file-status');
  input.input('가');
  searchEvent(input, 'keydown', { key: 'Enter' }); await settle();
  assert.equal(h.find('.egdesk-file-search-copy'), null);
  h.find('.egdesk-file-search-modes').children[1].click();
  searchEvent(input, 'keydown', { key: 'Enter' }); await settle();
  const copies = h.view.element.querySelectorAll('.egdesk-file-search-copy');
  assert.equal(copies.length, 1);
  const win = input.ownerDocument.defaultView;
  win.Cc = { '@mozilla.org/widget/clipboardhelper;1': { getService: () => ({ copyString: text => h.writes.push(text) }) } };
  win.Ci = { nsIClipboardHelper: {} };
  h.clipboard.writeText = async () => { throw new Error('/private/secret'); };
  copies[0].click(); await settle();
  assert.match(status.textContent, /복사하지 못했습니다/);
  assert.doesNotMatch(status.textContent, /private/);
  assert.deepEqual(h.writes, []);
  delete h.clipboard.writeText;
  copies[0].click(); await settle();
  assert.deepEqual(h.writes, ['가.txt:3']);
  let finish;
  h.clipboard.writeText = () => new Promise(resolve => { finish = resolve; });
  copies[0].click();
  const earlier = finish;
  copies[0].click();
  finish(); await settle();
  earlier(false); await settle();
  assert.match(status.textContent, /복사됨/);
  copies[0].click();
  input.input('나');
  finish(); await settle();
  assert.equal(status.textContent, '');
});

test('connecting a folder brings search and tabs; clean files only offer saving as a new file', async t => {
  const h = viewFixture(t);
  h.find('.egdesk-file-connect').click(); await settle();
  assert.equal(h.view.snapshot().rootId, 'root-a');
  assert.equal(h.view.element.dataset.fileState, 'connected');
  assert.equal(shown(h, '.egdesk-file-empty'), false);
  for (const selector of ['.egdesk-file-search', '.egdesk-file-tabs', '.egdesk-file-tree-panel', '.egdesk-file-workspace', '.egdesk-file-title']) {
    assert.equal(shown(h, selector), true, `${selector} appears with a connected folder`);
  }
  assert.equal(h.find('.egdesk-file-title').textContent, '보고서 폴더');
  for (const selector of ['.egdesk-file-details', '.egdesk-file-actions', '.egdesk-file-review-button', '.egdesk-file-save-button']) {
    assert.equal(shown(h, selector), false, `${selector} waits for a file`);
  }

  assert.equal(await h.view.openFile('text-dir-a'), true);
  assert.equal(shown(h, '.egdesk-file-details'), true);
  for (const selector of ['.egdesk-file-actions', '.egdesk-file-save-as-button']) {
    assert.equal(shown(h, selector), true, `${selector} appears for the chosen text file`);
  }
  assert.equal(shown(h, '.egdesk-file-review-button'), false);
  assert.equal(shown(h, '.egdesk-file-save-button'), false);

  assert.equal(await h.view.openFile('image-dir-a'), true);
  assert.equal(shown(h, '.egdesk-file-details'), true, 'file information stays for a read-only format');
  assert.equal(shown(h, '.egdesk-file-actions'), false, 'a read-only format offers no save or compare');

  // Connecting another folder drops the file: its stale information goes too.
  h.find('.egdesk-file-connect').click(); await settle();
  assert.equal(h.view.snapshot().fileId, null);
  assert.equal(shown(h, '.egdesk-file-details'), false);
  assert.equal(shown(h, '.egdesk-file-actions'), false);
  assert.equal(h.view.element.dataset.fileState, 'connected');
});

test('editing reveals save and comparison, and saving leaves only the comparison', async t => {
  const h = viewFixture(t, { chooseSaveAs: null });
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: '보고서 폴더' });
  await h.view.openFile('text-dir-a');
  const editor = h.find('.egdesk-file-editor');
  const review = h.find('.egdesk-file-review-button');
  const save = h.find('.egdesk-file-save-button');
  assert.equal(shown(h, '.egdesk-file-actions'), false);
  editor.input('changed');
  assert.equal(review.hidden, false);
  assert.equal(review.textContent, '원본과 비교');
  assert.equal(save.hidden, false);
  const status = h.find('.egdesk-file-status');
  assert.match(status.textContent, /저장되지 않은 변경/);
  assert.match(status.className, /visually-hidden/, 'the card header already shows the unsaved state');
  review.click(); await settle();
  assert.match(h.find('.egdesk-file-review-heading').textContent, /현재 디스크 원본 ↔ 작업사본/);
  assert.match(status.className, /visually-hidden/, 'the comparison heading is already visible in the panel');
  h.find('.egdesk-file-review-close').click();
  assert.equal(editor.ownerDocument.activeElement, review);
  save.focus();
  save.click(); await settle();
  assert.equal(save.hidden, true);
  assert.equal(editor.ownerDocument.activeElement, editor);
  assert.equal(review.hidden, false);
  assert.match(status.textContent, /작업사본 저장됨 · 원본 유지/);
  assert.doesNotMatch(status.className, /visually-hidden/, 'the save receipt is visible');
  await h.view.openFile('text-dir-a', h.view.snapshot().draftId, { focus: false });
  assert.equal(review.hidden, false, 'a saved working copy can still differ from its source');
  assert.equal(save.hidden, true);
  editor.input('start');
  assert.equal(review.hidden, true, 'the text matches the original again');
  assert.equal(save.hidden, false, 'the saved working copy still differs');
});

test('an externally changed original can be compared even without local edits', async t => {
  const service = fakeService();
  const readFile = service.readFile;
  let originalChanged = false;
  service.readFile = async input => originalChanged
    ? { ...await readFile(input), kind: 'binary', sha256: 'c'.repeat(64), diskRevision: 'source-1' }
    : { ...await readFile(input), stamp: 'stamp-0' };
  const h = viewFixture(t, { service });
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: '보고서 폴더' });
  await h.view.openFile('text-dir-a');
  originalChanged = true;
  await h.view.recheckOpenFile();
  assert.match(h.find('.egdesk-file-status').textContent, /원본이 열 때와 다릅니다/);
  assert.equal(shown(h, '.egdesk-file-review-button'), true);
  assert.equal(shown(h, '.egdesk-file-save-button'), false);
});

test('file information stays with the name and the save guidance folds into it', async t => {
  const h = viewFixture(t);
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: '보고서 폴더' });
  await h.view.openFile('text-dir-a');
  const title = h.find('.egdesk-file-title');
  const details = h.find('.egdesk-file-details');
  assert.equal(title.parentElement, details.parentElement);
  assert.equal(details.getAttribute('open'), null, 'the view leaves the native details closed');
  const guidance = h.find('.egdesk-file-source-save-notice');
  assert.ok(details.contains(guidance));
  assert.match(guidance.textContent, /원본 파일은 여기서 바뀌지 않습니다/);
  assert.ok(!h.find('.egdesk-file-actions').contains(guidance));
});

const conceptProject = { status: 'connected', projectId: 'project-a', rootId: 'root-a', directoryId: 'dir-a', title: '견적', displayPath: '/private/work' };
async function conceptFixture(t, lookupConcepts) {
  const h = viewFixture(t, { lookupConcepts });
  await h.view.openProject(conceptProject);
  await h.view.openFile('text-a', null, { relativePath: '자료/notes.txt' });
  return h;
}

test('memory map lookup stays hidden for a plain folder, even with a file open', async t => {
  let calls = 0;
  const h = viewFixture(t, { lookupConcepts: async () => { calls++; return []; } });
  h.find('.egdesk-file-connect').click(); await settle();
  row(h, 'notes.txt').click(); await settle();
  assert.equal(h.view.snapshot().fileId, 'text-dir-a');
  assert.equal(shown(h, '.egdesk-file-copy-path'), true, 'the file has a usable path');
  const find = h.find('.egdesk-file-find-concepts');
  assert.ok(!find || find.closest('[hidden]'));
  find?.click(); await settle();
  assert.equal(calls, 0);
});

test('memory map lookup sends only the project file reference and opens the chosen concept on demand', async t => {
  const requests = [], opened = [];
  const h = await conceptFixture(t, async (file, stillOpen) => {
    requests.push({ file, stillOpen });
    return ['단가', '납기'].map(title => ({ title, detail: '회의 메모 3행', open: async () => { opened.push(title); return true; } }));
  });
  assert.equal(shown(h, '.egdesk-file-find-concepts'), true);
  const find = h.find('.egdesk-file-find-concepts');
  assert.equal(find.textContent, '기억 지도에서 찾기');
  assert.equal(requests.length, 0);
  find.click(); await settle();
  assert.deepEqual(requests.map(request => request.file), [{ projectId: 'project-a', rootId: 'root-a', relativePath: '자료/notes.txt' }]);
  assert.equal(requests[0].stillOpen(), true);
  const choices = h.view.element.querySelectorAll('.egdesk-file-concept-open');
  assert.equal(choices.length, 2);
  const choice = choices.find(node => node.textContent.includes('납기'));
  assert.equal(choice?.tagName, 'button');
  assert.ok(!choice.closest('[hidden]'));
  assert.match(choice.textContent, /회의 메모 3행/);
  assert.deepEqual(opened, []);
  choice.click(); await settle();
  assert.deepEqual(opened, ['납기']);
  h.view.noteRootMissing(true);
  assert.equal(requests[0].stillOpen(), false);
  assert.ok(!find.isConnected || find.closest('[hidden]'));
});

test('memory map lookup distinguishes no matches from failure and lets the same file be tried again', async t => {
  let attempts = 0;
  const h = await conceptFixture(t, async () => {
    if (++attempts === 1) return [];
    if (attempts === 2) return null;
    if (attempts === 3) throw new Error('/private/work');
    return [{ title: '단가', detail: '회의 메모', open: async () => true }];
  });
  const lookup = async () => { h.find('.egdesk-file-find-concepts').click(); await settle(); };
  for (const expected of [/개념이 없/, /다시/, /다시/]) {
    await lookup();
    assert.equal(h.find('.egdesk-file-concept-open'), null);
    assert.equal(shown(h, '.egdesk-file-concept-status'), true);
    const message = h.find('.egdesk-file-concept-status').textContent;
    assert.match(message, expected);
    assert.doesNotMatch(message, /private/);
  }
  await lookup();
  assert.equal(attempts, 4);
  assert.equal(shown(h, '.egdesk-file-concept-open'), true);
});

test('when the memory map fails to open, only a fresh lookup can open the concept', async t => {
  let opens = 0;
  const h = await conceptFixture(t, async () => [{ title: '단가', detail: '회의 메모', open: async () => ++opens > 1 }]);
  h.find('.egdesk-file-find-concepts').click(); await settle();
  const old = h.find('.egdesk-file-concept-open');
  old.click(); await settle();
  assert.equal(opens, 1);
  assert.match(h.find('.egdesk-file-concept-status').textContent, /다시/);
  assert.equal(old.isConnected, false);
  old.click(); await settle();
  assert.equal(opens, 1, 'even with the same file open, this choice is gone');
  h.find('.egdesk-file-find-concepts').click(); await settle();
  h.find('.egdesk-file-concept-open').click(); await settle();
  assert.equal(opens, 2);
  assert.match(h.find('.egdesk-file-concept-status').textContent, /열었습니다/);
});

test('changing boards clears visible concepts and cancels pending results even when returning to the same project', async t => {
  let selected = { boardId: 'b1', projectionId: 'p1', selectionRevision: 1 };
  let finish, calls = 0, opens = 0;
  const result = { title: '단가', detail: '문서', open: async () => { opens++; return true; } };
  const h = viewFixture(t, {
    getProjectTarget: () => ({ ...selected }),
    canLookupConcepts: () => selected.boardId === 'b1',
    lookupConcepts: async () => ++calls === 2 ? new Promise(resolve => { finish = resolve; }) : [result],
  });
  await h.view.openProject(conceptProject);
  await h.view.openFile('text-a', null, { relativePath: '자료/notes.txt' });
  const find = h.find('.egdesk-file-find-concepts');
  find.click(); await settle();
  const oldChoice = h.find('.egdesk-file-concept-open');
  h.view.refreshProjectTarget();
  assert.equal(h.find('.egdesk-file-concept-open'), oldChoice, 'ordinary layout updates keep results');
  selected = { boardId: 'b2', projectionId: 'p2', selectionRevision: 2 };
  h.view.refreshProjectTarget();
  assert.equal(find.hidden, true);
  assert.equal(h.find('.egdesk-file-concept-open'), null);
  assert.equal(h.find('.egdesk-file-concept-status').textContent, '');
  oldChoice.click(); await settle();
  assert.equal(opens, 0);
  selected = { boardId: 'b1', projectionId: 'p1', selectionRevision: 3 };
  h.view.refreshProjectTarget();
  assert.equal(find.hidden, false);
  assert.equal(calls, 1, 'the board change alone must not read the map');
  find.click(); await settle();
  selected.selectionRevision += 2;
  h.view.refreshProjectTarget();
  assert.equal(find.disabled, false);
  finish([result]); await settle();
  assert.equal(h.find('.egdesk-file-concept-open'), null);
  assert.equal(h.find('.egdesk-file-concept-status').textContent, '');
  find.click(); await settle();
  assert.ok(h.find('.egdesk-file-concept-open'));
});

test('a late memory map lookup cannot replace the new results and an old choice cannot open after switching files', async t => {
  let finish, current, opened = 0;
  const result = title => ({ title, detail: '회의 메모', open: async () => { opened++; return true; } });
  const h = await conceptFixture(t, async ({ relativePath }, stillOpen) => {
    if (relativePath === '자료/notes.txt') {
      current = stillOpen;
      return new Promise(resolve => { finish = resolve; });
    }
    return [result('새 견적')];
  });
  h.find('.egdesk-file-find-concepts').click(); await settle();
  assert.equal(current(), true);
  await h.view.openFile('text-b', null, { relativePath: '고객/notes.txt' });
  assert.equal(current(), false);
  h.find('.egdesk-file-find-concepts').click(); await settle();
  const choice = h.find('.egdesk-file-concept-open');
  assert.match(choice.textContent, /새 견적/);
  finish([result('지난 견적')]); await settle();
  assert.equal(h.view.element.querySelectorAll('.egdesk-file-concept-open').length, 1);
  assert.equal(choice.isConnected, true);
  assert.doesNotMatch(h.view.element.textContent, /지난 견적/);
  await h.view.openFile('text-a', null, { relativePath: '자료/notes.txt' });
  assert.equal(current(), false, 'returning to the file does not revive the first request');
  assert.equal(choice.isConnected, false);
  choice.click(); await settle();
  assert.equal(opened, 0);
});

function fileCopyFixture(t, options) {
  const h = viewFixture(t, options), writes = [];
  const copy = h.find('.egdesk-file-copy-path'), feedback = h.find('.egdesk-file-copy-path-status');
  const clipboard = { writeText: async text => { writes.push(text); } };
  copy.ownerDocument.defaultView = { navigator: { clipboard } };
  return { ...h, copy, feedback, writes, clipboard };
}

test('file information copies only the relative path and the first selected line for chat', async t => {
  const service = fakeService();
  service.resolvePath = async () => ({ id: 'text-asked', kind: 'file', relativePath: '회의 자료/notes.txt' });
  const h = fileCopyFixture(t, { service });
  const { copy, feedback, writes } = h;
  assert.ok(h.find('.egdesk-file-details').contains(copy));
  assert.equal(feedback.getAttribute('role'), 'status');
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: '작업', displayPath: '/private/work' });
  assert.equal(copy.hidden, true);
  await h.view.openAt({ path: '/private/work/회의 자료/notes.txt' });
  assert.equal(shown(h, '.egdesk-file-copy-path'), true);
  const editor = h.find('.egdesk-file-editor');
  editor.input('첫 줄\n둘째 줄\n마지막 줄');
  editor.selectionStart = editor.selectionEnd = 5;
  copy.click(); await settle();
  assert.deepEqual(writes, ['회의 자료/notes.txt'], 'a caret alone adds no line');
  editor.selectionEnd = editor.value.length;
  const before = h.view.snapshot();
  copy.click(); await settle();
  assert.deepEqual(writes, ['회의 자료/notes.txt', '회의 자료/notes.txt:2']);
  assert.match(feedback.textContent, /notes\.txt:2 복사됨/);
  assert.ok(!feedback.textContent.includes('/private'));
  assert.deepEqual(h.view.snapshot(), before, 'copying leaves the unsaved text and its revision alone');
  row(h, 'photo.png').click(); await settle(12);
  assert.equal(feedback.textContent, '');
  copy.click(); await settle();
  assert.equal(writes.at(-1), 'photo.png', 'a read-only file does not inherit the text selection');
  h.view.noteRootMissing(true);
  assert.equal(copy.hidden, true);
  copy.click();
  assert.equal(writes.length, 3);
});

test('a CodeMirror selection uses its document line even after the file information takes focus', async t => {
  const bundle = await import('../overlay/resources/vendor/codemirror/codemirror.bundle.mjs');
  // Real CodeMirror state and commands, with a stand-in for the browser view.
  class EditorView {
    static findFromDOM(host) { return host.view; }
    constructor({ parent, state }) { parent.view = this; this.state = state; }
    setState(state) { this.state = state; }
    dispatch(change) { this.state = this.state.update(change).state; }
    focus() {}
    destroy() {}
  }
  Object.setPrototypeOf(EditorView, bundle.EditorView);
  const service = fakeService(), create = service.createDraft, text = '가\n나\n다\n라';
  service.createDraft = async args => ({ ...await create(args), text, baseText: text, relativePath: '자료/notes.txt' });
  const h = fileCopyFixture(t, { service, loadCodeEditor: () => ({ ...bundle, EditorView }) });
  assert.equal(await h.view.codeEditorReady, true);
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a' });
  await h.view.openFile('text-dir-a');
  const { copy, writes } = h;
  h.view.revealLine(3);
  copy.focus(); copy.click(); await settle();
  assert.deepEqual(writes, ['자료/notes.txt:3']);
  h.find('.egdesk-file-code-editor').view.dispatch({ selection: { anchor: 6, head: 2 } });
  copy.click(); await settle();
  assert.equal(writes.at(-1), '자료/notes.txt:2', 'a backward selection starts at the earlier line');
});

test('a path outside the connected folder, a missing origin and a disconnected draft cannot be copied', async t => {
  const service = fakeService(), create = service.createDraft;
  const h = fileCopyFixture(t, { service });
  const { copy, writes } = h;
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a' });
  for (const relativePath of ['', '/Users/me/note', ' /private/note', 'C:/private/note', '\\\\server\\note', 'file:///private/note', '~/note', '../note', 'a/../note', 'a//b', 'a\nb', 'a\u202eb']) {
    await h.view.openFile('image-test', null, { relativePath });
    assert.equal(copy.hidden, true, relativePath);
    copy.click();
  }
  service.createDraft = async args => ({ ...await create(args), rootId: 'root-b', relativePath: 'notes.txt' });
  await h.view.openFile('text-other');
  assert.equal(copy.hidden, true);
  copy.click();
  service.readDraft = async () => ({ ...await create({ fileId: 'text-kept' }), sourcePath: '자료/notes.txt' });
  service.readFile = async () => { throw new Error('gone'); };
  await h.view.restoreDraft({ draftId: 'draft-text-kept' });
  assert.equal(copy.hidden, true);
  copy.click();
  assert.deepEqual(writes, []);
  service.reconnectDraft = async ({ fileId }) => ({
    draft: { ...await create({ fileId }), sourcePath: '새 폴더/notes.txt' }, source: { name: 'notes.txt' },
  });
  await h.view.reconnectSource('text-reconnected');
  assert.equal(copy.hidden, false);
  copy.click(); await settle();
  assert.deepEqual(writes, ['새 폴더/notes.txt'], 'only the new location is available after reconnecting');
});

test('copy failure is visible without leaking errors or replacing a newer result', async t => {
  const h = fileCopyFixture(t);
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a' });
  row(h, 'notes.txt').click(); await settle();
  const { copy, feedback, clipboard } = h;
  delete clipboard.writeText;
  copy.click(); await settle();
  assert.match(feedback.textContent, /복사하지 못했습니다/);
  clipboard.writeText = async () => false;
  copy.click(); await settle();
  assert.match(feedback.textContent, /복사하지 못했습니다/);
  clipboard.writeText = async () => { throw new Error('/private/work'); };
  copy.click(); await settle();
  assert.match(feedback.textContent, /복사하지 못했습니다/);
  assert.ok(!feedback.textContent.includes('/private'));
  let fail;
  clipboard.writeText = () => new Promise((resolve, reject) => { fail = reject; });
  copy.click();
  clipboard.writeText = async () => {};
  copy.click(); await settle();
  fail(new Error('late')); await settle();
  assert.match(feedback.textContent, /notes\.txt 복사됨/);
  clipboard.writeText = () => new Promise((resolve, reject) => { fail = reject; });
  copy.click();
  row(h, 'photo.png').click(); await settle();
  fail(new Error('late')); await settle();
  assert.equal(feedback.textContent, '');
});

test('browser chrome can copy through its native clipboard helper when the web API is absent', async t => {
  const h = fileCopyFixture(t);
  const { copy, feedback, writes, clipboard } = h;
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a' });
  row(h, 'notes.txt').click(); await settle();
  const win = copy.ownerDocument.defaultView;
  win.Ci = { nsIClipboardHelper: {} };
  win.Cc = { '@mozilla.org/widget/clipboardhelper;1': { getService: () => ({ copyString: text => writes.push(text) }) } };
  clipboard.writeText = async () => { throw new Error('denied'); };
  copy.click(); await settle();
  assert.deepEqual(writes, [], 'a denied write is never retried with the helper');
  assert.match(feedback.textContent, /복사하지 못했습니다/);
  delete win.navigator.clipboard;
  copy.click(); await settle();
  assert.deepEqual(writes, ['notes.txt']);
  assert.match(feedback.textContent, /복사됨/);
});

test('the tabs are a tab strip with a selected state and the heading no longer repeats the first tab', async t => {
  const h = viewFixture(t);
  h.find('.egdesk-file-connect').click(); await settle();
  const [files, changes] = h.find('.egdesk-file-tabs').querySelectorAll('.egdesk-file-tab');
  assert.equal(files.getAttribute('role'), 'tab'); assert.equal(files.getAttribute('aria-selected'), 'true');
  assert.equal(changes.getAttribute('aria-selected'), 'false');
  assert.equal(changes.disabled, true, 'no change view is connected in this fixture');
  assert.equal(h.find('.egdesk-file-tree-heading').className.split(' ').includes('egdesk-file-visually-hidden'), true,
    'the panel keeps its heading for assistive technology without printing "파일" twice');
});

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const declarations = selector => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blocks = [...css.matchAll(new RegExp(`(?:^|[},])\\s*${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'gm'))].map(match => match[1]);
  assert.ok(blocks.length > 0, `missing CSS rule ${selector}`);
  return blocks.join(';');
};

test('File window CSS uses the shared font, token buttons and inputs, and a centred empty state', () => {
  assert.match(declarations('.egdesk-file-view'), /font:\s*13px\/1\.5 var\(--egd-font\)/);
  assert.doesNotMatch(declarations('.egdesk-file-view'), /sans-serif/);
  const button = declarations('.egdesk-file-view button');
  assert.match(button, /border:\s*1px solid var\(--egd-outline\)/);
  assert.match(button, /background:\s*var\(--egd-surface-elevated\)/);
  assert.match(button, /min-height:\s*28px/);
  assert.match(declarations('.egdesk-file-view button:hover:not(:disabled):not([aria-disabled="true"])'), /background:\s*var\(--egd-hover\)/);
  assert.match(declarations('.egdesk-file-view button:active:not(:disabled):not([aria-disabled="true"])'), /background:\s*var\(--egd-primary-container\)/);
  // The filled button keeps a readable face while pressed, not the pale pressed tint.
  assert.match(declarations('.egdesk-file-view[data-file-state="empty"] .egdesk-file-connect:active:not(:disabled)'), /background:\s*var\(--egd-primary-strong\)/);
  const focus = declarations('.egdesk-file-view button:focus-visible');
  assert.match(focus, /outline:\s*var\(--egd-focus-outline\)/);
  assert.match(focus, /outline-offset:\s*var\(--egd-focus-outline-offset\)/);
  assert.match(declarations('.egdesk-file-view button:disabled'), /opacity:\s*var\(--egd-opacity-disabled\)/);

  const input = declarations('.egdesk-file-search-input');
  assert.match(input, /border:\s*1px solid var\(--egd-outline\)/);
  assert.match(input, /background:\s*var\(--egd-surface-elevated\)/);
  assert.match(declarations('.egdesk-file-search-input:focus-visible'), /border-color:\s*var\(--egd-focus-border\)/);

  // The connect group (18rem) and search (24rem) share one row in the default
  // 696px window only while the toolbar's own padding stays at 8px.
  assert.match(declarations('.egdesk-file-toolbar'), /gap:\s*10px;\s*padding:\s*8px;/);

  // Tabs: a strip on one bottom line, the selected tab marked by ink and an underline.
  assert.match(declarations('.egdesk-file-tabs'), /border-bottom:\s*1px solid var\(--egd-outline-variant\)/);
  assert.match(declarations('.egdesk-file-view .egdesk-file-tab'), /border-radius:\s*0/);
  assert.match(declarations('.egdesk-file-view .egdesk-file-tab[aria-selected="true"]'), /border-bottom-color:\s*var\(--egd-primary\)/);

  // Empty state: the prompt sits directly above one filled button.
  assert.match(declarations('.egdesk-file-view[data-file-state="empty"]'), /grid-template-rows:\s*minmax\(0, 1fr\) minmax\(0, 1fr\) auto auto/);
  assert.match(declarations('.egdesk-file-view[data-file-state="empty"] .egdesk-file-toolbar'), /justify-content:\s*center/);
  const primary = declarations('.egdesk-file-view[data-file-state="empty"] .egdesk-file-connect');
  assert.match(primary, /background:\s*var\(--egd-primary\)/);
  assert.match(primary, /color:\s*var\(--egd-on-primary\)/);
  const secondary = declarations('.egdesk-file-view[data-file-state="empty"] .egdesk-file-project-connect');
  assert.match(secondary, /background:\s*transparent/);
  assert.match(secondary, /border-color:\s*transparent/);

  // No literal colours in the File block: tokens only.
  const start = css.indexOf('.egdesk-file-view {'), end = css.indexOf('.egdesk-file-error {');
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(css.slice(start, end), /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

test('on a narrow card the list has the room to choose from, then comes out under the buttons that are about it', () => {
  const block = css.slice(css.indexOf('EGD-DESIGN-V9-FIRSTUSE-BEGIN'), css.indexOf('EGD-DESIGN-V9-FIRSTUSE-END'));
  const narrow = ':root.egd-design-virtual #egd-canvas-layer .egd-file-card .egd-file-card-narrow .egdesk-file-view';
  assert.ok(block.includes(`${narrow}[data-file-state="connected"]:not([data-file-open]) > .egdesk-file-tree-panel { max-height: none; }`));
  // Where nothing hovers, or more contrast is asked for, nothing is put away.
  const start = block.indexOf('@media (hover: hover) and (prefers-contrast: no-preference) {'), hovering = block.slice(start, block.indexOf('\n}\n', start));
  assert.ok(start > 0);
  assert.doesNotMatch(block.slice(0, start), /\[data-folds\]/);
  const list = `${narrow}[data-file-open] > .egdesk-file-tree-panel[data-folds]`;
  const rest = hovering.slice(hovering.indexOf(`${list} {`), hovering.indexOf('}', hovering.indexOf(`${list} {`)));
  assert.match(rest, /opacity: 0;\s+visibility: hidden;/);
  const find = '.egdesk-file-search-find', folder = '.egdesk-file-folder-options';
  const under = keys => `${narrow}[data-file-open] > .egdesk-file-toolbar:has(${find}:${keys}, ${folder}:${keys}) ~ .egdesk-file-tree-panel[data-folds]`;
  assert.ok(hovering.includes(`${under('hover')} {\n    --egdv-reveal-wait: 200ms;\n    opacity: 1;`), 'a hand on its way to the words does not bring the list out');
  assert.ok(hovering.includes(`${under('focus-visible')},`), 'the keyboard does at once: Tab goes on into the list');
  assert.ok(hovering.includes(`${list}:is(:focus-within, :hover:not([data-picked])) {`), 'and it stays while it is used');
});

test('in the panel at the side the words of a file begin under the names, or under what was found', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-file-side-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = count => Array.from({ length: count }, (_, i) => `거래처 ${i + 1} 견적.md`);
  const card = (id, files, found) => `<div id="${id}" class="egd-canvas-card egd-desk-window egd-file-card egd-side-dock-card" style="width:418px;height:760px;display:flex;flex-direction:column"><div class="egd-file-card-mount egd-file-card-narrow">
    <section class="egdesk-file-view" data-file-state="connected" data-file-open${found ? ' data-search="found"' : ''}><div class="egdesk-file-toolbar"><button>다른 폴더 열기</button></div>
    <div class="egdesk-file-tree-panel"><ul class="egdesk-file-tree">${names(files).map(name => `<li class="egdesk-file-tree-item">${name}</li>`).join('')}</ul></div>
    <div class="egdesk-file-search-results">${found ? `<p class="egdesk-file-search-heading">검색 결과 ${found}개</p>${names(found).map(name => `<button class="egdesk-file-search-result">${name}</button>`).join('')}` : ''}</div>
    <div class="egdesk-file-workspace"><h3 class="egdesk-file-title">거래처 1 견적.md</h3><p>단가 8,000원</p></div><p class="egdesk-file-status">검색이 끝났습니다.</p></section></div></div>`;
  writeFileSync(path.join(dir, 'page.html'), `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${css}</style><style>#egd-side-dock{position:static;display:block;width:auto;height:auto;transform:none}</style></head>
    <body><div id="egd-side-dock">${card('few', 3, 0)}${card('many', 90, 0)}${card('found', 90, 3)}${card('foundMany', 90, 90)}</div></body></html>`);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 900);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      const look = () => session.call(() => Object.fromEntries([...document.querySelectorAll('.egd-file-card')].map((card) => {
        const box = name => card.querySelector(`.egdesk-file-${name}`).getBoundingClientRect(), [view, bar, list, found, words] = ['view', 'toolbar', 'tree-panel', 'search-results', 'workspace'].map(box);
        const results = card.querySelector('.egdesk-file-search-results'), first = found.height ? found : list;
        return [card.id, { view: view.height, list: list.height, found: found.height, words: words.height, underButtons: first.top - bar.bottom, underFirst: words.top - first.bottom, beside: words.left - first.right, foundOutOfSight: results.scrollHeight - results.clientHeight }];
      })));
      const tabs = await look();
      await session.call(() => { document.getElementById('egd-side-dock').dataset.layout = 'stack'; });
      return { tabs, stack: await look() };
    }, { prefix: 'egdesk-file-side-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const near = (value, words) => assert.ok(Math.abs(value) <= 1, `${words}: ${value}`);
  for (const [id, at] of Object.entries(seen.tabs)) {
    near(at.underButtons, `${id}: the names, or what was found, come first`);
    near(at.underFirst, `${id}: the words begin where that ends, with no bare paper between`);
    assert.ok(at.words > at.view / 2, `${id}: the words have the most room (${JSON.stringify(at)})`);
  }
  near(seen.tabs.found.foundOutOfSight, 'all three that were found are in sight');
  assert.ok(seen.tabs.many.list <= seen.tabs.many.view * 0.29 && seen.tabs.many.list > seen.tabs.few.list, 'a long list takes its share and scrolls');
  assert.ok(seen.tabs.foundMany.found <= seen.tabs.foundMany.view * 0.37 && seen.tabs.foundMany.found > seen.tabs.found.found, 'and so does a long answer');
  for (const id of ['few', 'found']) assert.ok(seen.stack[id].beside >= 0, `${id}: one card over the other, they stay beside the words`);
});

test('on a narrow card what was found stands in the place of the names until the search is put away, and the button that looks is beside its field', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-file-find-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Runs in the page: the real File view, in a card of the panel at the side, in a small card on the Desk, and in a wide one.
  const setUp = ({ createEGDeskFileView }) => {
    const text = '단가 8,000원\n'.repeat(30), files = ['가온 견적.md', '나래 견적.md', '다온 견적.md', '회의 메모.md'].map((name, i) => ({ id: `f${i}`, name, kind: 'file' })), named = id => files.find(file => file.id === id).name;
    const service = {
      listDirectory: async () => ({ entries: files, nextCursor: null }),
      search: async ({ query }) => ({ matches: files.filter(file => file.name.includes(query)).map(file => ({ id: file.id, kind: 'file', relativePath: file.name })), truncated: false }),
      readFile: async ({ fileId }) => ({ id: fileId, name: named(fileId), size: 5, sha256: 'a'.repeat(64), diskRevision: 's0', kind: 'text', text }),
      createDraft: async ({ fileId }) => ({ id: `d-${fileId}`, fileId, rootId: 'r', name: named(fileId), head: 'h0', text, baseText: text, bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64), sourceRevision: 's0', saveAsAvailable: true }),
      readDraft: async ({ draftId }) => ({ id: draftId, text }), diffDraft: async () => ({ hunks: [] }), updateDraft: async () => ({}), saveDraft: async () => ({}), saveAs: async () => ({}),
      searchContents: async () => ({ matches: [{ fileId: 'f0', relativePath: '자료/'.repeat(20) + files[0].name, lineNumber: 12, lineContent: '단가' + '8'.repeat(120) }] }),
    };
    const later = ms => new Promise(resolve => setTimeout(resolve, ms));
    window.use = async (id) => {
      const card = document.getElementById(id), view = createEGDeskFileView({ document, service, parts: { diffView: null, runResult: null, changeReview: null }, chooseRoot: async () => ({ rootId: 'r', directoryId: 'd', name: '견적 비교' }), chooseSaveAs: async () => null });
      card.firstElementChild.append(view.element);
      const $ = name => card.querySelector(`.egdesk-file-${name}`);
      const look = () => {
        const at = name => { const node = $(name); if (!node?.getClientRects().length) return null; const { left, top, right, bottom } = node.getBoundingClientRect(); return { left, top, right, bottom }; };
        const results = $('search-results');
        return { copy: at('search-copy'), result: at('search-result'), overflow: results.scrollWidth - results.clientWidth, folder: at('folder-options'), find: at('search-find'), field: at('search-input'), go: at('search-button'), bar: at('toolbar'), list: at('tree-panel'), found: at('search-results'), words: at('workspace'), view: at('view'), many: results.querySelectorAll('.egdesk-file-search-result').length, cut: results.scrollHeight - results.clientHeight };
      };
      const ask = async (words) => { $('search-input').value = words; $('search').requestSubmit(); await later(150); return look(); };
      $('connect').click(); await later(150); card.querySelector('.egdesk-file-tree [role="treeitem"]').click(); await later(250);
      $('search-find').click(); const open = look(), found = await ask('견적'), none = await ask('없는 이름');
      $('search-modes').children[1].click();
      const content = await ask('단가');
      $('search-find').click(); return { open, found, none, content, away: look() };
    };
  };
  const card = (id, width, height, more = '') => `<div id="${id}" class="egd-canvas-card egd-desk-window egd-file-card ${more}" style="position:relative;width:${width}px;height:${height}px;display:flex;flex-direction:column"><div class="egd-file-card-mount${width <= 520 ? ' egd-file-card-narrow' : ''}" style="flex:1 1 auto;min-height:0"></div></div>`;
  writeFileSync(path.join(dir, 'page.html'), `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${css}</style><style>html{font-size:13px}#egd-side-dock,#egd-canvas-layer{position:static;display:block;width:auto;height:auto;transform:none}</style></head>
    <body><div id="egd-side-dock">${card('side', 418, 747, 'egd-side-dock-card')}</div><div id="egd-canvas-layer">${card('small', 400, 430)}${card('wide', 720, 460)}</div>
    <script type="module">import * as FileView from '${pathToFileURL(new URL('../overlay/resources/EGDeskFileView.sys.mjs', import.meta.url).pathname).href}'; (${setUp})(FileView);</script></body></html>`);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(900, 900);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      const all = {};
      for (const id of ['side', 'small', 'wide']) all[id] = await session.call(id => window.use(id), id);
      return all;
    }, { prefix: 'egdesk-file-find-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const near = (a, b, words) => assert.ok(Math.abs(a - b) <= 1, `${words}: ${a}, ${b}`);
  for (const id of ['side', 'small']) {
    const { open, found, none, away } = seen[id];
    near(open.folder.top, open.find.top, `${id}: the two about the folder keep their line`);
    assert.ok(open.field.top >= open.find.bottom && open.go.left >= open.field.right && open.go.right <= open.view.right, `${id}: the field has the next line, with its button beside it (${JSON.stringify(open)})`);
    near((open.go.top + open.go.bottom) / 2, (open.field.top + open.field.bottom) / 2, `${id}: on one line`);
    assert.equal(found.many, 3);
    for (const row of [found, seen[id].content]) {
      assert.ok(row.copy.left >= row.result.right && row.copy.right <= row.found.right, `${id}: copy fits next to its result`);
      assert.equal(row.overflow, 0, `${id}: no horizontal scrolling`);
    }
    assert.equal(found.list, null, `${id}: no file is there twice`);
    near(found.found.top, found.bar.bottom, `${id}: what was found is where the names were`);
    near(found.cut, 0, `${id}: all three are in sight`);
    near(found.words.top, found.found.bottom, `${id}: and the words begin under it`);
    assert.ok(none.list, `${id}: nothing found, the names are still there to choose from`);
    assert.ok(away.list && !away.found, `${id}: the search put away, the names are back`);
  }
  assert.ok(seen.wide.found.list && seen.wide.found.found, 'a wide card has room for both');
});

test('on a narrow card the memory map button and a long concept fit and can be pressed', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-file-concepts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inspect = async ({ createEGDeskFileView }, service, project) => {
    let opened = 0;
    const view = createEGDeskFileView({ document, service, parts: { diffView: null, runResult: null, changeReview: null },
      lookupConcepts: async () => [{ title: '단가 산정', detail: '견적/' + 'A'.repeat(80), open: async () => { opened++; return true; } }] });
    const card = document.querySelector('.egd-file-card');
    card.firstElementChild.append(view.element);
    await view.openProject(project);
    await view.openFile('text-dir-a', null, { relativePath: 'notes.txt' });
    const find = name => card.querySelector(`.egdesk-file-${name}`);
    find('details-summary').click();
    // While the list is folding away, it can still cover the button.
    await Promise.allSettled(find('tree-panel').getAnimations().map(animation => animation.finished));
    const press = async node => {
      if (!node) return null;
      node.scrollIntoView({ block: 'center' });
      const box = node.getBoundingClientRect(), edge = card.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const fits = box.left >= edge.left && box.right <= edge.right && node.scrollWidth <= node.clientWidth;
      const reachable = node.contains(hit);
      if (reachable) hit.click();
      await new Promise(requestAnimationFrame);
      return { fits, reachable };
    };
    const lookup = await press(find('find-concepts'));
    const choice = await press(find('concept-open'));
    const overflow = find('workspace').scrollWidth - find('workspace').clientWidth;
    await view.close();
    return { lookup, choice, overflow, opened };
  };
  const moduleURL = new URL('../overlay/resources/EGDeskFileView.sys.mjs', import.meta.url).href;
  const page = path.join(dir, 'page.html');
  writeFileSync(page, `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${css}</style>
    <style>html{font-size:13px}#egd-canvas-layer{position:static;display:block;width:auto;height:auto;transform:none}</style></head>
    <body><div id="egd-canvas-layer"><div class="egd-canvas-card egd-desk-window egd-file-card" style="position:relative;width:320px;height:430px;display:flex;flex-direction:column">
    <div class="egd-file-card-mount egd-file-card-narrow" style="flex:1 1 auto;min-height:0"></div></div></div>
    <script type="module">import * as FileView from '${moduleURL}'; window.inspectConcepts = () => (${inspect})(FileView, (${fakeService})(), ${JSON.stringify(conceptProject)});</script></body></html>`);
  let seen;
  try {
    seen = await withHeadlessGecko(async session => {
      await session.setViewport(800, 600);
      await session.navigate(pathToFileURL(page).href);
      return session.call(() => window.inspectConcepts());
    }, { prefix: 'egdesk-file-concepts-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  assert.deepEqual(seen, { lookup: { fits: true, reachable: true }, choice: { fits: true, reachable: true }, overflow: 0, opened: 1 });
});

// A file card opened again the next morning says which button brings the folder and the file back.
test('the button that connects the original again is in sight right under the line that names it, on the smallest card too, until it is done', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-file-again-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cardSource = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceFileCard.mjs', import.meta.url), 'utf8');
  const line = /"(보관된 작업사본을 열었습니다\.[^"]+)"/.exec(cardSource)?.[1];
  assert.match(line, /'원본 다시 연결'을 눌러/, 'the line names the button');
  // Runs in the page: the real File view of a kept copy, its folder gone.
  const setUp = ({ createEGDeskFileView }) => {
    const text = '공방 방문 준비\n견본 상자 두 개와 안내문을 가져갑니다.\n', gone = () => { throw Object.assign(new Error('Resource handle is not authorized'), { code: 'UNKNOWN_RESOURCE' }); };
    const kept = { id: 'd', fileId: 'old', rootId: 'old', name: '방문 준비.txt', head: 'h0', text, baseText: text, bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64), sourceRevision: 's0', saveAsAvailable: true };
    const later = ms => new Promise(resolve => setTimeout(resolve, ms));
    window.use = async (id) => {
      let picks = 0;
      const service = {
        listDirectory: async ({ directoryId }) => (directoryId === 'old' ? gone() : { entries: [{ id: 'new', name: '방문 준비.txt', kind: 'file' }], nextCursor: null }),
        readFile: async () => gone(), createDraft: async () => gone(), readDraft: async () => ({ ...kept }), diffDraft: async () => ({ hunks: [] }), search: async () => ({ matches: [], truncated: false }), saveDraft: async () => ({}), saveAs: async () => ({}), updateDraft: async ({ text }) => Object.assign(kept, { text, bufferRevision: kept.bufferRevision + 1 }),
        reconnectDraft: async ({ fileId }) => ({ draft: Object.assign(kept, { fileId, rootId: 'r', head: 'h1' }), source: { fileId, name: kept.name, size: 5, sha256: kept.sourceHash, diskRevision: 's1' } }),
      };
      const card = document.getElementById(id), notice = card.querySelector('.egd-file-card-notice'), view = createEGDeskFileView({ document, service, parts: { diffView: null, runResult: null, changeReview: null }, chooseSaveAs: async () => null,
        chooseRoot: async () => { picks += 1; notice.hidden = true; return { rootId: 'r', directoryId: 'd', name: '공방 방문' }; } }); // the card puts its line away then, too
      card.querySelector('.egd-file-card-mount').append(view.element);
      await view.openRoot({ rootId: 'old', directoryId: 'old', name: '공방 방문' }).catch(() => {});
      await view.restoreDraft({ draftId: 'd' }); await later(60);
      const button = () => [...card.querySelectorAll('button')].filter(node => node.textContent === '원본 다시 연결'), words = card.querySelector('.egdesk-file-editor');
      // In sight: all of it lies in the card and in everything around it that cuts, and a press there meets it.
      const look = () => {
        const [node, ...more] = button(), box = node.getBoundingClientRect(), at = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2), cutBy = [];
        for (let around = node.parentElement; around && around !== document.body; around = around.parentElement) {
          const edge = around.getBoundingClientRect();
          if (around !== card && getComputedStyle(around).overflow === 'visible') continue;
          if (box.left < edge.left - 0.5 || box.right > edge.right + 0.5 || box.top < edge.top - 0.5 || box.bottom > edge.bottom + 0.5) cutBy.push(around.className);
        }
        const over = (notice.hidden ? card.querySelector('.egd-card-header') : notice).getBoundingClientRect();
        const height = () => { const text = words.getBoundingClientRect(), room = card.querySelector('.egdesk-file-workspace').getBoundingClientRect(); return Math.min(text.bottom, room.bottom) - Math.max(text.top, room.top); };
        const seen = { shown: node.checkVisibility(), one: !more.length, whole: node.scrollWidth <= node.clientWidth, cutBy, pressed: at === node, under: box.top - over.bottom, words: height(), said: words.value };
        node.hidden = true; seen.without = height(); node.hidden = false; // what the button takes from the words
        return seen;
      };
      const first = look();
      // Writing in the file, a Korean word still being put together: Enter ends the word and opens nothing.
      words.focus();
      words.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '가' }));
      for (const type of ['keydown', 'keyup']) words.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
      words.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '가' }));
      const whileWriting = picks;
      button()[0].click(); await later(120);
      const choosing = { ...look(), picks, rows: card.querySelectorAll('.egdesk-file-tree [role="treeitem"]').length };
      card.querySelector('.egdesk-file-tree [role="treeitem"]').click(); await later(120);
      const done = { shown: button()[0].checkVisibility(), said: words.value, connection: view.snapshot().sourceConnection };
      await view.close(); card.remove();
      return { first, whileWriting, choosing, done };
    };
  };
  const card = (id, width, height) => `<div id="${id}" class="egd-canvas-card egd-desk-window egd-file-card" style="position:relative;width:${width}px;height:${height}px;display:flex;flex-direction:column">
    <div class="egd-card-header" style="flex:0 0 36px"></div><div class="egd-card-body egd-desk-window-body" style="flex:1 1 auto"><div class="egd-file-card-notice"><span>${line}</span></div><div class="egd-file-card-mount${width <= 520 ? ' egd-file-card-narrow' : ''}"></div></div></div>`;
  // The card of the Desk it was found on, one that has just room for its two columns, and two that are narrow.
  const sizes = { desk: [547, 270], edge: [524, 270], narrow: [420, 270], least: [320, 250] };
  const page = design => `<!doctype html><html${design ? ' class="egd-design-virtual"' : ''}><head><meta charset="utf-8"><style>${css}</style><style>html{font-size:13px}#egd-canvas-layer{position:static;display:block;width:auto;height:auto;transform:none}</style></head>
    <body><div id="egd-canvas-layer">${Object.entries(sizes).map(([id, size]) => card(id, ...size)).join('')}</div>
    <script type="module">import * as FileView from '${pathToFileURL(new URL('../overlay/resources/EGDeskFileView.sys.mjs', import.meta.url).pathname).href}'; (${setUp})(FileView);</script></body></html>`;
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(900, 1200);
      const all = {};
      for (const design of [true, false]) {
        const file = path.join(dir, design ? 'page.html' : 'plain.html');
        writeFileSync(file, page(design));
        await session.navigate(`file://${file}`);
        for (const id of Object.keys(sizes)) all[`${id}${design ? '' : ', with the design off'}`] = await session.call(id => window.use(id), id);
      }
      return all;
    }, { prefix: 'egdesk-file-again-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const text = '공방 방문 준비\n견본 상자 두 개와 안내문을 가져갑니다.\n';
  for (const [id, { first, whileWriting, choosing, done }] of Object.entries(seen)) {
    for (const [when, at] of Object.entries({ 'opened again': first, 'the folder chosen, the file still to choose': choosing })) {
      const words = `${id}, ${when}: ${JSON.stringify(at)}`;
      assert.deepEqual([at.shown, at.one, at.whole, at.cutBy, at.pressed], [true, true, true, [], true], words);
      assert.ok(at.under >= 0 && at.under <= 16, `right under the line. ${words}`);
      assert.ok(at.words >= at.without - 0.5, `it takes no height from the words. ${words}`);
      if (!id.includes('design off')) assert.ok(at.words >= 18, `the words that were read are still there. ${words}`);
      assert.equal(at.said, text);
    }
    assert.equal(whileWriting, 0, `${id}: Enter in a word that is being written opens nothing`);
    assert.deepEqual([choosing.picks, choosing.rows], [1, 1], `${id}: one press, and the file is there to choose`);
    assert.deepEqual(done, { shown: false, said: text, connection: 'connected' }, `${id}: connected, the button is put away`);
  }
});
