import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as DiffView from '../overlay/resources/EGDeskDiffView.sys.mjs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';
import * as RunResult from '../overlay/resources/EGDeskRunResult.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import { normalizeProjectScripts } from '../helper/egdesk-project-store.mjs';
import { cardsToReopen } from '../helper/egdesk-desk-earlier.mjs';
import { boardToJsonCanvas } from '../helper/egdesk-json-canvas.mjs';
import { createEGDeskFileHttpAdapter } from '../helper/egdesk-file-http.mjs';
import { bootstrapQaProfile, canonicalTempRoot, LOADER_FILES } from './egdesk-chat-qa-profile.mjs';
import { prepareQaFirefox } from './run-firefox-mcp-target.mjs';
import { createQaFixtureTransport } from './egdesk-chat-fixture-transport.mjs';

// Unit DOM dispatches the real production listeners. No copied click logic or
// browser/provider/OS process is involved; Main owns actual headless acceptance.
class Element {
  constructor(document, tag) {
    this.ownerDocument = document; this.tagName = tag; this.children = []; this.parentElement = null;
    this.attributes = {}; this.listeners = new Map(); this.dataset = {}; this.style = {};
    this.className = ''; this.value = ''; this.hidden = false; this.disabled = false; this.scrollTop = 0;
    if (tag === 'details') this.open = false;
  }
  set textContent(text) { this.text = String(text); this.replaceChildren(); }
  get textContent() { return (this.text || '') + this.children.map(child => child.textContent).join(''); }
  set innerHTML(_) { throw new Error('No HTML interpretation'); }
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
  fire(type, properties = {}) {
    const event = { type, target: this, preventDefault() {}, stopPropagation() { this.stopped = true; }, ...properties };
    for (let node = this; node; node = node.parentElement) {
      for (const callback of node.listeners.get(type) || []) callback(event);
      if (event.stopped) break;
    }
  }
  click() {
    if (this.disabled) return;
    this.fire('click');
    if (this.tagName === 'summary' && this.parentElement?.tagName === 'details') this.parentElement.open = !this.parentElement.open;
  }
}
function fakeDocument() {
  const document = { createElement: tag => new Element(document, tag), activeElement: null };
  document.body = document.createElement('body');
  document.querySelector = selector => document.body.querySelector(selector);
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  return document;
}
const settle = async (turns = 3) => { for (let index = 0; index < turns; index++) await new Promise(resolve => setImmediate(resolve)); };
const until = async predicate => { const end = Date.now() + 3000; while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 2)); assert.ok(predicate(), 'bounded UI operation completed'); };
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const project = (suffix = 'a', scripts = []) => ({ projectId: `project-${suffix}`, rootId: `root-${suffix}`, directoryId: `dir-${suffix}`,
  title: `보드 ${suffix}`, name: suffix, source: 'board', status: 'connected', displayPath: `/verified/${suffix}`,
  scripts: structuredClone(scripts), saveAsAvailable: true, capability: 'read-and-create-only' });
const typed = { id: 'test', name: '직접 검사', command: 'npm test', kind: 'test' };

function fakeService() {
  const projects = new Map(), drafts = new Map(), calls = [], writes = [];
  let revision = 0;
  const service = {
    listDirectory: async ({ directoryId }) => ({ entries: [{ id: `file-${directoryId}`, name: 'source.txt', kind: 'file' }], nextCursor: null }),
    search: async () => ({ matches: [], truncated: false }),
    readFile: async ({ fileId }) => ({ id: fileId, name: 'source.txt', size: 5, sha256: 'a'.repeat(64), diskRevision: 'source-0', kind: 'text', text: 'start' }),
    createDraft: async ({ fileId }) => {
      const id = `draft-${fileId}`;
      if (!drafts.has(id)) drafts.set(id, { id, fileId, rootId: fileId.startsWith('file-dir-') ? `root-${fileId.slice('file-dir-'.length)}` : 'ordinary', name: 'source.txt', head: 'h0', text: 'start', baseText: 'start',
        bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64), sourceRevision: 'source-0', saveAsAvailable: true });
      return { ...drafts.get(id) };
    },
    readDraft: async ({ draftId }) => ({ ...drafts.get(draftId) }),
    updateDraft: async ({ draftId, text }) => { writes.push('updateDraft'); const draft = { ...drafts.get(draftId), text, head: `h${++revision}`, bufferRevision: revision }; drafts.set(draftId, draft); return { ...draft }; },
    saveDraft: async ({ draftId }) => { writes.push('saveDraft'); const draft = drafts.get(draftId); draft.savedRevision = draft.bufferRevision; return { draft: { ...draft }, receipt: { savedRevision: draft.savedRevision } }; },
    saveAs: async () => { writes.push('saveAs'); return {}; }, diffDraft: async () => ({ hunks: [] }),
    openProject: async ({ boardId }) => { calls.push(['open', boardId]); return { project: structuredClone(projects.get(boardId) || null), source: projects.has(boardId) ? 'board' : null }; },
    setProjectScripts: async ({ projectId, scripts }) => {
      calls.push(['scripts', projectId, structuredClone(scripts)]);
      const stored = [...projects.values()].find(item => item.projectId === projectId);
      stored.scripts = normalizeProjectScripts(scripts);
      return { projectId, scripts: structuredClone(stored.scripts) };
    },
    openPickerChannel: async () => ({ token: 'channel', expiresAt: Date.now() + 60000 }),
    beginPicker: async ({ purpose }) => { calls.push(['begin', purpose]); return { requestId: 'picker' }; },
    completePicker: async request => { calls.push(['complete', request]); return request.cancelled ? { cancelled: true } : { selectionId: 'selected' }; },
    registerRoot: async () => { calls.push(['root']); return { rootId: 'ordinary', directoryId: 'ordinary-dir', name: '일반 폴더', displayPath: '/ordinary' }; },
    attachProject: async ({ boardId, title }) => { calls.push(['attach', boardId, title]); const value = { ...project(boardId.at(-1)), title }; projects.set(boardId, value); return value; },
  };
  return { service, projects, calls, drafts, writes };
}
function viewFixture(t, options = {}) {
  const h = fakeService(), document = fakeDocument();
  const view = FileView.createEGDeskFileView({ document, service: h.service, parts: { runResult: RunResult }, ...options });
  document.body.append(view.element); t.after(() => view.close());
  return { ...h, document, view, find: selector => view.element.querySelector(selector) };
}

test('actual project button captures the Board before awaits and ordinary folder action remains ordinary', async t => {
  const chosen = deferred(), received = [];
  let target = { boardId: 'board-a', title: 'A' };
  const h = viewFixture(t, { getProjectTarget: () => target, chooseProject: value => { received.push(value); return chosen.promise; },
    chooseRoot: async () => ({ rootId: 'ordinary', directoryId: 'ordinary-dir' }) });
  h.find('.egdesk-file-project-connect').click();
  target.boardId = 'board-b'; target.title = 'B';
  assert.deepEqual(received, [{ boardId: 'board-a', title: 'A' }]);
  assert.match(h.find('.egdesk-file-project-connect').textContent, /A/);
  chosen.resolve(project()); await settle();
  assert.equal(h.view.snapshot().projectId, 'project-a');
  h.find('.egdesk-file-connect').click(); await settle();
  assert.equal(h.view.snapshot().projectId, null); assert.equal(h.view.snapshot().rootId, 'ordinary');
});

test('File toolbar wraps logical groups without wrapping short labels and retains the full project target', async t => {
  const longTitle = '긴 보드 이름 '.repeat(40);
  const chosen = [];
  const h = viewFixture(t, { chooseRoot: async () => null, getProjectTarget: () => ({ boardId: 'board-a', title: longTitle }),
    chooseProject: async target => { chosen.push(target); return { ...project(), title: longTitle }; } });
  const style = selector => h.find(selector).getAttribute('style');
  assert.deepEqual(h.find('.egdesk-file-toolbar').children.map(node => node.className),
    ['egdesk-file-connections', 'egdesk-file-project-actions', 'egdesk-file-search']);
  assert.match(style('.egdesk-file-toolbar'), /flex-wrap: wrap/);
  for (const selector of ['.egdesk-file-connect', '.egdesk-file-script-settings-button', '.egdesk-file-project-check', '.egdesk-file-search-mode', '.egdesk-file-search-button', '.egdesk-file-search-label-text']) {
    assert.match(style(selector), /white-space: nowrap/);
  }
  assert.match(style('.egdesk-file-search'), /flex-wrap: wrap/);
  assert.match(style('.egdesk-file-search-input'), /min-width: 4rem/);
  assert.match(style('.egdesk-file-project-connect-label'), /flex: 0 0 auto/);
  assert.match(style('.egdesk-file-project-target'), /text-overflow: ellipsis/);
  const connect = h.find('.egdesk-file-project-connect');
  assert.ok(connect.title.includes(longTitle)); assert.ok(connect.getAttribute('aria-label').includes(longTitle));
  assert.equal(h.find('.egdesk-file-project-actions').hidden, true);
  connect.click(); await settle();
  assert.equal(chosen[0].title, longTitle, 'layout truncation never truncates the captured Board identity');
  assert.equal(h.find('.egdesk-file-title').title, longTitle);
  assert.equal(h.find('.egdesk-file-project-actions').hidden, false);
});

test('command settings have a full-width command row and a bounded scroll area separate from reachable actions', async t => {
  const runs = [];
  const h = viewFixture(t, { runCheck: request => runs.push(request) });
  const longCommand = `node check.mjs --value=${'x'.repeat(800)}`;
  h.projects.set('board-a', project('a', [{ ...typed, command: longCommand }]));
  await h.view.openProject(h.projects.get('board-a'));
  h.find('.egdesk-file-script-settings-button').click();
  const panel = h.find('.egdesk-file-script-settings'), fields = h.find('.egdesk-file-script-fields');
  const actions = h.find('.egdesk-file-script-actions');
  assert.match(panel.getAttribute('style'), /min-height: 0/);
  assert.match(fields.getAttribute('style'), /overflow: auto/);
  assert.match(fields.getAttribute('style'), /max-height: 20rem/);
  assert.match(actions.getAttribute('style'), /flex: 0 0 auto/);
  assert.equal(actions.parentElement, panel);
  assert.equal(fields.contains(h.find('.egdesk-file-script-save')), false);
  const command = h.find('.egdesk-file-script-command');
  assert.equal(command.parentElement.className, 'egdesk-file-script-command-label');
  assert.match(command.parentElement.getAttribute('style'), /grid-column: 1 \/ -1; grid-row: 2/);
  assert.match(command.getAttribute('style'), /width: 100%/);
  assert.match(command.getAttribute('style'), /ui-monospace/);
  assert.equal(command.type, 'text'); assert.equal(command.maxLength, 1000);
  assert.equal(command.value, longCommand, 'the complete exact single-line command remains editable');
  for (let index = 0; index < 11; index++) h.find('.egdesk-file-script-add').click();
  assert.equal(fields.children.length, 12); assert.equal(h.find('.egdesk-file-script-add').disabled, true);
  for (let index = 1; index < fields.children.length; index++) {
    fields.children[index].querySelector('.egdesk-file-script-name').value = `검사 ${index}`;
    fields.children[index].querySelector('.egdesk-file-script-command').value = `echo ${index}`;
  }
  h.find('.egdesk-file-script-save').click(); await settle();
  assert.equal(h.projects.get('board-a').scripts.length, 12);
  assert.equal(h.projects.get('board-a').scripts[0].command, longCommand);
  assert.equal(runs.length, 0, 'reachable save still stores only and never executes');
  assert.equal(panel.hidden, true);
});

test('typed-command editor saves only user entries, then check displays actual exit and log', async t => {
  const runs = [];
  const h = viewFixture(t, { runCheck: async request => { runs.push(request); return { command: request.script.command, exitCode: 7, status: 'failed', output: 'actual check log\n', durationMs: 10 }; } });
  h.projects.set('board-a', project()); await h.view.openProject(project());
  h.find('.egdesk-file-script-settings-button').click();
  h.find('.egdesk-file-script-name').value = '내 검사'; h.find('.egdesk-file-script-command').value = 'node exact-check.mjs --flag';
  h.find('.egdesk-file-script-save').click(); await settle();
  assert.equal(runs.length, 0); assert.equal(h.calls.filter(call => call[0] === 'scripts').length, 1);
  assert.equal(h.projects.get('board-a').scripts[0].command, 'node exact-check.mjs --flag');
  assert.match(h.find('.egdesk-file-status').textContent, /실행하려면 검사를/);
  h.find('.egdesk-file-project-check').click(); await settle();
  assert.equal(runs.length, 1); assert.equal(runs[0].projectId, 'project-a');
  assert.match(h.find('.egdesk-run-result-exit').textContent, /7/);
  assert.match(h.find('.egdesk-file-check-result').textContent, /actual check log/);
  assert.equal(h.find('.egdesk-file-check-result').getAttribute('aria-busy'), 'false');
  assert.equal(h.find('.egdesk-file-check-stale').hidden, true);
  assert.equal(h.find('.egdesk-file-check-button').hidden, true, 'a project has only one check action');
  assert.match(h.find('.egdesk-file-project-check').title, /디스크에 저장된 원본/);
});

test('shared RunResult styles separate metadata and bound command/output scrolling without File-only duplicates', async t => {
  const css = await fs.readFile(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  // Round 20261215 Main INTFIX1: a marked V9 look block (/* EGD-DESIGN-V9-<NAME>-BEGIN/END */, under the look root class and its own default-off flag) is not shared RunResult styling;
  // an unmarked rule that hangs RunResult styles on a File/Chat parent still fails (negative control in the next test).
  const withoutLookBlocks = text => text.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '');
  const rules = [...withoutLookBlocks(css).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selectors, body]) => ({ selectors: selectors.split(',').map(selector => selector.trim()), body }))
    .filter(rule => rule.selectors.some(selector => selector.includes('.egdesk-run-result')));
  assert.ok(rules.length > 0);
  for (const rule of rules) for (const selector of rule.selectors) {
    assert.ok(selector.startsWith('.egdesk-run-result'), `shared styling must not depend on a File/Chat parent: ${selector}`);
  }
  const style = selector => rules.filter(rule => rule.selectors.includes(selector)).map(rule => rule.body).join(' ');
  const command = `printf '${'QA_RESULT_'.repeat(14)}\\n'`;
  const output = `${'long-output-'.repeat(90)}\n`;
  const receipt = { command, status: 'completed', exitCode: 0, durationMs: 200, output };
  const expected = RunResult.summarizeRunResult({ ...receipt, cwd: '/verified/a', projectRoot: '/verified/a' });
  let runs = 0;
  const h = viewFixture(t, { runCheck: async () => { runs++; return receipt; } });
  await h.view.openProject(project('a', [{ ...typed, command }]));
  h.find('.egdesk-file-project-check').click(); await settle();
  assert.equal(runs, 1);
  const panel = h.find('.egdesk-file-check-result');
  for (const declarations of [panel.getAttribute('style'), style('.egdesk-run-result'), style('.egdesk-run-result-meta'), style('.egdesk-run-result-output')]) {
    assert.match(declarations, /min-width: 0/);
    assert.match(declarations, /max-width: 100%/);
    assert.doesNotMatch(declarations, /overflow(?:-x)?: (?:auto|scroll|hidden)/,
      'the host neither clips content nor substitutes a whole-panel horizontal scroller');
  }
  assert.match(style('.egdesk-run-result-header'), /display: flex.*flex-wrap: wrap.*gap: 4px 10px/);
  assert.match(style('.egdesk-run-result-meta'), /display: flex.*flex-wrap: wrap.*gap: 6px 12px/);
  for (const selector of ['.egdesk-run-result-kind', '.egdesk-run-result-duration', '.egdesk-run-result-exit']) {
    assert.match(style(selector), /white-space: nowrap/);
  }
  assert.equal(h.find('.egdesk-run-result-headline').textContent, expected.headline);
  assert.equal(h.find('.egdesk-run-result-duration').textContent, '0.2초');
  assert.equal(h.find('.egdesk-run-result-exit').textContent, '종료 코드 0');
  for (const [selector, text] of [['.egdesk-run-result-command', expected.command], ['.egdesk-run-result-tail', expected.tail]]) {
    const node = h.find(selector);
    assert.equal(node.textContent, text, 'layout preserves the shared renderer text, including its redaction and display bounds');
    const declarations = style(`.egdesk-run-result ${selector}`);
    assert.match(declarations, /width: 100%.*min-width: 0.*max-width: 100%/);
    assert.match(declarations, /overflow-x: auto; white-space: pre; overflow-wrap: normal/,
      'shared two-class rule outranks the older host pre rule without a File-specific override');
    assert.equal(node.getAttribute('style'), null);
    assert.equal(node.tabIndex, 0, 'long text can be scrolled with the keyboard');
  }
  assert.match(style('.egdesk-run-result-command'), /flex: 0 1 100%/);
  assert.match(style('.egdesk-run-result-command'), /line-height: 1\.5; padding-bottom: 16px; min-height: calc\(1\.5em \+ 16px\)/,
    'the native overlay scrollbar has space below the glyph line without changing copyable command text');
  assert.match(style('.egdesk-run-result .egdesk-run-result-tail'), /max-height: 18rem; overflow-y: auto/);
  // A short host lowers the output height through the shared card's own
  // compact class, so the Terminal panel needs no parent selector.
  assert.match(style('.egdesk-run-result.egdesk-run-result-compact .egdesk-run-result-tail'), /max-height: 10rem/);
  const terminal = await fs.readFile(new URL('../overlay/resources/surface/EGDeskSurfaceTerminal.mjs', import.meta.url), 'utf8');
  assert.match(terminal, /resultCard\.className = `\$\{resultCard\.className\} egdesk-run-result-compact`/);
  assert.match(style('.egdesk-run-result-failure'), /margin: 8px 0/);
  assert.match(style('.egdesk-run-result-failure-name'), /display: block; margin-bottom: 4px/);
  for (const selector of ['.egdesk-run-result', '.egdesk-run-result-header', '.egdesk-run-result-meta', '.egdesk-run-result-output']) {
    assert.equal(h.find(selector).getAttribute('style'), null, 'File does not duplicate or override the shared style contract');
  }
  // A second consumer receives the same classes and hence the same shared CSS.
  const untouched = RunResult.renderRunResultCard({ document: h.document, result: expected });
  assert.equal(untouched.getAttribute('style'), null);
  assert.equal(untouched.querySelector('.egdesk-run-result-command').getAttribute('style'), null);
});

test('project-only runner never exposes or dispatches the legacy working-copy check', async t => {
  const runs = [];
  const h = viewFixture(t, { projectChecksOnly: true, runCheck: request => runs.push(request) });
  await h.view.openRoot({ rootId: 'ordinary', directoryId: 'ordinary-dir' }); await h.view.openFile('old-file');
  assert.equal(h.find('.egdesk-file-check-button').hidden, true);
  await h.view.check(); assert.equal(runs.length, 0);
  await h.view.openProject(project()); await h.view.check(); assert.equal(runs.length, 0);
  assert.match(h.find('.egdesk-file-status').textContent, /명령을 먼저 저장/);
});

test('check outcome precedes compact execution details; opening them reveals the unchanged original project and full path', async t => {
  const completion = deferred(), runs = [];
  const h = viewFixture(t, { runCheck: request => { runs.push(request); return completion.promise; } });
  const original = { ...project('a', [typed]), title: '실행한 프로젝트 '.repeat(15), displayPath: `/private/${'long-folder/'.repeat(12)}original-workspace` };
  await h.view.openProject(original);
  h.find('.egdesk-file-project-check').click(); await settle();
  await h.view.openProject({ ...project('b', [typed]), title: '나중에 선택한 프로젝트', displayPath: '/later/workspace' });
  completion.resolve({ status: 'completed', exitCode: 0, output: 'original run\n' }); await settle();
  const card = h.find('.egdesk-run-result'), details = h.find('[data-testid="file-check-location-details"]');
  const toggle = h.find('[data-testid="file-check-location-toggle"]'), path = h.find('[data-testid="file-check-cwd"]');
  assert.equal(details.tagName, 'details'); assert.equal(details.open, false); assert.equal(toggle.tagName, 'summary');
  assert.deepEqual(card.children.slice(0, 3).map(node => node.className), ['egdesk-run-result-header', 'egdesk-file-check-context', 'egdesk-run-result-meta']);
  assert.equal(h.find('.egdesk-run-result-headline').textContent, '테스트 통과');
  assert.equal(toggle.textContent, `실행 위치 · ${original.title}`);
  assert.equal(toggle.textContent.includes(original.displayPath), false, 'collapsed location does not show the multi-line raw path');
  assert.match(h.find('.egdesk-file-check-context-label').getAttribute('style'), /text-overflow: ellipsis; white-space: nowrap/);
  toggle.click();
  assert.equal(details.open, true); assert.equal(path.parentElement, details);
  assert.equal(path.textContent, `실행 폴더 · ${original.displayPath}`);
  assert.equal(h.find('.egdesk-file-check-project-name').textContent, `프로젝트 · ${original.title}`);
  assert.equal(details.textContent.includes('/later/workspace'), false);
  assert.equal(h.find('.egdesk-file-check-stale').hidden, false);
  assert.equal(runs.length, 1); assert.equal(runs[0].projectId, 'project-a'); assert.equal(runs[0].rootId, 'root-a');
  toggle.click(); assert.equal(details.open, false); assert.equal(runs.length, 1, 'details never reruns or retargets a check');
});

