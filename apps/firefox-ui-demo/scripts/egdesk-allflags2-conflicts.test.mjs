// 임시 이름: egdesk-allflags2-conflicts.test.mjs (레인 ALLFLAGS2, 라운드 2026-12-15 재개분). 대표님 승인 전 임시 이름.
// 기본 꺼짐 화면 플래그를 함께 켠 조합에서 찾은 충돌의 최소 수정(조합일 때만 동작)을 고정한다.
//
// 충돌 1: EGDESK_FOCUS_LOOKOFF(레인 LOOKOFFFOCUS) + EGDESK_CARD_CHROME_LOOKOFF(레인 LOOKOFFCHROME)를 함께 켜고 룩을 끄면
// 채팅 입력 칸 관찰자(overlay/JS/eg-desk-surface.uc.js 의 composerObserver)가 관찰 콜백 안에서 입력 칸 높이를 바로 바꿔
// "ResizeObserver loop completed with undelivered notifications." 오류가 한 번 남았다(헤드리스 1280x720 6/6 재현, 둘 중 하나만 켜면 0회).
// 수정: 두 루트 속성(data-egd-focus-lookoff, data-egd-card-chrome-lookoff)이 모두 '1' 일 때만 관찰 콜백의 높이 맞춤을 다음 프레임
// (requestAnimationFrame)으로 미룬다. 크롬 층 쪽 속성은 룩 꺼짐 + 플래그 켬 + 층 활성일 때만 붙으므로(EGDeskCardChromeLayer.sys.mjs syncLookOffFallback)
// 룩 클래스는 읽지 않는다(uc.js 에 룩 클래스 글자를 두지 않는 기존 지킴 시험 2건과 같은 규칙). 그 밖(꺼짐 경로)은 기준 코드와 같은 순서로 바로 맞춘다.
//
// 음성 대조는 git show 대신 이 파일 안의 기준 코드 조각(BASE_BLOCK, 통합 커밋 ef3509e4 의 같은 줄)으로 한다(12:41 공통 규칙).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UC_PATH = path.join(HERE, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const uc = fs.readFileSync(UC_PATH, 'utf8');

const START = '            composerObserver = new ResizeObserver(() => {\n';
const END = '            composerObserver.observe(input);\n';
const MARK_BEGIN = '              // ALLFLAGS2-COMPOSER-DEFER-BEGIN';
const MARK_END = '              // ALLFLAGS2-COMPOSER-DEFER-END\n';

// 기준 코드 조각: 수정 전(ef3509e4) composerObserver 블록 그대로.
const BASE_BLOCK = [
  '            composerObserver = new ResizeObserver(() => {',
  '              if (input.clientWidth === composerWidth && body.clientHeight === composerBodyHeight) return;',
  '              composerWidth = input.clientWidth;',
  '              composerBodyHeight = body.clientHeight;',
  '              resizeComposer();',
  '            });',
  '',
].join('\n');

function currentBlock() {
  const s = uc.indexOf(START);
  assert.ok(s > 0, 'composerObserver block start found');
  assert.equal(uc.indexOf(START, s + 1), -1, 'exactly one composerObserver block');
  const e = uc.indexOf(END, s);
  assert.ok(e > s, 'composerObserver block end found');
  return uc.slice(s, e);
}

function stripMarked(block) {
  const b = block.indexOf(MARK_BEGIN);
  if (b < 0) return block;
  const e = block.indexOf(MARK_END, b);
  assert.ok(e > b, 'marked region closed');
  return block.slice(0, b) + block.slice(e + MARK_END.length);
}

// 잘라 낸 블록을 가짜 ResizeObserver·입력 칸·본문·루트로 실행해 콜백과 호출 기록을 돌려준다.
function makeHarness(block, { classes = [], attrs = {}, raf = true } = {}) {
  const calls = [];
  const rafQueue = [];
  let observerCb = null;
  class FakeResizeObserver { constructor(cb) { observerCb = cb; } observe() {} }
  const root = {
    classList: { contains: (c) => classes.includes(c) },
    getAttribute: (n) => (Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n] : null),
  };
  const view = raf ? { requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; } } : {};
  const input = { clientWidth: 336, ownerDocument: { documentElement: root, defaultView: view } };
  const body = { clientHeight: 500 };
  const resizeComposer = (...args) => { calls.push(['resizeComposer', args.length]); };
  const run = new Function('ResizeObserver', 'input', 'body', 'resizeComposer',
    'let composerObserver = null; let composerWidth = 0; let composerBodyHeight = 0;\n' + block + '\nreturn composerObserver;');
  run(FakeResizeObserver, input, body, resizeComposer);
  assert.equal(typeof observerCb, 'function', 'observer callback captured');
  return { fire: () => observerCb([]), calls, rafQueue, input, body };
}

