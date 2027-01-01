// Where the keys are while a file opens from an answer or from the search, and what ⌘Z does right after, in a headless Firefox: the real File card, file view, CodeMirror editor and
// folder service, the real openers, the real choosing of a card (it takes the cursor out of the card chosen before) and the real ⌘Z of the Desk, pressed as a key. Only the window around the card is a small stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return source.slice(i, j); };
const declaration = name => { const i = source.indexOf(`  function ${name}(`), j = source.indexOf('\n  }\n', i); assert.ok(i >= 0 && j > i, name); return source.slice(i, j + 4); };
const line = from => cut(from, '\n');
const resource = name => pathToFileURL(new URL(`../overlay/resources/${name}`, import.meta.url).pathname).href;

const SURFACE = `${declaration('el')}
  ${cut('  // EGD-DESIGN-V9-REOPEN-JS-BEGIN', '  // EGD-DESIGN-V9-REOPEN-JS-END')}
  ${['keepMultiSel', 'setActiveEntity', 'setSelectedEntities', 'isWritingPlace', 'isCardFullscreen', 'focusCanvasCard', 'localPathInsideRoot', 'findConnectedFileCardForPath', 'revealExistingFileCard', 'openChatFileReference', 'openCodexResultLink', 'openRailSearchFile', 'executeRailSearchResult', 'sideDockCardShown', 'sideDockTabHidesWriting', 'transitionFocusForTargetCard'].map(declaration).join('\n')}
  ${line('  state.transitionFocusForTargetCard = ')}
  ${line("    const HEADER_SELECTOR = '")}
  ${line('    const VIEW_BAR_FOCUS_SELECTOR = `')}
  let sideDockInstance = null;
  const sidePanel = () => (sideDockInstance ||= SideDock.createSideDock({ window, document, el, deskIcon, onRequestCanvasHost: () => document.getElementById('egd-canvas-layer') }));
  let cardZ = 1, placementMenu = null, placementDialog = null, lastAtomicUndoRun = null;
  const syncViewportAgendaRail = () => {};
  // What a Chat card does when the cursor comes into it, and what a new window does as it comes up.
  const likeChatCard = card => { ${cut('    const activateCard = (options) => {', '    const focusCard = activateCard;')} ${line("    card.addEventListener('focusin', () => activateCard());")} };
  const likeNewWindow = (root, options) => { ${cut('    if (options.activate !== false && options.keepWriting', '    // D-V2: a View opened inside')} };
  const readLiveRect = () => null, runHistoryStep = (result, verb) => (result.status === 'empty' ? false : reopenHistoryStep(result, verb));
  ${cut('    const viewBarHasFocus = () => {', '    const applyHistoryStep = (result, verb) => {')}
  ${cut('    const undoLayout = () => {', '    // Sync Layer-2 chrome bar, overlays, frames')}
  // Shift and a press on a card's title: the real press, from down to click.
  const cardOf = target => target?.closest?.('.egd-canvas-card') || null, selectedCards = () => [...document.querySelectorAll('.egd-canvas-card.egd-entity-selected')], beginGesture = () => {}, NO_DRAG_SELECTOR = 'button';
  ${line('    const isFrameHiddenCard = node =>')}
  ${cut('    state.expandCanvasSelection = entities => {', "    window.addEventListener('mousedown', ev => {\n      if (ev.button !== 0 || state.panModifier) return;")}
  ${cut("    window.addEventListener('pointerdown', ev => {\n      if (ev.button === 2)", '    // UX-05 (D-V5)')}`;

// Runs in the page.
function setUp({ FileCardState, FileView, CanvasLayout, ViewportExtras, SideDock, CodeMirror, createFileCardZone }, { surface, port, folder, project }) {
  const $ = selector => document.querySelector(selector), viewport = $('#egd-canvas-viewport'), history = CanvasLayout.createLayoutHistory(), notices = [], broken = [];
  let held = null, seq = 0;
  // The folder answers over the wire; held, it is the wait before a file is there.
  const request = async (pathname, body) => {
    await held?.promise;
    try { const reply = await (await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: JSON.stringify({ pathname, body }) })).json(); if (!reply.ok) broken.push(`${pathname} ${JSON.stringify(reply)}`); return reply; } catch (error) { broken.push(`${pathname} ${error}`); throw error; }
  };
  window.ChromeUtils = { importESModule: url => (/codemirror/.test(url) ? CodeMirror : { ...FileView, createEGDeskFileServiceCallbacks: () => FileView.createEGDeskFileServiceCallbacks({ request }) }) };
  const run = { conversationId: 'talk', runId: 'run' };
  const state = { codex: { activeThreadId: 'room', threads: [{ id: 'room', conversationId: 'talk' }] }, agenda: {}, surface: {}, railSearch: { query: '' }, panTarget: { x: 0, y: 0 }, zoomTarget: 1, canvasLayoutHistory: history, canvasGroups: [], boards: { projections: {} },
    codexBridge: { readRunOrigin: async () => { await held?.promise; return window.ofRun ? { protocolVersion: 1, verified: true, status: 'verified', ...run, projectId: project.projectId, rootId: project.rootId, directoryId: project.directoryId, displayPath: folder } : { verified: false, status: 'unknown' }; } } };
  const zone = {}, deps = { state, history, viewport, CanvasLayout, ViewportExtras: { sameCamera: () => true, shiftClickSelection: ViewportExtras.shiftClickSelection }, designVirtualWatch: { isOn: () => false }, deskIcon: () => document.createElement('span'), serializeCardState: card => ({ id: card.id, type: 'file' }), restoreCardFromState: () => null,
    focusSwitcherCardTitle: card => card.id, persistentEntityGeometry: () => ({ x: 0, y: 0, width: 10, height: 10 }), safeViewportWorldRect: () => ({ left: -99, top: -99, right: 99, bottom: 99 }), memoCards: () => [], markAgendaDirty() {}, talkFxApplied() {}, chatCardShowing: () => null,
    boardNotice: text => notices.push(text), ChatState: { usableArtifact: () => true }, railSearchNsFileFromPath: () => ({ exists: () => true }), chatRefFileCards: new Map(), clearFileOpenNotice() {}, revealOpenCanvasCard() {}, fileOpenAsked: () => 0, SideDock, syncSideDockTriggers() {},
    closeRailSearchPanel() {}, getCodexThreadById: (codex, id) => codex.threads.find(thread => thread.id === id) || null, closeCanvasCard: card => { api.reopenKeep(card); void card._fileView?.close(); card.remove(); },
    openVerifiedRunFile: (...args) => zone.openVerifiedRunFile(...args), openBoardProjectFileAt: (...args) => zone.openBoardProjectFileAt(...args), openBoardProjectFile: (...args) => zone.openBoardProjectFile(...args) };
  const api = new Function(...Object.keys(deps), `${surface}\nbridgeReopenClosedField({ capabilities: { reopenClosed: true } }); return { el, sidePanel, likeChatCard, likeNewWindow, setActiveEntity, focusCanvasCard, reopenKeep, openCodexResultLink, openRailSearchFile, executeRailSearchResult };`)(...Object.values(deps));
  const { el } = api; api.likeChatCard($('#chat'));
  // A press on the empty Desk, and one on the bar over the file's card (it is no part of the card): both choose, and keep the browser from moving the focus itself.
  $('#empty').addEventListener('mousedown', ev => { api.setActiveEntity(null); ev.preventDefault(); });
  $('#bar').addEventListener('mousedown', ev => { api.focusCanvasCard(cards()[0], { skipClearance: true }); ev.preventDefault(); });
  Object.assign(zone, createFileCardZone({ FileCardState, state, el, allocCardSeq: () => (seq += 1), cloneJson: structuredClone, bridgeUrl: () => '', chatBindingNonce: () => 'n', chatInputSourceForView: () => null, getCodexThreadById: () => null, getProjectTarget: () => ({ boardId: 'b1', title: '견적' }),
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 640, height: 400 }), revealPlacedCanvasCard() {}, revealOpenCanvasCard() {}, focusCanvasCard: api.focusCanvasCard, boardNotice: deps.boardNotice, clearFileOpenNotice() {}, fileOpenAsked: () => 0, markAgendaDirty() {}, openChatInputPanel() {},
    spawnDeskWindowShell: options => {
      const { id, className } = options;
      const identity = el('div'), actions = el('div'), content = el('div', { class: 'egd-card-body egd-desk-window-body' }), root = el('div', { id, class: `egd-canvas-card ${className}` }, el('div', { class: 'egd-card-header' }, identity, actions), content);
      $('#egd-canvas-layer').appendChild(root); api.likeNewWindow(root, options);
      return { root, slots: { identity, actions, content }, onResize() {}, registerCleanup() {} };
    } }));
  const cards = () => [...document.querySelectorAll('.egd-file-card')], shows = card => card._fileView?.snapshot?.()?.name || card._fileView?.snapshot?.()?.fileId, until = async done => { for (let i = 0; i < 200; i += 1) { if (done()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error(`waited in vain; ${notices}; ${broken}; ${cards().map(card => card.textContent)}`); };
  window.desk = {
    hold: () => { held = Promise.withResolvers(); }, go: () => { held?.resolve(); held = null; },
    chip: name => { $('#chip').focus(); api.openCodexResultLink({ type: 'file', target: { path: `${folder}/${name}` }, ...run, answerId: 'answer' }); },
    find: name => { $('.egd-rail-search-input').value = name; $('.egd-rail-search-input').focus(); api.executeRailSearchResult({ key: name, type: 'file', execute: () => api.openRailSearchFile({ name, path: `${folder}/${name}`, type: 'file' }) }); },
    link: (name, at) => zone.openBoardProjectFileAt({ path: `${folder}/${name}`, line: at }, { allowPicker: false }).then(result => result.status),
    to: selector => $(selector).focus(),
    // Every card has its file, and what comes after that has run.
    opened: async count => { await until(() => cards().length === count && cards().every(card => card._fileView && !card._fileView.element.inert && shows(card)) && $('.cm-content')); await new Promise(resolve => setTimeout(resolve, 60)); },
    // The card is there and has said that it could not show the file, or the Desk has.
    failed: async () => { await until(() => cards().length === 1 && cards()[0]._fileView?.element.getAttribute('aria-busy') === 'false' && (notices.length || !cards()[0].querySelector('.egd-file-card-notice').hidden)); await new Promise(resolve => setTimeout(resolve, 60)); },
    late: name => zone.openBoardProjectFileAt({ path: `${folder}/${name}` }, { allowPicker: false, quiet: true, focus: false }).then(result => result.status),
    choose: (selector, options) => api.focusCanvasCard(selector ? $(selector) : cards()[0], options),
    // What a press on a card that is in a group chooses with it.
    group: (...ids) => { state.canvasGroups = CanvasLayout.createCanvasGroup([], ids).groups; },
    // Into the Side Panel, in this order; the last one has its tab in front.
    // `brief`: the tab of the Agent's brief, which is no card.
    panel: (mode, ...ids) => { const dock = api.sidePanel(); for (const id of ids) if (id === 'brief') dock.mountCustomTab({ id: 'visual-brief', node: $('#brief') }); else if (id === 'brief-out') { $('#memo').append($('#brief')); $('#brief').hidden = false; dock.removeTab('visual-brief'); } else dock.pinCard(id === 'file' ? cards()[0] : $(`#${id}`)); dock.setLayoutMode(mode); },
    inPanel: () => [...document.querySelectorAll('#egd-side-dock :is(.egd-canvas-card, .egd-side-dock-custom)')].filter(card => card.checkVisibility()).map(card => (cards().includes(card) ? 'file' : card.id)),
    tabs: () => api.sidePanel().tabCount(), tab: id => api.sidePanel().selectTab(id === 'file' ? cards()[0].id : id),
    // What was asked for has come, and all that its opener does then is done.
    came: async (opens, name) => { await until(() => (opens === 'chip' ? deps.chatRefFileCards.get(`${folder}/${name}`)?.id : opens === 'find' ? $('.egd-rail-search-input').value === '' : window.came === 'opened')); await new Promise(resolve => setTimeout(resolve, 60)); },
    file: () => shows(cards()[0]),
    // A press that did not move the cursor.
    again: name => { api.openCodexResultLink({ type: 'file', target: { path: `${folder}/${name}` }, ...run, answerId: 'answer' }); },
    selected: () => [...document.querySelectorAll('.egd-entity-selected')].map(card => (cards().includes(card) ? 'file' : card.id)).sort(),
    chosen: () => (cards().some(card => card.id === state.activeEntityId) ? 'file' : state.activeEntityId),
    cards: () => cards().length, notices: () => notices,
    keys: () => { const at = document.activeElement; return at === viewport ? 'desk' : at.matches('.egd-rail-search-input') ? 'search' : at.closest('.egd-file-card .cm-editor') ? 'editor' : at.id || at.tagName; },
    row: () => { const at = document.getSelection(); return $('.cm-content').contains(at.anchorNode) ? at.toString().replace(/\n$/, '') : null; },
  };
}