test('file selection empty state follows rendered results and restores after result clear and root reset without extra actions', async t => {
  const completion = deferred(), runs = [], serviceCalls = [];
  const h = viewFixture(t, { runCheck: request => { runs.push(request); return completion.promise; } });
  for (const [name, callback] of Object.entries(h.service)) {
    h.service[name] = async (...args) => { serviceCalls.push(name); return callback(...args); };
  }
  const viewer = h.find('.egdesk-file-viewer'), panel = h.find('.egdesk-file-check-result');
  assert.equal(viewer.hidden, true, 'an unconnected view keeps its initial state');
  await h.view.openProject(project('a', [typed]));
  assert.equal(panel.hidden, true); assert.equal(viewer.hidden, false);
  assert.equal(viewer.textContent, '목록에서 파일 이름을 누르세요.');
  const treeItem = h.find('[role="treeitem"]'); treeItem.focus();
  const buttons = h.view.element.querySelectorAll('button');
  h.find('.egdesk-file-project-check').click(); await settle();
  assert.equal(panel.hidden, false); assert.equal(panel.getAttribute('aria-busy'), 'true');
  assert.equal(viewer.hidden, false, 'a pending run is not a rendered result');
  completion.resolve({ status: 'completed', exitCode: 0, output: 'passed\n' }); await settle();
  assert.equal(panel.hidden, false); assert.equal(viewer.hidden, true, 'a visible outcome replaces only the no-file prompt');
  assert.equal(viewer.textContent, '목록에서 파일 이름을 누르세요.', 'the prompt is retained for restoration');
  assert.equal(h.find('.egdesk-file-tree').hidden, false); assert.equal(h.find('[role="treeitem"]'), treeItem);
  assert.equal(h.document.activeElement, treeItem, 'result presentation does not move focus');
  assert.deepEqual(h.view.element.querySelectorAll('button'), buttons, 'result presentation adds no action');
  assert.deepEqual(serviceCalls, ['listDirectory'], 'rendering does not read, save, pick, or connect anything');
  h.find('[data-testid="file-check-location-toggle"]').click();
  assert.deepEqual(serviceCalls, ['listDirectory']); assert.equal(runs.length, 1);
  await h.view.openRoot({ rootId: 'ordinary', directoryId: 'ordinary-dir', name: '일반 폴더' });
  assert.equal(viewer.hidden, true, 'a retained stale result still replaces the no-file prompt after a root change');
  assert.equal(h.find('.egdesk-file-check-stale').hidden, false);
  await h.view.openFile('file-ordinary-dir');
  assert.equal(panel.hidden, true, 'opening a file clears the displayed result');
  assert.equal(h.find('.egdesk-file-editor-label').hidden, false);
  assert.equal(h.find('.egdesk-file-editor').value, 'start');
  await h.view.openRoot({ rootId: 'ordinary', directoryId: 'ordinary-dir', name: '일반 폴더' });
  assert.equal(panel.hidden, true); assert.equal(viewer.hidden, false, 'resetting the no-file view restores its prompt');
  assert.equal(viewer.textContent, '목록에서 파일 이름을 누르세요.');
  assert.equal(h.view.snapshot().fileId, null); assert.equal(h.find('.egdesk-file-editor-label').hidden, true);
  assert.equal(h.find('.egdesk-file-tree').hidden, false); assert.equal(runs.length, 1);
  assert.deepEqual(serviceCalls, ['listDirectory', 'listDirectory', 'readFile', 'createDraft', 'listDirectory'],
    'only the explicit root/file actions reach the service');
});

test('replacing a result with command choice or a pending run restores the prompt until an actual result is rendered', async t => {
  const completions = [deferred(), deferred()], runs = [], renderer = deferred();
  const h = viewFixture(t, { parts: { runResult: renderer.promise },
    runCheck: request => { runs.push(request); return completions[runs.length - 1].promise; } });
  await h.view.openProject(project('a', [typed]));
  h.find('.egdesk-file-project-check').click(); await settle();
  completions[0].resolve({ status: 'completed', exitCode: 0, output: 'first\n' }); await settle();
  assert.equal(h.find('.egdesk-file-check-result').getAttribute('aria-busy'), 'false');
  assert.equal(h.find('.egdesk-file-viewer').hidden, false, 'a receipt without rendered result content is not enough');
  renderer.resolve(RunResult); await settle();
  assert.equal(h.find('.egdesk-file-viewer').hidden, true);
  h.view.setProjectScripts([typed, { ...typed, id: 'other', name: '다른 검사', command: 'echo other' }]);
  assert.equal(h.find('.egdesk-file-viewer').hidden, true, 'marking an existing result stale does not clear it');
  h.find('.egdesk-file-project-check').click(); await settle();
  assert.ok(h.find('.egdesk-file-check-scripts')); assert.equal(h.find('.egdesk-run-result'), null);
  assert.equal(h.find('.egdesk-file-viewer').hidden, false); assert.equal(runs.length, 1);
  h.find('.egdesk-file-check-script').click(); await settle();
  assert.equal(h.find('.egdesk-file-check-result').getAttribute('aria-busy'), 'true');
  assert.equal(h.find('.egdesk-file-viewer').hidden, false); assert.equal(runs.length, 2);
  completions[1].resolve({ status: 'failed', exitCode: 7, output: 'second failed\n' }); await settle();
  assert.equal(h.find('.egdesk-file-viewer').hidden, true);
  assert.match(h.find('.egdesk-run-result-exit').textContent, /7/);
  assert.match(h.find('.egdesk-file-check-result').textContent, /second failed/);
  assert.equal(runs.length, 2, 'only the two explicit check selections run');
});

test('plain and unavailable-renderer check results also replace only the no-file prompt', async t => {
  for (const scenario of [
    { parts: { runResult: RunResult }, result: { summary: 'plain result' } },
    { parts: { runResult: null }, result: { summary: 'renderer unavailable', exitCode: 0, output: 'completed\n' } },
  ]) {
    let runs = 0;
    const h = viewFixture(t, { parts: scenario.parts, runCheck: async () => { runs++; return scenario.result; } });
    await h.view.openProject(project('a', [typed]));
    assert.equal(h.find('.egdesk-file-viewer').hidden, false);
    await h.view.check();
    assert.equal(h.find('.egdesk-file-check-result').hidden, false);
    assert.equal(h.find('.egdesk-file-viewer').hidden, true);
    assert.equal(h.find('.egdesk-file-check-body').textContent, scenario.result.summary);
    assert.equal(h.find('[data-testid="file-check-location-details"]').open, false);
    assert.equal(h.find('.egdesk-file-tree').hidden, false); assert.equal(runs, 1);
  }
});

for (const selection of ['none', 'text', 'binary']) {
  test('check results preserve real errors, the tree, and ' + selection + ' file state', async t => {
    const completion = deferred(), runs = [];
    const h = viewFixture(t, { runCheck: request => { runs.push(request); return completion.promise; } });
    const readFile = h.service.readFile;
    let rejectRead = false;
    h.service.readFile = async request => {
      if (rejectRead) throw Object.assign(new Error('missing source'), { code: 'RESOURCE_UNAVAILABLE' });
      return { ...await readFile(request), kind: selection === 'binary' ? 'binary' : 'text' };
    };
    await h.view.openProject(project('a', [typed]));
    if (selection !== 'none') await h.view.openFile('file-dir-a');
    const before = h.view.snapshot(), editor = h.find('.egdesk-file-editor');
    const viewer = h.find('.egdesk-file-viewer'), text = viewer.textContent;
    h.find('.egdesk-file-project-check').click(); await settle();
    rejectRead = true;
    h.find('[role="treeitem"]').click(); await settle();
    const error = h.find('.egdesk-file-error'), errorText = error.textContent;
    assert.equal(error.hidden, false); assert.match(errorText, /파일을 찾을 수 없거나/);
    completion.resolve({ status: 'completed', exitCode: 0, output: 'finished\n' }); await settle();
    assert.equal(h.find('.egdesk-file-check-result').hidden, false);
    assert.equal(error.hidden, false); assert.equal(error.textContent, errorText, 'a result must not suppress an independent real error');
    assert.equal(h.find('.egdesk-file-tree').hidden, false);
    assert.equal(h.find('.egdesk-file-editor-label').hidden, selection !== 'text');
    assert.equal(viewer.hidden, selection !== 'binary');
    assert.equal(viewer.textContent, text, 'read-only information and retained empty text are never overwritten');
    if (selection === 'text') assert.equal(editor.value, 'start');
    if (selection === 'binary') assert.equal(viewer.textContent, '이 형식은 편집할 수 없습니다.');
    assert.equal(h.view.snapshot().fileId, before.fileId); assert.equal(h.view.snapshot().draftId, before.draftId);
    assert.equal(runs.length, 1);
  });
}

test('dirty draft requires explicit disk-only confirmation; the fixed run receipt becomes stale on folder changes', async t => {
  const completion = deferred(), runs = [];
  const h = viewFixture(t, { runCheck: request => { runs.push(request); return completion.promise; } });
  await h.view.openProject(project('a', [typed])); await h.view.openFile('file-dir-a');
  const editor = h.find('.egdesk-file-editor'); editor.value = 'dirty'; editor.fire('input');
  h.find('.egdesk-file-project-check').click(); await settle();
  assert.equal(runs.length, 0); assert.match(h.find('.egdesk-file-status').textContent, /검사는 디스크 파일만 사용합니다/);
  const cancelled = h.find('.egdesk-file-check-confirm-disk');
  assert.equal(cancelled.textContent, '디스크 버전으로 검사 실행');
  assert.match(h.find('.egdesk-file-check-confirmation').textContent, /작업사본의 내용은 검사에 포함되지 않으며 그대로 유지됩니다/);
  assert.equal(h.find('.egdesk-file-check-command').textContent, typed.command);
  assert.equal(h.document.activeElement, h.find('.egdesk-file-check-cancel'));
  h.find('.egdesk-file-check-cancel').click(); cancelled.click(); await settle();
  assert.equal(runs.length, 0); assert.equal(h.find('.egdesk-file-check-result').hidden, true);
  assert.equal(editor.value, 'dirty'); assert.equal(h.drafts.get(h.view.snapshot().draftId).text, 'dirty');
  h.find('.egdesk-file-save-button').click(); await settle();
  assert.equal(h.view.snapshot().dirty, false, 'saving the managed draft does not change the disk file');
  h.find('.egdesk-file-project-check').click(); await settle();
  assert.equal(runs.length, 0, 'a saved working copy that differs from disk still requires confirmation');
  editor.value = 'later draft edits'; editor.fire('input');
  const confirm = h.find('.egdesk-file-check-confirm-disk'); confirm.click(); confirm.click(); await settle();
  assert.deepEqual(runs, [{ projectId: 'project-a', rootId: 'root-a', script: typed }]);
  assert.equal(h.find('.egdesk-file-project-check').disabled, true);
  assert.equal(editor.value, 'later draft edits');
  assert.equal(h.drafts.get(h.view.snapshot().draftId).text, 'later draft edits');
  assert.deepEqual(h.writes, ['updateDraft', 'saveDraft', 'updateDraft'], 'the check never writes a source or new file');
  h.view.onFileChanged({ rootId: 'root-a', relativePath: 'source.txt' });
  await h.view.openProject(project('b', [typed]));
  completion.resolve({ status: 'completed', exitCode: 0, output: 'done\n' }); await settle();
  assert.equal(runs[0].rootId, 'root-a');
  assert.match(h.find('.egdesk-file-check-context').textContent, /\/verified\/a/);
  assert.match(h.find('.egdesk-file-check-source').textContent, /디스크 파일 \(작업사본 제외\)/);
  assert.equal(h.find('.egdesk-file-check-stale').hidden, false);
});

test('changing a saved command or project invalidates an outstanding disk confirmation', async t => {
  const runs = [], changed = { ...typed, command: 'npm run changed' };
  const h = viewFixture(t, { runCheck: async request => { runs.push(request); return { summary: 'done' }; } });
  await h.view.openProject(project('a', [typed])); await h.view.openFile('file-dir-a');
  const editor = h.find('.egdesk-file-editor'); editor.value = 'dirty'; editor.fire('input');
  await h.view.check();
  const oldCommand = h.find('.egdesk-file-check-confirm-disk');
  h.view.setProjectScripts([changed]);
  assert.equal(h.find('.egdesk-file-check-confirm-disk'), null);
  oldCommand.click(); await settle();
  await h.view.check();
  const oldProject = h.find('.egdesk-file-check-confirm-disk');
  await h.view.openProject(project('b', [changed]));
  assert.equal(h.find('.egdesk-file-check-confirm-disk'), null);
  oldProject.click(); await settle();
  assert.deepEqual(runs, []);
});

test('ambiguous run failure stays unknown and command settings cannot change the pending target', async t => {
  const saved = deferred();
  const h = viewFixture(t, { runCheck: async () => { throw new Error('reply lost after send'); } });
  h.projects.set('board-a', project('a', [typed])); await h.view.openProject(project('a', [typed]));
  h.find('.egdesk-file-project-check').click(); await settle();
  assert.match(h.find('.egdesk-file-check-result').textContent, /확인|unknown/i);
  assert.equal(h.find('.egdesk-file-check-unconfirmed').textContent, '검사가 끝까지 실행됐는지 확인하지 못했습니다.',
    'File states the unconfirmed ending itself; the shared card headline only describes the output');
  assert.equal(h.find('.egdesk-run-result').getAttribute('data-outcome'), 'unknown');
  h.service.setProjectScripts = async request => { h.calls.push(['delayed-scripts', request]); return saved.promise; };
  h.find('.egdesk-file-script-settings-button').click(); h.find('.egdesk-file-script-name').value = 'A 수정';
  h.find('.egdesk-file-script-save').click(); await settle();
  await h.view.openProject(project('b', [{ ...typed, command: 'B command' }]));
  saved.resolve({ projectId: 'project-a', scripts: [{ ...typed, command: 'A changed' }] }); await settle();
  assert.equal(h.view.snapshot().projectId, 'project-b');
  assert.match(h.find('.egdesk-file-project-check').title, /B command/);
});

async function cardFixture(t, { service = null, fileConcepts } = {}) {
  const h = fakeService(), document = fakeDocument(), runs = [], terminalOptions = [], terminalApis = [];
  const notices = [], focused = [], presentations = [];
  if (service) h.service = service;
  let runStatus = 'completed';
  let target = { boardId: 'board-a', title: 'A 보드' }, nextPick = null, pickerCalls = 0, sequence = 0;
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
  class Picker {
    init() {}
    open(callback) { pickerCalls++; Promise.resolve(nextPick).then(path => { this.file = path ? { path } : null; callback(path ? 1 : 0); }); }
  }
  const globals = { document, window: { AbortController, setTimeout, clearTimeout },
    ChromeUtils: { importESModule: url => String(url).endsWith('EGDeskDiffView.sys.mjs') ? DiffView : ({ ...FileView, createEGDeskFileServiceCallbacks: () => h.service }) },
    Cc: { '@mozilla.org/filepicker;1': { createInstance: () => new Picker() } }, Ci: { nsIFilePicker: { modeGetFolder: 2, returnOK: 1, returnCancel: 0 } } };
  const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(async () => {
    for (const card of document.body.querySelectorAll('.egd-file-card')) { await card._fileView?.close(); card.remove(); }
    for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  });
  const zone = createFileCardZone({ FileCardState, allocCardSeq: () => ++sequence, boardNotice: message => notices.push(message), chatBindingNonce: () => String(sequence),
    fileConcepts, ontologyRecordLinks: { humanMapOn: () => true, codeLinksOn: () => true },
    chatInputSourceForView() {}, cloneJson: structuredClone, el, focusCanvasCard: card => focused.push(card), getCodexThreadById() {}, getProjectTarget: () => target,
    markAgendaDirty() {}, openChatInputPanel() {}, resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 600, height: 400 }),
    revealPlacedCanvasCard: card => presentations.push({ type: 'reveal', cardId: card.id }),
    spawnDeskWindowShell: options => {
      const root = el('article', { class: options.className, id: options.id }), identity = el('header'), actions = el('nav'), content = el('main');
      presentations.push({ type: 'spawn', cardId: options.id, activate: options.activate });
      root.append(identity, actions, content); document.body.append(root); return { root, slots: { identity, actions, content } };
    },
    spawnTerminalCard: options => { terminalOptions.push(options); const card = el('article', { class: 'egd-terminal-card' }); document.body.append(card);
      let inputRevision = 0;
      const api = { ptyId: `terminal-${terminalOptions.length}`, isConnected: () => true, inputRevision: () => inputRevision,
        write: () => { inputRevision++; }, runScript: async request => { runs.push(request); return { status: runStatus, exitCode: runStatus === 'unknown' ? null : 0,
          projectId: request.projectId, rootId: request.rootId, sessionId: api.ptyId, output: 'real receipt fixture\n' }; } };
      terminalApis.push(api); card._termBrowser = { contentWindow: { terminalAPI: api } }; return card; },
    state: { codex: {} },
  });
  return { ...h, zone, document, runs, terminalOptions, terminalApis, notices, focused, presentations, openIde: () => zone.openBoardProjectFile(),
    dispatchWorkflow: (event, current) => zone.onWorkflowEvent(event, current),
    runStatus: value => { runStatus = value; }, setTarget: value => { target = value; }, pick: value => { nextPick = value; }, pickerCalls: () => pickerCalls,
    spawn: async options => {
      if (options?.project && options?.projectTarget?.boardId && !h.projects.has(options.projectTarget.boardId)) {
        h.projects.set(options.projectTarget.boardId, structuredClone(options.project));
      }
      const card = zone.spawnFileCard(options); await card._fileReady; assert.ok(card._fileView, card.textContent); return card;
    } };
}

const fileChangedFrame = (rootId, relativePath, change = 'rename') => ({ type: 'workflow.event', v: 1,
  event: { topic: 'file.changed', source: 'file', payload: { rootId, relativePath, change } } });

test('workflow File events refresh only matching live roots and preserve draft, selection and expanded folders', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), lists = [], roots = {
    'dir-a': [{ id: 'file-dir-a', name: 'source.txt', kind: 'file' }, { id: 'nested-a', name: 'src', kind: 'directory' }],
    'nested-a': [{ id: 'nested-file', name: 'inside.txt', kind: 'file' }],
    'dir-b': [{ id: 'file-dir-b', name: 'source.txt', kind: 'file' }],
  };
  h.service.listDirectory = async ({ directoryId }) => { lists.push(directoryId); return { entries: structuredClone(roots[directoryId] || []), nextCursor: null }; };
  let gitReads = 0; h.service.gitStatus = async () => { gitReads++; return { available: false }; };
  const a = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  const b = await h.spawn({ openMode: 'new', project: project('b'), projectTarget: { boardId: 'board-b', title: 'B' } });
  await a._fileView.openFile('file-dir-a');
  const editor = a.querySelector('.egdesk-file-editor');
  editor.value = '작업 중인 초안'; editor.fire('input'); await a._fileView.flush();
  editor.selectionStart = 2; editor.selectionEnd = 5; editor.focus();
  const folder = a.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  folder.click(); await settle(); editor.focus();
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
  roots['dir-a'].push({ id: 'new-a', name: '새파일.txt', kind: 'file' });
  lists.length = 0; gitReads = 0; const writes = h.writes.length;
  const active = () => true;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', '새파일.txt'), active), 1);
  await a._fileView.flushFileChanges(); await settle();
  assert.deepEqual(lists, ['dir-a']); assert.equal(gitReads, 1);
  assert.ok(a.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === '새파일.txt'));
  assert.equal(a.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src'), folder);
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
  assert.equal(h.document.activeElement, editor); assert.deepEqual([editor.value, editor.selectionStart, editor.selectionEnd], ['작업 중인 초안', 2, 5]);
  assert.equal(h.writes.length, writes); assert.equal(b._fileView.snapshot().rootId, 'root-b');
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
  roots['dir-b'].push({ id: 'new-b', name: '다른보드.txt', kind: 'file' }); lists.length = 0;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-b', '다른보드.txt'), active), 1);
  await b._fileView.flushFileChanges();
  assert.ok(b.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === '다른보드.txt'));
  assert.equal(h.document.activeElement, editor, 'a valid inactive Board File does not steal focus');
  assert.deepEqual(lists, ['dir-b']);
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('other', 'other.txt'), active), 0);
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', '../outside'), active), 0);
  assert.equal(await h.dispatchWorkflow({ ...fileChangedFrame('root-a', 'x'), v: 2 }, active), 0);
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'x', 'unexpected'), active), 0);
  a.dataset.closeState = 'closing';
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'x'), active), 0);
  a.dataset.closeState = 'blocked';
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'x'), active), 1, 'a blocked close leaves the live File usable');
  await a._fileView.flushFileChanges();
  assert.equal(await a._beforeClose(), true); a.remove();
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'x'), active), 0);
});