const LOOK_ON = ['look-on']; // 가짜 루트의 룩 켬 표시(가드는 클래스를 읽지 않는다)
const BOTH = { 'data-egd-focus-lookoff': '1', 'data-egd-card-chrome-lookoff': '1' };

test('off path (negative control): removing the marked region gives back the base block byte for byte', () => {
  const block = currentBlock();
  assert.ok(block.includes(MARK_BEGIN), 'the combination guard is present and marked');
  assert.equal(stripMarked(block), BASE_BLOCK);
});

test('off path: every state outside the combination resizes at once, same calls as the base block', () => {
  const states = [
    { name: 'no flags, look on', classes: LOOK_ON, attrs: {} },
    { name: 'no flags, look off', classes: [], attrs: {} },
    { name: 'focus look-off only, look off', classes: [], attrs: { 'data-egd-focus-lookoff': '1' } },
    { name: 'chrome look-off only, look off', classes: [], attrs: { 'data-egd-card-chrome-lookoff': '1' } },
    { name: 'both flags, look on (the chrome layer has removed its look-off attribute)', classes: LOOK_ON, attrs: { 'data-egd-focus-lookoff': '1' } },
    { name: 'both flags, look off, no animation frames', classes: [], attrs: BOTH, raf: false },
    { name: 'attribute values other than 1', classes: [], attrs: { 'data-egd-focus-lookoff': 'on', 'data-egd-card-chrome-lookoff': '1' } },
  ];
  for (const st of states) {
    const cur = makeHarness(currentBlock(), st);
    const base = makeHarness(BASE_BLOCK, st);
    cur.fire(); base.fire();
    assert.deepEqual(cur.calls, base.calls, `${st.name}: same calls as base`);
    assert.deepEqual(cur.calls, [['resizeComposer', 0]], `${st.name}: one immediate resize`);
    assert.equal(cur.rafQueue.length, 0, `${st.name}: nothing deferred`);
    // same size again: both return early
    cur.fire(); base.fire();
    assert.deepEqual(cur.calls, base.calls, `${st.name}: unchanged size returns early like base`);
  }
});

test('combination (both look-off flags, look off): the resize waits for the next frame, once, then runs', () => {
  const h = makeHarness(currentBlock(), { classes: [], attrs: BOTH });
  h.fire();
  assert.deepEqual(h.calls, [], 'no resize inside the observer callback');
  assert.equal(h.rafQueue.length, 1, 'one frame callback queued');
  h.rafQueue.shift()();
  assert.deepEqual(h.calls, [['resizeComposer', 0]], 'the queued frame resizes with the default (preserve viewport) call');
  // the size bookkeeping still advanced: the same size does not queue again
  h.fire();
  assert.equal(h.rafQueue.length, 0, 'unchanged size does not queue another frame');
  // a real change queues again
  h.body.clientHeight = 480;
  h.fire();
  assert.equal(h.rafQueue.length, 1, 'a new body height queues one more frame');
});

test('the guard reads only DOM state (no flag variables declared later in the file, no new pref or env)', () => {
  const block = currentBlock();
  const region = block.slice(block.indexOf(MARK_BEGIN), block.indexOf(MARK_END));
  assert.doesNotMatch(region, /CapEnabled|getBoolPref|getStringPref|Services\.env|readSurfacePref/);
  assert.match(region, /data-egd-focus-lookoff/);
  assert.match(region, /data-egd-card-chrome-lookoff/);
  assert.doesNotMatch(region, /egd-design-virtual/, 'the look class literal stays inside modules (same rule as the focus/chrome look-off guard tests)');
  assert.match(region, /임시 이름/);
});
