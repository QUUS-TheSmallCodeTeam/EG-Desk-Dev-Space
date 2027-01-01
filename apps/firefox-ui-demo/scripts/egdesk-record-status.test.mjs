// The Board list reports whether the Desk was saved and when the write finished. The top bar speaks only of a save that failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RECORD_STATUS_INITIAL, nextRecordStatus, recordClock, recordStatusView } from '../overlay/resources/EGDeskRecordStatus.sys.mjs';
import { DESK_STORE_NOTICES } from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const surfaceCss = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const topLevelFunction = name => surfaceSource.match(new RegExp(`  function ${name}\\([^]*?\\n  }\\n`))?.[0];
const at = (h, m, s = 0) => new Date(2026, 10, 14, h, m, s).getTime();

test('no clock time is shown before this Desk has really been written once', () => {
  assert.deepEqual(RECORD_STATUS_INITIAL, { savedAt: null, failed: false });
  assert.deepEqual(recordStatusView(RECORD_STATUS_INITIAL), { state: 'none', text: '자동 저장 확인 전', title: '', retry: false });
  for (const junk of [undefined, null, {}, { savedAt: 'yesterday' }, { savedAt: NaN }, { savedAt: -1 }]) {
    assert.equal(recordStatusView(junk).state, 'none', 'no made-up time');
  }
});

test('a successful write shows its own clock time, quietly', () => {
  const saved = nextRecordStatus(RECORD_STATUS_INITIAL, { saved: true, at: at(10, 34, 2) });
  assert.deepEqual(saved, { savedAt: at(10, 34, 2), failed: false });
  assert.deepEqual(recordStatusView(saved), {
    state: 'saved', text: '이 컴퓨터에 자동 저장됨 10:34', title: '이 컴퓨터에 자동 저장됨 10:34:02', retry: false,
  });
  assert.equal(recordClock(at(9, 5, 7)), '09:05');
  assert.equal(recordClock(at(0, 0, 0), { seconds: true }), '00:00:00');
  assert.equal(recordClock(NaN), '');
});

test('a failed write keeps the last good time and offers [다시 저장]; the next good write clears it', () => {
  const saved = nextRecordStatus(RECORD_STATUS_INITIAL, { saved: true, at: at(10, 34) });
  const failed = nextRecordStatus(saved, { saved: false, at: at(10, 40) });
  assert.deepEqual(failed, { savedAt: at(10, 34), failed: true }, 'a failure never moves the recorded time');
  assert.deepEqual(recordStatusView(failed), {
    state: 'failed', text: '자동 저장 실패', retry: true,
    title: '책상을 저장하지 못했습니다. 마지막 저장 10:34:00',
  });
  const neverSaved = nextRecordStatus(RECORD_STATUS_INITIAL, { saved: false, at: at(10, 40) });
  assert.equal(recordStatusView(neverSaved).title, '책상을 저장하지 못했습니다.');
  const copied = nextRecordStatus(neverSaved, { saved: false, copy: true, at: at(10, 40, 3) });
  assert.deepEqual([copied.failed, recordStatusView(copied).title], [true, '책상을 저장하지 못했습니다. 복구 기록에 저장됨 10:40:03']);
  assert.deepEqual(nextRecordStatus(failed, { saved: true, at: at(10, 41) }), { savedAt: at(10, 41), failed: false });
  // A save that did not run (Desk still being drawn, no clock) changes nothing.
  assert.equal(nextRecordStatus(saved, { saved: undefined, at: at(11, 0) }), saved);
  assert.equal(nextRecordStatus(saved, { saved: true, at: NaN }), saved);
});

test('an open Board menu reflects pending, successful and failed Desk writes without a redraw', () => {
  const node = () => ({ hidden: true, textContent: '', title: '', dataset: {}, attrs: {},
    setAttribute(key, value) { this.attrs[key] = value; }, removeAttribute(key) { delete this.attrs[key]; } });
  const status = node(), text = node(), retry = node();
  status.querySelector = selector => ({
    '.egd-switcher-desk-record-text': text, '.egd-switcher-desk-retry': retry,
  })[selector] || null;
  let now = at(10, 34, 2), open = true;
  const source = `let deskRecordStatus = RecordStatus.RECORD_STATUS_INITIAL, deskSaveTimer = null;
${topLevelFunction('noteDeskRecord')}
${topLevelFunction('syncDeskRecordStatus')}
${topLevelFunction('syncRailDeskRecord')}
return { noteDeskRecord, syncDeskRecordStatus, pending(value) { deskSaveTimer = value; syncDeskRecordStatus(); } };`;
  const api = new Function('RecordStatus', 'document', 'Date', source)(
    { RECORD_STATUS_INITIAL, nextRecordStatus, recordStatusView },
    { querySelector: selector => open && selector === '.egd-switcher-desk-record' ? status : null }, { now: () => now });

  api.syncDeskRecordStatus();
  assert.equal(text.textContent, '자동 저장 확인 전');
  api.noteDeskRecord(true);
  assert.deepEqual([status.dataset.state, text.textContent, status.title, retry.hidden, text.attrs.role],
    ['saved', '이 컴퓨터에 자동 저장됨 10:34', '이 컴퓨터에 자동 저장됨 10:34:02', true, undefined]);
  api.pending(1);
  assert.equal(text.textContent, '자동 저장 중…');
  api.pending(0);
  now = at(10, 40);
  api.noteDeskRecord(false);
  assert.deepEqual([status.dataset.state, text.textContent, retry.hidden, text.attrs.role],
    ['failed', '자동 저장 실패', false, 'alert']);
  now = at(10, 41);
  api.noteDeskRecord(true);
  assert.deepEqual([status.dataset.state, text.textContent, retry.hidden, text.attrs.role],
    ['saved', '이 컴퓨터에 자동 저장됨 10:41', true, undefined]);
  open = false;
  assert.doesNotThrow(() => api.noteDeskRecord(true));
});