test('watcher rejects an externally rebound or detached Board but keeps other Board and ordinary roots live', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), lists = [];
  h.service.listDirectory = async ({ directoryId }) => {
    lists.push(directoryId); return { entries: [{ id: `file-${directoryId}`, name: 'source.txt', kind: 'file' }], nextCursor: null };
  };
  const a = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  const b = await h.spawn({ openMode: 'new', project: project('b'), projectTarget: { boardId: 'board-b', title: 'B' } });
  const ordinary = await h.spawn({ openMode: 'new' });
  h.pick('/ordinary'); ordinary.querySelector('.egdesk-file-connect').click();
  await until(() => ordinary._fileView.snapshot().rootId === 'ordinary');
  h.projects.set('board-a', project('replacement')); lists.length = 0;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'old.txt'), () => true), 0);
  await a._fileView.flushFileChanges(); assert.deepEqual(lists, []);
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-b', 'ok.txt'), () => true), 1);
  await b._fileView.flushFileChanges(); assert.ok(lists.includes('dir-b'));
  lists.length = 0;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('ordinary', 'ok.txt'), () => true), 1);
  await ordinary._fileView.flushFileChanges(); assert.ok(lists.includes('ordinary-dir'));
  h.projects.delete('board-a'); lists.length = 0;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'old.txt'), () => true), 0);
  assert.deepEqual(lists, []);
});

test('canonical Board binding is checked again before and after a delayed watcher listing', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), entered = deferred(), release = deferred(), lists = [];
  let delayed = false, gitReads = 0;
  h.service.listDirectory = async ({ directoryId }) => {
    lists.push(directoryId);
    if (delayed) { entered.resolve(); return release.promise; }
    return { entries: [{ id: 'original', name: 'source.txt', kind: 'file' }], nextCursor: null };
  };
  h.service.gitStatus = async () => { gitReads++; return { available: false }; };
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  await settle();
  lists.length = 0; gitReads = 0;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'one.txt'), () => true), 1);
  h.projects.set('board-a', project('replacement'));
  await card._fileView.flushFileChanges(); assert.deepEqual(lists, []); assert.equal(gitReads, 0);
  h.projects.set('board-a', project('a')); delayed = true;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'two.txt'), () => true), 1);
  const pending = card._fileView.flushFileChanges(); await entered.promise;
  h.projects.set('board-a', project('replacement'));
  release.resolve({ entries: [{ id: 'stale', name: 'stale.txt', kind: 'file' }], nextCursor: null });
  await pending;
  assert.equal(card.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'stale.txt'), false);
  assert.equal(gitReads, 0, 'a stale Board binding cannot trigger Git refresh');
});

test('closing a File while its Board authorization is pending drops the event', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), entered = deferred(), release = deferred(), lists = [];
  const open = h.service.openProject;
  h.service.openProject = async request => {
    if (request.expectedProjectId) { entered.resolve(); await release.promise; }
    return open(request);
  };
  h.service.listDirectory = async ({ directoryId }) => { lists.push(directoryId); return { entries: [], nextCursor: null }; };
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  lists.length = 0;
  const pending = h.dispatchWorkflow(fileChangedFrame('root-a', 'new.txt'), () => true);
  await entered.promise; card.dataset.closeState = 'closing'; release.resolve();
  assert.equal(await pending, 0);
  await card._fileView.flushFileChanges(); assert.deepEqual(lists, []);
});

test('a failed listing after Board rebind cannot forget a still-expanded folder', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), entered = deferred();
  let rejectListing, failChild = false, updated = false;
  h.service.listDirectory = async ({ directoryId }) => {
    if (directoryId === 'dir-a') return { entries: [{ id: 'src', name: 'src', kind: 'directory' }], nextCursor: null };
    if (failChild) { entered.resolve(); return new Promise((_, reject) => { rejectListing = reject; }); }
    return { entries: [{ id: updated ? 'new' : 'old', name: updated ? 'new.txt' : 'old.txt', kind: 'file' }], nextCursor: null };
  };
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  const folder = card.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  folder.click(); await settle();
  failChild = true;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'src/old.txt', 'change'), () => true), 1);
  const pending = card._fileView.flushFileChanges(); await entered.promise;
  h.projects.set('board-a', project('replacement')); rejectListing(new Error('old response failed')); await pending;
  h.projects.set('board-a', project('a')); failChild = false; updated = true;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'src/new.txt', 'change'), () => true), 1);
  await card._fileView.flushFileChanges();
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
  assert.ok(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.txt'));
});

test('a slow stale Board verification cannot block a different valid Board sharing the root', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), entered = deferred(), release = deferred();
  let includeNew = false;
  const open = h.service.openProject;
  h.service.openProject = async request => {
    if (request.boardId === 'board-a') { entered.resolve(); await release.promise; return { source: 'board', project: project('replacement') }; }
    return open(request);
  };
  h.service.listDirectory = async ({ directoryId }) => ({ entries: [
    { id: `file-${directoryId}`, name: 'source.txt', kind: 'file' }, ...(includeNew ? [{ id: 'new', name: 'new.txt', kind: 'file' }] : []),
  ], nextCursor: null });
  await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  const b = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-b', title: 'B' } });
  let bReceived = false;
  const original = b._fileView.onFileChanged;
  b._fileView.onFileChanged = (...args) => { bReceived = true; return original(...args); };
  includeNew = true;
  const dispatch = h.dispatchWorkflow(fileChangedFrame('root-a', 'new.txt'), () => true);
  await entered.promise; await until(() => bReceived);
  await b._fileView.flushFileChanges();
  assert.ok(b.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.txt'));
  release.resolve(); assert.equal(await dispatch, 1);
});

test('owned watcher wire reaches real FileCard and FileView in a no-port DOM integration', { timeout: 10000 }, async t => {
  if (process.platform !== 'darwin') return t.skip('owned recursive filesystem watcher requires macOS');
  const root = canonicalTempRoot();
  const loader = await fs.mkdtemp(path.join(root, 'egdesk-watch-loader-'));
  let profile = null, transport = null, ownedCard = null;
  t.after(async () => {
    try { if (ownedCard) await ownedCard._fileView.close(); }
    finally {
      await transport?.dispose();
      for (const [target, prefix] of [[profile, 'egdesk-chat-test-'], [loader, 'egdesk-watch-loader-']]) {
        if (!target) continue;
        assert.equal(path.dirname(target), root); assert.ok(path.basename(target).startsWith(prefix));
        assert.equal(await fs.realpath(target), target);
        await fs.rm(target, { recursive: true });
      }
    }
  });
  for (const name of LOADER_FILES) await fs.writeFile(path.join(loader, name), `owned test loader ${name}\n`);
  profile = bootstrapQaProfile({ loaderSource: loader }).profile;
  const token = 'unit-watcher-integration-token-only';
  const env = { EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_PROJECT_FILE_FIXTURE: '1',
    EGDESK_QA_PROJECT_FILE_WATCH: '1', EGDESK_QA_REAL_TURN: '0', EGDESK_QA_FIXTURE_PORT: '49318', EGDESK_QA_FIXTURE_TOKEN: token };
  prepareQaFirefox(profile, { env });
  transport = createQaFixtureTransport({ profile, token, env });
  const fetchSpy = t.mock.method(globalThis, 'fetch', () => { throw new Error('No network/provider access'); });
  const headers = { host: '127.0.0.1:49318', 'content-type': 'application/json' };
  async function request(method, route, body = null, { control = false, moreHeaders = {} } = {}) {
    const req = Readable.from(body === null ? [] : [JSON.stringify(body)]);
    Object.assign(req, { method, url: route, headers: { ...headers, ...(control ? { 'x-egdesk-qa-token': token } : {}),
      ...Object.fromEntries(Object.entries(moreHeaders).map(([key, value]) => [key.toLowerCase(), value])) },
    socket: { remoteAddress: '127.0.0.1' } });
    let status, packet;
    await transport.handler(req, { writeHead(value) { status = value; }, end(value) { packet = value ? JSON.parse(value) : null; } });
    return { status, body: packet };
  }
  const state = async () => (await request('GET', '/__qa/project-file/state', null, { control: true })).body;
  const service = FileView.createEGDeskFileServiceCallbacks({ request: async (route, body, options) =>
    (await request('POST', route, body, { moreHeaders: options?.headers })).body });
  assert.equal((await request('POST', '/__qa/project-file/config', { pickerResults: ['select-owned'] }, { control: true })).status, 200);
  const picker = FileView.createEGDeskNativeFilePickers({ service, pickDirectory: async () =>
    (await request('POST', '/__qa/project-file/picker', {})).body.selection });
  const project = await picker.chooseProjectFolder({ boardId: 'watch-integration-board', title: 'Owned watcher board' });
  const h = await cardFixture(t, { service });
  const card = await h.spawn({ openMode: 'new', project, projectTarget: { boardId: 'watch-integration-board', title: 'Owned watcher board' } });
  ownedCard = card;
  const folder = card.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'qa-expanded');
  folder.click(); await until(() => !!folder.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'qa-existing.txt'));
  card.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'qa-project.txt').click();
  await until(() => !!card._fileView.snapshot().draftId);
  const editor = card.querySelector('.egdesk-file-editor');
  editor.value = 'owned unsaved fixture draft'; editor.fire('input'); await card._fileView.flush();
  editor.selectionStart = 2; editor.selectionEnd = 7; editor.focus();
  const before = card._fileView.snapshot(), prior = await state(), frames = [], others = [];
  const source = await fs.readFile(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = source.indexOf('      const fileEventStreamCurrent = () =>');
  const end = source.indexOf("      source.addEventListener('codex', receive);", start);
  assert.ok(start > 0 && end > start);
  const receive = vm.compileFunction(`
    let source = connection, streamReady = true;
    const connectionSource = connection, streamEpoch = 1;
    const epochScope = { valid: value => value === streamEpoch };
    const window = { EventSource: { OPEN: 1 } };
    const surfaceZones = { fileCard: { onWorkflowEvent: dispatch } }, TAG = 'watch-test';
    const handleEvent = event => others.push(event), console = { warn() {} };
    ${source.slice(start, end)}
    return receive;
  `, ['connection', 'dispatch', 'others'])({ readyState: 1 }, h.dispatchWorkflow, others);
  const stream = Object.assign(new EventEmitter(), { method: 'GET', url: '/events?chatProtocol=2', headers });
  const response = { writeHead(status) { assert.equal(status, 200); }, write(wire) {
    if (wire.startsWith('event: codex\n')) {
      const data = wire.split('\ndata: ')[1].trim(); frames.push(JSON.parse(data)); receive({ data });
    }
    return true;
  } };
  await transport.handler(stream, response);
  const created = await request('POST', '/__qa/project-file/watch-create', {}, { control: true });
  assert.equal(created.status, 200);
  await until(() => !!folder.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'qa-watch-created.txt'));
  const after = await state(), event = frames.find(frame => frame.type === 'workflow.event' &&
    frame.event?.payload?.relativePath === 'qa-expanded/qa-watch-created.txt');
  assert.equal(event?.event?.payload?.rootId, project.rootId);
  assert.ok(after.watchEvents.some(row => row.id === event.event.id));
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
  assert.equal(h.document.activeElement, editor);
  assert.deepEqual([editor.value, editor.selectionStart, editor.selectionEnd], ['owned unsaved fixture draft', 2, 7]);
  assert.deepEqual(card._fileView.snapshot(), before);
  assert.equal(after.currentOriginalSha256, prior.originalSha256);
  assert.equal(after.terminalRequests.length, 0);
  assert.equal(after.fileRequests.some(row => row.operation === 'saveOriginal'), false);
  assert.deepEqual(others, []); assert.equal(fetchSpy.mock.callCount(), 0);
  stream.emit('close'); assert.equal(await card._beforeClose(), true);
});


test('stale File event epochs do not refresh and a new epoch for the same folder still does', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), lists = [];
  let pending = null, delayed = false;
  h.service.listDirectory = async ({ directoryId }) => {
    lists.push(directoryId);
    if (delayed) { pending = deferred(); return pending.promise; }
    return { entries: [{ id: 'file-dir-a', name: 'source.txt', kind: 'file' }], nextCursor: null };
  };
  let gitReads = 0; h.service.gitStatus = async () => { gitReads++; return { available: false }; };
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  let old = true, fresh = true;
  const oldEpoch = () => old, newEpoch = () => fresh, event = fileChangedFrame('root-a', 'added.txt');
  lists.length = 0; gitReads = 0;
  assert.equal(await h.dispatchWorkflow(event, oldEpoch), 1); old = false;
  await card._fileView.flushFileChanges(); assert.deepEqual(lists, []); assert.equal(gitReads, 0);
  assert.equal(await h.dispatchWorkflow(event, oldEpoch), 0);
  old = true; assert.equal(await h.dispatchWorkflow(event, oldEpoch), 1); old = false;
  assert.equal(await h.dispatchWorkflow(event, newEpoch), 1);
  await card._fileView.flushFileChanges(); assert.deepEqual(lists, ['dir-a']); assert.equal(gitReads, 1);
  lists.length = 0; gitReads = 0; delayed = true;
  assert.equal(await h.dispatchWorkflow(event, newEpoch), 1);
  const flushing = card._fileView.flushFileChanges(); await until(() => !!pending);
  fresh = false;
  pending.resolve({ entries: [{ id: 'late', name: '늦은파일.txt', kind: 'file' }], nextCursor: null });
  await flushing; assert.equal(gitReads, 0);
  assert.equal(card.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === '늦은파일.txt'), false);
});

test('a delayed old-root refresh cannot update an A to B to A rebound FileView', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), waiting = deferred(), release = deferred();
  let hold = false;
  h.service.listDirectory = async ({ directoryId }) => {
    if (hold && directoryId === 'dir-a') { hold = false; waiting.resolve(); return release.promise; }
    return { entries: [{ id: `file-${directoryId}`, name: 'source.txt', kind: 'file' }], nextCursor: null };
  };
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  hold = true;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'late.txt'), () => true), 1);
  const oldRefresh = card._fileView.flushFileChanges(); await waiting.promise;
  await card._fileView.openRoot({ rootId: 'root-b', directoryId: 'dir-b', name: 'B' });
  await card._fileView.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
  release.resolve({ entries: [{ id: 'stale', name: '이전파일.txt', kind: 'file' }], nextCursor: null });
  await oldRefresh;
  assert.equal(card._fileView.snapshot().rootId, 'root-a');
  assert.equal(card.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === '이전파일.txt'), false);
});

test('a received watcher update cannot paint while the card is closing or after it closes', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), listingStarted = deferred(), releaseList = deferred(),
    saveStarted = deferred(), releaseSave = deferred();
  let holdList = false;
  h.service.listDirectory = async ({ directoryId }) => {
    if (holdList && directoryId === 'dir-a') { listingStarted.resolve(); return releaseList.promise; }
    return { entries: [{ id: 'file-dir-a', name: 'source.txt', kind: 'file' }], nextCursor: null };
  };
  const originalUpdate = h.service.updateDraft;
  h.service.updateDraft = async request => { saveStarted.resolve(); await releaseSave.promise; return originalUpdate(request); };
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  await card._fileView.openFile('file-dir-a');
  const editor = card.querySelector('.egdesk-file-editor'); editor.value = 'pending on close'; editor.fire('input');
  holdList = true;
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'late.txt'), () => true), 1);
  const pendingRefresh = card._fileView.flushFileChanges(); await listingStarted.promise;
  const closing = card._beforeClose(); await saveStarted.promise;
  assert.equal(card.dataset.closeState, 'closing');
  releaseList.resolve({ entries: [{ id: 'late', name: 'late.txt', kind: 'file' }], nextCursor: null });
  await pendingRefresh;
  assert.equal(card.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'late.txt'), false);
  assert.equal(editor.value, 'pending on close');
  releaseSave.resolve(); assert.equal(await closing, true);
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('root-a', 'after-close.txt'), () => true), 0);
});

// The local server goes away and comes back: nothing typed is written down in between.
const awayServer = service => {
  const write = service.updateDraft, server = { away: false };
  service.updateDraft = async request => { if (server.away) throw new TypeError('NetworkError when attempting to fetch resource.'); return write(request); };
  return server;
};

test('words typed while the server was away are written down when it is back, with no further key', { timeout: 6000 }, async t => {
  const h = viewFixture(t), server = awayServer(h.service), kept = () => h.drafts.get('draft-file-dir-a').text;
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' }); await h.view.openFile('file-dir-a');
  const editor = h.find('.egdesk-file-editor'), said = h.find('.egdesk-file-error');
  server.away = true;
  editor.value = '서버가 없는 동안 쓴 글'; editor.fire('input');
  await until(() => !said.hidden);
  server.away = false;
  await h.view.onBridgeRecovered();
  assert.equal(kept(), '서버가 없는 동안 쓴 글', 'they were only on the card, and closing the Desk lost them');
  assert.equal(said.hidden, true); assert.equal(editor.value, '서버가 없는 동안 쓴 글');
  const count = h.writes.length;
  await h.view.onBridgeRecovered();
  assert.equal(h.writes.length, count, 'what is written already is not written again');
  // Still away: it says so again and the words stay on the card.
  server.away = true;
  editor.value = '그 뒤에 더 쓴 글'; editor.fire('input'); await until(() => !said.hidden);
  await h.view.onBridgeRecovered();
  assert.equal(said.hidden, false); assert.equal(editor.value, '그 뒤에 더 쓴 글'); assert.equal(kept(), '서버가 없는 동안 쓴 글');
  server.away = false;
});

// An open file whose window's timers are turned by hand: `waits` tells what is due and when, `ring` lets the first of them go.
const fileByHand = async t => {
  const due = new Map(); let last = 0;
  const hand = { setTimeout: (run, ms) => { due.set(++last, { run, ms }); return last; }, clearTimeout: id => { due.delete(id); } };
  const h = fakeService(), document = fakeDocument(); document.defaultView = hand;
  const view = FileView.createEGDeskFileView({ document, service: h.service, parts: { runResult: RunResult } });
  document.body.append(view.element); t.after(() => view.destroySync());
  await view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' }); await view.openFile('file-dir-a');
  return { h, view, editor: view.element.querySelector('.egdesk-file-editor'), kept: () => h.drafts.get('draft-file-dir-a').text,
    waits: () => [...due.values()].map(one => one.ms), ring: async () => { const [[id, one]] = due; due.delete(id); await one.run(); await settle(); } };
};

// The last syllable of Korean stays in composition until a space or another key, and the next one begins in the same moment.
test('Korean typed without a pause is written down while its last syllable is still open, and at least once a second', { timeout: 6000 }, async t => {
  let now = 1000; t.mock.method(Date, 'now', () => now);
  const { h, view, editor, kept, waits, ring } = await fileByHand(t);
  const syllable = text => { now += 200; editor.fire('compositionstart'); editor.value = text; editor.fire('input', { isComposing: true }); };
  syllable('회'); editor.fire('compositionend'); syllable('회신'); editor.fire('compositionend'); syllable('회신하기');
  assert.deepEqual(waits(), [250]);
  await ring();
  assert.equal(kept(), '회신하기', 'the whole sentence was only on the card, and quitting lost it');
  assert.equal(editor.value, '회신하기'); assert.deepEqual(waits(), []);
  // Typing on without a pause does not put it off for ever.
  const next = []; for (const text of ['회신하기로', '회신하기로 ', '회신하기로 하', '회신하기로 함', '회신하기로 함.', '회신하기로 함. ']) { syllable(text); next.push(...waits()); editor.fire('compositionend'); }
  assert.deepEqual(next, [250, 250, 250, 250, 200, 0]);
  // Closing still waits for the syllable, and takes everything along.
  syllable('회신하기로 함. 끝'); assert.equal(await view.close(), false); editor.fire('compositionend');
  assert.equal(await view.close(), true); assert.equal(kept(), '회신하기로 함. 끝'); assert.equal(h.writes.includes('saveDraft'), false);
});

