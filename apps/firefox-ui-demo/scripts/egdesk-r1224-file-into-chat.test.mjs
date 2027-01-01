// A Finder file opens on the bare Desk or attaches to the conversation under the pointer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startsLikePicture } from '../overlay/resources/EGDeskChatPicture.sys.mjs';
import { withoutPictures } from '../overlay/resources/EGDeskChatState.sys.mjs';
import { createEGDeskNativeFilePickers } from '../overlay/resources/EGDeskFileView.sys.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('    let fileDropChat = null;');
const apart = source.slice(source.indexOf('  async function picturesApart('), source.indexOf('  // items: [{ name, path?'));
const code = `${apart}\n${source.slice(start, source.indexOf('    const FILE_DRAG_EVENTS', start))}`;
const PNG = '\x89PNG\r\n\x1a\n';
// In Firefox: what the rest of the desk gives this code.
const inFirefox = `const ChatState = { withoutPictures: ${withoutPictures} }, ChromeUtils = { importESModule: () => ({ startsLikePicture: ${startsLikePicture} }) }, settled = () => new Promise(resolve => setTimeout(resolve, 150));`;

// The code of the desk that finds a conversation by its place alone, as a card held in the hand still does.
const finder = source.slice(source.indexOf('  function findSurfaceChatDropTarget('), source.indexOf('  // ============ Wave 3 & Wave 4 Spatial Surface Wiring'));

const scopedOpen = ['localPathInsideRoot', 'findConnectedFileCardForPath', 'revealExistingFileCard', 'openRailSearchFile'].map(name => {
  const i = source.indexOf(`  function ${name}(`), j = source.indexOf('\n  }\n', i);
  assert.ok(i >= 0 && j > i, name);
  return source.slice(i, j + 4);
}).join('\n');

function desk({ composer = true, room = { id: 'room-1' }, cards = [], project = 'outside' } = {}) {
  const calls = [], marks = [], starts = {}, clock = { at: 1000 };
  class nsIFile { constructor(path, folder = false, words = '글') { starts[path] = words; Object.assign(this, { path, leafName: path.split('/').pop(), fileSize: 12, isFile: () => !folder, exists: () => true, isSymlink: () => false, isSpecial: () => false }); } }
  const input = { getClientRects: () => [{}], closest: () => ({ querySelector: () => ({ dataset: { threadId: 'room-1' } }) }) };
  const chat = { closest: q => (q.includes('.egd-chat-card') ? chat : null), querySelectorAll: () => (composer ? [input] : []) };
  const canvasViewport = { id: 'egd-canvas-viewport' }, canvasLayer = { id: 'egd-canvas-layer' };
  const board = { classList: { contains: name => name === 'egd-board-region' } };
  const point = x => {
    if (x < 100) return chat;
    if (x === 350) return canvasViewport;
    if (x === 400) return canvasLayer;
    if (x === 450) return board;
    return { localName: x > 500 ? 'browser' : 'div', closest: () => null };
  };
  const railSearch = { query: '기존 검색어' };
  const deps = { canvasViewport, canvasLayer, Ci: { nsIFile }, state: { railSearch, codex: {}, codexBridge: { addInputSources: (id, items) => calls.push([id, ...items.map(item => [item.kind, item.label, item.sourceRef.path, item.size])]) } },
    performance: { now: () => clock.at }, boardDoneNotice: text => calls.push(['for a while', text]),
    openBoardProjectFileAt: (location, options) => { calls.push(['board', location, options]); return { status: project }; },
    focusCanvasCard: card => calls.push(['focus', card.id]),
    document: { elementFromPoint: point, querySelectorAll: () => cards }, findCanvasChatDropTarget: ({ clientX }) => (clientX < 100 ? chat : null), getCodexThreadById: (_codex, id) => (id === room?.id ? room : null),
    setCanvasChatDropHighlight: (_prev, next) => { marks.push(!!next); return next; }, chatBindingNonce: () => 'n', boardNotice: text => calls.push(text),
    grantPickedChatFiles: (id, items) => calls.push(`granted ${id} ${items.length}`), focusChatComposerSafely: () => calls.push('focus'),
    ChatState: { withoutPictures }, ChromeUtils: { importESModule: () => ({ startsLikePicture }) }, File: { createFromNsIFile: file => `blob of ${file.path}` },
    IOUtils: { read: async path => { if (starts[path] === null) throw new Error('unreadable'); return Uint8Array.from(Buffer.from(starts[path], 'latin1')).slice(0, 16); } },
    attachChatPictures: async (id, items) => calls.push(['pictures', id, ...items.map(item => [item.name, item.path, item.blob()])]) };
  const drag = new Function(...Object.keys(deps), `${scopedOpen}\n${code}\nreturn onFileDrag;`)(...Object.values(deps));
  const send = (type, x, files, types = ['Files'], { target = point(x), source = null } = {}) => {
    let taken = false, stopped = false;
    const dataTransfer = { types, mozSourceNode: source, mozItemCount: files.length, mozGetDataAt: (flavor, i) => {
      assert.equal(type, 'drop'); assert.equal(flavor, 'application/x-moz-file'); return files[i];
    } };
    drag({ type, target, clientX: x, clientY: 1, relatedTarget: null, preventDefault() { taken = true; }, stopPropagation() { stopped = true; }, dataTransfer });
    assert.equal(stopped, taken);
    assert.equal(dataTransfer.dropEffect, taken ? 'copy' : undefined);
    return taken;
  };
  const settled = () => new Promise(resolve => setTimeout(resolve));
  return { calls, marks, send, settled, nsIFile, clock, railSearch };
}

