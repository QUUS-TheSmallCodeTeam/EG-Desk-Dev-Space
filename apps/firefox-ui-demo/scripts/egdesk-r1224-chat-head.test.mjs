// The head of a conversation: at rest its name and the faces, in the hand its tools, and nothing moves between the two.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
const helpers = cut('  // Where a panel opened from the head stands', '  function buildCodexThreadKindBadge(thread) {');
const icon = '<svg class="egd-ui-icon" viewBox="0 0 24 24"></svg>';
const frame = `<div class="egd-chat-card-head"><div class="egd-chat-card-header"><div class="egd-chat-card-title-group"><span class="egd-window-grip">${icon}</span><div class="egd-chat-card-title">x</div></div>
  <span class="egd-desk-window-board" hidden></span><button class="egd-desk-window-board-menu" data-owned="none">b</button><div class="egd-chat-card-actions"><button class="egd-chat-card-action egd-proc-toolbar">p</button></div></div></div>`;
const tail = `<button class="egd-codex-engine-chip" aria-expanded="false">Codex</button><button class="egd-usage-meter egd-usage-ok">10%</button>
  <button class="egd-codex-conversation-menu-trigger" aria-expanded="false">${icon}</button><button class="egd-codex-conversation-close">${icon}</button>`;
const group = `<div class="egd-codex-thread-active-head"><button class="egd-codex-conversation-back">${icon}</button>
  <div class="egd-codex-thread-members-row"><div class="egd-codex-thread-members"><span class="egd-codex-thread-member" id="me"><span class="egd-codex-thread-member-name">나</span><span class="egd-codex-thread-member-role-static">소유자</span></span>
  <button class="egd-codex-thread-member egd-codex-thread-member-clickable" id="agent"><span class="egd-codex-thread-member-face-wrap"><span class="egd-codex-message-avatar egd-codex-thread-member-face">C</span></span><span class="egd-codex-thread-member-name">Codex</span><span class="egd-codex-thread-member-role">멤버</span></button></div>
  <button class="egd-codex-thread-invite-trigger">초대</button></div>
  <div class="egd-codex-thread-active-title">납품 준비<span class="egd-codex-thread-kind egd-codex-thread-kind-group">보드 스레드</span><span class="egd-codex-session-badge egd-codex-session-badge-stateless">일회성</span></div>${tail}</div>`;
const dm = `<div class="egd-codex-conversation-hud-head" data-kind="dm"><button class="egd-codex-conversation-back">${icon}</button><div class="egd-codex-conversation-hud-center">
  <span class="egd-codex-conversation-recipient egd-codex-head-face"><span class="egd-codex-message-avatar egd-codex-head-face-mark">C</span><span class="egd-codex-head-face-name">Codex</span></span>
  <h2 class="egd-codex-conversation-hud-title">견적 두 개 비교해 줘</h2><div class="egd-codex-conversation-hud-badges"><span class="egd-codex-thread-kind egd-codex-thread-kind-dm">Agent DM</span><span class="egd-codex-session-badge egd-codex-session-badge-resumed">이어감</span></div></div>${tail}</div>`;
const card = (id, left, head) => `<div id="${id}" class="egd-canvas-card egd-desk-window egd-chat-card" style="position:absolute;left:${left}px;top:100px;width:420px;height:400px">${frame}<div class="egd-chat-card-body"><div class="egd-codex-conversation-pane">${head}<div class="egd-codex-messages"></div></div></div></div>`;
const page = `<!doctype html><html class="egd-design-virtual" data-egd-edge-context-bar="1" data-egd-card-chrome-layer="1" data-egd-chat-header-single-line="1"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html{margin:0;height:100%}#egd-canvas-layer{position:absolute;inset:0}</style></head><body><div id="egd-canvas-layer">${card('room', 40, group)}${card('dm', 520, dm)}</div>
<div id="egd-side-dock">${card('panel', 960, group.replaceAll('id="', 'id="panel-')).replace('egd-chat-card"', 'egd-chat-card egd-side-dock-card"')}</div>
<script>window.helpers = ${JSON.stringify(helpers).replaceAll('<', '\\u003c')};</script></body></html>`;

