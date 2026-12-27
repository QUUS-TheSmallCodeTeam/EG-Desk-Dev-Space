// A web card is not a Firefox tab: what a page asks, and the keys for a page, must still reach the person and that card.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = path => fs.readFileSync(new URL(`../overlay/${path}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = name => {
  const start = surface.indexOf(`  function ${name}(`);
  assert.ok(start > 0, `${name} is there`);
  return surface.slice(start, surface.indexOf('\n  }\n', start) + 5);
};
const webCard = (id, extra = {}) => ({ id, isConnected: true, hidden: false, classList: { contains: name => name === 'egd-browser-card' }, contains: () => false, _xulBrowser: { id: `${id}-page` }, ...extra });
const desk = cards => ({ getElementById: id => cards.find(card => card.id === id) || null });

test('a page question shows for the web card in use, and moves on with the choice of card', () => {
  const tab = { id: 'hidden-tab' }, one = webCard('one'), two = webCard('two'), told = [];
  const prompts = { tabbrowser: { selectedBrowser: tab, selectedTab: 'tab', tabContainer: 'tabs', documentGlobal: 'window' }, handleEvent: event => told.push(event.type) };
  const state = { activeEntityId: null };
  const { route, sync } = new Function('state', 'document', 'window', `${cut('activeBrowserCard')}${cut('routePermissionPromptsToCards')}${cut('syncBrowserPermissionPrompts')}
    return { route: routePermissionPromptsToCards, sync: syncBrowserPermissionPrompts };`)(state, desk([one, two]), { PopupNotifications: prompts });
  sync();
  assert.deepEqual(told, [], 'nothing to tell before the first web card');
  route(); route();
  assert.equal(prompts.tabbrowser.selectedBrowser, tab, 'no web card in use: Firefox keeps its own');
  for (const card of [one, two]) { state.activeEntityId = card.id; assert.equal(prompts.tabbrowser.selectedBrowser, card._xulBrowser); assert.equal(prompts.tabbrowser.selectedTab, card); }
  sync();
  assert.deepEqual(told, ['TabSelect']);
  for (const name of ['setActiveEntity', 'setSelectedEntities']) assert.equal(cut(name).split('syncBrowserPermissionPrompts();').length - 1, 2, `${name} tells it, with a card and without`);
});

test('the card gives Firefox a place for alert, confirm and the leave question, and for permission questions', () => {
  const start = surface.indexOf('const bodyCapture = el('), made = surface.slice(start, surface.indexOf('const getBrowserStateSnapshot = ', start));
  assert.match(made, /body\.classList\.add\('sidebar-browser-stack'\)/);
  assert.match(made, /promptAnchor = document\.createXULElement\('box'\)/);
  assert.match(made, /xulBrowser\.popupnotificationanchor = promptAnchor/);
});

test('find, print, reload, back and forward act on the web card that has the focus, not on the hidden tab', () => {
  const did = [], bars = [], card = webCard('one', { contains: node => node === 'page' });
  const stack = { append: bar => bars.push(bar) };
  Object.assign(card._xulBrowser, { browsingContext: 'the card page', finder: 'finder', frameLoader: 'loader', closest: () => stack, sendMessageToActor() { throw new Error('a helper only tabs have'); } });
  let listen;
  const element = tag => ({ tag, attributes: {}, kids: [], append(node) { this.kids.push(node); }, setAttribute(name, value) { this.attributes[name] = value; }, remove() {},
    onFindCommand() { did.push('find'); }, onFindAgainCommand(back) { did.push(back ? 'findPrevious' : 'findNext'); } });
  const document = { ...desk([card]), body: {}, documentElement: { append: node => { document.keys = node; } }, activeElement: 'page', createXULElement: element };
  const window = { addEventListener: (type, fn, capture) => { assert.deepEqual([type, capture], ['command', true]); listen = fn; }, PrintUtils: { startPrintWindow: context => did.push(`print ${context}`) } };
  const state = { activeEntityId: 'one' };
  new Function('state', 'document', 'window', 'browserCardControl', `${cut('activeBrowserCard')}${cut('runBrowserCardCommand')}${cut('installBrowserCommands')}installBrowserCommands();`)(state, document, window, (target, command) => did.push(`${target.id} ${command}`));
  const press = id => { let taken = false; listen({ target: { id }, preventDefault() { taken = true; }, stopImmediatePropagation() {} }); return taken; };
  for (const id of ['cmd_print', 'Browser:Reload', 'egd-browser-key-reload', 'egd-browser-key-back', 'egd-browser-key-forward', 'cmd_find', 'cmd_findAgain', 'cmd_findPrevious']) assert.equal(press(id), true, id);
  assert.deepEqual(did, ['print the card page', 'one reload', 'one reload', 'one back', 'one forward', 'find', 'findNext', 'findPrevious']);
  assert.equal(bars.length, 1, 'one find line for the card');
  assert.equal(bars[0].browser.finder, 'finder');
  assert.equal(bars[0].browser.frameLoader, null);
  bars[0].browser.sendMessageToActor();
  assert.deepEqual(document.keys.kids.map(key => [key.attributes.key, key.attributes.modifiers]), [['r', 'accel'], ['[', 'accel'], [']', 'accel']]);
  assert.equal(press('cmd_quitApplication'), false);
  document.activeElement = 'chat';
  assert.equal(press('cmd_print'), false, 'the focus is elsewhere');
  document.activeElement = 'page'; state.activeEntityId = null;
  assert.equal(press('cmd_print'), false, 'no web card in use');
});

