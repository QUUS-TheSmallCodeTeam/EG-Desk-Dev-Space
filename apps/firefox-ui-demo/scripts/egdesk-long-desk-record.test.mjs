// A Desk whose record is longer than one Firefox preference may hold is saved and opened like any other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as LongPref from '../overlay/resources/EGDeskLongPref.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => src.match(new RegExp(`  function ${name}\\([^]*?\\n  }\\n`))[0];
const KEY = 'egdesk.deskSession.v1', bytes = text => new TextEncoder().encode(text).length;

// Firefox's preferences: a value over 1 MiB is refused.
function firefoxPrefs() {
  const kept = new Map();
  return { kept, broken: () => false,
    prefHasUserValue: key => kept.has(key),
    getStringPref(key, fallback) { if (!kept.has(key) && fallback === undefined) throw Error('NS_ERROR_UNEXPECTED'); return kept.get(key) ?? fallback; },
    setStringPref(key, value) { if (bytes(value) > 1024 * 1024 || this.broken(key)) throw Error('NS_ERROR_ILLEGAL_VALUE'); kept.set(key, value); },
    clearUserPref: key => { kept.delete(key); },
    getChildList: prefix => [...kept.keys()].filter(key => key.startsWith(prefix)) };
}
const desk = (savedAt, text = '') => ({ version: 1, savedAt, agenda: { id: 'desk' }, cards: [{ id: 'm', type: 'memo', runtimeState: { text } }] });
const long = (savedAt, sign = '가') => desk(savedAt, `${sign.repeat(420_000)}끝${savedAt}`);

function surface(prefs = firefoxPrefs()) {
  const api = new Function('LongPref', 'RecoveryState', 'servicesRef', 'DESK_SESSION_PREF', 'TAG', 'console',
    `let deskRecoveryStore = null;\n${['writeSurfacePref', 'recoveryStore', 'rawDeskRecord', 'savedDeskSession'].map(fn).join('\n')}
    return { save: value => writeSurfacePref(DESK_SESSION_PREF, value), raw: rawDeskRecord, open: savedDeskSession, recovery: recoveryStore() };`)(
    LongPref, RecoveryState, () => ({ prefs }), KEY, '', { warn() {} });
  return { ...api, prefs };
}

test('보통 크기의 책상은 지금까지처럼 설정 하나에만 적힌다', () => {
  const s = surface();
  assert.equal(s.open(), null, '처음 켠 컴퓨터에는 기록이 없다');
  assert.equal(s.save(desk(1, '납기 확인')), true);
  assert.deepEqual([...s.prefs.kept], [[KEY, JSON.stringify(desk(1, '납기 확인'))]]);
  assert.deepEqual(s.open(), desk(1, '납기 확인'));
  s.prefs.kept.set(KEY, '{"version":1,');
  assert.deepEqual(s.open(), { unreadable: true }, '읽을 수 없는 기록은 처음 켠 것으로 보지 않는다');
});

test('1MiB를 넘은 책상도 저장되고, 다시 열면 글자 하나까지 같다', () => {
  const s = surface();
  s.save(desk(1, '앞서 저장한 것'));
  for (const [at, sign] of [[2, '가'], [3, '😀'], [4, 'x😀'], [5, 'abc']]) {
    const now = long(at, sign);
    assert.ok(bytes(JSON.stringify(now)) > 1024 * 1024);
    assert.equal(s.save(now), true, sign);
    assert.equal(s.raw(), JSON.stringify(now), sign);
    assert.deepEqual(s.open(), now);
  }
  assert.deepEqual(JSON.parse(s.prefs.kept.get(KEY)), desk(1, '앞서 저장한 것'), '이 고침 전의 이지데스크는 앞서 저장된 책상을 연다');
  assert.equal(new Set([...s.prefs.kept.keys()].map(key => key.match(/\.long\.([ab])/)?.[1]).filter(Boolean)).size, 1, '앞서 나눠 적은 것은 남지 않는다');
});

test('다시 작아지거나 다른 판이 새로 적은 책상이 나눠 적어 둔 옛것보다 먼저다', () => {
  const s = surface();
  s.save(desk(1));
  s.save(long(2));
  s.prefs.kept.set(KEY, JSON.stringify(desk(3, '이 고침 전의 이지데스크가 적은 것')));
  assert.deepEqual(s.open(), desk(3, '이 고침 전의 이지데스크가 적은 것'));
  s.save(long(4));
  assert.deepEqual(s.open(), long(4));
  s.save(desk(5, '카드를 정리했다'));
  assert.deepEqual([...s.prefs.kept.keys()], [KEY]);
  assert.deepEqual(s.open(), desk(5, '카드를 정리했다'));
});

test('적다가 멈추면 저장하지 못했다고 하고, 앞서 저장된 책상은 그대로 열린다', () => {
  const s = surface();
  s.save(desk(1));
  s.save(long(2));
  s.prefs.broken = key => key.endsWith('1');
  assert.equal(s.save(long(3)), false);
  assert.deepEqual(s.open(), long(2));
  s.prefs.broken = () => false;
  assert.equal(s.save(desk(4, 'x'.repeat(LongPref.LONG_PREF_BYTES))), false, '한없이 적지는 않는다');
  assert.deepEqual(s.open(), long(2));
});

test('긴 책상의 원본도 복구 기록에 한 장으로 남는다', () => {
  const s = surface();
  s.save(long(1));
  const kept = s.recovery.preserve(s.raw(), 'local-chat-history-before-import');
  assert.deepEqual(s.recovery.list().map(record => [record.key, record.raw === JSON.stringify(long(1))]), [[kept.key, true]]);
  assert.equal(s.recovery.preserve(s.raw(), 'local-chat-history-before-import').key, kept.key, '같은 원본을 또 남기지 않는다');
});

test('책상은 켤 때 이 길로 읽힌다', () => {
  assert.match(src, /const deskSession = savedDeskSession\(\);/);
  assert.doesNotMatch(src, /readSurfacePref\(DESK_SESSION_PREF\)/);
});