test('files let go over a conversation are attached to it like chosen ones, and the keys go to its composer', async () => {
  const w = desk(), files = [new w.nsIFile('/tmp/견적서.pdf'), new w.nsIFile('/tmp/일정.csv')];
  assert.equal(w.send('dragover', 10, files), true);
  assert.equal(w.send('dragover', 200, files), false, 'beside it the file is not taken');
  assert.equal(w.send('dragover', 10, files), true);
  assert.equal(w.send('drop', 10, files), true);
  assert.deepEqual(w.marks, [true, false, true, false], 'the conversation that will take it is marked, and the mark goes with the drop');
  await w.settled();
  assert.deepEqual(w.calls, ['granted room-1 2', ['room-1', ['file', '견적서.pdf', '/tmp/견적서.pdf', 12], ['file', '일정.csv', '/tmp/일정.csv', 12]], 'focus']);
});

test('a photo let go over a conversation goes on as a picture and the rest as files, by what is in them and not by their names', async () => {
  const w = desk({ room: { id: 'room-1', inputSources: Array.from({ length: 15 }, (_, i) => ({ sourceRef: { viewId: `card-${i}` } })).concat({ kind: 'picture', sourceRef: {} }, { kind: 'picture', sourceRef: {} }) } });
  const files = [new w.nsIFile('/tmp/현장.png', false, PNG), new w.nsIFile('/tmp/일정.csv'), new w.nsIFile('/tmp/이름만.png', false, '%PDF-1.7'), new w.nsIFile('/tmp/사진', false, '\xff\xd8\xff\xe0')];
  assert.equal(w.send('drop', 10, files), true);
  await w.settled();
  assert.deepEqual(w.calls, ['한 요청에는 최대 16개 자료를 첨부할 수 있습니다. 놓은 파일 가운데 1개는 붙이지 않았습니다.', 'granted room-1 1', ['room-1', ['file', '일정.csv', '/tmp/일정.csv', 12]], 'focus',
    ['pictures', 'room-1', ['현장.png', '/tmp/현장.png', 'blob of /tmp/현장.png'], ['사진', '/tmp/사진', 'blob of /tmp/사진']]], 'pictures take none of the sixteen places');
  const only = desk(); only.send('drop', 10, [new only.nsIFile('/tmp/a.webp', false, 'RIFF1234WEBPVP8 '), new only.nsIFile('/tmp/closed.png', false, null)]); await only.settled();
  assert.deepEqual(only.calls.map(call => (Array.isArray(call) ? call.flat().slice(0, 3) : call)), ['granted room-1 1', ['room-1', 'file', 'closed.png'], 'focus', ['pictures', 'room-1', 'a.webp']]);
});

