// The button of a memo says that the thing written there is done. While one writes it is out of sight, for it was taken for the button that ends the writing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const [, UNDO, DONE] = surface.match(/resolve\.textContent = memo\.resolved \? '([^']+)' : '([^']+)';/);
const icon = '<svg class="egd-ui-icon" viewBox="0 0 24 24"></svg>';
const memo = (id, left, { resolved = false, on = '', width = 240, height = 160, expanded = false } = {}) => `<div id="${id}" class="egd-canvas-card egd-desk-window egd-memo-card" data-memo-expanded="${expanded}" data-memo-resolved="${resolved}" style="position:absolute;left:${left}px;top:60px;width:${width}px;height:${height}px">
  <div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"><span class="egd-window-grip">${icon}</span><div class="egd-desk-window-identity"><strong class="egd-memo-title" data-egd-said-below>전화로 확인</strong></div>
  <button class="egd-codex-conversation-close egd-card-head-close">${icon}</button></div>
  <div class="egd-card-toolbar egd-desk-window-toolbar egd-memo-targetbar"><span class="egd-memo-anchor"${on ? '' : ' hidden'}>${on}</span><div class="egd-desk-window-actions">
  <button class="egd-memo-resolve egd-desk-window-action" aria-pressed="${resolved}">${resolved ? UNDO : DONE}</button><button class="egd-memo-links egd-desk-window-action" aria-expanded="false">연결</button><button class="egd-memo-toggle egd-desk-window-action">펼치기</button></div></div></div>
  <div class="egd-card-body egd-memo-card-body"><textarea class="egd-memo-text">전화로 확인</textarea></div></div>`;
const page = `<!doctype html><html class="egd-design-virtual" data-egd-edge-context-bar="1" data-egd-card-chrome-layer="1"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html{margin:0;height:100%}#egd-canvas-layer{position:absolute;inset:0}</style></head><body><div id="egd-canvas-layer">
${memo('free', 20)}${memo('done', 280, { resolved: true })}${memo('tied', 540, { on: '하늘테크와 바다산업의 업체별 견적 비교' })}${memo('tied-done', 800, { resolved: true, on: '하늘테크와 바다산업의 업체별 견적 비교' })}</div></body></html>`;

test('the words say what the button does to the memo, before and after', () => {
  assert.deepEqual([DONE, UNDO], ['끝난 일로 표시', '다시 할 일로']);
  // The same words on every way to it: the button as it is made, and the row the far view takes from it.
  assert.match(surface, new RegExp(`data: \\{ testid: 'memo-resolve'[^]{0,400}\\}, '${DONE}'\\)\\);`));
  assert.ok(!/'완료 취소'|'끝난 메모로/.test(surface));
});

test('while one writes in a memo the button is out of sight; at the head of the memo and by Tab it is there, and its words are whole in the narrowest memo', async (t) => {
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
          const style = getComputedStyle(card.querySelector('.egd-memo-resolve'));
          return [card.id, { opacity: Number(style.opacity), kept: style.display !== 'none' && style.visibility === 'visible' }];
        }));
      });
      const at = id => session.call((id) => { const box = document.querySelector(id).getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; }, id);
      const focus = selector => session.call((selector) => { document.querySelector(selector).focus({ preventScroll: true }); }, selector);
      const out = {};
      await session.mouseMove(...await at('#free .egd-memo-text'));
      out.hand = await look();
      await focus('#free .egd-memo-text');
      out.writing = await look();
      await session.mouseMove(...await at('#free .egd-memo-resolve'));
      out.atHead = await look();
      await session.mouseMove(...await at('#free .egd-memo-text'));
      await session.call(() => { document.querySelector('#free .egd-memo-resolve').focus({ focusVisible: true, preventScroll: true }); });
      out.byKey = await look();
      await session.mouseMove(...await at('#done .egd-memo-text'));
      await focus('#done .egd-memo-text');
      out.writingDone = await look();
      out.rooms = [];
      for (const id of ['free', 'done', 'tied', 'tied-done']) {
        await session.mouseMove(...await at(`#${id} .egd-memo-text`));
        await look();
        out.rooms.push(await session.call((id) => {
          const card = document.getElementById(id), box = node => node.getBoundingClientRect();
          const button = card.querySelector('.egd-memo-resolve'), close = card.querySelector('.egd-card-head-close'), name = card.querySelector('.egd-memo-anchor'), range = document.createRange();
          range.selectNodeContents(button);
          const words = range.getBoundingClientRect(), edge = box(card), seat = box(button), x = box(close);
          return { id, whole: button.scrollWidth <= button.clientWidth && words.left >= seat.left && words.right <= seat.right && range.getClientRects().length === 1,
            inside: seat.left >= edge.left && seat.right <= edge.right, clearOfClose: seat.right <= x.left || seat.top >= x.bottom, clearOfName: name.hidden || box(name).right <= seat.left, name: name.hidden ? null : Math.round(box(name).width) };
        }, id));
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
  assert.ok(seen.hand.free.opacity > 0.9, 'the hand on a memo brings the button');
  assert.deepEqual(seen.writing.free, { opacity: 0, kept: true }, 'nothing to press next while writing, and a screen reader still finds it');
  assert.ok(seen.atHead.free.opacity > 0.9, 'the hand at the head of the memo');
  assert.ok(seen.byKey.free.opacity > 0.9, 'Shift+Tab out of the writing');
  assert.ok(seen.writingDone.done.opacity > 0.9, 'the faint memo says how it is brought back');
  assert.ok(seen.contrast.free.opacity > 0.9, 'with more contrast asked for, nothing hides');
  for (const room of seen.rooms) assert.ok(room.whole && room.inside && room.clearOfClose && room.clearOfName && (room.name === null || room.name >= 60), JSON.stringify(room));
});
