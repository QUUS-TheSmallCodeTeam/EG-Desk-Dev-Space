// A box under the writing of a memo says whether the thing written there is done; closing the card stands alone at the end of its head. While one writes
// the box is out of sight, for it was taken for the button that ends the writing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const [, UNDO, DONE] = surface.match(/resolve\.dataset\.barWords = memo\.resolved \? '([^']+)' : '([^']+)';/);
const icon = '<svg class="egd-ui-icon" viewBox="0 0 24 24"></svg>';
const memo = (id, left, { resolved = false, on = '', top = 60, width = 240, height = 160, open = null } = {}) => `<div id="${id}" class="egd-canvas-card egd-desk-window egd-memo-card" data-memo-expanded="${!!open}" data-memo-resolved="${resolved}" style="position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px">
  <div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"><span class="egd-window-grip">${icon}</span><div class="egd-desk-window-identity"><strong class="egd-memo-title" data-egd-said-below>전화로 확인</strong></div>
  <button class="egd-codex-conversation-close egd-card-head-close">${icon}</button></div>
  <div class="egd-card-toolbar egd-desk-window-toolbar egd-memo-targetbar"><span class="egd-memo-anchor"${on ? '' : ' hidden'}>${on}</span><div class="egd-desk-window-actions">
  <button class="egd-memo-links egd-desk-window-action" aria-expanded="false">연결</button><button class="egd-memo-toggle egd-desk-window-action">펼치기</button></div></div></div>
  <div class="egd-card-body egd-memo-card-body"><div class="egd-memo-body"><textarea class="egd-memo-text">전화로 확인</textarea>
  <div class="egd-memo-editor-tools"><button class="egd-memo-text-undo" hidden>방금 쓴 글 되돌리기</button><button class="egd-memo-resolve egd-desk-window-action" aria-pressed="${resolved}">끝난 일</button><span class="egd-memo-save-notice"></span></div>${open?.length ? `<button class="egd-memo-status">답글 ${open.length}</button>` : ''}</div>${open ? under(open) : ''}</div></div>`;
// What an open memo has under the writing: the replies, the field for the next one, and the question to an Agent.
const under = replies => `<div class="egd-memo-detail"><div class="egd-memo-thread" role="list">${replies.map(words => `<div class="egd-memo-reply" data-author="user"><div class="egd-memo-reply-head">
  <span class="egd-memo-reply-avatar egd-memo-reply-avatar-user">나</span><strong class="egd-memo-reply-name">나</strong><time class="egd-memo-reply-time">오전 2:05</time></div><div class="egd-memo-reply-text">${words}</div></div>`).join('')
  || '<p class="egd-memo-thread-empty">아직 답글이 없습니다.</p>'}</div><input class="egd-memo-reply-input" placeholder="답글 달기 (Enter)"><div class="egd-memo-ask"><select class="egd-memo-ask-agent"><option>Agent 선택…</option></select>
  <input class="egd-memo-ask-question" placeholder="질문 (선택)"><button class="egd-memo-ask-send" disabled>Agent에게 묻기…</button></div></div>`;
const opened = { width: 320, height: 280, top: 240, on: '업체별 견적' };
const page = `<!doctype html><html class="egd-design-virtual" data-egd-edge-context-bar="1" data-egd-card-chrome-layer="1" data-egd-active-tool="select"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html{margin:0;height:100%}#egd-canvas-layer{position:absolute;inset:0}</style></head><body><div id="egd-canvas-layer">
${memo('free', 20)}${memo('done', 280, { resolved: true })}${memo('tied', 540, { on: '하늘테크와 바다산업의 업체별 견적 비교' })}${memo('tied-done', 800, { resolved: true, on: '하늘테크와 바다산업의 업체별 견적 비교' })}
${memo('open-none', 20, { ...opened, open: [] })}${memo('open-two', 360, { ...opened, open: ['두 부 인쇄해 두었어요', '한 부 더 필요해요'] })}</div></body></html>`;

test('the box says 끝난 일 ticked or not; from far away the row says what a press does to the memo, before and after', () => {
  assert.deepEqual([DONE, UNDO], ['끝난 일로 표시', '다시 할 일로']);
  assert.match(surface, /testid: 'memo-resolve'[^]{0,400}\}, '끝난 일'\);/);
  assert.match(surface, /class: 'egd-memo-editor-tools' \}, undoButton, resolveButton, saveNotice\);/);
  assert.match(read('resources/EGDeskEdgeContextBar.sys.mjs'), /const words = source\.dataset\?\.barWords \|\| source\.textContent;/);
  assert.ok(!/'완료 취소'|'끝난 메모로/.test(surface));
});

