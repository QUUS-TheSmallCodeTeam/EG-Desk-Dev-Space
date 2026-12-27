// The list of rooms is found in by typing: nothing of the search is seen until then, no room moves under the hand, and the arrows walk the rooms.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
const binding = cut('    let roomSearchQuiet = false', '    let newRoomInvite = null;');
const row = i => `<div class="egd-codex-thread-item" role="button" tabindex="0" data-focus-key="room-${i}"><div class="egd-codex-thread-item-row"><div class="egd-codex-thread-avatar">가</div><div class="egd-codex-thread-item-body"><div class="egd-codex-thread-item-top"><div class="egd-codex-thread-title">방 ${i}</div></div>
  <div class="egd-codex-thread-item-bottom"><div class="egd-codex-thread-preview">마지막 말</div><div class="egd-codex-thread-item-actions">${i === 1 ? '<span class="egd-codex-thread-unread">3</span>' : ''}<button class="egd-codex-thread-menu-trigger">m</button></div></div></div></div></div>`;
const page = `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style></head><body><div id="egd-canvas-viewport" tabindex="-1"><div id="egd-canvas-layer">
  <div class="egd-canvas-card egd-chat-card" style="position:absolute;left:40px;top:40px;width:420px;height:500px"><div class="egd-chat-card-body" id="body"><aside class="egd-codex-thread-rail" style="width:390px;height:460px">
  <div class="egd-codex-thread-home-fixed"><div class="egd-codex-thread-home-head"><div class="egd-codex-thread-home-title-row"><div class="egd-codex-thread-home-title">대화</div></div></div><input class="egd-codex-thread-search" placeholder="대화방 찾기">
  <div class="egd-codex-thread-filter-row"><button class="egd-codex-thread-filter-chip">전체</button></div></div><div class="egd-codex-thread-section">${Array.from({ length: 40 }, (_, i) => row(i)).join('')}</div>
  <div class="egd-codex-thread-home-foot"><button class="egd-codex-thread-home-new"><span>+</span></button></div></aside></div></div></div></div></body></html>`;

test('the search waits unseen for the first letter, and opens, closes and gives way to the Desk', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-list-typing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(900, 700);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call(async (source) => {
        const body = document.getElementById('body'), search = document.querySelector('input'), rail = document.querySelector('aside'), calls = [];
        const rows = [...document.querySelectorAll('.egd-codex-thread-item')], top = document.querySelector('.egd-codex-thread-home-fixed');
        const api = window.eval(`((document, body, codexBridge, openRoomFromKeyboard) => { let compositionInProgress = false; ${source}\nreturn { hushRoomSearch, bindRoomSearch, oneTabStop }; })`)(
          document, body, { setThreadQuery: value => { calls.push(['query', value]); search.value = value; } }, id => calls.push(['open', id]));
        const at = () => ({ row: Math.round(rows[0].getBoundingClientRect().top), shown: getComputedStyle(top).opacity === '1', keys: document.activeElement.dataset.focusKey || document.activeElement.className || document.activeElement.id });
        const press = (node, key, more = {}) => { const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }); node.dispatchEvent(ev); return ev.defaultPrevented; };
        const type = value => { search.value = value; search.dispatchEvent(new Event('input')); };
        const rest = at();
        api.oneTabStop(rows); api.bindRoomSearch(search, rail);
        const stops = () => rows.filter(node => node.getAttribute('tabindex') === '0').map(node => node.dataset.focusKey);
        const out = { rest, first: stops(), face: rows[0].querySelector('.egd-codex-thread-avatar').getClientRects().length, sheets: rows.slice(0, 3).map(node => getComputedStyle(node).boxShadow !== 'none') };
        api.hushRoomSearch(search, true); search.focus(); out.quiet = at();
        press(search, 'Meta'); out.shortcut = at();
        api.hushRoomSearch(search, true); search.focus(); type('바'); out.typed = at();
        type(''); out.erased = at();
        out.pressKept = !rows[3].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        press(search, 'ArrowDown'); out.down = at(); press(rows[0], 'ArrowDown'); out.down2 = at(); out.moved = stops();
        press(rows[1], 'End'); out.end = at(); press(rows[39], 'Home'); press(rows[0], 'ArrowUp'); out.up = at();
        rows[5].focus(); press(rows[5], 'b'); out.letter = at();
        rows[5].focus(); press(rows[5], 'b', { metaKey: true }); out.letterWithMeta = at();
        search.focus(); press(search, 'Enter'); type('바다'); press(search, 'Enter', { isComposing: true }); out.beforeEnter = calls.length; press(search, 'Enter'); press(search, 'Escape'); out.calls = calls;
        press(search, 'Escape'); out.closed = at();
        return out;
      }, binding);
    }, { prefix: 'egdesk-list-typing-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const { rest } = seen, search = 'egd-codex-thread-search', desk = 'egd-canvas-viewport';
  assert.equal(rest.shown, false);
  assert.equal(seen.face, 0, 'the first letter of the name is not said twice');
  assert.deepEqual(seen.sheets, [false, true, false], 'a room with something new is a sheet of its own');
  assert.deepEqual([seen.quiet, seen.shortcut], [{ ...rest, keys: search }, { ...rest, keys: desk }], 'it has the keys unseen, and a shortcut is the Desk\'s');
  assert.equal(seen.typed.shown, true); assert.ok(seen.typed.row > rest.row);
  assert.deepEqual(seen.erased, seen.typed, 'erased to be written again, it stays');
  assert.equal(seen.pressKept, true, 'the keys stay, so the rooms do not move between the press and its end');
  assert.deepEqual([seen.first, seen.down.keys, seen.down2.keys, seen.moved, seen.end.keys, seen.up.keys], [['room-0'], 'room-0', 'room-1', ['room-1'], 'room-39', search]);
  assert.deepEqual([seen.letter.keys, seen.letterWithMeta.keys], [search, 'room-5']);
  assert.equal(seen.beforeEnter, 0, 'with nothing typed, or a syllable not finished, no room opens');
  assert.deepEqual(seen.calls, [['open', '0'], ['query', '']]);
  assert.deepEqual(seen.closed, { ...rest, keys: desk });
});