const page = given => `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="egd-desk-rail"><input class="egd-rail-search-input"></div><div id="egd-canvas-viewport" tabindex="-1"><div id="egd-canvas-layer">
  <div class="egd-canvas-card egd-chat-card" id="chat"><div class="egd-chat-card-header" id="chat-title">대화</div><div class="egd-chat-card-body"><button id="chip" type="button">견적 비교.md</button><textarea id="composer"></textarea></div></div>
  <div class="egd-canvas-card" id="memo" style="position:fixed;right:0;bottom:0;width:160px;height:80px;z-index:9"><div class="egd-card-header" id="memo-title">메모</div></div><div class="egd-canvas-card" id="memo-2"></div></div></div>
  <article class="egd-vbrief" id="brief"><input class="egd-vbrief-toc-filter" id="find-section" type="text" role="searchbox"><button id="section" type="button">견적 요약</button></article>
  <div id="empty" style="position:fixed;left:0;bottom:0;width:40px;height:40px;z-index:9"></div><div id="bar" style="position:fixed;left:60px;bottom:0;width:40px;height:40px;z-index:9"></div>
  <script type="module">import * as FileCardState from '${resource('EGDeskFileCardState.sys.mjs')}'; import * as FileView from '${resource('EGDeskFileView.sys.mjs')}'; import * as CanvasLayout from '${resource('EGDeskCanvasLayout.sys.mjs')}'; import * as ViewportExtras from '${resource('EGDeskViewportExtras.sys.mjs')}'; import * as SideDock from '${resource('EGDeskSideDock.sys.mjs')}';
    import * as CodeMirror from '${resource('vendor/codemirror/codemirror.bundle.mjs')}'; import { createFileCardZone } from '${resource('surface/EGDeskSurfaceFileCard.mjs')}';
    try { (${setUp})({ FileCardState, FileView, CanvasLayout, ViewportExtras, SideDock, CodeMirror, createFileCardZone }, ${JSON.stringify(given).replace(/</g, '\\u003c')}); } catch (error) { window.failed = String(error.stack || error); }</script></body></html>`;