test('the hand shows where to write and what holds the card; the box comes with it and by Tab, never while one writes, and a ticked one stays under the writing, clear of the replies', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-memo-done-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 500);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      const look = () => session.call(async () => {
        await new Promise(done => setTimeout(done, 420));
        await Promise.all(document.getAnimations().map(fade => fade.finished.catch(() => {})));
        return Object.fromEntries([...document.querySelectorAll('.egd-memo-card')].map((card) => {
          const box = card.querySelector('.egd-memo-resolve'), style = getComputedStyle(box);
          return [card.id, { seen: Number(style.opacity) > 0.9 && box.getBoundingClientRect().width > 40, kept: style.display !== 'none' && style.visibility === 'visible' }];
        }));
      });
      const at = id => session.call((id) => { const box = document.querySelector(id).getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; }, id);
      const focus = selector => session.call((selector) => { document.querySelector(selector).focus({ preventScroll: true }); }, selector);
      const out = {};
      // Where the hand holds the card and where one writes: what they are drawn on, and how far in the first letter stands.
      const paper = async () => { await look(); return session.call(() => {
        const card = document.getElementById('free'), text = card.querySelector('.egd-memo-text'), style = getComputedStyle(text), box = text.getBoundingClientRect();
        const letters = box.x + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) - card.querySelector('.egd-memo-body').getBoundingClientRect().x;
        return { words: style.backgroundColor, letters, line: box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), head: getComputedStyle(card.querySelector('.egd-card-header')).backgroundColor };
      }); };
      await session.mouseMove(4, 480);
      out.rest = await look();
      out.paper = [await paper()];
      for (const place of ['.egd-memo-text', '.egd-memo-title', '.egd-window-grip', '.egd-card-head-close']) { await session.mouseMove(...await at(`#free ${place}`)); out.paper.push(await paper()); }
      await session.mouseMove(...await at('#free .egd-memo-text'));
      out.hand = await look();
      await focus('#free .egd-memo-text');
      out.writing = await look();
      await session.call(() => { document.querySelector('#free .egd-memo-resolve').focus({ focusVisible: true, preventScroll: true }); });
      out.byKey = await look();
      await session.mouseMove(...await at('#done .egd-memo-text'));
      await focus('#done .egd-memo-text');
      out.writingDone = await look();
      await session.call(() => document.activeElement.blur());
      out.rooms = [];
      for (const id of ['free', 'done', 'tied', 'tied-done']) {
        await session.mouseMove(...await at(`#${id} .egd-memo-text`));
        await look();
        out.rooms.push(await session.call((id) => {
          const card = document.getElementById(id), box = node => node.getBoundingClientRect();
          const button = card.querySelector('.egd-memo-resolve'), close = card.querySelector('.egd-card-head-close'), text = card.querySelector('.egd-memo-text'), range = document.createRange();
          range.selectNodeContents(button);
          const words = range.getBoundingClientRect(), edge = box(card), seat = box(button), x = box(close);
          return { id, whole: button.scrollWidth <= button.clientWidth && words.left >= seat.left && words.right <= seat.right && range.getClientRects().length === 1,
            inside: seat.left >= edge.left && seat.right <= edge.right && seat.bottom <= edge.bottom, underWriting: seat.top >= box(text).bottom, clearOfClose: seat.top - x.bottom };
        }, id));
      }
      // The card it hangs on, named in the second row of the head: at rest, under the hand, and beside a button that Tab brought.
      const named = async () => { await look(); return session.call(() => {
        const name = document.querySelector('#tied .egd-memo-anchor'), button = document.querySelector('#tied .egd-memo-links').getBoundingClientRect(), box = name.getBoundingClientRect();
        return { width: box.width, whole: name.scrollWidth <= name.clientWidth, button: button.width > 20 && button.right <= document.getElementById('tied').getBoundingClientRect().right, clear: box.right <= button.left };
      }); };
      await session.mouseMove(4, 480);
      out.named = [await named()];
      await session.mouseMove(...await at('#tied .egd-memo-text'));
      out.named.push(await named());
      await session.call(() => { document.querySelector('#tied .egd-memo-links').focus({ focusVisible: true, preventScroll: true }); });
      out.named.push(await named());
      out.open = await session.call(() => Object.fromEntries(['open-none', 'open-two'].map((id) => {
        const card = document.getElementById(id), sheet = card.querySelector('.egd-card-body'), floor = sheet.getBoundingClientRect().bottom;
        // Every row under the writing, as it is drawn, from the top: none may begin before the one above it has ended.
        const rows = ['.egd-memo-text', '.egd-memo-resolve', '.egd-memo-status', '.egd-memo-thread', '.egd-memo-reply-input', '.egd-memo-ask'].map(name => card.querySelector(name)).filter(node => node?.getClientRects().length).map(node => node.getBoundingClientRect());
        return [id, { apart: rows.slice(1).map((row, i) => row.top - rows[i].bottom), field: floor - card.querySelector('.egd-memo-reply-input').getBoundingClientRect().bottom, more: sheet.scrollHeight - sheet.clientHeight,
          read: getComputedStyle(card.querySelector('.egd-memo-thread').firstElementChild).display !== 'none' }];
      })));
      // From far away a crowded memo has its name on itself, and the words go on under the name, down to where the box is.
      const far = async (at) => { await session.call((at) => {
        const root = document.documentElement;
        root.dataset.egdWorldFixedCanvas = '1'; root.style.setProperty('--egd-camera-zoom', '0.3');
        for (const id of ['free', 'done']) { const card = document.getElementById(id), name = card.querySelector('.egd-card-far-name') || card.appendChild(document.createElement('span')); name.className = 'egd-card-far-name'; name.dataset.at = at; }
        document.activeElement.blur();
      }, at); };
      const strip = id => session.call(id => getComputedStyle(document.querySelector(`#${id} .egd-memo-editor-tools`)).backgroundColor !== 'rgba(0, 0, 0, 0)', id);
      out.far = {};
      for (const place of ['inside', 'above']) {
        await far(place);
        await session.mouseMove(...await at('#free .egd-memo-text'));
        out.far[place] = { hand: (await look()).free.seen, ticked: [(await look()).done.seen, await strip('done')] };
        await session.call(() => { document.querySelector('#free .egd-memo-resolve').focus({ focusVisible: true, preventScroll: true }); });
        out.far[place].byKey = [(await look()).free.seen, await strip('free')];
      }
      await session.setEmulatedMedia([{ name: 'prefers-contrast', value: 'more' }]);
      await focus('#free .egd-memo-text');
      out.contrast = await look();
      return out;
    }, { prefix: 'egdesk-memo-done-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  assert.deepEqual([seen.rest.free, seen.rest.tied], [{ seen: false, kept: true }, { seen: false, kept: true }], 'a note at rest is paper; a screen reader still finds the box');
  assert.ok(seen.rest.done.seen && seen.rest['tied-done'].seen, 'a ticked box says why the words are faint');
  assert.ok(seen.hand.free.seen, 'the hand on a memo brings the box');
  assert.deepEqual(seen.writing.free, { seen: false, kept: true }, 'nothing to press next while writing');
  assert.ok(seen.byKey.free.seen, 'Tab out of the writing');
  assert.ok(seen.writingDone.done.seen, 'the faint memo says how it is brought back');
  assert.ok(seen.contrast.free.seen, 'with more contrast asked for, nothing hides');
  assert.deepEqual(seen.far.above, { hand: true, ticked: [true, false], byKey: [true, false] }, 'from far away too the hand and Tab bring the box');
  assert.deepEqual(seen.far.inside, { hand: false, ticked: [true, true], byKey: [true, true] }, 'with the name on the memo the words reach down to the box: no box over them, but the ticked one and the one Tab finds stand on paper of their own');
  const [rest, onWords, onName, onGrip, onClose] = seen.paper;
  assert.ok(onWords.words !== rest.words && onName.words === onWords.words, 'the hand on a memo shows the place one writes in');
  for (const each of seen.paper) assert.deepEqual([each.letters, each.line], [rest.letters, rest.line], 'the words stand where they stood');
  assert.ok(onName.head !== rest.head && onGrip.head === onName.head, 'the whole head holds the card, not the six dots alone');
  assert.deepEqual([onWords.head, onClose.head], [rest.head, rest.head], 'neither the words nor the cross hold it');
  const [nameAtRest, nameInHand, nameByTab] = seen.named;
  assert.ok(nameAtRest.whole && nameInHand.whole && nameInHand.width === nameAtRest.width, `the card it hangs on keeps its whole name when the hand comes: ${JSON.stringify(seen.named)}`);
  assert.ok(nameByTab.button && nameByTab.clear, `the name makes room for the button Tab brought: ${JSON.stringify(seen.named)}`);
  for (const [id, sheet] of Object.entries(seen.open)) assert.ok(sheet.read && sheet.field >= 0 && sheet.apart.every(space => space >= 0), `${id}: the box, the replies and the field to write one stand apart, in sight: ${JSON.stringify(sheet)}`);
  assert.equal(seen.open['open-none'].more, 0, 'without replies the whole of an open memo is in sight');
  for (const room of seen.rooms) assert.ok(room.whole && room.inside && room.underWriting && room.clearOfClose > 24, JSON.stringify(room));
});