test('Board menu colors only the save failure and hides the retry on a successful save', () => {
  assert.match(surfaceCss, /\.egd-switcher-desk-record\[data-state="failed"\] \.egd-switcher-desk-record-text \{ color: var\(--egd-danger-ink\); \}/);
  assert.match(surfaceCss, /\.egd-switcher-desk-retry\[hidden\] \{ display: none; \}/);
});

test('the current Desk has one save status row above Board search in both layouts', () => {
  const legacy = topLevelFunction('renderAgendaSwitcherPanel');
  const place = topLevelFunction('placeOntologyRenderSwitcher');
  for (const render of [legacy, place]) {
    assert.ok(render.indexOf('buildSwitcherDeskRecord()') > 0);
    assert.ok(render.indexOf('buildSwitcherDeskRecord()') < render.indexOf("class: 'egd-agenda-switch-search'"));
  }
});

test('위쪽 막대는 잘 저장될 때 조용하고, 저장하지 못하면 저장될 때까지 [다시 저장]과 함께 알린다', () => {
  const el = (tag, props, ...children) => ({ ...props, hidden: props.hidden === true, textContent: '', title: '', children: children.filter(child => typeof child === 'object') });
  const switcher = { focus() { active = switcher; } }, tries = [], notices = [];
  let rail = null, active = null, works = false, now = at(10, 34);
  const api = new Function('RecordStatus', 'document', 'Date', 'el', 'boardNotice', 'write', `let deskRecordStatus = RecordStatus.RECORD_STATUS_INITIAL, deskSaveTimer = null;
${surfaceSource.match(/  const DESK_NOT_SAVED = .*\n/)[0]}
${['buildRailDeskRecord', 'noteDeskRecord', 'syncDeskRecordStatus', 'syncRailDeskRecord'].map(topLevelFunction).join('\n')}
const persistDeskSession = options => { const saved = write(options); noteDeskRecord(saved); return saved; };
return { build: buildRailDeskRecord, noteDeskRecord, pending() { deskSaveTimer = 1; syncDeskRecordStatus(); deskSaveTimer = null; } };`)(
    { RECORD_STATUS_INITIAL, nextRecordStatus, recordStatusView },
    { querySelector: selector => (selector === '.egd-rail-record-status' ? rail : null), get activeElement() { return active; } },
    { now: () => now }, el, text => notices.push(text), options => { tries.push(options.reason); return works; });
  rail = Object.assign(api.build(), { previousElementSibling: switcher });
  const [words, again] = rail.children, press = () => again.onclick({ stopPropagation() {} });
  const shown = () => (rail.hidden ? null : [words.textContent, rail.title]);

  assert.equal(shown(), null, '아직 저장한 적이 없다');
  api.noteDeskRecord(true);
  assert.equal(shown(), null, '저장됐다');
  now = at(10, 40);
  api.noteDeskRecord(false);
  const failed = ['자동 저장 실패', '책상을 저장하지 못했습니다. 마지막 저장 10:34:00'];
  assert.deepEqual(shown(), failed);
  api.pending();
  assert.deepEqual(shown(), failed, '다음 저장을 해 보는 동안에도 그대로 있다');
  api.noteDeskRecord(false, { copy: true });
  assert.deepEqual(shown(), [failed[0], `${failed[1]}, 복구 기록에 저장됨 10:40:00`], '로컬 서버에 사본이 있어도 책상은 아직 저장되지 않았다');
  api.noteDeskRecord(false);
  active = again;
  press();
  assert.deepEqual([tries, shown(), notices.length], [['explicit'], failed, 1], '다시 해도 안 되면 무엇을 할지 말한다');
  works = true;
  press();
  assert.deepEqual([shown(), notices.length, active === switcher], [null, 1, true], '저장되면 말없이 사라지고, 자판의 초점은 보드 이름으로 간다');
  assert.match(topLevelFunction('buildDeskRail'), /buildRailDeskRecord\(\),/);
});

test('설정에도 적지 못한 책상을 "이 컴퓨터 설정에는 저장했습니다"라고 하지 않는다', () => {
  const said = [], RecoveryState = { DESK_STORE_NOTICES, createDeskStoreSync: options => ({ options }), createDeskWindowGuard: () => ({}) };
  const store = failed => new Function('RecoveryState', 'boardNotice', `let deskStoreSyncRef = null; const deskRecordStatus = { failed: ${failed} }, DESK_NOT_SAVED = 'not saved', deskStoreRequest = null;
${topLevelFunction('deskStoreSync')}
const rawDeskRecord = null, recoveryStore = () => null; return deskStoreSync().options;`)(RecoveryState, text => said.push(text));
  for (const failed of [false, true]) for (const name of ['deskTooLarge', 'deskFailed', 'boardFailed']) store(failed).onNotice(DESK_STORE_NOTICES[name]);
  assert.deepEqual(said, [DESK_STORE_NOTICES.deskTooLarge, DESK_STORE_NOTICES.deskFailed, DESK_STORE_NOTICES.boardFailed, 'not saved', 'not saved', DESK_STORE_NOTICES.boardFailed]);
});

test('an unconfirmed autosave and a saved recovery copy make different claims', () => {
  const saved = nextRecordStatus(RECORD_STATUS_INITIAL, { saved: true, at: at(10, 34) });
  assert.equal(recordStatusView(saved, { pending: true }).text, '자동 저장 중…');
  const copy = nextRecordStatus(saved, { saved: true, at: at(10, 40), copy: true });
  assert.equal(recordStatusView(copy).text, '복구 기록에 저장됨 10:40');
});