test('one Finder file on the empty Desk goes only to the scoped file opener, even after crossing a chat', async () => {
  const w = desk({ project: 'opened' }), file = new w.nsIFile('/work/사진.png', false, PNG);
  assert.equal(w.send('dragover', 10, [file]), true);
  assert.equal(w.send('dragenter', 350, [file]), true);
  w.clock.at += 500;
  assert.equal(w.send('dragover', 350, [file]), true);
  assert.deepEqual(w.calls, []);
  assert.deepEqual(w.marks, [true, false, false]);
  for (const x of [350, 400, 450]) assert.equal(w.send('drop', x, [file]), true);
  await w.settled();
  assert.deepEqual(w.calls, Array(3).fill(['board', { label: file.leafName, path: file.path }, { allowPicker: false, quiet: true, focus: false }]));
  assert.equal(w.railSearch.query, '기존 검색어');
});

test('the dropped file reuses a live folder, and an unrelated folder stays closed', async () => {
  const opened = [];
  const w = desk({ cards: [{ id: 'folder', isConnected: true, _fileConnectedRoot: { displayPath: '/work' },
    _fileView: { snapshot: () => ({ rootId: 'root' }), openAt: async (location, options) => { opened.push([location, options]); return true; } } }] });
  w.send('drop', 400, [new w.nsIFile('/work/일정.csv')]);
  await w.settled();
  assert.deepEqual(opened, [[{ path: '/work/일정.csv' }, { focus: false }]]);
  assert.deepEqual(w.calls, [['focus', 'folder']]);
  assert.equal(w.railSearch.query, '기존 검색어');
  w.send('drop', 400, [new w.nsIFile('/work-other/private.txt')]);
  await w.settled();
  assert.equal(opened.length, 1);
  assert.equal(w.calls.length, 3);
  assert.deepEqual(w.calls[1], ['board', { path: '/work-other/private.txt', label: 'private.txt' }, { allowPicker: false, quiet: true, focus: false }]);
  assert.match(w.calls[2], /연결된 폴더 밖/);
  assert.doesNotMatch(w.calls[2], /work-other|private/);
});

test('empty Desk refuses multiple items, folders, links, special files and unreadable drops without showing the path', async () => {
  const w = desk(), path = '/outside/private/name', file = () => new w.nsIFile(path);
  const bad = [
    [file(), file()], [file(), null], [new w.nsIFile(path, true)], [{ path }], [],
    [Object.assign(file(), { isSymlink: () => true })], [Object.assign(file(), { isSpecial: () => true })],
    [Object.assign(file(), { exists: () => false })], [Object.assign(file(), { isFile: () => { throw new Error(path); } })],
  ];
  for (const items of bad) assert.equal(w.send('drop', 400, items), true);
  await w.settled();
  assert.equal(w.calls.length, bad.length);
  assert.match(w.calls[0], /하나씩/);
  for (const message of w.calls) { assert.match(message, /파일/); assert.doesNotMatch(message, /private|name/); }
});

test('web pages, covered Desk, in-page drags and text never become Desk files', () => {
  const w = desk(), files = [new w.nsIFile('/work/a.txt')];
  for (const type of ['dragover', 'drop']) {
    for (const x of [200, 600]) assert.equal(w.send(type, x, files), false);
    assert.equal(w.send(type, 400, files, ['Files'], { target: { localName: 'browser' } }), false);
    assert.equal(w.send(type, 400, files, ['Files'], { source: {} }), false);
    assert.equal(w.send(type, 400, files, ['text/uri-list']), false);
  }
  assert.deepEqual(w.calls, []);
});

test('files held still over a non-chat card are not taken, and the person is told once where they go', () => {
  const told = [['for a while', '파일은 열린 대화 위에 놓으면 첨부됩니다.']];
  const hold = (w, spots, step = 100) => { for (const x of spots) { assert.equal(w.send('dragover', x, [], ['Files']), x < 100); w.clock.at += step; } };
  const w = desk(); hold(w, [200, 201, 203]); assert.deepEqual(w.calls, [], 'passing by');
  hold(w, [204, 203, 204, 205, 204, 203, 300, 300, 300, 300, 300, 300, 300]); assert.deepEqual(w.calls, told, 'once, however long and wherever it is held');
  w.send('dragleave', 300, []); hold(w, [300, 300, 300, 300, 300, 300, 300]); assert.deepEqual(w.calls, [...told, ...told], 'brought again');
  for (const [spots, why] of [[Array.from({ length: 20 }, (_, i) => 120 + i * 15), 'on its way'], [Array(20).fill(50), 'over a conversation'], [Array(20).fill(600), 'over a web page, which may take it itself']]) { const other = desk(); hold(other, spots); assert.deepEqual(other.calls, [], why); }
  const words = desk(); for (let i = 0; i < 20; i += 1) { words.send('dragover', 200, [], ['text/plain']); words.clock.at += 100; } assert.deepEqual(words.calls, []);
});