// A busy Mac holds one write up past its time while the line that says "the server is back" never breaks.
test('a write that did not get through is tried again by itself until the words are written', { timeout: 6000 }, async t => {
  const { h, view, editor, kept, waits, ring } = await fileByHand(t);
  const said = view.element.querySelector('.egdesk-file-error'), write = h.service.updateDraft;
  const type = text => { editor.value = text; editor.fire('input'); };
  let refuses = Object.assign(new Error('파일 요청의 완료를 확인하지 못했습니다.')), shown = [];
  h.service.updateDraft = async request => { shown.push(!said.hidden); if (refuses) throw refuses; return write(request); };
  type('멈칫한 동안 쓴 글'); assert.deepEqual(waits(), [250]);
  await ring(); assert.equal(said.hidden, false); assert.deepEqual(waits(), [3000]);
  await ring(); assert.deepEqual(waits(), [6000]); assert.deepEqual(shown, [false, true], 'what it said stays in place while it tries again');
  type('멈칫한 동안 쓴 글, 더'); assert.deepEqual(waits(), [250], 'the next key does not wait for the next try');
  await ring(); assert.deepEqual(waits(), [3000]);
  refuses = null; await ring();
  assert.equal(kept(), '멈칫한 동안 쓴 글, 더', 'they were only on the card until the next key'); assert.equal(said.hidden, true); assert.deepEqual(waits(), []);
  // A card that could not close stays, and goes on trying as well.
  refuses = new Error('파일 요청의 완료를 확인하지 못했습니다.'); type('닫기 전에 쓴 글');
  assert.equal(await view.close(), false); assert.deepEqual(waits(), [3000]);
  refuses = null; await ring(); assert.equal(kept(), '닫기 전에 쓴 글');
  for (let tries = 0; tries < 9; tries += 1) { refuses = new Error('아직'); if (!tries) type('오래 멈춘 동안 쓴 글'); await ring(); }
  assert.deepEqual(waits(), [60000], 'never further apart than a minute');
  // What waiting does not mend is said once.
  refuses = Object.assign(new Error('too large'), { code: 'FILE_TOO_LARGE' }); await ring(); assert.deepEqual(waits(), []); assert.equal(said.hidden, false);
});

test('a File that could not close is a card of the Desk again, and what it said goes once its words are written', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), server = awayServer(h.service);
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  await card._fileView.openFile('file-dir-a');
  const editor = card.querySelector('.egdesk-file-editor'), notice = card.querySelector('.egd-file-card-notice'), folder = card._fileConnectedRoot;
  assert.ok(folder);
  server.away = true;
  editor.value = '닫기 전에 쓴 글'; editor.fire('input');
  assert.equal(await card._beforeClose(), false);
  assert.equal(notice.hidden, false); assert.match(notice.textContent, /닫지 못했습니다/);
  assert.equal(card.dataset.closeState, undefined, 'links, an Agent and a press on its file pass over a card that is closing');
  assert.deepEqual(card._fileConnectedRoot, folder, 'it still has its folder');
  server.away = false;
  await card._fileView.onBridgeRecovered();
  assert.equal(h.drafts.get('draft-file-dir-a').text, '닫기 전에 쓴 글'); assert.equal(notice.hidden, true);
  assert.equal(await card._beforeClose(), true);
  assert.equal(card.dataset.closeState, 'closed'); assert.equal(card._fileConnectedRoot, null);
});

test('asked before a whole Board goes away, a File writes its words down and goes on being used', { timeout: 6000 }, async t => {
  const h = await cardFixture(t), server = awayServer(h.service);
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  await card._fileView.openFile('file-dir-a');
  const editor = card.querySelector('.egdesk-file-editor'), notice = card.querySelector('.egd-file-card-notice'), kept = () => h.drafts.get('draft-file-dir-a').text;
  editor.value = '보드를 닫기 전에 쓴 글'; editor.fire('input');
  assert.equal(await card._mayClose(), true);
  assert.equal(kept(), '보드를 닫기 전에 쓴 글'); assert.equal(card.dataset.closeState, undefined); assert.ok(card._fileConnectedRoot, 'another card may still have to stay');
  server.away = true; editor.value = '그 뒤에 더 쓴 글'; editor.fire('input');
  assert.equal(await card._mayClose(), false);
  assert.match(notice.textContent, /닫지 못했습니다/); assert.equal(notice.hidden, false); assert.equal(card.dataset.closeState, undefined);
  server.away = false; await card._fileView.flush();
  assert.equal(kept(), '그 뒤에 더 쓴 글'); assert.equal(notice.hidden, true);
  assert.equal(await card._mayClose(), true); assert.equal(await card._beforeClose(), true); assert.equal(await card._mayClose(), true, 'closed already: nothing is in the way');
});

test('a rejected old-root folder listing cannot forget the new root same-named expanded folder', { timeout: 6000 }, async t => {
  const h = viewFixture(t), entered = deferred(), calls = [];
  let rejectOld, hold = false, newEntries = [{ id: 'b-old', name: 'old-b.js', kind: 'file' }];
  const oldResponse = new Promise((_, reject) => { rejectOld = reject; });
  h.service.listDirectory = async ({ directoryId }) => {
    calls.push(directoryId);
    if (directoryId === 'src-a' && hold) { entered.resolve(); return oldResponse; }
    if (directoryId === 'dir-a') return { entries: [{ id: 'src-a', name: 'src', kind: 'directory' }], nextCursor: null };
    if (directoryId === 'dir-b') return { entries: [{ id: 'src-b', name: 'src', kind: 'directory' }], nextCursor: null };
    if (directoryId === 'src-b') return { entries: structuredClone(newEntries), nextCursor: null };
    return { entries: [], nextCursor: null };
  };
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
  const first = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  first.click(); await settle(); hold = true;
  assert.equal(h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src/old.txt' }), true);
  const oldRefresh = h.view.flushFileChanges(); await entered.promise;
  await h.view.openRoot({ rootId: 'root-b', directoryId: 'dir-b', name: 'B' });
  const second = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  second.click(); await settle();
  rejectOld(new Error('old A listing failed')); await oldRefresh;
  newEntries.push({ id: 'b-new', name: 'new-b.js', kind: 'file' }); calls.length = 0;
  assert.equal(h.view.onFileChanged({ rootId: 'root-b', relativePath: 'src/new-b.js' }), true);
  await h.view.flushFileChanges();
  assert.deepEqual(calls, ['src-b']);
  assert.equal(second.getAttribute('aria-expanded'), 'true');
  assert.ok(second.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new-b.js'));
});

test('same-folder refresh applies only the newest response and ignores an older failure', { timeout: 6000 }, async t => {
  const h = viewFixture(t), requests = [];
  let deferChildren = false, entries = [{ id: 'existing', name: 'existing.js', kind: 'file' }];
  h.service.listDirectory = async ({ directoryId }) => {
    if (directoryId === 'dir-a') return { entries: [{ id: 'src-a', name: 'src', kind: 'directory' }], nextCursor: null };
    if (directoryId === 'src-a' && deferChildren) {
      let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      requests.push({ resolve, reject }); return promise;
    }
    return { entries: structuredClone(entries), nextCursor: null };
  };
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
  const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  folder.click(); await settle(); deferChildren = true;
  const event = { rootId: 'root-a', relativePath: 'src/new.js', change: 'rename' };
  h.view.onFileChanged(event); const older = h.view.flushFileChanges(); await until(() => requests.length === 1);
  h.view.onFileChanged(event); const newer = h.view.flushFileChanges(); await until(() => requests.length === 2);
  entries.push({ id: 'new', name: 'new.js', kind: 'file' });
  requests[1].resolve({ entries: structuredClone(entries), nextCursor: null }); await newer;
  assert.ok(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.js'));
  requests[0].resolve({ entries: [{ id: 'existing', name: 'existing.js', kind: 'file' }], nextCursor: null }); await older;
  assert.ok(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.js'));
  h.view.onFileChanged(event); const oldFailure = h.view.flushFileChanges(); await until(() => requests.length === 3);
  h.view.onFileChanged(event); const newest = h.view.flushFileChanges(); await until(() => requests.length === 4);
  requests[3].resolve({ entries: structuredClone(entries), nextCursor: null }); await newest;
  requests[2].reject(new Error('older request failed')); await oldFailure;
  deferChildren = false; entries.push({ id: 'after', name: 'after.js', kind: 'file' });
  h.view.onFileChanged({ ...event, relativePath: 'src/after.js' }); await h.view.flushFileChanges();
  assert.ok(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'after.js'));
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
});

test('a parent re-list cannot complete an old in-flight folder expansion with a replaced handle', { timeout: 6000 }, async t => {
  for (const outcome of ['success', 'failure']) {
    const h = viewFixture(t), started = deferred();
    let childId = 'src-old', resolveOld, rejectOld;
    const oldResponse = new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    h.service.listDirectory = async ({ directoryId }) => {
      if (directoryId === 'dir-a') return { entries: [{ id: childId, name: 'src', kind: 'directory' }], nextCursor: null };
      if (directoryId === 'src-old') { started.resolve(); return oldResponse; }
      return { entries: [{ id: 'new', name: 'new.js', kind: 'file' }], nextCursor: null };
    };
    await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
    const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
    folder.click(); await started.promise; childId = 'src-new';
    h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src', change: 'rename' });
    await h.view.flushFileChanges();
    if (outcome === 'failure') rejectOld(new Error('old expansion failed'));
    else resolveOld({ entries: [{ id: 'stale', name: 'stale.js', kind: 'file' }], nextCursor: null });
    await settle();
    assert.equal(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'stale.js'), false);
    await until(() => folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.js'));
    assert.equal(folder.getAttribute('aria-expanded'), 'true');
    assert.equal(h.find('.egdesk-file-error').hidden, true, 'old expansion failure is not shown as a new-root error');
  }
});

test('a rejected old expansion cannot retry after its root changes or the view closes', { timeout: 6000 }, async t => {
  for (const transition of ['root-change', 'close']) {
    const h = viewFixture(t), started = deferred(), calls = [];
    let childId = 'src-old', rejectOld;
    const oldResponse = new Promise((_, reject) => { rejectOld = reject; });
    h.service.listDirectory = async ({ directoryId }) => {
      calls.push(directoryId);
      if (directoryId === 'dir-a') return { entries: [{ id: childId, name: 'src', kind: 'directory' }], nextCursor: null };
      if (directoryId === 'src-old') { started.resolve(); return oldResponse; }
      return { entries: [], nextCursor: null };
    };
    await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
    const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
    folder.click(); await started.promise; childId = 'src-new';
    h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src', change: 'rename' });
    await h.view.flushFileChanges();
    if (transition === 'close') await h.view.close();
    else await h.view.openRoot({ rootId: 'root-b', directoryId: 'dir-b', name: 'B' });
    rejectOld(new Error('old expansion failed')); await settle();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(calls.includes('src-new'), false, `${transition} must stop the old expansion retry`);
  }
});

test('a parent re-list cannot apply an old child listing after its directory handle changes', { timeout: 6000 }, async t => {
  const h = viewFixture(t), started = deferred(), release = deferred(), calls = [];
  let childId = 'src-old', holdOld = false;
  h.service.listDirectory = async ({ directoryId }) => {
    calls.push(directoryId);
    if (directoryId === 'dir-a') return { entries: [{ id: childId, name: 'src', kind: 'directory' }], nextCursor: null };
    if (directoryId === 'src-old' && holdOld) { started.resolve(); return release.promise; }
    if (directoryId === 'src-new') return { entries: [{ id: 'new', name: 'new.js', kind: 'file' }], nextCursor: null };
    return { entries: [{ id: 'old', name: 'old.js', kind: 'file' }], nextCursor: null };
  };
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
  const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  folder.click(); await settle(); holdOld = true;
  h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src/change.js', change: 'change' });
  const old = h.view.flushFileChanges(); await started.promise;
  childId = 'src-new';
  h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src', change: 'rename' });
  await h.view.flushFileChanges();
  release.resolve({ entries: [{ id: 'stale', name: 'stale.js', kind: 'file' }], nextCursor: null });
  await old;
  assert.equal(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'stale.js'), false);
  await until(() => folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.js'));
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
  assert.ok(calls.includes('src-new'), 'a fresh listing runs under the new opaque handle');
});

test('a rejected replaced child listing retries only while its original stream is current', { timeout: 6000 }, async t => {
  for (const stale of [false, true]) {
    const h = viewFixture(t), started = deferred(), calls = [];
    let childId = 'src-old', holdOld = false, rejectOld, current = true;
    const oldResponse = new Promise((_, reject) => { rejectOld = reject; });
    h.service.listDirectory = async ({ directoryId }) => {
      calls.push(directoryId);
      if (directoryId === 'dir-a') return { entries: [{ id: childId, name: 'src', kind: 'directory' }], nextCursor: null };
      if (directoryId === 'src-old' && holdOld) { started.resolve(); return oldResponse; }
      return { entries: [{ id: 'item', name: directoryId === 'src-new' ? 'new.js' : 'old.js', kind: 'file' }], nextCursor: null };
    };
    await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
    const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
    folder.click(); await settle(); holdOld = true;
    h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src/change.js' }, { isCurrent: () => current });
    const old = h.view.flushFileChanges(); await started.promise;
    childId = 'src-new';
    h.view.onFileChanged({ rootId: 'root-a', relativePath: 'unrelated.txt', change: 'rename' });
    await h.view.flushFileChanges(); if (stale) current = false;
    rejectOld(new Error('old folder request failed')); await old;
    if (stale) await new Promise(resolve => setTimeout(resolve, 300));
    else await until(() => folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.js'));
    assert.equal(calls.includes('src-new'), !stale, 'an expired stream cannot cause delayed retry I/O');
    assert.equal(folder.getAttribute('aria-expanded'), 'true');
  }
});

test('a directory rename refreshes the same expanded path without inferring an old/new pair', { timeout: 6000 }, async t => {
  const h = viewFixture(t), calls = [];
  let childId = 'src-old';
  h.service.listDirectory = async ({ directoryId }) => {
    calls.push(directoryId);
    if (directoryId === 'dir-a') return { entries: [{ id: childId, name: 'src', kind: 'directory' }], nextCursor: null };
    return { entries: [{ id: directoryId, name: directoryId === 'src-old' ? 'old.txt' : 'new.txt', kind: 'file' }], nextCursor: null };
  };
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
  const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  folder.click(); await settle();
  assert.ok(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'old.txt'));
  childId = 'src-new'; calls.length = 0;
  h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src', change: 'rename' });
  await h.view.flushFileChanges();
  assert.deepEqual(calls, ['dir-a', 'src-new']);
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
  assert.equal(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'old.txt'), false);
  assert.ok(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.txt'));
});

test('a queued root rename reconciles before an earlier nested change', { timeout: 6000 }, async t => {
  const h = viewFixture(t), calls = [];
  let childId = 'src-old';
  h.service.listDirectory = async ({ directoryId }) => {
    calls.push(directoryId);
    if (directoryId === 'dir-a') return { entries: [{ id: childId, name: 'src', kind: 'directory' }], nextCursor: null };
    return { entries: [{ id: directoryId, name: directoryId === 'src-old' ? 'old.txt' : 'new.txt', kind: 'file' }], nextCursor: null };
  };
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
  const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  folder.click(); await settle(); childId = 'src-new'; calls.length = 0;
  h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src/old.txt', change: 'change' });
  h.view.onFileChanged({ rootId: 'root-a', relativePath: 'src', change: 'rename' });
  await h.view.flushFileChanges();
  assert.deepEqual(calls, ['dir-a', 'src-new']);
  assert.ok(folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'new.txt'));
});

test('More uses the latest opaque folder handle and the original cursor on the first click', { timeout: 6000 }, async t => {
  const h = viewFixture(t), calls = [];
  let childId = 'src-old';
  const entries = Array.from({ length: 101 }, (_, index) => ({ id: `file-${index}`, name: `file-${index}.txt`, kind: 'file' }));
  h.service.listDirectory = async ({ directoryId, cursor = 0 }) => {
    calls.push({ directoryId, cursor });
    if (directoryId === 'dir-a') return { entries: [{ id: childId, name: 'src', kind: 'directory' }], nextCursor: null };
    return { entries: entries.slice(cursor, cursor + 100), nextCursor: cursor + 100 < entries.length ? cursor + 100 : null };
  };
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
  const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  folder.click(); await settle();
  const more = folder.querySelector('.egdesk-file-tree-more'); assert.ok(more);
  childId = 'src-new';
  h.view.onFileChanged({ rootId: 'root-a', relativePath: 'unrelated.txt', change: 'rename' });
  await h.view.flushFileChanges(); calls.length = 0;
  more.click(); await until(() => folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'file-100.txt'));
  assert.deepEqual(calls, [{ directoryId: 'src-new', cursor: 100 }]);
  assert.equal(folder.querySelector('.egdesk-file-tree-more'), null);
  assert.equal(folder.getAttribute('aria-expanded'), 'true');
});

test('More retains its cursor when a folder handle changes during the request', { timeout: 6000 }, async t => {
  const h = viewFixture(t), calls = [], entered = deferred(), release = deferred();
  let childId = 'src-old';
  const entries = Array.from({ length: 101 }, (_, index) => ({ id: `file-${index}`, name: `file-${index}.txt`, kind: 'file' }));
  h.service.listDirectory = async ({ directoryId, cursor = 0 }) => {
    calls.push({ directoryId, cursor });
    if (directoryId === 'dir-a') return { entries: [{ id: childId, name: 'src', kind: 'directory' }], nextCursor: null };
    if (directoryId === 'src-old' && cursor === 100) { entered.resolve(); await release.promise; }
    return { entries: entries.slice(cursor, cursor + 100), nextCursor: cursor + 100 < entries.length ? cursor + 100 : null };
  };
  await h.view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' });
  const folder = h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === 'src');
  folder.click(); await settle(); calls.length = 0;
  folder.querySelector('.egdesk-file-tree-more').click(); await entered.promise;
  childId = 'src-new';
  h.view.onFileChanged({ rootId: 'root-a', relativePath: 'unrelated.txt', change: 'rename' });
  await h.view.flushFileChanges(); release.resolve();
  await until(() => folder.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'file-100.txt'));
  assert.deepEqual(calls, [{ directoryId: 'src-old', cursor: 100 }, { directoryId: 'dir-a', cursor: 0 }, { directoryId: 'src-new', cursor: 100 }]);
  assert.equal(folder.querySelector('.egdesk-file-tree-more'), null);
});

test('a rename does not infer folder identity or disturb another expanded folder and editor selection', { timeout: 6000 }, async t => {
  const h = viewFixture(t), entries = {
    'dir-a': [{ id: 'file-dir-a', name: 'source.txt', kind: 'file' },
      { id: 'docs', name: 'docs', kind: 'directory' }, { id: 'old', name: 'old', kind: 'directory' }],
    docs: [{ id: 'd', name: 'readme.md', kind: 'file' }], old: [{ id: 'o', name: 'item.txt', kind: 'file' }],
  };
  h.service.listDirectory = async ({ directoryId }) => ({ entries: structuredClone(entries[directoryId] || []), nextCursor: null });
  await h.view.openProject(project('a')); await h.view.openFile('file-dir-a');
  const editor = h.find('.egdesk-file-editor'); editor.value = '보존된 작업사본'; editor.fire('input'); await h.view.flush();
  editor.selectionStart = 1; editor.selectionEnd = 4;
  const item = name => h.view.element.querySelectorAll('[role="treeitem"]').find(node => node.dataset.name === name);
  const docs = item('docs'), old = item('old'); docs.click(); old.click(); await settle(); editor.focus();
  entries['dir-a'] = entries['dir-a'].filter(entry => entry.name !== 'old').concat([{ id: 'new', name: 'new', kind: 'directory' }]);
  assert.equal(h.view.onFileChanged({ rootId: 'root-a', relativePath: 'new', change: 'rename' }), true);
  await h.view.flushFileChanges();
  assert.equal(item('docs'), docs); assert.equal(docs.getAttribute('aria-expanded'), 'true');
  assert.equal(item('old'), undefined); assert.ok(item('new')); assert.notEqual(item('new'), old);
  assert.equal(item('new').getAttribute('aria-expanded'), 'false');
  assert.equal(h.document.activeElement, editor); assert.deepEqual([editor.value, editor.selectionStart, editor.selectionEnd], ['보존된 작업사본', 1, 4]);
});

