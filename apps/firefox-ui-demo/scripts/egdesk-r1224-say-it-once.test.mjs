// A card says a thing once: a memo is called by its first line, a card with one thing to do leaves the saying to its button.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as Memo from '../overlay/resources/EGDeskMemoState.sys.mjs';

const read = rel => fs.readFileSync(new URL(`../overlay/${rel}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js'), css = read('CSS/eg-desk-surface.uc.css'), init = read('resources/egdesk-terminal-init.js');
const cut = name => { const i = surface.indexOf(`  function ${name}(`); assert.ok(i > 0, name); return surface.slice(i, surface.indexOf('\n  }\n', i) + 5); };
const attrs = node => Object.assign(node, { on: new Set(), toggleAttribute(name, want) { if (want) node.on.add(name); else node.on.delete(name); } });

test('a memo is called by the first line written on it; one with nothing on it is called an empty memo, not a number no memo shows', () => {
  const memo = text => ({ seq: 3, text });
  assert.equal(Memo.memoName(memo('바다산업 담당자\n설치비 포함인지 전화로 확인')), '바다산업 담당자');
  assert.equal(Memo.memoName(memo('\n  \n## 납기   1주 차이\n1월 8일')), '납기 1주 차이');
  assert.equal(Memo.memoName(memo('- 부품 확인')), '부품 확인');
  for (const empty of ['', ' \n ', undefined]) assert.equal(Memo.memoName(memo(empty)), '빈 메모');
  assert.equal(Memo.memoName({ ...memo(''), replies: [{}] }), '메모', 'an answer hangs on it: it is not empty');
  assert.equal(Memo.memoName(null), '메모');
  assert.equal(Memo.memoName(memo('가'.repeat(50))), `${'가'.repeat(39)}…`);
  assert.equal(Memo.memoName(memo('바다산업 담당자 전화 확인하고 회신'), 10), '바다산업 담당자…');
});

test('the name follows the writing, is not kept in the record, and is marked as already standing on the paper', () => {
  const title = attrs({ textContent: '', title: '' });
  const root = { _memoRecord: Memo.createMemoRecord({ id: 'memo-a', seq: 1, point: { x: 0, y: 0 }, text: '첫 줄\n둘째', now: 1 }), querySelector: () => title };
  const sync = Function('MemoState', `${cut('syncMemoName')}return syncMemoName;`)(Memo);
  const before = JSON.stringify(root._memoRecord);
  sync(root); assert.deepEqual([title.textContent, title.title, [...title.on]], ['첫 줄', '첫 줄', ['data-egd-said-below']]);
  assert.equal(JSON.stringify(root._memoRecord), before);
  root._memoRecord = Memo.editMemoText(root._memoRecord, '고친 줄'); sync(root); assert.equal(title.textContent, '고친 줄');
  root._memoRecord = Memo.editMemoText(root._memoRecord, ''); sync(root); assert.deepEqual([title.textContent, [...title.on]], ['빈 메모', []]);
  assert.match(surface, /root\._memoTextDirty = true;\n\s+saveFeedback\.edit\(next\.text\);\n\s+syncMemoName\(root\);/, 'while typing, not only after saving');
});

test('look on: what the card says below is not said again in the head, but stays for a screen reader', () => {
  const rule = /\n:root\.egd-design-virtual \.egd-canvas-card > \.egd-card-header :is\(\.egd-file-card-state, \.egd-terminal-session, \.egd-memo-title\)\[data-egd-said-below\] \{([^}]*)\}/.exec(css);
  assert.ok(rule); assert.match(rule[1], /clip-path: inset\(50%\)/); assert.doesNotMatch(rule[1], /display|visibility/);
  assert.match(read('resources/surface/EGDeskSurfaceFileCard.mjs'), /toggleAttribute\?\.\('data-egd-said-below', badge\.textContent === '폴더 연결 전'\)/, 'only while the button says it');
  assert.match(read('resources/surface/EGDeskSurfaceTerminal.mjs'), /toggleAttribute\?\.\('data-egd-said-below', sessionText\.textContent === '세션 없음' && !everConnected\)/, 'a session that was up and is gone is said');
});

test('a terminal not started: the sentence in the middle stands down, an error brings the place back', () => {
  const cutInit = (a, b) => { const i = init.indexOf(a); assert.ok(i > 0, a); return init.slice(i, init.indexOf(b, i) + b.length); };
  const hidden = new Set();
  const node = { textContent: '', classList: { toggle: (name, on) => on ? hidden.add(name) : hidden.delete(name) } };
  const api = Function('document', `let designVirtualApplied = true;\n${cutInit('  const TERMINAL_IDLE_HINT', '// EGD-DESIGN-V9-TERM-END')}\nreturn { idleHintText, syncIdleHint, look: v => { designVirtualApplied = v; } };`)({ getElementById: () => node });
  node.textContent = api.idleHintText(); api.syncIdleHint(); assert.deepEqual([...hidden], ['hidden']);
  api.look(false); api.syncIdleHint(); assert.deepEqual([...hidden], [], 'the earlier look keeps its sentence');
  api.look(true); node.textContent = '터미널 연결 실패'; api.syncIdleHint(); assert.deepEqual([...hidden], [], 'a failure is never put away');
  assert.match(cutInit('  function showStatusDetail', '\n  }\n'), /statusEl\.classList\.remove\('hidden'\)/);
});

test('from too far away to read, a second press on the same card comes up to it; nearer it is an ordinary double press', () => {
  const at = surface.indexOf("    // From so far away that nothing on it can be read, a second press"), body = surface.slice(at, surface.indexOf('\n    }, true);\n', at) + 15);
  assert.ok(at > 0);
  let opened = 0;
  const run = ({ far = true, active = true, ...over } = {}) => {
    let press, came = 0, held = 0;
    const window = new EventTarget();
    const card = { id: 'c' }, state = { activeTool: 'select', activeEntityId: active ? 'c' : 'other' };
    Function('window', 'viewport', 'state', 'layer', 'comeUpToFoundCard', body)(window, { addEventListener: (_, fn) => { press = fn; } }, state, { contains: () => true }, () => { came += far ? 1 : 0; return far; });
    press({ detail: 2, button: 0, target: { closest: () => card }, preventDefault: () => { held += 1; }, stopPropagation: () => { held += 1; }, ...over });
    window.addEventListener('dblclick', () => { opened += 1; });
    opened = 0; window.dispatchEvent(new Event('dblclick')); const first = opened; window.dispatchEvent(new Event('dblclick'));
    assert.deepEqual([first, opened], came ? [0, 1] : [1, 2], 'coming up is all those two presses do; the next two are their own');
    return [came, held];
  };
  assert.deepEqual(run(), [1, 2]);
  assert.deepEqual(run({ far: false }), [0, 0], 'near: the word is picked as before');
  for (const other of [{ detail: 1 }, { detail: 3 }, { button: 2 }, { shiftKey: true }, { metaKey: true }, { active: false }, { target: { closest: () => null } }]) assert.deepEqual(run(other), [0, 0], JSON.stringify(other));
});

test('from a little further away a memo whose words can still be read gets no second name', () => {
  const at = surface.indexOf('const words = title?.hasAttribute'), line = surface.slice(at, surface.indexOf('const text = small', at));
  assert.ok(at > 0);
  const small = (zoom, { said = true, paper = 14, head = 11, folded = false } = {}) => {
    const body = { size: paper }, title = { size: head, hasAttribute: name => said && name === 'data-egd-said-below' };
    const card = { querySelector: () => body, classList: { contains: () => folded } };
    return Function('title', 'card', 'zoom', 'largest', 'readablePx', 'parsePxNumber', 'window', `${line}return small;`)(title, card, zoom, 14, 7, value => value, { getComputedStyle: node => ({ fontSize: node.size }) });
  };
  assert.equal(small(0.6), false, 'the paper is read at 60%');
  assert.equal(small(0.6, { said: false }), true, 'a small title in the head still gets its name');
  assert.equal(small(0.4), true); assert.equal(small(0.6, { folded: true }), true);
});