test('Firefox itself: a drag that carries a real file is taken, with its name, place and size', { timeout: 120000 }, async t => {
  try {
    await withHeadlessGecko(async session => {
      await session.send('Marionette:SetContext', { value: 'chrome' });
      const { value } = await session.send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [], script: `const done = arguments[arguments.length - 1];
        (async () => {
          const file = Services.dirsvc.get('ProfD', Ci.nsIFile).clone(); file.append('sample.txt'); await IOUtils.writeUTF8(file.path, 'sample');
          const photo = Services.dirsvc.get('ProfD', Ci.nsIFile).clone(); photo.append('현장.png'); await IOUtils.write(photo.path, Uint8Array.from(${JSON.stringify([...Buffer.from(PNG, 'latin1'), 1, 2, 3])}));
          ${inFirefox}
          const pictures = [], attachChatPictures = async (_id, items) => { for (const item of items) pictures.push([item.name, item.path === photo.path, (await item.blob()).size]); };
          const added = [], chat = document.documentElement.appendChild(document.createElementNS('http://www.w3.org/1999/xhtml', 'div')); chat.className = 'egd-chat-card'; chat.style.cssText = 'position:fixed;inset:0;z-index:99999';
          chat.appendChild(document.importNode(new DOMParser().parseFromString('<div class="egd-codex-footer"><div data-testid="chat-attachments" data-thread-id="room-1"></div><textarea class="egd-codex-input"></textarea></div>', 'text/html').body.firstElementChild, true));
          const state = { codexBridge: { addInputSources: (_id, items) => added.push(...items) } }, findCanvasChatDropTarget = () => chat, getCodexThreadById = () => ({}),
            setCanvasChatDropHighlight = (_prev, next) => next, chatBindingNonce = () => 'n', boardNotice = () => {}, grantPickedChatFiles = () => {}, focusChatComposerSafely = () => {};
          ${code}
          const took = [file, photo].flatMap(one => { const data = new DataTransfer(); data.mozSetDataAt('application/x-moz-file', one, 0); return ['dragover', 'drop'].map(type => { const ev = new DragEvent(type, { bubbles: true, cancelable: true, clientX: 60, clientY: 60, dataTransfer: data }); window.addEventListener(type, onFileDrag, { capture: true, once: true }); document.documentElement.dispatchEvent(ev); return ev.defaultPrevented; }); }); chat.remove();
          await settled();
          done({ took, pictures, same: added.length === 1 && added[0].label === 'sample.txt' && added[0].sourceRef.path === file.path && added[0].size === file.fileSize });
        })().catch(error => done(String(error)));` });
      assert.deepEqual(value, { took: [true, true, true, true], pictures: [['현장.png', true, PNG.length + 3]], same: true });
    }, { prefix: 'file-into-chat-', timeoutMs: 60000 });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});

test('a folder is said to be left out; anything that is not a file, and a conversation with no composer, take nothing', async () => {
  const w = desk();
  w.send('drop', 10, [new w.nsIFile('/tmp/자료', true)]);
  await w.settled();
  assert.deepEqual(w.calls, ['폴더는 대화에 첨부할 수 없습니다. 폴더 안의 파일을 놓아 주세요.']);
  assert.equal(w.send('drop', 10, [], ['text/plain']), false);
  for (const other of [desk({ composer: false }), desk({ room: null })]) {
    assert.equal(other.send('drop', 10, [new other.nsIFile('/tmp/a.txt')]), false);
    await other.settled();
    assert.deepEqual(other.calls, []);
  }
});

