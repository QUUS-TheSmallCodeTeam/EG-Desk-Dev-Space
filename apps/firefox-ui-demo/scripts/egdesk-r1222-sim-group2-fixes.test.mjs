// A memo keeps the size and the buttons a person left it with.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to) => {
  const start = surface.indexOf(from);
  const end = start < 0 ? -1 : surface.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `surface part not found: ${from.trim()}`);
  return surface.slice(start, end);
};
const evaluate = (scope, code) => new Function(...Object.keys(scope), code)(...Object.values(scope));
const px = value => Number.parseFloat(value);

const { sync, update } = evaluate({
  MemoState, state: {}, renderMemoCard() {}, syncMemoCardPosition() {}, syncMemoLinkUi() {}, markAgendaDirty() {},
  persistentEntityGeometry: node => ({ x: px(node.style.left), y: px(node.style.top), width: px(node.style.width), height: px(node.style.height) }),
}, `${between('  function syncMemoCardFrame(root) {', '\n  }\n')}\n  }\n${between('  function updateMemoRecord(', '\n  }\n')}\n  }\nreturn { sync: syncMemoCardFrame, update: updateMemoRecord };`);
const makeMemo = (width, height, record = {}) => {
  const root = { isConnected: true, dataset: {}, style: { left: '130px', top: '546px', width: '', height: '' },
    _memoRecord: MemoState.normalizeMemoRecord({ id: 'memo-1', anchor: { kind: 'canvas', x: 130, y: 546 }, text: '전화로 확인', ...record }) };
  sync(root);
  Object.assign(root.style, { width: `${width}px`, height: `${height}px` });
  return root;
};
const toggle = (root, expanded) => update(root, MemoState.setMemoExpanded(root._memoRecord, expanded));
const rect = root => ({ ...root.style });

test('펼쳤다 접은 메모는 펼치기 전 크기와 자리로 돌아온다', () => {
  for (const [width, height] of [[252, 164], [252, 150], [240, 160]]) {
    const root = makeMemo(width, height);
    const before = rect(root);
    for (let i = 0; i < 2; i += 1) {
      toggle(root, true);
      assert.deepEqual([root.style.width, root.style.height], ['320px', '280px']);
      toggle(root, false);
      assert.deepEqual(rect(root), before);
    }
    assert.equal('foldedSize' in root._memoRecord, false, 'a folded memo has its own size and needs no copy');
  }
});

test('펼친 채 저장했다 다시 연 메모도 접으면 원래 크기이고, 옛 기록과 망가진 크기는 기본 크기로 접힌다', () => {
  const root = makeMemo(252, 164);
  toggle(root, true);
  const saved = JSON.parse(JSON.stringify(root._memoRecord));
  const reopened = makeMemo(320, 280, saved);
  toggle(reopened, false);
  assert.deepEqual([reopened.style.width, reopened.style.height], ['252px', '164px']);
  for (const foldedSize of [undefined, null, { width: 'x', height: 5 }, { width: 1e12, height: 164 }]) {
    const old = makeMemo(320, 280, { ...saved, foldedSize });
    toggle(old, false);
    assert.deepEqual([old.style.width, old.style.height], ['240px', '160px']);
  }
});

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const drawn = async (t, html, probe) => {
  let gecko;
  try { gecko = await launchHeadlessGecko({ prefix: 'r1222-group2-' }); } catch (error) {
    const reason = geckoSkipReason(error);
    if (!reason) throw error;
    t.skip(reason);
    return null;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1024, 768);
  await gecko.exec(`document.documentElement.classList.add('egd-design-virtual');
    const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.appendChild(style);
    document.body.innerHTML = ${JSON.stringify(html)};`);
  return gecko.eval(probe);
};

test('메모를 펼쳐도 펼치기가 있던 자리에 해결이나 연결이 오지 않고, 쉬는 이름표 왼쪽은 비지 않는다', async t => {
  const memo = `<div id="memo" class="egd-canvas-card egd-memo-card egd-entity-active" style="position: fixed; left: 40px; top: 40px;"><div class="egd-card-header egd-desk-window-header">
    <div class="egd-card-toolbar egd-desk-window-toolbar egd-memo-targetbar"><span class="egd-memo-anchor"></span><div class="egd-desk-window-actions">
    <button class="egd-memo-resolve egd-desk-window-action"></button><button class="egd-memo-links egd-desk-window-action">연결</button>
    <button class="egd-memo-toggle egd-desk-window-action"></button></div></div></div></div>`;
  const seen = await drawn(t, memo, `(() => {
    const memo = document.getElementById('memo'), q = name => memo.querySelector(name), out = [];
    const show = (width, height, expanded) => { memo.style.width = width + 'px'; memo.style.height = height + 'px'; memo.dataset.memoExpanded = String(expanded); q('.egd-memo-toggle').textContent = expanded ? '접기' : '펼치기'; };
    for (const label of ['📎 견적', '📎 하늘테크와 바다산업의 업체별 견적 비교 차트']) for (const resolved of [false, true]) for (const width of [240, 252, 300]) {
      q('.egd-memo-anchor').textContent = label;
      q('.egd-memo-resolve').textContent = resolved ? '다시 할 일로' : '끝난 일로 표시';
      q('.egd-memo-resolve').setAttribute('aria-pressed', String(resolved));
      show(width, 164, false);
      const was = q('.egd-memo-toggle').getBoundingClientRect(), bar = q('.egd-memo-targetbar').getBoundingClientRect();
      const gap = q('.egd-memo-anchor').getBoundingClientRect().left - bar.left, inside = was.right <= bar.right;
      show(320, 280, true);
      const now = q('.egd-memo-toggle').getBoundingClientRect(), under = [];
      for (let x = was.left + 1; x < was.right; x += 2) under.push(document.elementFromPoint(x, was.top + was.height / 2)?.closest('button')?.className.split(' ')[0] || '');
      out.push({ label, resolved, width, gap, inside, shift: now.left - was.left, others: under.filter(name => name && name !== 'egd-memo-toggle') });
    }
    return out;
  })()`);
  if (!seen) return;
  assert.equal(seen.length, 12);
  for (const at of seen) {
    assert.deepEqual(at.others, [], JSON.stringify(at));
    assert.ok(Math.abs(at.shift) < 0.5 && at.inside && at.gap <= 12, JSON.stringify(at));
  }
});

test('묶음 이름 칸을 열어도 옆 단추가 밀리지 않는다', async t => {
  const frame = `<div class="egd-entity-frame" style="position: fixed; left: 40px; top: 40px; width: 500px; height: 300px;"><div class="egd-entity-frame-header">
    <span class="egd-entity-frame-title"></span><div class="egd-entity-frame-meta"><button class="egd-entity-frame-collapse-btn">접기</button></div></div></div>`;
  const seen = await drawn(t, frame, `(() => {
    const title = document.querySelector('.egd-entity-frame-title'), meta = document.querySelector('.egd-entity-frame-meta'), left = () => meta.getBoundingClientRect().left;
    return ['작업 묶음 1', '견적', '하늘테크와 바다산업의 업체별 견적 비교 자료 모음'].map(name => {
      title.textContent = name;
      const was = left(), input = document.createElement('input');
      input.type = 'text'; input.className = 'egd-conn-inline-input'; input.value = name;
      title.hidden = true; title.before(input);
      const shift = left() - was;
      input.remove(); title.hidden = false;
      return { name, shift };
    });
  })()`);
  if (!seen) return;
  for (const at of seen) assert.ok(Math.abs(at.shift) < 1, JSON.stringify(at));
});