test('a scoped File refresh can update the tree without an implicit Git query', { timeout: 6000 }, async t => {
  const h = viewFixture(t), calls = [];
  h.service.listDirectory = async ({ directoryId }) => { calls.push(['list', directoryId]); return { entries: [], nextCursor: null }; };
  h.service.gitStatus = async () => { calls.push(['git']); return { available: false }; };
  await h.view.openProject(project('a')); await settle(); calls.length = 0;
  assert.equal(h.view.onFileChanged({ rootId: 'root-a', relativePath: 'x.txt', change: 'rename' },
    { isCurrent: () => true, refreshGit: false }), true);
  await h.view.flushFileChanges();
  assert.deepEqual(calls, [['list', 'dir-a']]);
});

test('a directly selected ordinary root receives its own event without a Board or Agent', { timeout: 6000 }, async t => {
  const h = await cardFixture(t); h.setTarget(null);
  let entries = []; h.service.listDirectory = async () => ({ entries: structuredClone(entries), nextCursor: null });
  const card = await h.spawn({ openMode: 'new' }); h.pick('/synthetic-picker-result');
  card.querySelector('.egdesk-file-connect').click();
  await until(() => card._fileView.snapshot().rootId === 'ordinary');
  assert.ok(h.calls.some(call => call[0] === 'begin'));
  assert.ok(h.calls.some(call => call[0] === 'complete'));
  assert.ok(h.calls.some(call => call[0] === 'root'));
  entries = [{ id: 'new', name: 'ordinary.txt', kind: 'file' }];
  assert.equal(await h.dispatchWorkflow(fileChangedFrame('ordinary', 'ordinary.txt'), () => true), 1);
  await card._fileView.flushFileChanges();
  assert.ok(card.querySelectorAll('[role="treeitem"]').some(node => node.dataset.name === 'ordinary.txt'));
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE entry verifies the selected Board project and opens a File without commands, Terminal or provider work', async t => {
  const h = await cardFixture(t); h.projects.set('board-a', project('a', [typed]));
  const result = await h.openIde();
  assert.equal(result.status, 'opened'); assert.equal(result.reused, false);
  const card = h.document.body.querySelector('.egd-file-card');
  assert.equal(result.cardId, card.id);
  assert.deepEqual(card._fileRecord.project, { boardId: 'board-a', projectId: 'project-a' });
  assert.equal(card._fileView.snapshot().rootId, 'root-a');
  assert.equal(card.getAttribute('aria-label'), '파일 카드');
  assert.deepEqual(h.calls.filter(call => call[0] === 'open'), [['open', 'board-a'], ['open', 'board-a']],
    'the same Board is verified before and after the new view is ready');
  assert.equal(h.pickerCalls(), 0); assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
  assert.deepEqual(h.presentations, [{ type: 'spawn', cardId: card.id, activate: false }], 'the guarded IDE caller owns activation and camera reveal');
  assert.equal(card.querySelector('.egdesk-file-check-result').hidden, true, 'no result is not a successful check');
});

test('IDE reclick reuses only the exact Board/project/root card and never flushes its dirty draft or the other project', async t => {
  const h = await cardFixture(t); h.projects.set('board-a', project());
  const other = await h.spawn({ openMode: 'new', project: project('b'), projectTarget: { boardId: 'board-b', title: 'B' } });
  await other._fileView.openFile('file-dir-b');
  other.querySelector('.egdesk-file-editor').value = 'OTHER DIRTY'; other.querySelector('.egdesk-file-editor').fire('input');
  await other._fileView.flush();
  const opened = await h.openIde(), card = h.document.body.querySelectorAll('.egd-file-card').find(value => value.id === opened.cardId);
  await card._fileView.openFile('file-dir-a');
  const editor = card.querySelector('.egdesk-file-editor'); editor.value = 'SELECTED DIRTY'; editor.fire('input');
  await card._fileView.flush(); editor.selectionStart = 3; editor.selectionEnd = 7; editor.focus();
  const before = [structuredClone(card._fileRecord), card._fileView.snapshot(), structuredClone(other._fileRecord), other._fileView.snapshot(), structuredClone([...h.drafts])];
  const writesBeforeReuse = h.writes.length;
  for (let index = 0; index < 2; index++) {
    const result = await h.openIde();
    assert.equal(result.status, 'opened'); assert.equal(result.reused, true); assert.equal(result.cardId, card.id);
  }
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 2);
  assert.deepEqual([card._fileRecord, card._fileView.snapshot(), other._fileRecord, other._fileView.snapshot(), [...h.drafts]], before);
  assert.deepEqual([editor.value, editor.selectionStart, editor.selectionEnd], ['SELECTED DIRTY', 3, 7]);
  assert.equal(other.querySelector('.egdesk-file-editor').value, 'OTHER DIRTY');
  assert.equal(h.writes.length, writesBeforeReuse, 'reusing the existing view performs no draft or original save');
  assert.deepEqual(h.focused, [], 'the guarded IDE caller owns focus after a verified reuse');
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE missing-project picker cancellation changes no Board, card or draft; an explicit choice uses the existing verified attachment', async t => {
  const h = await cardFixture(t), other = await h.spawn({ openMode: 'new', project: project('b'), projectTarget: { boardId: 'board-b', title: 'B' } });
  await other._fileView.openFile('file-dir-b');
  other.querySelector('.egdesk-file-editor').value = 'KEEP OTHER'; other.querySelector('.egdesk-file-editor').fire('input'); await other._fileView.flush();
  const before = [structuredClone(other._fileRecord), other._fileView.snapshot(), structuredClone([...h.drafts]), structuredClone([...h.projects])];
  const cancelled = await h.openIde();
  assert.equal(cancelled.status, 'cancelled'); assert.equal(h.pickerCalls(), 1);
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 1);
  assert.deepEqual([other._fileRecord, other._fileView.snapshot(), [...h.drafts], [...h.projects]], before);
  assert.equal(h.calls.some(call => ['attach', 'root'].includes(call[0])), false);
  h.pick('/explicitly/picked/a');
  const opened = await h.openIde();
  assert.equal(opened.status, 'opened'); assert.equal(opened.reused, false);
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 2);
  assert.deepEqual(h.calls.filter(call => call[0] === 'attach'), [['attach', 'board-a', 'A 보드']]);
  assert.deepEqual(other._fileRecord, before[0]); assert.deepEqual(other._fileView.snapshot(), before[1]);
  assert.equal(other.querySelector('.egdesk-file-editor').value, 'KEEP OTHER');
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE reconnect-required uses the existing picker and does not change the Board on cancellation', async t => {
  const h = await cardFixture(t);
  h.projects.set('board-a', { projectId: 'project-a', title: 'A', name: 'a', source: 'board',
    status: 'reconnect-required', reason: 'identity-changed', scripts: [] });
  const before = structuredClone([...h.projects]);
  assert.equal((await h.openIde()).status, 'cancelled');
  assert.deepEqual([...h.projects], before); assert.equal(h.document.body.children.length, 0);
  assert.equal(h.calls.some(call => call[0] === 'attach'), false);
  h.pick('/selected/a');
  assert.equal((await h.openIde()).status, 'opened');
  assert.equal(h.document.body.querySelector('.egd-file-card')._fileView.snapshot().projectId, 'project-a');
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE does not create a card when attachment cannot be read back as the same Board project', async t => {
  const h = await cardFixture(t); let reads = 0;
  h.service.openProject = async () => ++reads === 1 ? { project: null, source: null } : { project: project('b'), source: 'board' };
  h.pick('/selected/a');
  assert.equal((await h.openIde()).status, 'unavailable');
  assert.equal(h.calls.filter(call => call[0] === 'attach').length, 1, 'the explicit selection may already have attached');
  assert.equal(h.document.body.children.length, 0);
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE with no selected Board only gives the existing notice and creates or connects nothing', async t => {
  const h = await cardFixture(t); h.setTarget(null);
  assert.deepEqual(await h.openIde(), { status: 'no-board' });
  assert.deepEqual(h.notices, ['프로젝트를 연결할 보드를 먼저 선택해 주세요.']);
  assert.deepEqual(h.calls, []); assert.equal(h.pickerCalls(), 0); assert.equal(h.document.body.children.length, 0);
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE missing or failed verification never falls back to the first File or launches a picker', async t => {
  const h = await cardFixture(t), other = await h.spawn({ openMode: 'new', project: project('b'), projectTarget: { boardId: 'board-b', title: 'B' } });
  const original = structuredClone(other._fileRecord);
  for (const response of [undefined, {}, { project: undefined }, { project: { ...project(), source: 'room' }, source: 'room' },
    { project: { ...project(), rootId: '' }, source: 'board' }, { project: { ...project(), status: 'unknown' }, source: 'board' }]) {
    h.service.openProject = async () => response;
    assert.equal((await h.openIde()).status, 'unavailable');
  }
  h.service.openProject = async () => { throw new Error('offline'); };
  assert.equal((await h.openIde()).status, 'unavailable');
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 1); assert.deepEqual(other._fileRecord, original);
  assert.deepEqual(h.focused, []); assert.equal(h.pickerCalls(), 0); assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE coalesces same Board clicks but honors a newer different Board while the first lookup is pending', async t => {
  const h = await cardFixture(t), pending = deferred(); let reads = 0;
  h.service.openProject = async ({ boardId }) => {
    reads++;
    return boardId === 'board-a' ? pending.promise : { project: project('b'), source: 'board' };
  };
  const first = h.openIde(), repeated = h.openIde();
  assert.equal(first, repeated); assert.equal(reads, 1);
  h.setTarget({ boardId: 'board-b', title: 'B' });
  const latest = await h.openIde();
  pending.resolve({ project: project(), source: 'board' });
  assert.equal((await first).status, 'stale');
  assert.equal(latest.status, 'opened'); assert.equal(latest.reused, false);
  const card = h.document.body.querySelector('.egd-file-card');
  assert.equal(card._fileRecord.project.boardId, 'board-b');
  assert.equal(card._fileView.snapshot().projectId, 'project-b');
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 1); assert.equal(h.pickerCalls(), 0);
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE never reports opened if the Board binding changed while the new File was becoming ready', async t => {
  for (const replacement of [project('b'), { ...project(), rootId: 'new-root', directoryId: 'new-directory' }]) {
    await t.test(replacement.projectId + ':' + replacement.rootId, async t => {
      const h = await cardFixture(t), entered = deferred(), release = deferred();
      h.projects.set('board-a', project());
      const list = h.service.listDirectory;
      h.service.listDirectory = async request => {
        if (request.directoryId === 'dir-a') { entered.resolve(); await release.promise; }
        return list(request);
      };
      const opening = h.openIde(); await entered.promise;
      h.projects.set('board-a', replacement); release.resolve();
      const result = await opening;
      assert.notEqual(result.status, 'opened');
      assert.equal(h.calls.filter(call => call[0] === 'open').length, 2, 'the Board binding is re-read after readiness');
      const card = h.document.body.querySelector('.egd-file-card');
      assert.equal(card._fileView.snapshot().projectId, 'project-a', 'the already-created card is not relabelled');
      assert.deepEqual(h.focused, []); assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
    });
  }
});

test('IDE does not reuse an old card when the first Board reply was stale before it arrived', async t => {
  for (const replacement of [project('b'), { ...project(), rootId: 'new-root', directoryId: 'new-directory' }]) {
    await t.test(replacement.projectId + ':' + replacement.rootId, async t => {
      const h = await cardFixture(t), pending = deferred(); let reads = 0;
      h.projects.set('board-a', project());
      const card = await h.spawn({ openMode: 'new', project: project(), projectTarget: { boardId: 'board-a', title: 'A' } });
      await card._fileView.openFile('file-dir-a');
      const editor = card.querySelector('.egdesk-file-editor'); editor.value = 'KEEP'; editor.fire('input'); await card._fileView.flush();
      const before = [structuredClone(card._fileRecord), card._fileView.snapshot(), h.writes.length];
      h.service.openProject = async () => {
        reads++;
        return reads === 1 ? pending.promise : { project: structuredClone(h.projects.get('board-a')), source: 'board' };
      };
      const opening = h.openIde();
      h.projects.set('board-a', replacement);
      pending.resolve({ project: project(), source: 'board' });
      const result = await opening;
      assert.notEqual(result.status, 'opened');
      assert.equal(reads, 2, 'the Board binding is re-read before reusing the card');
      assert.deepEqual([card._fileRecord, card._fileView.snapshot(), h.writes.length], before);
      assert.equal(editor.value, 'KEEP'); assert.deepEqual(h.focused, []);
    });
  }
});

test('IDE does not report a reused card after it closes during the final Board recheck', async t => {
  const h = await cardFixture(t), pending = deferred(); let reads = 0;
  const card = await h.spawn({ openMode: 'new', project: project(), projectTarget: { boardId: 'board-a', title: 'A' } });
  h.service.openProject = async () => {
    reads++;
    if (reads === 1) return { project: project(), source: 'board' };
    return pending.promise;
  };
  const opening = h.openIde(); await until(() => reads === 2);
  card.remove(); pending.resolve({ project: project(), source: 'board' });
  assert.notEqual((await opening).status, 'opened');
  assert.deepEqual(h.focused, []);
});

test('IDE request generations reject A to B to A lookups while honoring the last explicit A click', async t => {
  const h = await cardFixture(t), delayed = deferred(); let firstA = true;
  h.service.openProject = async ({ boardId }) => {
    if (boardId === 'board-a' && firstA) { firstA = false; return delayed.promise; }
    return { project: project(boardId.endsWith('a') ? 'a' : 'b'), source: 'board' };
  };
  const oldest = h.openIde();
  h.setTarget({ boardId: 'board-b', title: 'B' }); const middle = h.openIde();
  h.setTarget({ boardId: 'board-a', title: 'A' }); const newest = h.openIde();
  delayed.resolve({ project: project(), source: 'board' }); const result = await newest;
  assert.equal((await oldest).status, 'stale'); assert.equal((await middle).status, 'stale');
  assert.equal(result.status, 'opened');
  const card = h.document.body.querySelector('.egd-file-card');
  assert.equal(card._fileRecord.project.boardId, 'board-a');
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 1);
});

test('IDE lookup rejects a Board selection A to B to A even without a second IDE click', async t => {
  const h = await cardFixture(t), pending = deferred();
  h.setTarget({ boardId: 'board-a', title: 'A', projectionId: 'projection-a', selectionRevision: 1 });
  h.service.openProject = async () => pending.promise;
  const opening = h.openIde();
  h.setTarget({ boardId: 'board-a', title: 'A', projectionId: 'projection-a', selectionRevision: 3 });
  pending.resolve({ project: project(), source: 'board' });
  assert.equal((await opening).status, 'stale');
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 0);
});

test('IDE no-Board click invalidates the earlier request even if that Board later becomes selected again', async t => {
  const h = await cardFixture(t), pending = deferred();
  h.service.openProject = async () => pending.promise;
  const opening = h.openIde();
  h.setTarget(null); assert.equal((await h.openIde()).status, 'no-board');
  h.setTarget({ boardId: 'board-a', title: 'A 보드' });
  pending.resolve({ project: project(), source: 'board' });
  assert.equal((await opening).status, 'stale');
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 0);
});