test('closing a web card over unsaved words asks first, and only a person is asked', async () => {
  const run = async ({ person = true, unsaved = true, leave = true }) => {
    let asked = 0, closed = 0, here = person;
    const card = { id: 'one', dataset: { deskWindowKind: 'browser' }, _xulBrowser: { hasBeforeUnload: unsaved, asyncPermitUnload: async () => { asked += 1; return { permitUnload: leave }; } } };
    const close = cut('closeCanvasCard');
    const until = close.slice(0, close.indexOf('    card._egdClosed = true;'));
    const { guard, closeCard } = new Function('reopenPerson', 'boardNotice', 'ErrorText', 'done', `${cut('guardUnsavedBrowserPage')}${until} card._egdClosed = true; done(); return true; }\nreturn { guard: guardUnsavedBrowserPage, closeCard: closeCanvasCard };`)(
      () => here, message => assert.fail(message), { extractErrorText: String }, () => { closed += 1; });
    guard(card);
    const result = closeCard(card);
    here = false; // the press or key is over before the question is answered
    await result;
    return [asked, closed];
  };
  assert.deepEqual(await run({ leave: false }), [1, 0], 'stay keeps the card');
  assert.deepEqual(await run({ leave: true }), [1, 1]);
  assert.deepEqual(await run({ unsaved: false }), [0, 1], 'nothing unsaved: closes at once');
  assert.deepEqual(await run({ person: false }), [0, 1], 'an Agent or a board change does not wait for an answer');
});

test('a file received from a web card shows the list with its folder button under that card', () => {
  const place = { place: 'under the address line' }, card = webCard('one', { _xulBrowser: { popupnotificationanchor: place } });
  const window = { DownloadsButton: { hiddenButton: 'none', getAnchor() { return this.hiddenButton; } } }, state = { activeEntityId: 'one' };
  const route = new Function('state', 'document', 'window', `${cut('activeBrowserCard')}${cut('routeDownloadsPanelToCards')}return routeDownloadsPanelToCards;`)(state, desk([card]), window);
  route(); route();
  assert.equal(window.DownloadsButton.getAnchor(), place);
  state.activeEntityId = null;
  assert.equal(window.DownloadsButton.getAnchor(), 'none', 'no web card in use: Firefox keeps its own');
});