test('a file opened from an answer or from the search leaves the keys where the person has them, and ⌘Z takes its card back', async t => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'egd-file-open-focus-'))), folder = path.join(temp, '하늘테크');
  fs.mkdirSync(folder);
  for (const name of ['견적 비교.md', '도면.md']) fs.writeFileSync(path.join(folder, name), '첫 줄\n둘째 줄\n셋째 줄\n');
  const ownerScope = 'focus-test', adapter = createEGDeskFileHttpAdapter({ draftDirectory: path.join(temp, 'drafts'), localOwnerScope: ownerScope, resolveRootSelection: async () => folder });
  const ask = (pathname, body) => adapter.dispatch({ method: 'POST', pathname, body, ownerScope });
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const part of req) text += part;
    const { pathname, body } = JSON.parse(text);
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify((await ask(pathname, body)).body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await adapter.close(); fs.rmSync(temp, { recursive: true, force: true }); });
  const project = (await ask(EGDESK_FILE_ENDPOINTS.attachProject, { boardId: 'b1', selectionId: 'pick' })).body.result;
  const file = path.join(temp, 'desk.html');
  fs.writeFileSync(file, page({ surface: SURFACE, port: server.address().port, folder, project: project.project || project }));

  try {
    await withHeadlessGecko(async session => {
      const fresh = async (ofRun = false) => {
        await session.navigate(pathToFileURL(file).href);
        assert.equal(await session.eval('window.failed || typeof window.desk'), 'object');
        await session.eval(`void (window.ofRun = ${ofRun})`);
      };
      const at = (name, ...args) => session.call((what, given) => window.desk[what](...given), name, args);
      const undoKey = () => session.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'egdesk-keyboard', actions: [{ type: 'keyDown', value: '\uE03D' }, { type: 'keyDown', value: 'z' }, { type: 'keyUp', value: 'z' }, { type: 'keyUp', value: '\uE03D' }] }] });
      const SHIFT = '\uE008', shift = type => session.send('WebDriver:PerformActions', { actions: [{ type: 'key', id: 'egdesk-keyboard', actions: [{ type, value: SHIFT }] }] });
      const press = async selector => {
        const [x, y] = await session.call(of => { const box = document.querySelector(of).getBoundingClientRect(); return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)]; }, selector);
        await session.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'egdesk-mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x, y, origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
      };
      const type = async words => { for (const letter of words) await session.pressKey(letter); };
      const NAME = '견적 비교.md', ways = [['an answer, the folder of its run', true, 'chip', 'BODY'], ['an answer, the folder of the Board', false, 'chip', 'BODY'], ['the search', false, 'find', 'desk']];

      for (const [way, ofRun, press, keys] of ways) {
        await t.test(`${way}: ⌘Z right after it`, async () => {
          await fresh(ofRun);
          await at(press, NAME); await at('opened', 1);
          const stood = await at('keys');
          await undoKey();
          assert.deepEqual({ keys: stood, cards: await at('cards'), notices: await at('notices') }, { keys, cards: 0, notices: [] }, 'its card is taken back');
        });
        await t.test(`${way}: the person goes on to the message field meanwhile`, async () => {
          await fresh(ofRun);
          await at('hold'); await at(press, NAME); await at('to', '#composer'); await type('ab'); await at('go'); await at('opened', 1);
          assert.deepEqual([await at('keys'), await at('chosen')], ['composer', 'file'], 'the card that came is the chosen one, the cursor stays');
          await type('cd');
          assert.equal(await session.eval("document.getElementById('composer').value"), 'abcd', 'what is typed goes on where it began');
          await undoKey();
          assert.equal(await at('cards'), 1, '⌘Z there is of the words');
          // Choosing a card by hand takes the cursor out of the message field, as it always did.
          await at('choose');
          assert.equal(await at('keys'), 'BODY');
        });
      }

      for (const [way, ofRun, opens] of ways) for (const [place, selector] of [['the empty Desk', '#empty'], ['the bar of the card that came', '#bar']]) {
        await t.test(`${way}: writing goes on as the card comes, then a press on ${place} takes the cursor out`, async () => {
          await fresh(ofRun);
          await at('hold'); await at(opens, NAME); await at('to', '#composer'); await type('ab'); await at('go'); await at('opened', 1);
          assert.equal(await at('keys'), 'composer');
          await press(selector);
          assert.deepEqual([await at('keys'), await at('chosen')], ['BODY', selector === '#bar' ? 'file' : null]);
          await type('cd');
          assert.equal(await session.eval("document.getElementById('composer').value"), 'ab', 'nothing more goes into the message');
          await undoKey();
          assert.equal(await at('cards'), 0, '⌘Z is of the Desk again');
        });
      }

      const shiftPress = async selector => { await shift('keyDown'); await press(selector); await shift('keyUp'); };
      for (const [way, ofRun, opens] of ways) await t.test(`${way}: writing goes on as the card comes, then Shift and a press on another card's title takes the cursor out`, async () => {
        await fresh(ofRun);
        await at('hold'); await at(opens, NAME); await at('to', '#composer'); await type('ab'); await at('go'); await at('opened', 1);
        assert.equal(await at('keys'), 'composer');
        await shiftPress('#memo-title');
        assert.deepEqual([await at('selected'), await at('chosen'), await at('keys')], [['file', 'memo'], 'memo', 'BODY']);
        await type('cd');
        assert.equal(await session.eval("document.getElementById('composer').value"), 'ab', 'nothing more goes into the message');
        await undoKey();
        assert.equal(await at('cards'), 0, '⌘Z is of the Desk again');
      });

      await t.test('several cards chosen with the message card among them: the cursor stays in its field, and the next press on the empty Desk takes it out', async () => {
        const come = async () => { await fresh(); await at('hold'); await at('chip', NAME); await at('to', '#composer'); await at('go'); await at('opened', 1); };
        await come();
        await shiftPress('#chat-title');
        assert.deepEqual([await at('selected'), await at('chosen'), await at('keys')], [['chat', 'file'], 'chat', 'composer'], 'its own title');
        await press('#empty');
        assert.deepEqual([await at('selected'), await at('keys')], [[], 'BODY']);
        // Into the field once more, and another file comes late: the same again.
        await come(); await shiftPress('#memo-title'); await at('to', '#composer');
        assert.deepEqual([await at('chosen'), await at('keys')], ['chat', 'composer'], 'into the field again');
        await at('late', '도면.md'); await shiftPress('#memo-title');
        assert.deepEqual([await at('selected'), await at('keys')], [['file', 'memo'], 'BODY']);
        // The memo is in a group with the message card: a press on it chooses both, and the memo is the one in front.
        await come(); await at('group', 'memo', 'chat');
        await shiftPress('#memo-title');
        assert.deepEqual([await at('selected'), await at('chosen'), await at('keys')], [['chat', 'file', 'memo'], 'memo', 'composer']);
        await at('choose', null, { preserveMultiSelection: true });
        assert.deepEqual([await at('selected'), await at('chosen'), await at('keys')], [['chat', 'file', 'memo'], 'file', 'composer'], 'and as they are dragged together');
        await press('#empty');
        assert.deepEqual([await at('selected'), await at('keys')], [[], 'BODY']);
      });

      await t.test('the cursor that was left in the message field stays there for a second file and for the message card itself', async () => {
        await fresh();
        await at('hold'); await at('chip', NAME); await at('to', '#composer'); await at('go'); await at('opened', 1);
        assert.equal(await at('late', '도면.md'), 'opened');
        assert.deepEqual([await at('keys'), await at('chosen')], ['composer', 'file'], 'another file that came late');
        await at('choose', '#chat');
        assert.deepEqual([await at('keys'), await at('chosen')], ['composer', 'chat'], 'its own card');
        await at('late', NAME); await at('to', '.egd-rail-search-input'); await press('#empty');
        assert.equal(await at('keys'), 'search', 'the cursor went on by itself: a field on no card is not touched');
      });

      await t.test('a file shown in a card that is open already does not take the keys either', async () => {
        const stood = [], chosen = [];
        for (const [ofRun, press] of [[false, 'chip'], [false, 'find'], [true, 'chip']]) {
          await fresh(ofRun);
          // The copy being edited here is where an answer's file is shown, when it is that very file.
          await at('link', NAME, null); await at('opened', 1); await type('x');
          await at('hold'); await at(press, ofRun ? NAME : '도면.md'); await at('to', '#composer'); await at('go');
          await at('opened', 1);
          stood.push(await at('keys')); chosen.push(await at('chosen'));
        }
        assert.deepEqual([stood, chosen], [Array(3).fill('composer'), Array(3).fill('file')]);
      });

      // The file's card has its place in the Side Panel already, and so has the conversation. It is asked for, and comes while the person is somewhere (`where`).
      const late = [['its folder', false, 'chip', '도면.md'], ['the search', false, 'find', '도면.md'], ['the copy being edited', true, 'chip', NAME], ['the folder of the Board', false, 'late', '도면.md']];
      const comes = async ([, ofRun, opens, name], mode, ids, where) => {
        await fresh(ofRun);
        await at('link', NAME, null); await at('opened', 1); await type('x');
        await at('panel', mode, ...ids);
        const before = await at('file');
        await at('hold');
        if (opens === 'late') await session.call(of => { void window.desk.late(of).then(status => { window.came = status; }); }, name);
        else await at(opens, name);
        await at('to', where); if (['#composer', '#find-section'].includes(where)) await type('ab');
        await at('go'); await at('came', opens, name);
        assert.equal(await at('file') !== before, name !== NAME, 'its card has the file that was asked for');
      };
      await t.test('the Side Panel in tabs: a file that comes late waits behind its own tab while the person writes in the conversation, and is there when that tab is chosen', async () => {
        for (const way of late) {
          await comes(way, 'tabs', ['file', 'chat'], '#composer');
          assert.deepEqual([await at('inPanel'), await at('keys'), await at('tabs'), await at('cards')], [['chat'], 'composer', 2, 1], way[0]);
          await type('cd');
          assert.equal(await session.eval("document.getElementById('composer').value"), 'abcd', `${way[0]}: what is typed goes on where it began`);
          await at('tab', 'file');
          assert.deepEqual([await at('inPanel'), await session.eval("document.querySelector('.egd-file-card').checkVisibility()")], [['file'], true], way[0]);
        }
      });
      await t.test('the Side Panel in tabs: nobody is writing in another tab, so the tab of the file that came is in front', async () => {
        for (const way of late) for (const where of ['#chip', '.egd-rail-search-input']) {
          await comes(way, 'tabs', ['file', 'chat'], where);
          assert.deepEqual([await at('inPanel'), await at('tabs')], [['file'], 2], `${way[0]}, ${where}`);
        }
        // The message is written on the Desk: nothing there is hidden by the panel's tab.
        await comes(late[0], 'tabs', ['file', 'memo'], '#composer');
        assert.deepEqual([await at('inPanel'), await at('keys')], [['file'], 'composer']);
      });
      await t.test('the Side Panel in tabs: a file that is there already comes with the press itself, also when the cursor stayed in the message field', async () => {
        await comes(late[0], 'tabs', ['file', 'chat'], '#composer');
        assert.deepEqual(await at('inPanel'), ['chat']);
        await at('again', '도면.md');
        assert.deepEqual(await at('inPanel'), ['file'], 'asked for by hand');
      });
      await t.test('the Side Panel stacked: a file that comes late is shown where there is room for both, and waits where it would push the conversation out', async () => {
        await comes(late[0], 'stack', ['file', 'chat'], '#composer');
        assert.deepEqual([await at('inPanel'), await at('keys')], [['file', 'chat'], 'composer']);
        await comes(late[0], 'stack', ['memo', 'chat', 'memo-2', 'file', 'chat'], '#composer');
        assert.deepEqual([await at('inPanel'), await at('keys')], [['chat', 'memo-2', 'file'], 'composer'], 'both among the three shown');
        await comes(late[0], 'stack', ['chat', 'memo', 'memo-2', 'file', 'chat'], '#composer');
        assert.deepEqual([await at('inPanel'), await at('keys')], [['chat', 'memo', 'memo-2'], 'composer'], 'a fourth one');
      });
      await t.test("the tab of the Agent's brief: a file that comes late waits while the person writes in its field for finding a section, and only then", async () => {
        for (const way of late) {
          await comes(way, 'tabs', ['file', 'brief'], '#find-section');
          assert.deepEqual([await at('inPanel'), await at('keys'), await at('tabs'), await at('cards')], [['brief'], 'find-section', 2, 1], way[0]);
          await type('cd');
          assert.equal(await session.eval("document.getElementById('find-section').value"), 'abcd', way[0]);
          await at('tab', 'file'); assert.deepEqual(await at('inPanel'), ['file'], way[0]);
        }
        await comes(late[0], 'tabs', ['file', 'brief'], '#section');
        assert.deepEqual(await at('inPanel'), ['file'], 'on a button of the brief nothing is written');
        await comes(late[0], 'tabs', ['file', 'brief'], '#find-section');
        await at('again', '도면.md'); assert.deepEqual(await at('inPanel'), ['file'], 'asked for by hand');
        // Laid on the Desk as a card, the brief is hidden by no tab of the panel, though it was in one before.
        await comes(late[0], 'tabs', ['brief', 'file', 'brief-out', 'chat'], '#find-section');
        assert.deepEqual([await at('inPanel'), await at('keys')], [['file'], 'find-section'], 'written in on the Desk');
        await comes(late[0], 'stack', ['file', 'brief'], '#find-section');
        assert.deepEqual([await at('inPanel'), await at('keys')], [['file', 'brief'], 'find-section'], 'room for both');
        await comes(late[0], 'stack', ['brief', 'memo', 'memo-2', 'file', 'brief'], '#find-section');
        assert.deepEqual([await at('inPanel'), await at('keys')], [['brief', 'memo', 'memo-2'], 'find-section'], 'a fourth one');
      });

      await t.test('a card that came with the press and could not show its file goes with ⌘Z too', async () => {
        const left = [];
        for (const [, ofRun, press] of ways) {
          await fresh(ofRun);
          await at(press, '지운 파일.md'); await at('failed');
          if (press === 'find') await at('to', '#egd-canvas-viewport'); // the words stay in the search field, to be corrected
          await undoKey();
          left.push(await at('cards'));
        }
        assert.deepEqual(left, [0, 0, 0]);
      });

      await t.test('a line that a Terminal printed still puts the cursor there', async () => {
        await fresh();
        assert.equal(await at('link', NAME, 2), 'opened'); await at('opened', 1);
        assert.deepEqual([await at('keys'), await at('row')], ['editor', '둘째 줄']);
      });
    }, { prefix: 'egdesk-file-open-focus-', timeoutMs: 90000 }); // one Firefox for all of it: on a busy Mac that is half a minute
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return; }
    throw error;
  }
});