test('IDE picker cannot attach after the selected Board changes while the picker is open', async t => {
  const h = await cardFixture(t), pending = deferred();
  h.pick(pending.promise);
  const opening = h.openIde();
  await until(() => h.pickerCalls() === 1);
  h.setTarget({ boardId: 'board-b', title: 'B 보드' });
  pending.resolve('/selected/for/a');
  assert.equal((await opening).status, 'stale');
  assert.equal(h.calls.some(call => call[0] === 'attach'), false);
  assert.equal(h.projects.size, 0); assert.equal(h.document.body.children.length, 0);
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE keeps native folder selections serial while the latest Board request replaces a stale picker', async t => {
  const h = await cardFixture(t), previousPick = deferred();
  h.pick(previousPick.promise);
  const first = h.openIde(); await until(() => h.pickerCalls() === 1);
  h.setTarget({ boardId: 'board-b', title: 'B 보드' }); h.pick('/selected/for/b');
  const latest = h.openIde();
  await settle();
  assert.equal(h.pickerCalls(), 1, 'another native picker is not opened while the first is pending');
  previousPick.resolve('/selected/for/a');
  assert.equal((await first).status, 'stale');
  assert.equal((await latest).status, 'opened');
  assert.equal(h.pickerCalls(), 2);
  assert.deepEqual(h.calls.filter(call => call[0] === 'attach'), [['attach', 'board-b', 'B 보드']]);
  assert.equal(h.document.body.querySelector('.egd-file-card')._fileRecord.project.boardId, 'board-b');
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('IDE rechecks the newer Board after an older picker finishes before deciding to pick a folder', async t => {
  const h = await cardFixture(t), previousPick = deferred();
  h.pick(previousPick.promise);
  const first = h.openIde(); await until(() => h.pickerCalls() === 1);
  h.setTarget({ boardId: 'board-b', title: 'B 보드' });
  const latest = h.openIde(); await settle();
  h.projects.set('board-b', project('b'));
  previousPick.resolve('/selected/for/a');
  assert.equal((await first).status, 'stale');
  assert.equal((await latest).status, 'opened');
  assert.equal(h.pickerCalls(), 1, 'the newly verified connection requires no second picker');
  assert.equal(h.calls.some(call => call[0] === 'attach'), false);
  assert.equal(h.document.body.querySelector('.egd-file-card')._fileRecord.project.boardId, 'board-b');
});

test('IDE never reuses a card from another Board even when project and root IDs match', async t => {
  const h = await cardFixture(t), shared = project('a');
  h.projects.set('board-a', shared);
  const other = await h.spawn({ openMode: 'new', project: shared, projectTarget: { boardId: 'board-b', title: 'B' } });
  await other._fileView.openFile('file-dir-a');
  const editor = other.querySelector('.egdesk-file-editor'); editor.value = 'OTHER BOARD'; editor.fire('input');
  await other._fileView.flush();
  const before = [structuredClone(other._fileRecord), other._fileView.snapshot(), h.writes.length];
  const opened = await h.openIde();
  assert.equal(opened.status, 'opened'); assert.equal(opened.reused, false); assert.notEqual(opened.cardId, other.id);
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 2);
  assert.deepEqual([other._fileRecord, other._fileView.snapshot(), h.writes.length], before);
  assert.equal(editor.value, 'OTHER BOARD'); assert.deepEqual(h.focused, []);
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('ordinary File spawn still activates and reveals a new card and focuses its existing card', async t => {
  const h = await cardFixture(t), card = await h.spawn();
  assert.deepEqual(h.presentations, [{ type: 'spawn', cardId: card.id, activate: true }, { type: 'reveal', cardId: card.id }]);
  assert.equal(await h.spawn(), card);
  assert.deepEqual(h.focused, [card]);
});

test('File Card header gives long titles only the remaining width and keeps its status label and controls intact', async t => {
  const css = await fs.readFile(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const titleStyle = /\.egd-file-card-title\s*\{([^}]+)\}/.exec(css)?.[1] || '';
  const stateStyle = /\.egd-file-card-state\s*\{([^}]+)\}/.exec(css)?.[1] || '';
  assert.match(titleStyle, /flex: 1 1 0%; min-width: 0/);
  assert.match(titleStyle, /overflow: hidden; text-overflow: ellipsis; white-space: nowrap/);
  assert.match(stateStyle, /flex: 0 0 auto; white-space: nowrap/);
  const h = await cardFixture(t), longTitle = 'Owned QA Project Board — 긴 프로젝트 이름과 전체 경로 '.repeat(20);
  h.setTarget({ boardId: 'board-a', title: longTitle });
  h.projects.set('board-a', { ...project(), title: longTitle });
  const card = await h.spawn();
  card.querySelector('.egdesk-file-project-connect').click(); await settle();
  const title = card.querySelector('.egd-file-card-title'), badge = card.querySelector('.egd-file-card-state');
  assert.equal(title.textContent, longTitle); assert.equal(title.title, longTitle, 'full Board name remains available without visual clipping of other header items');
  assert.equal(badge.textContent, '파일'); assert.equal(badge.getAttribute('role'), 'status'); assert.equal(badge.hidden, false);
  const attach = card.querySelector('.egd-file-chat-attach');
  assert.equal(attach.textContent, '대화 선택 필요');
  assert.equal(attach.hidden, false);
  assert.equal(h.pickerCalls(), 0); assert.equal(h.runs.length, 0);
});

test('three files of one folder are three names; the folder stands small behind each, and a file that cannot be opened keeps its name', async t => {
  const names = { 'file-1': '가온 견적.md', 'file-2': '나래 견적.md', 'file-3': '다온 견적.md' }, { service } = fakeService(), { readFile, listDirectory } = service;
  Object.assign(service, { readFile: async request => ({ ...await readFile(request), name: names[request.fileId] }),
    listDirectory: async () => ({ entries: Object.entries(names).map(([id, name]) => ({ id, name, kind: 'file' })), nextCursor: null }) });
  const h = await cardFixture(t, { service }), root = { rootId: 'ordinary', directoryId: 'ordinary-dir', name: '견적 비교' };
  const head = card => ['title', 'state'].map(part => card.querySelector(`.egd-file-card-${part}`).textContent), laid = fileId => ({ version: 1, root, fileId });
  const cards = []; for (const id of Object.keys(names)) cards.push(await h.spawn({ openMode: 'new', record: laid(id) }));
  assert.deepEqual(cards.map(head), Object.values(names).map(name => [name, '견적 비교']));
  assert.equal(cards[0].querySelector('.egd-file-card-title').title, '가온 견적.md · 견적 비교');

  // What is typed is said where the folder stood; the name stays.
  const editor = cards[1].querySelector('.egdesk-file-editor'); editor.value = '다시 묻기'; editor.fire('input');
  assert.deepEqual(head(cards[1]), ['나래 견적.md', '작업사본 · 미저장']);

  // Folded, in the side panel, in what an Agent reads of yesterday and in a shared file it is the same name.
  const kept = cards[2]._fileRecord, tile = CardMinimize.resolveMinimizedCardTile({ classList: { contains: name => name === 'egd-file-card' }, dataset: {}, querySelector: () => null, _fileRecord: kept });
  assert.equal(kept.name, '다온 견적.md');
  assert.deepEqual([tile.title, SideDock.formatSideDockStackHeaderTitle('', 'file', { card: { querySelector: () => null, _fileRecord: kept } })], ['다온 견적.md', '다온 견적.md']);
  const saved = { id: 'egd-file-card-9', type: 'file', geometry: { x: 0, y: 0, width: 416, height: 620, zIndex: 1 }, runtimeState: kept };
  assert.deepEqual(cardsToReopen({ cards: [saved] }), [{ id: 'egd-file-card-9', kind: 'file', title: '다온 견적.md' }]);
  assert.deepEqual([true, false].map(includeAttachments => boardToJsonCanvas({ agenda: { id: 'a', title: '견적' }, cards: [saved], shapes: [] }, { includeAttachments }).canvas.nodes.find(node => node.id === saved.id).text),
    ['파일 카드 · 다온 견적.md', '파일 카드 · 견적 비교'], 'a file that is left out is not named either');

  // The next day the folder cannot be reached. A Desk that was saved before the name was kept still says the folder.
  let reachable = false;
  const later = async (...args) => { if (!reachable) throw new Error('ROOT_NOT_FOUND'); return listDirectory(...args); };
  Object.assign(service, { listDirectory: later, readFile: later, registerRoot: async () => ({ rootId: 'other', directoryId: 'other-dir', name: '운송장', displayPath: '/other' }) });
  const { name, ...before } = { ...kept, draftId: null };
  const again = await h.spawn({ restore: true, record: { ...before, name } }), older = await h.spawn({ restore: true, record: before });
  assert.deepEqual([head(again), again._fileRecord.name], [['다온 견적.md', '복구 확인 필요'], '다온 견적.md']);
  assert.deepEqual(head(older), ['견적 비교', '복구 확인 필요']);
  // Another folder connected there is what the card is now.
  reachable = true; h.pick('/other'); again.querySelector('.egdesk-file-connect').click(); await settle(5);
  assert.equal(head(again)[0], '운송장');
});

test('File Card cancellation preserves dirty data and successful association cannot overwrite that Card', async t => {
  const h = await cardFixture(t), card = await h.spawn();
  await card._fileView.openRoot({ rootId: 'ordinary', directoryId: 'ordinary-dir' }); await card._fileView.openFile('old-file');
  const editor = card.querySelector('.egdesk-file-editor'); editor.value = 'keep this dirty text'; editor.fire('input');
  const before = card._fileView.snapshot();
  card.querySelector('.egdesk-file-project-connect').click(); await settle();
  assert.equal(h.pickerCalls(), 1); assert.equal(editor.value, 'keep this dirty text');
  assert.equal(card._fileView.snapshot().fileId, before.fileId); assert.equal(h.calls.some(call => call[0] === 'attach'), false);
  h.pick('/picked/a'); card.querySelector('.egdesk-file-project-connect').click(); await settle(5);
  const cards = h.document.body.querySelectorAll('.egd-file-card'); assert.equal(cards.length, 2);
  assert.equal(card._fileView.snapshot().projectId, null); assert.equal(editor.value, 'keep this dirty text');
  assert.equal(cards[1]._fileView.snapshot().projectId, 'project-a');
});

test('File Card existing association avoids picker, holds its Board for check, and spawns a background Terminal', async t => {
  const h = await cardFixture(t); h.projects.set('board-a', project('a', [typed]));
  const card = await h.spawn(); card.querySelector('.egdesk-file-project-connect').click(); await settle();
  assert.equal(h.pickerCalls(), 0); assert.equal(card._fileView.snapshot().projectId, 'project-a');
  h.setTarget({ boardId: 'board-b', title: 'B 보드' });
  card.querySelector('.egdesk-file-project-check').click(); await settle(5);
  assert.equal(h.runs.length, 1); assert.equal(h.runs[0].boardId, 'board-a');
  assert.deepEqual(h.terminalOptions, [{ activate: false, reveal: false, projectId: 'project-a', rootId: 'root-a' }]);
  assert.equal(Object.hasOwn(h.runs[0], 'cwd'), false);
  assert.ok(h.calls.filter(call => call[0] === 'open').every(call => call[1] === 'board-a'));
  card.querySelector('.egdesk-file-project-check').click(); await settle(5);
  assert.equal(h.runs.length, 2); assert.equal(h.terminalOptions.length, 1, 'confirmed owned idle runner is reused on another explicit check');
  h.terminalApis[0].write('human intervention');
  card.querySelector('.egdesk-file-project-check').click(); await settle(5);
  assert.equal(h.terminalOptions.length, 2, 'human intervention disqualifies the old runner');
  h.runStatus('unknown'); card.querySelector('.egdesk-file-project-check').click(); await settle(5);
  assert.equal(h.terminalOptions.length, 2);
  card.querySelector('.egdesk-file-project-check').click(); await settle(5);
  assert.equal(h.terminalOptions.length, 3, 'an uncertain run is never silently reused');
});

test('File Card reopens its stored Board association with dirty content and refuses changed project/root bindings', async t => {
  const h = await cardFixture(t); h.projects.set('board-a', project('a', [typed]));
  const card = await h.spawn(); card.querySelector('.egdesk-file-project-connect').click(); await settle();
  await card._fileView.openFile('file-dir-a');
  card.querySelector('.egdesk-file-editor').value = 'keep on reopen'; card.querySelector('.egdesk-file-editor').fire('input');
  await card._fileView.flush();
  const record = structuredClone(card._fileRecord);
  assert.deepEqual(record.project, { projectId: 'project-a', boardId: 'board-a' });
  assert.doesNotMatch(JSON.stringify(record), /verified|npm test/);
  assert.equal(await card._beforeClose(), true); card.remove();
  h.setTarget({ boardId: 'board-b', title: 'B 보드' }); h.calls.length = 0;
  const restored = await h.spawn({ restore: true, record });
  assert.equal(restored._fileView.snapshot().projectId, 'project-a');
  assert.equal(restored.querySelector('.egdesk-file-editor').value, 'keep on reopen');
  assert.deepEqual(h.calls.filter(call => call[0] === 'open'), [['open', 'board-a']]);
  for (const replacement of [project('different', [typed])]) {
    h.projects.set('board-a', replacement);
    const mismatched = await h.spawn({ restore: true, record });
    assert.equal(mismatched._fileView.snapshot().projectId, null);
    assert.equal(mismatched.querySelector('.egdesk-file-editor').value, 'keep on reopen');
    assert.match(mismatched.querySelector('.egd-file-card-notice').textContent, /연결 확인 필요|새 파일 카드/);
    assert.equal(mismatched.querySelector('.egdesk-file-project-check').hidden, true);
    let mismatchCalls = 0; const original = mismatched._fileView.onFileChanged;
    mismatched._fileView.onFileChanged = (...args) => { mismatchCalls++; return original(...args); };
    await h.dispatchWorkflow(fileChangedFrame(record.root.rootId, 'changed.txt'), () => true);
    assert.equal(mismatchCalls, 0, 'a failed or replaced saved binding never receives watcher events');
    await restored._fileView.flushFileChanges();
  }
  // The same project under a new root: this card takes it, and its text stays on screen.
  h.projects.set('board-a', { ...project('a', [typed]), rootId: 'different-root' });
  const count = h.document.body.querySelectorAll('.egd-file-card').length;
  const moved = await h.spawn({ restore: true, record }), left = moved.querySelector('.egdesk-file-left-copy-button');
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, count + 1, 'only the restored card itself');
  assert.deepEqual([moved._fileView.snapshot().projectId, moved._fileView.snapshot().rootId, left.hidden], ['project-a', 'different-root', true]);
  assert.equal(moved.querySelector('.egdesk-file-editor').value, 'keep on reopen');
  h.projects.set('board-a', project('a', [typed]));
  h.drafts.get(record.draftId).rootId = 'foreign-root';
  const foreignDraft = await h.spawn({ restore: true, record });
  assert.deepEqual([foreignDraft._fileView.snapshot().projectId, foreignDraft._fileView.snapshot().sourceConnection, !!foreignDraft._fileRecord.projectCopy], ['project-a', 'reconnect-required', false], 'a valid Board/root cannot relabel another root\'s managed draft');
  assert.equal(h.drafts.get(record.draftId).rootId, 'foreign-root');
  assert.equal(foreignDraft.querySelector('.egdesk-file-editor').value, 'keep on reopen');
});

test('IDE uses the real helper Board project contract, preserving a dirty working copy without executing or saving the original', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-ide-project-flow-'));
  const rootPath = path.join(temp, 'project'), draftDirectory = path.join(temp, 'drafts');
  await fs.mkdir(rootPath); await fs.writeFile(path.join(rootPath, 'source.txt'), 'fixture original\n');
  const adapter = createEGDeskFileHttpAdapter({ draftDirectory, localOwnerScope: 'egdesk-local',
    gitReview: { status: async () => ({ available: false, isRepo: false, entries: [] }) } });
  const requests = [];
  const service = FileView.createEGDeskFileServiceCallbacks({ request: async (pathname, body, options = {}) => {
    requests.push({ pathname, body });
    const headers = { host: '127.0.0.1:39218', 'content-type': 'application/json',
      ...Object.fromEntries(Object.entries(options.headers || {}).map(([key, value]) => [key.toLowerCase(), value])) };
    return (await adapter.dispatch({ method: 'POST', pathname, body,
      request: { method: 'POST', url: pathname, headers, socket: { remoteAddress: '127.0.0.1' } } })).body;
  } });
  const h = await cardFixture(t, { service });
  t.after(async () => { await adapter.close(); await fs.rm(temp, { recursive: true, force: true }); });
  assert.deepEqual(await service.openProject({ boardId: 'board-a' }), { project: null, source: null });
  h.pick(rootPath);
  const opened = await h.openIde();
  assert.equal(opened.status, 'opened'); assert.equal(opened.reused, false);
  const confirmed = await service.openProject({ boardId: 'board-a' });
  assert.equal(confirmed.source, 'board'); assert.equal(confirmed.project.source, 'board');
  assert.equal(confirmed.project.status, 'connected');
  const card = h.document.body.querySelector('.egd-file-card');
  assert.deepEqual(card._fileRecord.project, { boardId: 'board-a', projectId: confirmed.project.projectId });
  assert.equal(card._fileView.snapshot().rootId, confirmed.project.rootId);
  const listing = await service.listDirectory({ directoryId: confirmed.project.directoryId });
  await card._fileView.openFile(listing.entries.find(entry => entry.name === 'source.txt').id);
  const editor = card.querySelector('.egdesk-file-editor'); editor.value = 'fixture working copy'; editor.fire('input');
  await card._fileView.flush(); editor.selectionStart = 2; editor.selectionEnd = 6; editor.focus();
  const before = card._fileView.snapshot(), requestIndex = requests.length;
  const reused = await h.openIde();
  assert.equal(reused.status, 'opened'); assert.equal(reused.reused, true); assert.equal(reused.cardId, card.id);
  assert.deepEqual(card._fileView.snapshot(), before);
  assert.deepEqual([editor.value, editor.selectionStart, editor.selectionEnd], ['fixture working copy', 2, 6]);
  assert.deepEqual(requests.slice(requestIndex).map(request => request.pathname),
    ['/v1/files/projects/open', '/v1/files/projects/open'], 'reuse verifies the Board binding again before success');
  assert.equal(await fs.readFile(path.join(rootPath, 'source.txt'), 'utf8'), 'fixture original\n');
  assert.equal(requests.some(request => /\/(?:save-original|scripts|script-suggestions|run|terminal)$/.test(request.pathname)), false);
  assert.deepEqual(h.runs, []); assert.deepEqual(h.terminalOptions, []);
});

test('real helper restart opens the verified project with fresh handles and the typed text in the same card', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-project-card-restart-'));
  const rootPath = path.join(temp, 'project'), draftDirectory = path.join(temp, 'drafts');
  await fs.mkdir(rootPath); await fs.writeFile(path.join(rootPath, 'source.txt'), 'disk original\n');
  const makeAdapter = () => createEGDeskFileHttpAdapter({ draftDirectory, localOwnerScope: 'egdesk-local',
    gitReview: { status: async () => ({ available: false, isRepo: false, entries: [] }) } });
  let adapter = makeAdapter();
  const requests = [];
  const service = FileView.createEGDeskFileServiceCallbacks({ request: async (pathname, body, options = {}) => {
    requests.push({ pathname, body });
    const headers = { host: '127.0.0.1:39218', 'content-type': 'application/json', ...Object.fromEntries(Object.entries(options.headers || {}).map(([key, value]) => [key.toLowerCase(), value])) };
    return (await adapter.dispatch({ method: 'POST', pathname, body,
      request: { method: 'POST', url: pathname, headers, socket: { remoteAddress: '127.0.0.1' } } })).body;
  } });
  const h = await cardFixture(t, { service });
  t.after(async () => { await adapter.close(); await fs.rm(temp, { recursive: true, force: true }); });
  h.pick(rootPath);
  const first = await h.spawn(); first.querySelector('.egdesk-file-project-connect').click(); await until(() => !first.querySelector('.egdesk-file-project-connect').disabled);
  assert.ok(first._fileView.snapshot().projectId, first.textContent);
  first.querySelector('[role="treeitem"]').click(); await until(() => !!first._fileView.snapshot().draftId);
  first.querySelector('.egdesk-file-editor').value = 'preserve dirty after helper restart'; first.querySelector('.egdesk-file-editor').fire('input');
  await first._fileView.flush();
  const record = structuredClone(first._fileRecord), previousRoot = record.root.rootId;
  assert.equal(await first._beforeClose(), true); first.remove();
  await adapter.close(); adapter = makeAdapter();
  h.setTarget({ boardId: 'board-b', title: 'B 보드' }); requests.length = 0;
  const reopened = await h.spawn({ restore: true, record });
  assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 1, 'no second card');
  assert.equal(reopened._fileView.snapshot().projectId, record.project.projectId);
  assert.notEqual(reopened._fileView.snapshot().rootId, previousRoot);
  assert.deepEqual([reopened._fileView.snapshot().draftId, reopened._fileView.snapshot().sourceConnection], [record.draftId, 'connected']);
  assert.equal(reopened.querySelector('.egdesk-file-editor').value, 'preserve dirty after helper restart');
  assert.equal(reopened.querySelector('.egd-file-card-notice').hidden, true);
  assert.equal(h.pickerCalls(), 1, 'verified same-folder reopening needs no second picker');
  assert.ok(requests.filter(request => request.pathname.endsWith('/projects/open')).every(request => request.body.boardId === 'board-a'));
  assert.equal(await fs.readFile(path.join(rootPath, 'source.txt'), 'utf8'), 'disk original\n');
  assert.equal(h.runs.length, 0);
  const newRecord = structuredClone(reopened._fileRecord);
  await adapter.close(); await fs.rename(rootPath, `${rootPath}-old`); await fs.mkdir(rootPath); adapter = makeAdapter();
  const replacedFolder = await h.spawn({ restore: true, record: newRecord });
  assert.equal(replacedFolder._fileView.snapshot().projectId, null, 'same display path with another inode is not silently adopted');
  assert.match(replacedFolder.querySelector('.egd-file-card-notice').textContent, /연결 확인 필요/);
});

// One card on a real helper and a real folder, driven the way a person does it.
async function typedTextDesk(t, files) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-typed-text-'));
  const rootPath = path.join(temp, 'project'), draftDirectory = path.join(temp, 'drafts');
  const write = async (name, text) => { const file = path.join(rootPath, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); };
  await fs.mkdir(rootPath);
  for (const name of files) await write(name, `original of ${name}\n`);
  const makeAdapter = () => createEGDeskFileHttpAdapter({ draftDirectory, localOwnerScope: 'egdesk-local',
    gitReview: { status: async () => ({ available: false, isRepo: false, entries: [] }) } });
  let adapter = makeAdapter(), asked = 0;
  const service = FileView.createEGDeskFileServiceCallbacks({ request: async (pathname, body, options = {}) => {
    const headers = { host: '127.0.0.1:39218', 'content-type': 'application/json', ...Object.fromEntries(Object.entries(options.headers || {}).map(([key, value]) => [key.toLowerCase(), value])) };
    asked++;
    try { return (await adapter.dispatch({ method: 'POST', pathname, body, request: { method: 'POST', url: pathname, headers, socket: { remoteAddress: '127.0.0.1' } } })).body; }
    finally { asked--; }
  } });
  const h = await cardFixture(t, { service });
  t.after(async () => { await adapter.close(); await fs.rm(temp, { recursive: true, force: true }); });
  h.pick(rootPath);
  // Nothing asked of the helper for a few turns: whatever was clicked is done.
  const quiet = async () => { for (let calm = 0; calm < 6;) { await new Promise(resolve => setImmediate(resolve)); calm = asked ? 0 : calm + 1; } };
  const cards = () => h.document.body.querySelectorAll('.egd-file-card'), card = () => cards()[0], view = () => card()._fileView;
  const editor = (of = card()) => of.querySelector('.egdesk-file-editor'), left = (of = card()) => of.querySelector('.egdesk-file-left-copy-button');
  const rows = (kind, of = card()) => of.querySelectorAll('[role="treeitem"]').filter(row => row.dataset.kind === kind);
  const row = (name, of = card()) => [...rows('file', of), ...rows('directory', of)].find(node => node.dataset.relativePath === name);
  const click = async node => { node.click(); await quiet(); };
  const typed = new Map(); // working copy → the last text typed in it
  const type = async text => {
    if (!view().snapshot().draftId) return;
    editor().value = text; editor().fire('input'); await view().flush(); typed.set(view().snapshot().draftId, text); await quiet();
  };
  const tell = async name => { view().onFileChanged({ rootId: view().snapshot().rootId, relativePath: name, change: 'rename' }); await view().flushFileChanges(); await quiet(); };
  const restart = async (between = async () => {}) => {
    const records = cards().map(item => structuredClone(item._fileRecord));
    for (const item of cards()) { assert.equal(await item._beforeClose(), true); item.remove(); }
    await adapter.close(); await between(); adapter = makeAdapter();
    for (const record of records) await h.spawn({ restore: true, record });
    await quiet();
  };
  // Everything a person can get on screen by pressing the button and the rows.
  const reachable = async () => {
    const seen = new Set();
    for (const item of cards()) {
      const look = () => { if (item._fileView.snapshot().draftId) seen.add(editor(item).value); };
      const press = async () => { for (let i = 0; i < 2 * typed.size + 2 && !left(item).hidden; i++) { await click(left(item)); look(); } };
      await item._fileView.recheckFolders(); await item._fileView.flushFileChanges(); await quiet();
      look(); await press();
      for (const folder of rows('directory', item)) if (folder.getAttribute('aria-expanded') !== 'true') await click(folder);
      for (const name of rows('file', item).map(node => node.dataset.relativePath)) { const node = row(name, item); if (node) { await click(node); look(); await press(); } }
    }
    return seen;
  };
  const lost = async () => { const seen = await reachable(); return [...typed.values()].filter(text => !seen.has(text)); };
  await h.spawn(); await click(card().querySelector('.egdesk-file-project-connect')); await until(() => rows('file').length > 0); await quiet();
  return { rootPath, write, card, view, editor, left, row, rows, click, type, tell, restart, lost, quiet, typed,
    remove: name => fs.rm(path.join(rootPath, name), { recursive: true, force: true }) };
}