test('Firefox itself: Finder drops reach only the visible chat or the bare Desk', { timeout: 120000 }, async t => {
  try {
    await withHeadlessGecko(async session => {
      await session.send('Marionette:SetContext', { value: 'chrome' });
      const { value } = await session.send('WebDriver:ExecuteAsyncScript', { sandbox: 'system', args: [], script: `const done = arguments[arguments.length - 1];
        (async () => {
          const file = Services.dirsvc.get('ProfD', Ci.nsIFile).clone(); file.append('sample.txt'); await IOUtils.writeUTF8(file.path, 'sample');
          const photo = Services.dirsvc.get('ProfD', Ci.nsIFile).clone(); photo.append('현장.png'); await IOUtils.write(photo.path, Uint8Array.from(${JSON.stringify([...Buffer.from(PNG, 'latin1'), 1, 2, 3])}));
          ${inFirefox}
          const attachChatPictures = async id => added.push(id + ' picture');
          let canvasViewport, canvasLayer;
          const openRailSearchFile = (item, options) => added.push(options.closeSearch === false && [file, photo].some(one => one.path === item.path && one.leafName === item.name) ? item.name : 'wrong file');
          const make = markup => document.importNode(new DOMParser().parseFromString(markup, 'text/html').body.firstElementChild, true);
          const room = (id, cls, style, more = '') => '<div ' + (cls ? 'class="' + cls + '"' : 'id="egd-hud"') + ' style="' + style + '" ' + more + '><div class="egd-codex-footer"><div data-testid="chat-attachments" data-thread-id="' + id + '"></div><textarea class="egd-codex-input"></textarea></div></div>';
          const card = (id, z, more) => room(id, 'egd-canvas-card egd-chat-card', 'position:absolute;left:0;top:0;width:200px;height:200px;background:#fff;z-index:' + z, more);
          const over = (tag, cls) => '<' + tag + ' class="egd-canvas-card ' + cls + '" style="position:absolute;left:0;top:0;width:200px;height:200px;background:#eee;z-index:9">page</' + tag + '>';
          let added = [], mark = null;
          const state = { codex: {}, codexBridge: { addInputSources: id => added.push(id) } }, getCodexThreadById = (_codex, id) => ({ id }), setCanvasChatDropHighlight = (_prev, next) => { if (next) mark = next.id || next.className; return next; },
            chatBindingNonce = () => 'n', boardNotice = () => {}, grantPickedChatFiles = () => {}, focusChatComposerSafely = () => {};
          ${finder}
          const findCanvasChatDropTarget = at => findSurfaceChatDropTarget({ ...at, skipCollapsed: true });
          ${code}
          const drop = async (...parts) => {
            const desk = document.documentElement.appendChild(make('<div style="position:fixed;inset:0;z-index:99999"></div>')); for (const part of parts) desk.appendChild(make(part));
            canvasViewport = desk.querySelector('#egd-canvas-viewport'); added = []; mark = null;
            const took = [file, photo].flatMap(one => { const data = new DataTransfer(); data.mozSetDataAt('application/x-moz-file', one, 0); return ['dragover', 'drop'].map(type => { const ev = new DragEvent(type, { bubbles: true, cancelable: true, clientX: 60, clientY: 150, dataTransfer: data }); window.addEventListener(type, onFileDrag, { capture: true, once: true }); (document.elementFromPoint(60, 150) || desk).dispatchEvent(ev); return ev.defaultPrevented; }); });
            await settled(); desk.remove(); return [added.join(), [...new Set(took)].join(), mark];
          };
          const dock = inside => '<div id="egd-side-dock" style="position:absolute;left:0;top:0;width:200px;height:200px;z-index:20">' + inside + '</div>', pane = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane', fill = 'position:absolute;inset:0;background:#fff';
          const panel = inside => '<div id="egd-hud" style="position:absolute;left:0;top:0;width:200px;height:200px;background:#fff;z-index:30">' + inside + '</div>';
          const bare = '<div id="egd-canvas-viewport" style="' + fill + '"></div>';
          done({ bare: await drop(bare), alone: await drop(card('a', 1)), web: await drop(bare, card('a', 1), over('div', 'egd-browser-card')), memo: await drop(bare, card('a', 1), over('div', 'egd-memo-card')),
            hiddenByLargeView: await drop('<div><style>.egd-chat-card { visibility: hidden }</style></div>', card('a', 1), over('div', 'egd-browser-card').replace('left:0', 'left:100px')),
            raised: await drop(card('a', 8), card('b', 2)), panel: await drop(card('a', 1), room('p', '', 'position:absolute;left:0;top:0;width:200px;height:200px;background:#fff;z-index:30')),
            virtual: await drop(panel('<div hidden>' + room('p', 'at', '') + '</div><div>' + '<textarea></textarea>' + '</div>')), back: await drop(panel('<div>' + room('p', 'at', '') + '</div><div hidden></div>')),
            tab: await drop(dock(room('a', pane, fill, 'hidden') + room('b', pane, fill))), folded: await drop(card('a', 1).replace('egd-chat-card', 'egd-chat-card egd-card-collapsed')) });
        })().catch(error => done(String(error) + error.stack));` });
      const card = 'egd-canvas-card egd-chat-card', none = ['', 'false', null];
      const both = room => `${room},${room} picture`; // the file and the photo, both where the mark was
      assert.deepEqual(value, { bare: ['sample.txt,현장.png', 'true', null], alone: [both('a'), 'true', card], web: none, memo: none, hiddenByLargeView: none, raised: [both('a'), 'true', card], panel: [both('p'), 'true', 'egd-hud'], virtual: none, back: [both('p'), 'true', 'egd-hud'], tab: [both('b'), 'true', 'egd-side-dock'], folded: none });
    }, { prefix: 'file-under-hand-', timeoutMs: 60000 });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; t.skip(reason); }
});

