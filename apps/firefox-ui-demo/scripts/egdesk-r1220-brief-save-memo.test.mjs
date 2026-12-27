// Round 20261220 lane/brief: verify onSaveAsMemo never reports false success
// when memo creation fails or returns null (public-brief-coverage.md 1-2),
// and onContinueInChat handles missing global state safely.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as ErrorText from '../overlay/resources/EGDeskErrorText.sys.mjs';
import { readSurfaceSource } from './egdesk-surface-source.mjs';

const surface = readSurfaceSource();

function extractBraceBlock(head) {
  const start = surface.indexOf(head);
  assert.ok(start >= 0, `block not found: ${head}`);
  let depth = 0;
  let i = surface.indexOf('{', start + head.length - 1);
  for (; i < surface.length; i++) {
    if (surface[i] === '{') depth++;
    else if (surface[i] === '}' && --depth === 0) break;
  }
  return surface.slice(start, i + 1);
}

test('onSaveAsMemo returns false when spawnMemoCard returns null or throws (>2000 chars) and reports error notice', () => {
  const src = extractBraceBlock('      onSaveAsMemo: (markdown) => {');
  const notices = [];
  let dirtyCalls = 0;

  // Case 1: spawnMemoCard returns null -> must return false (NOT undefined -> treated as saved!)
  const ctxNull = {
    spawnMemoCard: () => null,
    computeFreeMemoPoint: () => ({ x: 100, y: 100 }),
    document: { activeElement: null, body: {}, getElementById: () => null },
    state: { activeEntityId: null, cardFullscreen: null },
    setActiveEntity: () => {},
    markAgendaDirty: () => { dirtyCalls++; },
    boardNotice: msg => notices.push(msg),
    boardDoneNotice: msg => notices.push(msg),
    ErrorText,
  };
  const handlerNull = vm.runInNewContext(`({ ${src} })`, ctxNull);
  assert.equal(handlerNull.onSaveAsMemo('# T\n\nbody'), false, 'must return false when no memo card was created');
  assert.equal(dirtyCalls, 0);
  assert.equal(notices.length, 0);

  // Case 2: spawnMemoCard throws (>2000 chars) -> must return false and emit error notice
  const ctxThrow = {
    ...ctxNull,
    spawnMemoCard: () => { throw new Error('메모는 최대 2000자까지 저장할 수 있습니다.'); },
  };
  const handlerThrow = vm.runInNewContext(`({ ${src} })`, ctxThrow);
  assert.equal(handlerThrow.onSaveAsMemo('# T\n\n' + 'a'.repeat(2005)), false, 'must return false on throw');
  assert.equal(notices.length, 1);
  assert.match(notices[0], /2000자/);

  // Case 3: spawnMemoCard succeeds -> returns true and emits success notice
  const ctxOk = {
    ...ctxNull,
    spawnMemoCard: () => ({ id: 'memo-1', isConnected: true }),
  };
  const handlerOk = vm.runInNewContext(`({ ${src} })`, ctxOk);
  assert.equal(handlerOk.onSaveAsMemo('# T\n\nok'), true);
  assert.equal(dirtyCalls, 1);
  assert.match(notices.at(-1), /메모 카드로 저장했습니다/);
});

test('onContinueInChat works safely when outer state identifier is not defined', () => {
  const src = extractBraceBlock('      onContinueInChat: (brief, prompt) => {');
  const asked = [];
  const obj = vm.runInNewContext(`({ ${src} })`, {
    visualBriefHostInstance: { askAboutBrief: (b, p) => { asked.push([b, p]); return true; } },
    deskVisualBriefHost: () => null,
    syncSideDockTriggers: () => {},
    window: { requestAnimationFrame: fn => fn() },
    document: { getElementById: () => null, activeElement: null },
  });
  assert.equal(obj.onContinueInChat({ id: 'b1' }, '질문'), true);
  assert.equal(asked.length, 1);
});