test('typed text whose original changed while the app was closed keeps its button when the file is then deleted', async t => {
  const d = await typedTextDesk(t, ['a.txt', 'b.txt']);
  await d.click(d.row('a.txt')); await d.type('mine');
  await d.restart(() => d.write('a.txt', 'changed while closed\n'));
  await d.click(d.row('a.txt')); assert.equal(d.editor().value, 'changed while closed\n');
  await d.remove('a.txt'); await d.tell('a.txt');
  await d.click(d.row('b.txt')); assert.equal(d.left().hidden, false);
  assert.equal(d.left().textContent, 'a.txt · 보관 사본 · 원본 재연결 필요', 'the button says which file it goes back to');
  await d.click(d.left()); assert.equal(d.editor().value, 'mine');
});

test('typed text keeps a way back when its row is still there but no longer opens as text', async t => {
  for (const [name, bytes] of [['binary', Buffer.from([0, 1, 2, 0, 255])], ['too large', Buffer.alloc(9 * 1024 * 1024, 97)]]) {
    const d = await typedTextDesk(t, ['a.txt', 'b.txt']);
    await d.click(d.row('a.txt')); await d.type('mine'); await d.click(d.row('b.txt'));
    assert.equal(d.left().hidden, true, 'the row still leads to it');
    await d.write('a.txt', bytes); await d.tell('a.txt');
    await d.click(d.row('a.txt')); assert.equal(d.left().hidden, false, name);
    await d.click(d.left()); assert.equal(d.editor().value, 'mine', name);
    await d.view().close(); d.card().remove();
  }
});

test('a folder that comes back without the file does not count as a way to its typed text', async t => {
  const d = await typedTextDesk(t, ['sub/a.txt', 'b.txt']);
  await d.click(d.row('sub')); await d.click(d.row('sub/a.txt')); await d.type('mine'); await d.click(d.row('b.txt'));
  await d.remove('sub'); await d.tell('sub'); assert.equal(d.left().hidden, false);
  await d.write('sub/other.txt', 'other\n'); await d.tell('sub');
  assert.equal(d.left().hidden, false);
  await d.click(d.left()); assert.equal(d.editor().value, 'mine');
});

// Whatever happens to the files, every text typed must be a press or two away.
const TYPED_TEXT_SEEDS = 40;
test('typed text can always be brought back on screen: random orders of opening, typing, outside changes and restarts', async t => {
  const names = ['a.txt', 'b.txt', 'sub/a.txt', 'sub/c.txt'];
  for (let seed = 1; seed <= TYPED_TEXT_SEEDS; seed++) {
    let state = seed * 2654435761 >>> 0;
    const random = limit => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % limit; };
    const d = await typedTextDesk(t, names), log = [];
    const outside = async () => {
      const name = names[random(names.length)], how = random(7);
      log.push(`${['write', 'write', 'remove', 'remove', 'rename', 'binary', 'remove folder'][how]} ${how === 6 ? 'sub' : name}`);
      if (how < 2) await d.write(name, `outside ${log.length}\n`);
      else if (how < 4) await d.remove(name);
      else if (how === 4) await fs.rename(path.join(d.rootPath, name), path.join(d.rootPath, `moved-${log.length}.txt`)).catch(() => {});
      else if (how === 5) await d.write(name, Buffer.from([0, 1, 2, 0, 255]));
      else await d.remove('sub');
      return how === 6 ? 'sub' : name;
    };
    for (let step = 0; step < 14; step++) {
      const pick = random(12);
      if (pick < 4) {
        const all = [...d.rows('file'), ...d.rows('directory')]; if (!all.length) continue;
        const node = all[random(all.length)]; log.push(`click ${node.dataset.relativePath}`); await d.click(node);
      } else if (pick < 7) { log.push(`type mine-${step}`); await d.type(`mine-${step}`); }
      else if (pick === 7) { if (!d.left().hidden) { log.push('button'); await d.click(d.left()); } }
      else if (pick < 11) { const name = await outside(); if (random(4)) await d.tell(name); else log.push('(not told)'); }
      else { log.push('restart {'); await d.restart(random(2) ? outside : undefined); log.push('}'); }
    }
    assert.deepEqual(await d.lost(), [], `seed ${seed}: ${log.join(' > ')}`);
    for (const item of [d.card()]) { await item._fileView.close(); item.remove(); }
  }
});

test('restarting with a project file open keeps one card; typed text included', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-project-card-one-'));
  const rootPath = path.join(temp, 'project'), draftDirectory = path.join(temp, 'drafts');
  await fs.mkdir(rootPath); await fs.writeFile(path.join(rootPath, 'source.txt'), 'disk original\n');
  const makeAdapter = () => createEGDeskFileHttpAdapter({ draftDirectory, localOwnerScope: 'egdesk-local',
    gitReview: { status: async () => ({ available: false, isRepo: false, entries: [] }) } });
  let adapter = makeAdapter();
  const service = FileView.createEGDeskFileServiceCallbacks({ request: async (pathname, body, options = {}) => {
    const headers = { host: '127.0.0.1:39218', 'content-type': 'application/json', ...Object.fromEntries(Object.entries(options.headers || {}).map(([key, value]) => [key.toLowerCase(), value])) };
    return (await adapter.dispatch({ method: 'POST', pathname, body,
      request: { method: 'POST', url: pathname, headers, socket: { remoteAddress: '127.0.0.1' } } })).body;
  } });
  const h = await cardFixture(t, { service });
  t.after(async () => { await adapter.close(); await fs.rm(temp, { recursive: true, force: true }); });
  h.pick(rootPath);
  const cards = () => h.document.body.querySelectorAll('.egd-file-card');
  const restart = async (between = async () => {}) => {
    const records = cards().map(card => structuredClone(card._fileRecord));
    for (const card of cards()) { assert.equal(await card._beforeClose(), true); card.remove(); }
    await adapter.close(); await between(); adapter = makeAdapter();
    for (const record of records) await h.spawn({ restore: true, record });
    return records;
  };
  const first = await h.spawn(); first.querySelector('.egdesk-file-project-connect').click(); await until(() => !first.querySelector('.egdesk-file-project-connect').disabled);
  const projectId = first._fileView.snapshot().projectId;
  first.querySelector('[role="treeitem"]').click(); await until(() => !!first._fileView.snapshot().draftId);
  for (const round of [1, 2, 3]) {
    // The third time the file was also changed while the app was closed.
    const [before] = await restart(() => round === 3 ? fs.writeFile(path.join(rootPath, 'source.txt'), 'changed while closed\n') : undefined);
    assert.equal(cards().length, 1, `restart ${round} adds no card`);
    const [card] = cards(), shown = card._fileView.snapshot();
    assert.deepEqual([shown.projectId, shown.sourceConnection], [projectId, 'connected']);
    assert.notEqual(shown.rootId, before.root.rootId);
    assert.equal(card.querySelector('.egdesk-file-editor').value, round === 3 ? 'changed while closed\n' : 'disk original\n');
    assert.equal(card.querySelector('.egd-file-card-notice').hidden, true);
    assert.equal(card._fileRecord.project.projectId, projectId);
    // The card is called by its file, so the record has the name. Where the file is stays with the working copy.
    assert.equal(card._fileRecord.name, 'source.txt');
    assert.equal([rootPath, 'relativePath', 'sourcePath', 'displayPath'].some(part => JSON.stringify(card._fileRecord).includes(part)), false, 'the Desk record holds no path');
  }
  // The file went away while the app was closed: the folder is back, nothing else is opened for it.
  await restart(async () => { await fs.rename(path.join(rootPath, 'source.txt'), path.join(rootPath, 'moved.txt')); });
  assert.equal(cards().length, 1);
  assert.deepEqual([cards()[0]._fileView.snapshot().projectId, cards()[0]._fileView.snapshot().fileId], [projectId, null]);
  // Typed text stays in this one card, at every restart.
  const [last] = cards(), value = () => cards()[0].querySelector('.egdesk-file-editor').value;
  const left = () => cards()[0].querySelector('.egdesk-file-left-copy-button');
  const type = async text => { const editor = cards()[0].querySelector('.egdesk-file-editor'); editor.value = text; editor.fire('input'); await cards()[0]._fileView.flush(); };
  const choose = async name => { cards()[0].querySelectorAll('[role="treeitem"]').find(row => row.dataset.relativePath === name).click(); await until(() => cards()[0].querySelector('.egdesk-file-title').textContent === name); await settle(8); };
  last.querySelector('[role="treeitem"]').click(); await until(() => !!last._fileView.snapshot().draftId);
  await type('mine');
  const draftId = last._fileView.snapshot().draftId;
  for (const between of [undefined, undefined,
    // Written anew with the same content: another inode, the same original.
    async () => { const at = path.join(rootPath, 'moved.txt'), text = await fs.readFile(at); await fs.writeFile(at + '~', text); await fs.rename(at + '~', at); }]) {
    await restart(between);
    assert.equal(cards().length, 1);
    assert.deepEqual([value(), cards()[0]._fileView.snapshot().draftId, cards()[0]._fileView.snapshot().sourceConnection, left().hidden], ['mine', draftId, 'connected', true]);
    assert.equal(cards()[0]._fileView.snapshot().projectId, projectId);
  }
  // The original changed while the app was closed: the typed text stays on screen and the card says so.
  const said = () => cards()[0].querySelector('.egdesk-file-status');
  const opened = await fs.readFile(path.join(rootPath, 'moved.txt'));
  await restart(() => fs.writeFile(path.join(rootPath, 'moved.txt'), 'newer original\n'));
  for (const round of [1, 2]) {
    assert.deepEqual([cards().length, value(), cards()[0]._fileView.snapshot().draftId, cards()[0]._fileView.snapshot().projectId], [1, 'mine', draftId, projectId], `changed original, restart ${round}`);
    assert.match(said().textContent, /원본이 열 때와 다릅니다/); assert.doesNotMatch(said().className, /visually-hidden/);
    // Comparing reads the file as it is now, not only what it was.
    cards()[0].querySelector('.egdesk-file-review-button').click();
    await until(() => /현재 디스크 원본 ↔ 작업사본/.test(cards()[0].querySelector('.egdesk-file-review-heading')?.textContent || ''));
    if (round === 1) await restart();
  }
  // One press on its row shows what is there now, one press on the button brings the text back.
  await choose('moved.txt'); await until(() => value() === 'newer original\n');
  assert.equal(left().hidden, false);
  left().click(); await until(() => value() === 'mine');
  assert.match(said().textContent, /원본이 열 때와 다릅니다/, 'the original is there, only its content differs'); assert.doesNotMatch(said().className, /visually-hidden/);
  // Said as it is at that moment: replaced by yet another file, put back as it was, or gone.
  const at = path.join(rootPath, 'moved.txt'), view = cards()[0]._fileView;
  const back = async () => {
    view.onFileChanged({ rootId: view.snapshot().rootId, relativePath: 'moved.txt', change: 'rename' }); await view.flushFileChanges(); await choose('moved.txt'); await until(() => value() !== 'mine');
    left().click(); await until(() => value() === 'mine');
  };
  await fs.writeFile(path.join(rootPath, 'source.txt'), 's\n');
  await fs.writeFile(at + '~', 'newest original\n'); await fs.rename(at + '~', at);
  await back(); assert.match(said().textContent, /원본이 열 때와 다릅니다/);
  await fs.writeFile(at + '~', opened); await fs.rename(at + '~', at);
  await back(); assert.match(said().textContent, /원본을 다시 연결해 주세요/, 'nothing differs, so that is not said');
  await choose('moved.txt'); await until(() => value() !== 'mine'); await fs.rm(at);
  left().click(); await until(() => value() === 'mine'); assert.match(said().textContent, /원본을 다시 연결해 주세요/, 'it is gone');
  // The file itself is gone: the way to the text stays, whatever else is opened, after another restart too.
  await restart(async () => { await fs.rm(path.join(rootPath, 'source.txt')); await fs.writeFile(path.join(rootPath, 'b.txt'), 'b\n'); await fs.writeFile(path.join(rootPath, 'c.txt'), 'c\n'); });
  assert.equal(value(), 'mine'); assert.match(said().textContent, /원본을 다시 연결해 주세요/); assert.doesNotMatch(said().className, /visually-hidden/);
  for (let round = 0; round < 2; round++) {
    await choose('b.txt'); assert.equal(left().hidden, false, 'no row leads to it');
    left().click(); await until(() => value() === 'mine');
    await choose('c.txt'); assert.equal(left().hidden, false, 'also after it was looked at once');
    await restart(); assert.equal(cards().length, 1);
  }
  // Three such texts: pressing reaches every one of them.
  await choose('b.txt'); await type('mine b'); await choose('c.txt'); await type('mine c');
  await restart(async () => { await fs.rm(path.join(rootPath, 'b.txt')); await fs.rm(path.join(rootPath, 'c.txt')); });
  const seen = new Set();
  for (let press = 0; press < 3; press++) { const before = value(); left().click(); await until(() => value() !== before || press === 0); await settle(8); seen.add(value()); }
  assert.deepEqual([...seen].sort(), ['mine', 'mine b', 'mine c']);
});

test('a restarted card whose folder cannot be listed still leads to its typed text, then and after the next restart', async t => {
  const h = await cardFixture(t); h.projects.set('board-a', project('a', [typed]));
  const card = await h.spawn(); card.querySelector('.egdesk-file-project-connect').click(); await settle();
  await card._fileView.openFile('file-dir-a');
  const editor = card.querySelector('.egdesk-file-editor'); editor.value = 'mine'; editor.fire('input'); await card._fileView.flush();
  let record = structuredClone(card._fileRecord); const { draftId } = record;
  assert.equal(await card._beforeClose(), true); card.remove();
  const listDirectory = h.service.listDirectory;
  for (const [root, fails] of [['root-2', true], ['root-3', true], ['root-4', false]]) {
    h.projects.set('board-a', { ...project('a', [typed]), rootId: root });
    h.service.listDirectory = fails ? async () => { throw new Error('unavailable'); } : listDirectory;
    const again = await h.spawn({ restore: true, record });
    assert.equal(h.document.body.querySelectorAll('.egd-file-card').length, 1, root);
    record = structuredClone(again._fileRecord);
    assert.ok(record.draftId === draftId || record.copies?.some(copy => copy.id === draftId), `${root}: the card remembers the copy`);
    const left = again.querySelector('.egdesk-file-left-copy-button'), text = again.querySelector('.egdesk-file-editor');
    if (!left.hidden) { text.value = ''; left.click(); }
    await until(() => text.value === 'mine');
    assert.equal(h.drafts.get(draftId).text, 'mine', root);
    assert.equal(await again._beforeClose(), true); again.remove();
  }
});

test('text begun while a restarted card still reads its copy stays in that card', async t => {
  for (const how of ['typed', 'composing']) {
    const h = await cardFixture(t); h.projects.set('board-a', project('a', [typed]));
    const card = await h.spawn(); card.querySelector('.egdesk-file-project-connect').click(); await settle();
    await card._fileView.openFile('file-dir-a');
    const record = structuredClone(card._fileRecord);
    assert.equal(await card._beforeClose(), true); card.remove();
    // The helper came back with another root for the same project.
    h.projects.set('board-a', { ...project('a', [typed]), rootId: 'root-again' });
    const gate = deferred(), readDraft = h.service.readDraft; let checking = false;
    const cards = () => h.document.body.querySelectorAll('.egd-file-card');
    // Once the copy is on screen again, the next read is the card's own check of it.
    h.service.readDraft = async input => {
      const read = await readDraft(input);
      if (!checking && cards().at(-1)._fileView?.snapshot().draftId === record.draftId) { checking = true; await gate.promise; }
      return read;
    };
    const spawned = h.spawn({ restore: true, record });
    await until(() => checking);
    const old = cards().at(-1), editor = old.querySelector('.egdesk-file-editor');
    if (how === 'composing') editor.fire('compositionstart');
    editor.value = 'start 한'; editor.fire('input', { isComposing: how === 'composing' });
    gate.resolve(); await spawned;
    assert.equal(cards().length, 2, how);
    assert.equal(old.querySelector('.egdesk-file-editor').value, 'start 한', how);
    assert.equal(old._fileView.snapshot().draftId, record.draftId, how);
    assert.equal(cards().filter(each => each._fileView.snapshot().rootId === 'root-again').length, 1, how);
    if (how === 'composing') editor.fire('compositionend');
    await old._fileView.flush();
    assert.equal(h.drafts.get(record.draftId).text, 'start 한', how);
    h.service.readDraft = readDraft;
    for (const each of cards()) { await each._beforeClose(); each.remove(); }
  }
});

test('File Card records remain backwards compatible and only persist opaque Board/project references', () => {
  const old = FileCardState.fileCardRecord({ rootId: 'root', directoryId: 'dir', displayPath: '/private' }, {});
  assert.equal(Object.hasOwn(old, 'project'), false);
  const next = FileCardState.fileCardRecord(old.root, {}, { boardId: 'board', projectId: 'project', cwd: '/private', scripts: [typed] });
  assert.deepEqual(next.project, { projectId: 'project', boardId: 'board' });
  assert.doesNotMatch(JSON.stringify(next), /private|npm test/);
  assert.equal(Object.hasOwn(FileCardState.fileCardRecord(null, {}, { boardId: 'bad\0', projectId: 'project' }), 'project'), false);
});

// CODE-02: an open File card on a Board's project follows that Board when its
// folder changes. The host passes only the boardId; each card re-reads it.
test('a clean Board-project File card follows a Board folder change; other Boards and ordinary roots stay put', { timeout: 6000 }, async t => {
  const h = await cardFixture(t);
  const a = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  const b = await h.spawn({ openMode: 'new', project: project('b'), projectTarget: { boardId: 'board-b', title: 'B' } });
  const ordinary = await h.spawn({ openMode: 'new' });
  assert.equal(a._fileView.snapshot().rootId, 'root-a');
  h.projects.set('board-a', project('next'));
  const results = await h.zone.onBoardProjectChanged('board-a');
  assert.deepEqual(results, ['followed']);
  assert.equal(a._fileView.snapshot().rootId, 'root-next');
  assert.equal(a._fileView.snapshot().projectId, 'project-next');
  assert.equal(a._fileRecord.project?.projectId, 'project-next');
  assert.match(a.querySelector('.egd-file-card-notice').textContent, /Board ‘A’의 프로젝트 폴더가 바뀌어 ‘보드 next’을\(를\) 열었습니다/);
  assert.equal(b._fileView.snapshot().rootId, 'root-b');
  assert.equal(ordinary._fileView.snapshot().rootId, null);
  // Same folder again → nothing reopened.
  assert.deepEqual(await h.zone.onBoardProjectChanged('board-a'), ['same']);
  assert.deepEqual(await h.zone.onBoardProjectChanged(''), []);
  assert.deepEqual(h.writes, []);
});