test('while the conversation is still reading its attachments a dropped file is refused in words, not swallowed', async () => {
  const w = desk({ room: { id: 'room-1', preparingInput: true } }), said = ['첨부를 준비하는 중이라 놓은 파일을 붙이지 않았습니다. 잠시 뒤 다시 놓아 주세요.'];
  assert.equal(w.send('drop', 10, [new w.nsIFile('/tmp/a.txt')]), true, 'and it does not go anywhere else either');
  await w.settled();
  assert.deepEqual(w.calls, said);
  // Also when that begins just as the files are being looked at.
  const room = { id: 'room-1' }, late = desk({ room });
  late.send('drop', 10, [new late.nsIFile('/tmp/a.txt')]); room.preparingInput = true; await late.settled();
  assert.deepEqual(late.calls, said);
});

test('as many files as one message takes are attached, and the number left out is said', async () => {
  const w = desk({ room: { id: 'room-1', inputSources: [{ sourceRef: { path: '/tmp/0.txt' } }, { sourceRef: { viewId: 'memo' } }] } });
  w.send('drop', 10, Array.from({ length: 20 }, (_, i) => new w.nsIFile(`/tmp/${i}.txt`)));
  await w.settled();
  assert.equal(w.calls[0], '한 요청에는 최대 16개 자료를 첨부할 수 있습니다. 놓은 파일 가운데 5개는 붙이지 않았습니다.');
  assert.equal(w.calls[1], 'granted room-1 15', 'the one attached already takes no new place');
  assert.match(source, /if \(sources\.length > 16\) throw new Error\('한 요청에는 최대 16개 자료를/);
});

test('twenty files let go together ask the helper for one channel, and each is granted', async () => {
  let open = 0, expired = false;
  const service = { openPickerChannel: async () => { open += 1; if (open > 16) throw Object.assign(new Error('limit'), { code: 'PICKER_LIMIT' }); return { token: `t${open}`, expiresAt: Date.now() + 60000 }; },
    beginPicker: async (_purpose, { headers }) => { if (expired && headers['X-EGDesk-Picker-Channel'] === 't1') throw Object.assign(new Error('expired'), { code: 'PICKER_CHANNEL_EXPIRED' }); return { requestId: 'r' }; }, completePicker: async () => ({ selectionId: 'ok' }) };
  const pickers = createEGDeskNativeFilePickers({ service }), all = () => Promise.all(Array.from({ length: 20 }, (_, i) => pickers.grantChatFile({ absolutePath: `/tmp/${i}`, clientThreadId: 'room-1', attachmentId: `${i}` }).catch(error => error.code)));
  assert.deepEqual(await all(), Array(20).fill('ok')); assert.equal(open, 1);
  expired = true;
  assert.deepEqual(await all(), Array(20).fill('ok')); assert.equal(open, 2, 'the channel that ran out is replaced once, for all of them');
});