test('at rest the head is the name and the faces; the hand brings the tools, and nothing changes place', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-chat-head-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 700);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      const seen = await session.call(async () => {
        const settle = async () => { await new Promise(done => setTimeout(done, 320)); await Promise.all(document.getAnimations().map(fade => fade.finished.catch(() => {}))); };
        const look = (id) => {
          const host = document.getElementById(id), out = {};
          for (const [key, selector] of Object.entries({ grip: '.egd-window-grip', kind: '.egd-codex-thread-kind', badge: '.egd-codex-session-badge', engine: '.egd-codex-engine-chip', ring: '.egd-usage-meter',
            sheet: '.egd-proc-toolbar', board: '.egd-desk-window-board-menu', menu: '.egd-codex-conversation-menu-trigger', close: '.egd-codex-conversation-close', me: '#me', invite: '.egd-codex-thread-invite-trigger',
            face: '.egd-codex-message-avatar', role: '.egd-codex-thread-member-role' })) {
            const node = host.querySelector(selector);
            if (!node) continue;
            const box = node.getBoundingClientRect();
            out[key] = box.width <= 1 ? 'gone' : getComputedStyle(node).opacity;
          }
          const place = [...host.querySelectorAll('.egd-window-grip, button, h2, .egd-codex-thread-active-title, .egd-codex-message-avatar, .egd-codex-messages')]
            .map(node => { const box = node.getBoundingClientRect(); return [box.x, box.y, box.width, box.height].map(Math.round).join(); });
          const edge = host.getBoundingClientRect();
          const beyond = [...host.querySelectorAll('button, .egd-codex-message-avatar')].filter(node => { const box = node.getBoundingClientRect(); return box.width > 1 && (box.right > edge.right || box.left < edge.left); }).map(node => node.className);
          return { out, place, beyond, name: host.querySelector('h2, .egd-codex-thread-active-title').getBoundingClientRect().width };
        };
        await settle();
        const rest = { room: look('room'), dm: look('dm') };
        const focused = async (id) => { document.getElementById(id).querySelector('.egd-codex-conversation-menu-trigger').focus({ focusVisible: true }); await settle(); return look(id); };
        const hand = { room: await focused('room'), dm: await focused('dm') };
        document.activeElement.blur();
        // The Board name of a card that stands in one is a button in the card's own bar: the keyboard reaches it too.
        const board = document.getElementById('dm').querySelector('.egd-desk-window-board-menu'), menu = document.getElementById('dm').querySelector('.egd-codex-conversation-menu-trigger');
        const shown = () => [board, menu].map(node => getComputedStyle(node).opacity);
        board.dataset.owned = 'owned';
        await settle(); const boardRest = shown();
        board.focus({ focusVisible: true }); await settle();
        const boardKey = [document.activeElement === board, ...shown()];
        board.blur(); board.dataset.owned = 'none';

        const calls = [];
        const el = (tag, props = {}, ...children) => {
          const node = document.createElement(tag);
          for (const [key, value] of Object.entries(props)) {
            if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
            else if (key === 'style') Object.assign(node.style, value);
            else if (key === 'data') Object.assign(node.dataset, value);
            else if (key === 'value') node.value = value;
            else node.setAttribute(key, value);
          }
          node.append(...children.filter(child => child != null));
          return node;
        };
        const thread = { id: 't1', title: '납품 준비' };
        const state = { codex: { hudView: 'conversation', activeThreadId: 't1', proceduresUi: true }, boards: { projections: {} } };
        const bridge = new Proxy({}, { get: (_, name) => (...args) => { calls.push([name, ...args.map(arg => (arg?.getBoundingClientRect ? [arg.getBoundingClientRect().x, arg.getBoundingClientRect().y] : arg))]); } });
        const made = counted => new Function('state', 'el', 'deskIcon', 'ChatState', 'toggleCardFocusView', 'isCardFullscreen', 'contextBarShowsCard', 'quietEmptyProcedureCount', 'ProcedureView',
          `${window.helpers}\nreturn { bindChatHeadGestures, chatHeadMenuItems, chatHeadAnchor };`)(state, el, () => null, {}, card => calls.push(['focus', card.id]), () => false, () => false, counted, { COPY: { toolbarTitle: '저장한 절차 보기' } });
        const { bindChatHeadGestures, chatHeadAnchor } = made(0);
        const host = document.getElementById('room'), head = host.querySelector('.egd-codex-thread-active-head'), title = head.querySelector('.egd-codex-thread-active-title');
        host._deskWindowShell = {};
        bindChatHeadGestures(head, thread, bridge);
        const at = title.getBoundingClientRect();
        const press = (type, x, more = {}) => title.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: at.y + 5, ...more }));
        const field = () => host.querySelector('.egd-codex-room-name-input');
        const say = (key, more = {}) => field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
        press('dblclick', at.x + 10);
        const opened = [field().value, document.activeElement === field(), Math.abs(field().getBoundingClientRect().x - at.x) < 8];
        field().value = '버림'; say('Escape');
        const dropped = [field(), calls.length];
        press('dblclick', at.x + 10); field().value = '1월 납품'; say('Enter', { isComposing: true });
        const composing = !!field();
        say('Enter');
        press('dblclick', at.right - 4);
        press('contextmenu', at.x + 20, { button: 2 });
        const rows = count => made(count).chatHeadMenuItems(thread, head, bridge).filter(Boolean).map(node => node.textContent);
        // With a Board on the Desk, the same menu is the way to put the conversation in it, by hand or by keyboard.
        state.boards.projections = { p: {} };
        state.toggleViewBoardMenu = (card, opener) => calls.push(['board menu', card.id, opener === head.querySelector('.egd-codex-conversation-menu-trigger')]);
        const said = calls.length, toBoard = made(0).chatHeadMenuItems(thread, head, bridge).filter(Boolean).find(node => node.dataset.testid === 'chat-board-open');
        toBoard?.click();
        const boardWay = [toBoard?.textContent, ...calls.splice(said)];
        state.boards.projections = {};
        return { boardWay, rest, hand, boardRest, boardKey, opened, dropped, composing, left: field(), calls, at: [at.x + 20, at.y + 5], none: rows(0), unknown: rows(null), some: rows(2),
          anchor: chatHeadAnchor(head) === head.querySelector('.egd-codex-conversation-menu-trigger') };
      });
      seen.order = await session.call(() => ['room', 'panel', 'dm'].map(id => [...document.getElementById(id).querySelectorAll('.egd-chat-card-body button')]
        .map(node => [node.className.split(' ').find(name => name !== 'egd-codex-thread-member').replace(/^egd-codex-(conversation-|thread-)?/, ''), node.getBoundingClientRect()]).filter(([, box]) => box.width > 1).map(([name, box]) => [name, Math.round(box.x), Math.round(box.y + box.height / 2)])));
      await session.setEmulatedMedia([{ name: 'prefers-contrast', value: 'more' }]);
      seen.contrast = await session.call(async () => {
        document.activeElement?.blur();
        await new Promise(done => setTimeout(done, 320));
        await Promise.all(document.getAnimations().map(fade => fade.finished.catch(() => {})));
        return [...document.querySelectorAll('.egd-codex-conversation-menu-trigger, #egd-canvas-layer .egd-codex-conversation-close, .egd-codex-session-badge')].map(node => getComputedStyle(node).opacity);
      });
      return seen;
    }, { prefix: 'egdesk-chat-head-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const never = { kind: 'gone', engine: 'gone', ring: 'gone', sheet: 'gone', board: 'gone', me: 'gone', role: 'gone', face: '1' };
  assert.deepEqual(seen.rest.room.out, { ...never, grip: '0', badge: '0', menu: '0', close: '0', invite: '0' });
  assert.deepEqual(seen.hand.room.out, { ...never, grip: '1', badge: '1', menu: '1', close: '1', invite: '1' });
  assert.deepEqual([seen.rest.dm.out.face, seen.rest.dm.out.menu, seen.hand.dm.out.menu], ['1', '0', '1']);
  assert.equal(seen.rest.dm.out.kind, 'gone');
  assert.ok(['gone', '0'].includes(seen.rest.dm.out.badge) && Number(seen.hand.dm.out.badge) > 0.9, 'how the record goes on is there for the keyboard too');
  assert.deepEqual([seen.boardRest, seen.boardKey], [['0', '0'], [true, '1', '1']], 'the Board name shows while the keyboard is on it');
  // Tab goes through the buttons in the order of the document: that is the order they stand in, on the Desk and in the side panel.
  assert.deepEqual(seen.order.map(row => row.map(([name]) => name)), [['back', 'member-clickable', 'invite-trigger', 'menu-trigger', 'close'], ['back', 'member-clickable', 'invite-trigger', 'menu-trigger'], ['back', 'menu-trigger', 'close']]);
  for (const row of seen.order) assert.deepEqual(row.map(([, x]) => x), row.map(([, x]) => x).sort((a, b) => a - b), JSON.stringify(row));
  assert.ok(seen.order.every(row => Math.max(...row.map(([, , y]) => y)) - Math.min(...row.map(([, , y]) => y)) <= 2), 'one row');
  assert.match(surface, /deskIcon\('back'\)\),\n\s*memberRowWrap,[^\n]*\n\s*el\('div', \{ class: 'egd-codex-thread-active-title' \}/);
  assert.ok(seen.contrast.length === 8 && seen.contrast.every(value => value === '1'), 'with more contrast asked for, nothing hides');
  assert.deepEqual(seen.hand.room.place, seen.rest.room.place, 'nothing in the room moves when the tools come');
  assert.deepEqual(seen.hand.dm.place, seen.rest.dm.place);
  assert.deepEqual([seen.hand.room.beyond, seen.hand.dm.beyond], [[], []], 'every tool is on the card');
  assert.ok(seen.rest.room.name > 160, `the name of a room has room (${seen.rest.room.name})`);
  assert.deepEqual(seen.opened, ['납품 준비', true, true], 'the name is written where it stands');
  assert.deepEqual(seen.dropped, [null, 0], 'Escape leaves the old name');
  assert.equal(seen.composing, true, 'an Enter that ends a syllable does not end the name');
  assert.deepEqual(seen.calls.map(call => call[0]), ['renameThread', 'focus', 'toggleThreadMenu']);
  assert.deepEqual(seen.calls[0], ['renameThread', 't1', { title: '1월 납품' }]);
  assert.ok(seen.calls[2][2].every((value, axis) => Math.abs(value - seen.at[axis]) <= 1), 'the menu opens under the pointer'); // a press is told in whole pixels
  assert.deepEqual(seen.none, ['AI 설정', '집중 보기', '최소화'], 'no row for a list with nothing in it');
  assert.deepEqual(seen.some, [...seen.none, '저장한 절차 보기']);
  assert.deepEqual(seen.unknown, seen.some, 'not read yet: the way stays');
  assert.deepEqual(seen.boardWay, ['소속 보드', ['closeThreadMenu'], ['board menu', 'room', true]], 'the Board is chosen from the menu, beside its button');
  assert.equal(seen.anchor, true, 'the AI panel stands by the menu button');
});