test('words typed before are not offered on a page: Firefox keeps them without telling one account from another', () => {
  const start = surface.indexOf('const bodyCapture = el('), made = surface.slice(start, surface.indexOf('const getBrowserStateSnapshot = ', start));
  assert.ok(made.includes("createXULElement('browser')"));
  assert.doesNotMatch(made, /setAttribute\('autocompletepopup'/);
});

test('a press on the card gives the keys to the question of its page, and a folded card opens to ask before it closes', async () => {
  const start = surface.indexOf('    const focusPageQuestion = '), wired = surface.slice(start, surface.indexOf("    bodyCapture.addEventListener('wheel'", start));
  assert.ok(start > 0, 'the press is wired');
  const did = [], on = {};
  const part = name => ({ addEventListener: (type, fn) => { on[`${name} ${type}`] = fn; } });
  let asking = true;
  new Function('xulBrowser', 'bodyCapture', 'header', 'deskWindow', wired)({ hasAttribute: () => asking, tabDialogBox: { focus: () => did.push('question') } },
    part('body'), part('head'), { startPanIfNeeded: () => false, focus: () => did.push('card') });
  const press = control => ({ target: { closest: () => control }, preventDefault() {}, stopPropagation() {} });
  on['body mousedown'](press(null)); on['head click'](press(null)); on['head click'](press('a button'));
  assert.deepEqual(did.splice(0), ['card', 'question', 'question'], 'a button of the head keeps its own work');
  asking = false; on['body mousedown'](press(null)); on['head click'](press(null));
  assert.deepEqual(did.splice(0), ['card'], 'no question: as before');
  const card = { _xulBrowser: { hasBeforeUnload: true, asyncPermitUnload: async () => { did.push('ask'); return { permitUnload: false }; } }, _deskWindowShell: { setCollapsed: folded => did.push(folded ? 'fold' : 'open') } };
  new Function('reopenPerson', `${cut('guardUnsavedBrowserPage')}return guardUnsavedBrowserPage;`)(() => true)(card);
  assert.equal(await card._beforeClose(), false);
  assert.deepEqual(did, ['open', 'ask']);
});

test('a question on a folded card or outside the view shows the waiting mark, which leads to the card and goes with the question', async () => {
  const start = surface.indexOf('  const pageAsks = '), code = start > 0 ? surface.slice(start, surface.indexOf('  // Firefox gives the focus to every question', start)) : '';
  assert.ok(code, 'the mark is there');
  const node = (tag, attrs = {}, ...kids) => ({ tag, attrs, kids, append(kid) { kid.remove = () => { this.kids = this.kids.filter(one => one !== kid); }; this.kids.push(kid); },
    querySelector(name) { return this.kids.find(kid => `.${kid.attrs.class}` === name) || null; }, words() { return this.kids.map(kid => kid.words?.() ?? kid).join(''); } });
  let drawn = 0;
  const { note, sync, asks } = new Function('el', 'state', `${code}; return { note: notePageQuestion, sync: syncPageAsks, asks: pageAsks };`)(node, { refreshCanvasEdgeDots: () => { drawn += 1; } });
  const did = [], tile = node('div');
  let folded = true;
  const card = { querySelector: () => (folded ? tile : null), _deskWindowShell: { setCollapsed: value => did.push(value) } };
  assert.equal(asks(card), false);
  note(card, 1); note(card, 1);
  assert.equal(tile.kids.length, 1, 'one mark for any number of questions');
  assert.equal(tile.kids[0].words(), '답변 대기');
  tile.kids[0].attrs.onclick({ stopPropagation() {} });
  assert.deepEqual(did, [false], 'the mark opens the card');
  note(card, -1); assert.equal(tile.kids.length, 1);
  note(card, -1); assert.deepEqual([tile.kids.length, asks(card), drawn], [0, false, 4], 'answered: nothing is left');
  folded = false; note(card, 1); folded = true; sync(card);
  assert.equal(tile.kids.length, 1, 'folded while it asks');
  assert.match(cut('syncCardMinimizedTile'), /_pageQuestions\) queueMicrotask\(\(\) => syncPageAsks\(card\)\)/);
  const dots = surface.slice(surface.indexOf('const renderEdgeDots = '), surface.indexOf('function scheduleEdgeDots'));
  assert.match(dots, /if \(node\.dataset\.pageAsks\) card\._deskWindowShell\?\.setCollapsed\?\.\(false\);\n\s*moveCameraToMinimapNode\(card\);/);
  assert.match(dots, /sets\.briefingIds = \[\.\.\.sets\.briefingIds, \.\.\.cards\.filter\(pageAsks\)/, 'many cards on one side do not swallow it');
  assert.match(dots, /else if \(node\.dataset\.pageAsks\) \{ delete node\.dataset\.pageAsks;/);
});

test('찾기: the find line has the face of the desk, not that of the page under it, and its field a whole ring', () => {
  const css = read('CSS/eg-desk-surface.uc.css'), polish = css.slice(css.indexOf('EGD-DESIGN-V9-R1222-POLISH-BEGIN'), css.indexOf('EGD-DESIGN-V9-R1222-POLISH-END'));
  const line = polish.match(/^:root\.egd-design-virtual \.egd-browser-card \*\|findbar \{([^}]*)\}/m)?.[1] || '';
  // The names Firefox's own findbar.css reads. The ink it sets itself, and it is laid over this sheet: without !important it wins.
  for (const part of ['--toolbar-background-color: var(--egd-surface-elevated);', '--toolbarbutton-icon-fill: var(--egd-on-surface);', ' color: var(--egd-on-surface) !important;'])
    assert.ok(line.includes(part), part);
  assert.match(polish, /^:root\.egd-design-virtual \.egd-browser-card \*\|findbar \*\|\*\.findbar-container \{ overflow: visible !important; \}$/m);
});