test('a retained draft loses its map results as soon as its Board changes projects or detaches', async t => {
  let reads = 0;
  const h = await cardFixture(t, { fileConcepts: async () => {
    reads++;
    return [{ title: '납기', detail: '문서', open: async () => true }];
  } });
  const card = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  card.querySelector('[role="treeitem"]').click();
  await until(() => card._fileView.snapshot().fileId);
  const editor = card.querySelector('.egdesk-file-editor');
  editor.value = 'start edited'; editor.fire('input');
  await until(() => card._fileView.snapshot().dirty);
  const find = card.querySelector('.egdesk-file-find-concepts');
  const result = () => card.querySelector('.egdesk-file-concept-open');
  assert.equal(find.hidden, false);
  find.click(); await until(result);
  h.projects.set('board-a', project('next'));
  assert.deepEqual(await h.zone.onBoardProjectChanged('board-a'), ['kept-dirty']);
  assert.equal(find.hidden, true);
  assert.equal(result(), null);
  h.projects.set('board-a', project('a'));
  assert.deepEqual(await h.zone.onBoardProjectChanged('board-a'), ['same']);
  assert.equal(find.hidden, false);
  assert.equal(reads, 1);
  find.click(); await until(result);
  h.projects.delete('board-a');
  assert.deepEqual(await h.zone.onBoardProjectChanged('board-a'), ['detached']);
  assert.equal(find.hidden, true);
  assert.equal(result(), null);
  assert.equal(editor.value, 'start edited');
  assert.equal(card._fileView.snapshot().dirty, true);
});

test('a dirty Board-project File card keeps its folder and offers a separate card; detach stops it acting as the project', { timeout: 6000 }, async t => {
  const h = await cardFixture(t);
  const a = await h.spawn({ openMode: 'new', project: project('a'), projectTarget: { boardId: 'board-a', title: 'A' } });
  a.querySelector('[role="treeitem"]')?.click?.();
  await until(() => a._fileView.snapshot().fileId);
  const editor = a.querySelector('.egdesk-file-editor');
  editor.value = 'start edited'; editor.fire?.('input');
  await until(() => a._fileView.snapshot().dirty);
  h.projects.set('board-a', project('next'));
  assert.deepEqual(await h.zone.onBoardProjectChanged('board-a'), ['kept-dirty']);
  assert.equal(a._fileView.snapshot().rootId, 'root-a', 'unsaved work is never moved to another folder');
  assert.match(a.querySelector('.egd-file-card-notice').textContent, /저장하지 않은 작업사본이 있어 이 카드는 이전 폴더를 유지합니다/);
  const before = h.document.querySelectorAll('.egd-file-card').length;
  a.querySelector('.egd-file-card-follow-open').click();
  await until(() => h.document.querySelectorAll('.egd-file-card').length === before + 1);
  const other = h.document.querySelectorAll('.egd-file-card').at(-1);
  await other._fileReady;
  assert.equal(other._fileView.snapshot().rootId, 'root-next');
  // The new card follows a detach: files stay shown, no longer the Board project.
  h.projects.delete('board-a');
  const detached = await h.zone.onBoardProjectChanged('board-a');
  assert.ok(detached.includes('detached'));
  assert.match(other.querySelector('.egd-file-card-notice').textContent, /연결이 해제되었습니다/);
  assert.equal(other._fileView.snapshot().rootId, 'root-next');
  // Picking a folder again for the Board is followed again.
  h.projects.set('board-a', project('again'));
  assert.ok((await h.zone.onBoardProjectChanged('board-a')).includes('followed'));
  assert.equal(other._fileView.snapshot().rootId, 'root-again');
});

// Round 20261215 Main INTFIX1 negative control: only a marked V9 look block is set aside; the same File-parent selector outside a marked block is still caught.
test('shared RunResult check: an unmarked File-parent RunResult rule is still caught, a marked V9 look block is set aside', () => {
  const withoutLookBlocks = text => text.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '');
  const offenders = text => [...withoutLookBlocks(text).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .flatMap(([, selectors]) => selectors.split(',').map(selector => selector.trim()))
    .filter(selector => selector.includes('.egdesk-run-result') && !selector.startsWith('.egdesk-run-result'));
  const marked = '/* EGD-DESIGN-V9-SAMPLE-BEGIN */\n:root.egd-design-virtual .egdesk-file-viewer .egdesk-run-result { min-width: 0; }\n/* EGD-DESIGN-V9-SAMPLE-END */\n';
  const unmarked = '.egdesk-file-viewer .egdesk-run-result { min-width: 0; }\n';
  assert.deepEqual(offenders('.egdesk-run-result { min-width: 0; }\n' + marked), []);
  assert.deepEqual(offenders(marked + unmarked), ['.egdesk-file-viewer .egdesk-run-result']);
  assert.deepEqual(offenders('/* EGD-DESIGN-V9-A-BEGIN */\n/* EGD-DESIGN-V9-B-END */\n' + unmarked), ['.egdesk-file-viewer .egdesk-run-result'], 'mismatched markers set nothing aside');
});

async function realHttpDraftDesk(t, files = { 'server.log': 'first\n', 'other.txt': 'other\n' }) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-draft-rec-'));
  const rootPath = path.join(temp, 'files'), draftDirectory = path.join(temp, 'drafts');
  await fs.mkdir(rootPath);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(rootPath, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
  const makeAdapter = () => createEGDeskFileHttpAdapter({
    draftDirectory,
    localOwnerScope: 'egdesk-local',
    gitReview: { status: async () => ({ available: false, isRepo: false, entries: [] }) },
  });
  let adapter = makeAdapter();
  const baseService = () => FileView.createEGDeskFileServiceCallbacks({
    request: async (pathname, body, options = {}) => {
      const headers = {
        host: '127.0.0.1:39218',
        'content-type': 'application/json',
        ...Object.fromEntries(Object.entries(options.headers || {}).map(([key, value]) => [key.toLowerCase(), value])),
      };
      return (await adapter.dispatch({
        method: 'POST',
        pathname,
        body,
        request: { method: 'POST', url: pathname, headers, socket: { remoteAddress: '127.0.0.1' } },
      })).body;
    },
  });
  const registerRoot = async (svc = baseService()) => {
    const pickers = FileView.createEGDeskNativeFilePickers({ service: svc, pickDirectory: async () => rootPath });
    return await pickers.chooseRoot();
  };
  const makeView = (svc = baseService(), extra = {}) => {
    const document = fakeDocument();
    const view = FileView.createEGDeskFileView({ document, service: svc, ...extra });
    document.body.append(view.element);
    t.after(() => view.close());
    return {
      document,
      view,
      editor: view.element.querySelector('textarea'),
      error: () => { const el = view.element.querySelector('.egdesk-file-error'); return el.hidden ? null : el.textContent; },
      status: () => view.element.querySelector('.egdesk-file-status').textContent,
      leftBtn: () => view.element.querySelector('.egdesk-file-left-copy-button'),
      saveBtn: () => view.element.querySelector('.egdesk-file-save-button'),
      reconnectBtn: () => view.element.querySelector('.egdesk-file-reconnect-button'),
      row: name => view.element.querySelectorAll('[role="treeitem"]').find(item => item.dataset.name === name),
    };
  };
  const type = async (card, text) => {
    card.editor.value = text;
    card.editor.fire('input');
    await card.view.flush();
  };
  const restart = async (between = async () => {}) => {
    await adapter.close();
    await between();
    adapter = makeAdapter();
    return baseService();
  };
  t.after(async () => { await adapter.close(); await fs.rm(temp, { recursive: true, force: true }); });
  return { rootPath, baseService, registerRoot, makeView, type, restart };
}

test('duplicated project board after helper restart: second card edits keep matching fileId and stay reachable after switching files and restarting', async t => {
  const d = await realHttpDraftDesk(t);
  let svc = d.baseService();
  let rh = await d.registerRoot(svc);
  const a0 = d.makeView(svc);
  await a0.view.openRoot(rh);
  a0.row('server.log').click();
  await until(() => a0.view.snapshot().draftId);
  await d.type(a0, 'first\nboth\n');
  const copyId = a0.view.snapshot().draftId;
  const rec0 = FileCardState.fileCardRecord(rh, a0.view.snapshot(), { projectId: 'p', boardId: 'b' });

  // Helper restarts: first card reconnects the shared draft first; second card edits and forks.
  svc = await d.restart();
  rh = await d.registerRoot(svc);
  const projectInfo = {
    projectId: 'p', rootId: rh.rootId, directoryId: rh.directoryId,
    title: 'P', name: 'P', displayPath: d.rootPath, scripts: [], status: 'connected',
  };
  const A = d.makeView(svc), B = d.makeView(svc);
  await FileCardState.restoreFileCard(A.view, rec0);
  await FileCardState.restoreFileCard(B.view, rec0);
  await A.view.resumeProject(projectInfo, await svc.readDraft({ draftId: copyId }), { fromProject: true });
  await B.view.resumeProject(projectInfo, await svc.readDraft({ draftId: copyId }), { fromProject: true });

  await d.type(A, 'first\nboth\nA text\n');
  await d.type(B, 'first\nboth\nB text\n');
  const ownId = B.view.snapshot().draftId;
  assert.notEqual(ownId, copyId);
  const ownDraft = await svc.readDraft({ draftId: ownId });
  assert.equal(B.view.snapshot().fileId, ownDraft.fileId, 'activeFileId stays aligned with forked draft fileId');
  assert.equal(B.error(), null);

  // Switch to another file and come back: B must see B's own text, never A's text or an auth error.
  B.row('other.txt').click();
  await until(() => B.editor.value === 'other\n');
  B.row('server.log').click();
  await until(() => B.editor.value === 'first\nboth\nB text\n');
  assert.equal(B.error(), null);
  assert.equal(B.leftBtn().hidden, true);
  assert.equal(B.view.snapshot().copies, undefined);

  // Restart again with disk file changed outside: B's text remains reachable via the left-copy button.
  const recB = FileCardState.fileCardRecord(rh, B.view.snapshot(), { projectId: 'p', boardId: 'b' });
  svc = await d.restart(() => fs.writeFile(path.join(d.rootPath, 'server.log'), 'first\nchanged outside\n'));
  rh = await d.registerRoot(svc);
  Object.assign(projectInfo, { rootId: rh.rootId, directoryId: rh.directoryId });
  const C = d.makeView(svc);
  await FileCardState.restoreFileCard(C.view, recB);
  await C.view.resumeProject(projectInfo, await svc.readDraft({ draftId: recB.draftId }), { fromProject: true });
  assert.equal(C.editor.value, 'first\nboth\nB text\n');
  C.row('server.log').click();
  await until(() => C.editor.value === 'first\nchanged outside\n');
  assert.equal(C.leftBtn().hidden, false);
  C.leftBtn().click();
  await until(() => C.editor.value === 'first\nboth\nB text\n');
  assert.equal(C.error(), null);
});

test('atomic same-content replacement and legacy copy records with stale fileId still reopen the second card draft', async t => {
  const d = await realHttpDraftDesk(t);
  const svc = d.baseService();
  const rh = await d.registerRoot(svc);
  const A = d.makeView(svc), B = d.makeView(svc);
  await A.view.openRoot(rh);
  await B.view.openRoot(rh);
  A.row('server.log').click();
  await until(() => A.view.snapshot().draftId);
  const copyId = A.view.snapshot().draftId;
  await B.view.restoreDraft({ draftId: copyId });

  // Atomic same-content save replaces inode; A follows to new handle and edits, then B edits.
  const logPath = path.join(d.rootPath, 'server.log');
  await fs.writeFile(`${logPath}.new`, 'first\n');
  await fs.rename(`${logPath}.new`, logPath);
  assert.equal(await A.view.recheckOpenFile(), true);
  await d.type(A, 'first\nA\n');
  await d.type(B, 'first\nB\n');
  const ownId = B.view.snapshot().draftId;
  const ownDraft = await svc.readDraft({ draftId: ownId });
  assert.equal(B.view.snapshot().fileId, ownDraft.fileId);
  assert.equal(B.error(), null);

  // Switch away; stale tree row fails with RESOURCE_CHANGED, and left-copy button reopens B's draft cleanly.
  B.row('other.txt').click();
  await until(() => B.editor.value === 'other\n');
  B.row('server.log').click();
  await until(() => !B.leftBtn().hidden);
  B.leftBtn().click();
  await until(() => B.editor.value === 'first\nB\n');
  assert.equal(B.error(), null);

  // Legacy saved Desk record whose copies entry carries an expired/mismatched fileId still opens cleanly.
  const legacy = d.makeView(svc);
  await legacy.view.openRoot(rh);
  legacy.row('other.txt').click();
  await until(() => legacy.editor.value === 'other\n');
  legacy.view.restoreCopies([{ id: ownId, fileId: 'expired-legacy-handle', name: 'server.log', gone: true }]);
  assert.equal(legacy.leftBtn().hidden, false);
  legacy.leftBtn().click();
  await until(() => legacy.editor.value === 'first\nB\n');
  assert.equal(legacy.error(), null);
});

test('lost saveDraft answer recovers on retry without false conflict, and genuine DRAFT_CONFLICT does not tell user to close card', async t => {
  const d = await realHttpDraftDesk(t);
  const raw = d.baseService();
  let dropSaveAnswer = true;
  let dropUpdateAnswer = false;
  const svc = {
    ...raw,
    saveDraft: async input => {
      const res = await raw.saveDraft(input);
      if (dropSaveAnswer) {
        dropSaveAnswer = false;
        throw new TypeError('NetworkError when attempting to fetch resource.');
      }
      return res;
    },
    updateDraft: async input => {
      const res = await raw.updateDraft(input);
      if (dropUpdateAnswer) {
        dropUpdateAnswer = false;
        throw new TypeError('NetworkError when attempting to fetch resource.');
      }
      return res;
    },
  };
  const rh = await d.registerRoot(raw);
  const a = d.makeView(svc);
  await a.view.openRoot(rh);
  a.row('server.log').click();
  await until(() => a.view.snapshot().draftId);
  await d.type(a, 'first\nmine\n');
  const draftId = a.view.snapshot().draftId;

  // 1st save succeeds on server then loses response -> transient error.
  a.saveBtn().click();
  await until(() => a.error() === '파일 요청에 실패했습니다.');
  await a.view.onBridgeRecovered();
  assert.equal(a.error(), null);

  // 2nd save sees server already saved the same text -> adopts it cleanly with no conflict.
  a.saveBtn().click();
  await until(() => a.view.snapshot().dirty === false);
  assert.equal(a.error(), null);
  assert.equal(a.saveBtn().hidden, true);
  assert.equal(a.view.snapshot().draftId, draftId);
  assert.equal(a.view.snapshot().savedRevision, a.view.snapshot().bufferRevision);

  // Lost updateDraft answer followed by more typing before bridge recovery stays on the same draft.
  dropUpdateAnswer = true;
  a.editor.value = 'first\nmine\ntwo\n';
  a.editor.fire('input');
  await assert.rejects(() => a.view.flush(), TypeError);
  a.editor.value = 'first\nmine\ntwo\nthree\n';
  a.editor.fire('input');
  await a.view.onBridgeRecovered();
  assert.equal(a.error(), null);
  assert.equal(a.view.snapshot().draftId, draftId, 'lost-response write does not create an orphan duplicate draft');
  assert.equal((await raw.readDraft({ draftId })).text, 'first\nmine\ntwo\nthree\n');

  // Genuine DRAFT_CONFLICT on save (another card edited the shared draft to different text)
  // reports the conflict without falsely telling the user to close and reopen the card.
  const b = d.makeView(raw);
  await b.view.openRoot(rh);
  await b.view.restoreDraft({ draftId });
  await d.type(a, 'first\nmine\nfrom A\n');
  b.saveBtn().click();
  await until(() => !!b.error());
  assert.equal(b.error(), '다른 카드에서 이 파일의 작업사본을 먼저 고쳤습니다.');
  assert.doesNotMatch(b.error(), /닫았다 다시 열면/);
});

test('both cards on a shared draft reconnect after helper restart when text is unchanged, and disconnected fork still connects after A edits first', async t => {
  const d = await realHttpDraftDesk(t);
  let svc = d.baseService();
  const rh0 = await d.registerRoot(svc);
  const a0 = d.makeView(svc);
  await a0.view.openRoot(rh0);
  a0.row('server.log').click();
  await until(() => a0.view.snapshot().draftId);
  await d.type(a0, 'first\nboth\n');
  const rec0 = FileCardState.fileCardRecord(rh0, a0.view.snapshot(), null);

  svc = await d.restart();
  const pick = () => d.registerRoot(svc);
  const A = d.makeView(svc, { chooseRoot: pick });
  const B = d.makeView(svc, { chooseRoot: pick });
  await FileCardState.restoreFileCard(A.view, rec0);
  await FileCardState.restoreFileCard(B.view, rec0);

  const reconnectCard = async card => {
    assert.equal(card.reconnectBtn().hidden, false);
    card.reconnectBtn().click();
    await until(() => !!card.row('server.log'));
    card.row('server.log').click();
    await until(() => card.view.snapshot().sourceConnection === 'connected');
  };
  await reconnectCard(A);
  await reconnectCard(B);
  assert.equal(A.error(), null);
  assert.equal(B.error(), null);

  await d.type(B, 'first\nboth\nB text\n');
  assert.equal(B.error(), null);
  B.row('server.log').click();
  await settle(6);
  assert.equal(B.view.snapshot().sourceConnection, 'connected');
  assert.equal(B.editor.value, 'first\nboth\nB text\n');
  assert.equal(B.error(), null);
  assert.equal(B.leftBtn().hidden, true);

  // If A already edited the shared draft before B resumes, B stays disconnected until B types,
  // then B forks onto A's live file handle and can switch files and return to B's own text.
  const rec1 = FileCardState.fileCardRecord(rh0, { ...a0.view.snapshot(), draftId: B.view.snapshot().draftId }, { projectId: 'p', boardId: 'b' });
  svc = await d.restart();
  const rh2 = await d.registerRoot(svc);
  const projectInfo = {
    projectId: 'p', rootId: rh2.rootId, directoryId: rh2.directoryId,
    title: 'P', name: 'P', displayPath: d.rootPath, scripts: [], status: 'connected',
  };
  const A2 = d.makeView(svc), B2 = d.makeView(svc);
  await FileCardState.restoreFileCard(A2.view, rec1);
  await FileCardState.restoreFileCard(B2.view, rec1);
  await A2.view.resumeProject(projectInfo, await svc.readDraft({ draftId: rec1.draftId }), { fromProject: true });
  await d.type(A2, 'first\nboth\nA edited before B resumed\n');
  await B2.view.resumeProject(projectInfo, await svc.readDraft({ draftId: rec1.draftId }), { fromProject: true });
  assert.equal(B2.view.snapshot().sourceConnection, 'reconnect-required');

  await d.type(B2, 'first\nboth\nB edited after A\n');
  assert.equal(B2.error(), null);
  assert.notEqual(B2.view.snapshot().draftId, rec1.draftId);
  assert.equal(B2.view.snapshot().sourceConnection, 'connected');
  B2.row('other.txt').click();
  await until(() => B2.editor.value === 'other\n');
  B2.row('server.log').click();
  await until(() => B2.editor.value === 'first\nboth\nB edited after A\n');
  assert.equal(B2.error(), null);
});

test('duplicated board second card saves and reviews immediately within 250ms of its first edit', async t => {
  const d = await realHttpDraftDesk(t);
  const svc = d.baseService();
  const rh = await d.registerRoot(svc);
  const A = d.makeView(svc), B = d.makeView(svc), C = d.makeView(svc);
  await A.view.openRoot(rh);
  await B.view.openRoot(rh);
  await C.view.openRoot(rh);
  A.row('server.log').click();
  await until(() => A.view.snapshot().draftId);
  const copyId = A.view.snapshot().draftId;
  await B.view.restoreDraft({ draftId: copyId });
  await C.view.restoreDraft({ draftId: copyId });
  await d.type(A, 'first\nA\n');

  // Type in B and click save immediately (before the 250ms flush timer fires).
  B.editor.value = 'first\nB\n';
  B.editor.fire('input');
  B.saveBtn().click();
  await until(() => B.view.snapshot().savedRevision === 1);
  assert.notEqual(B.view.snapshot().draftId, copyId);
  assert.deepEqual(
    { b: B.view.snapshot().bufferRevision, s: B.view.snapshot().savedRevision, dirty: B.view.snapshot().dirty },
    { b: 1, s: 1, dirty: false },
  );
  assert.equal(B.error(), null);
  assert.equal(B.status(), '작업사본 저장됨 · 원본 유지');
  assert.equal(B.saveBtn().hidden, true);

  // Type in C and click review immediately (before the 250ms flush timer fires).
  C.editor.value = 'first\nC\n';
  C.editor.fire('input');
  C.view.element.querySelector('.egdesk-file-review-button').click();
  await until(() => !C.view.element.querySelector('.egdesk-file-review').hidden);
  assert.notEqual(C.view.snapshot().draftId, copyId);
  assert.equal(C.error(), null);
});