test("보드에 든 대화의 머리: 보드 단추와 '···'가 겹치지 않아 저마다 눌린다", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-chat-head-board-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const owned = page.replaceAll('<span class="egd-desk-window-board" hidden></span>', '<span class="egd-desk-window-board">견적 대화</span>')
    .replaceAll('<button class="egd-desk-window-board-menu" data-owned="none">b</button>', `<button class="egd-desk-window-board-menu" data-owned="owned"><span class="egd-desk-window-board-menu-text"></span><svg class="egd-ui-icon egd-desk-window-board-menu-icon" viewBox="0 0 24 24"></svg></button>`)
    .replaceAll(' style="position:absolute', ' data-egd-board-named style="position:absolute');
  assert.notEqual(owned, page);
  fs.writeFileSync(path.join(dir, 'page.html'), owned);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 700);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call(() => document.getElementById('egd-side-dock').remove() || ['room', 'dm'].map(id => {
        const [name, board, menu, close] = ['.egd-desk-window-board', '.egd-desk-window-board-menu', '.egd-codex-conversation-menu-trigger', '.egd-codex-conversation-close']
          .map(selector => document.getElementById(id).querySelector(selector));
        const box = node => node.getBoundingClientRect();
        const pressed = node => { const at = box(node); return [0.15, 0.5, 0.85].every(part => node.contains(document.elementFromPoint(at.x + at.width * part, at.y + at.height / 2))); };
        return { shown: [name, board, menu].every(node => box(node).width > 8), order: box(name).right <= box(board).left + 1 && box(board).right <= box(menu).left + 1 && box(menu).right <= box(close).left + 1, pressed: [board, menu, close].map(pressed) };
      }));
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return; }
    throw error;
  }
  for (const head of seen) assert.deepEqual(head, { shown: true, order: true, pressed: [true, true, true] });
});
