// Z-DESIGN-B2-COPY: unit tests for Settings 4-tab feedback copy constants,
// dual-key middle-dot punctuation helper, context-suggest ok tone rendering,
// and D1/D2/D3 alignment across the 4 pure .sys.mjs view-model modules.
import test from 'node:test';
import assert from 'node:assert/strict';

import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as DisplaySettings from '../overlay/resources/EGDeskDisplaySettings.sys.mjs';
import * as ContextSuggestSettings from '../overlay/resources/EGDeskContextSuggestSettings.sys.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

const HAEYO_OR_HASEYO = /(?:어요|아요|예요|에요|해요|하세요)/u;
const EM_DASH = '\u2014';

function assertStrictD1(strings, label) {
  for (const s of strings) {
    assert.equal(typeof s, 'string', `${label}: expected string`);
    assert.ok(s.trim().length > 0, `${label}: non-empty`);
    assert.equal(s.includes(EM_DASH), false, `${label}: no em-dash (${s})`);
    assert.doesNotMatch(s, HAEYO_OR_HASEYO, `${label}: strict D1 합니다체 (${s})`);
  }
}

class FakeNode {
  constructor(tag, { withRemoveAttribute = true } = {}) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = '';
    this.ownText = '';
    this.value = '';
    if (withRemoveAttribute) {
      this.removeAttribute = key => this.attributes.delete(key);
    }
  }
  set innerHTML(_) { throw new Error('textContent only'); }
  set textContent(value) { this.children = []; this.ownText = String(value); }
  get textContent() { return this.ownText + this.children.map(c => c.textContent).join(''); }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
  append(...nodes) { for (const node of nodes) this.children.push(node); }
  addEventListener(type, cb) { this.listeners.set(type, cb); }
  fire(type, event = {}) { return this.listeners.get(type)?.(event); }
  all(pred, out = []) { for (const c of this.children) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
  byTestid(id) { return this.all(n => n.getAttribute('data-testid') === id); }
  classes() { return this.className.split(/\s+/).filter(Boolean); }
}

const makeDocument = (opts = {}) => ({ createElement: tag => new FakeNode(tag, opts) });

test('DECISION_FEEDBACK_TEXT exports strict D1 합니다체 copy with zero em-dashes', () => {
  const F = AccountSettingsView.DECISION_FEEDBACK_TEXT;
  assert.ok(Object.isFrozen(F));
  assert.equal(F.modeSaved('끔'), "결정 모델 모드를 '끔' 상태로 저장했습니다.");
  assert.equal(F.modeSaved('기록만'), "결정 모델 모드를 '기록만' 상태로 저장했습니다.");
  assert.equal(F.modeSaved('사용'), "결정 모델 모드를 '사용' 상태로 저장했습니다.");
  assert.equal(F.modeSaved(''), '결정 모델 모드를 저장했습니다.');
  assert.equal(F.emptyKey, '저장할 API 키를 입력해 주세요.');
  assert.equal(F.refreshed, '연결 상태를 다시 확인했습니다.');
  assert.equal(F.profileActivated('사내 계정'), "'사내 계정' 계정으로 전환했습니다.");
  assert.equal(F.profileActivated(''), '선택한 계정으로 전환했습니다.');
  assert.equal(F.profileActivated(null), '선택한 계정으로 전환했습니다.');
  assert.equal(F.profileRemoved('사내 계정'), "'사내 계정' 계정을 삭제했습니다.");
  assert.equal(F.profileRemoved(''), '계정을 삭제했습니다.');
  assert.equal(F.profileRemoved(undefined), '계정을 삭제했습니다.');

  assertStrictD1([
    F.modeSaved('끔'),
    F.modeSaved('기록만'),
    F.modeSaved('사용'),
    F.modeSaved(''),
    F.emptyKey,
    F.refreshed,
    F.profileActivated('사내 계정'),
    F.profileActivated(),
    F.profileRemoved('사내 계정'),
    F.profileRemoved(),
  ], 'DECISION_FEEDBACK_TEXT');
});

test('DECISION_PROVIDER_UI_TEXT keeps legacy keyRow, adds keyRowWithDot, and scopes displayText to dual-key active path', () => {
  const PT = AccountSettingsView.DECISION_PROVIDER_UI_TEXT;
  assert.equal(PT.keyRow('OpenAI', false, false), 'OpenAI 키 없음');
  assert.equal(PT.keyRow('OpenAI', true, false), 'OpenAI 키 저장됨');
  assert.equal(PT.keyRow('Gemini', true, true), 'Gemini 키 저장됨 (키 파일)');

  assert.equal(PT.keyRowWithDot('OpenAI', false, false), 'OpenAI 키 · 없음');
  assert.equal(PT.keyRowWithDot('OpenAI', true, false), 'OpenAI 키 · 저장됨');
  assert.equal(PT.keyRowWithDot('Gemini', true, true), 'Gemini 키 · 저장됨 (키 파일)');

  const providers = {
    main: { provider: 'gemini', model: 'gemini-decision-1' },
    models: { gemini: 'gemini-decision-1', openai: 'gpt-6-luna' },
    fallback: { state: 'off', reason: null, until: null },
    keys: {
      gemini: { saved: false, source: null },
      openai: { saved: false, source: null },
    },
  };

  // Off-path (no geminiTier): exact legacy row shape without extra keys
  const offView = AccountSettingsView.decisionProviderView(providers);
  assert.equal(offView.line, '주력 Gemini gemini-decision-1 · 대체 꺼짐 · Gemini 키 없음 · OpenAI 키 없음');
  assert.equal(offView.rows[1].text, 'OpenAI 키 없음');
  assert.equal('displayText' in offView.rows[0], false);
  assert.equal('displayText' in offView.rows[1], false);

  // Dual-key active: keeps text for legacy callers and exposes unified middle-dot displayText
  const dualView = AccountSettingsView.decisionProviderView(providers, {
    geminiTier: {
      tier: 'paid',
      saved: false,
      persisted: true,
      tiers: ['paid', 'free'],
      keys: {
        paid: { saved: false, hint: null, source: null },
        free: { saved: true, hint: '…roHg', source: 'file' },
      },
    },
  });
  assert.equal(dualView.line, '주력 Gemini gemini-decision-1 · 대체 꺼짐 · Gemini 유료 키 없음 · OpenAI 키 없음');
  assert.equal(dualView.rows[1].text, 'OpenAI 키 없음');
  assert.equal(dualView.rows[1].displayText, 'OpenAI 키 · 없음');
  assert.equal(dualView.rows[0].displayText, 'Gemini 키 · 없음');

  // server_error verification text aligns with polite D1 합니다체
  assert.equal(AccountSettingsView.decisionVerificationText('server_error'), 'OpenAI 서버 오류입니다. 잠시 뒤 다시 시도해 주세요.');
  assert.equal(AccountSettingsView.decisionVerificationText('server_error', 'gemini_paid'), 'Gemini 서버 오류입니다. 잠시 뒤 다시 시도해 주세요.');
  assertStrictD1([
    AccountSettingsView.decisionVerificationText('server_error'),
    AccountSettingsView.decisionVerificationText('server_error', 'gemini_free'),
  ], 'decisionVerificationText(server_error)');
});

test('DISPLAY_FEEDBACK_TEXT exports strict D1 합니다체 copy with zero em-dashes', () => {
  const F = DisplaySettings.DISPLAY_FEEDBACK_TEXT;
  assert.ok(Object.isFrozen(F));
  assert.equal(F.themeSaved('시스템 따라가기'), "화면 모드를 '시스템 따라가기' 상태로 적용했습니다.");
  assert.equal(F.themeSaved('밝게'), "화면 모드를 '밝게' 상태로 적용했습니다.");
  assert.equal(F.themeSaved('어둡게'), "화면 모드를 '어둡게' 상태로 적용했습니다.");
  assert.equal(F.themeSaved(''), '화면 모드를 적용했습니다.');
  assert.equal(F.motionSaved('시스템 따라가기'), "동작 줄이기를 '시스템 따라가기' 상태로 적용했습니다.");
  assert.equal(F.motionSaved('항상 줄이기'), "동작 줄이기를 '항상 줄이기' 상태로 적용했습니다.");
  assert.equal(F.motionSaved(''), '동작 줄이기 설정을 적용했습니다.');
  assert.equal(F.resetDone, '화면·입력 설정을 초기 상태로 되돌렸습니다.');

  assertStrictD1([
    F.themeSaved('시스템 따라가기'),
    F.themeSaved('밝게'),
    F.themeSaved('어둡게'),
    F.themeSaved(''),
    F.motionSaved('시스템 따라가기'),
    F.motionSaved('항상 줄이기'),
    F.motionSaved(''),
    F.resetDone,
  ], 'DISPLAY_FEEDBACK_TEXT');
});

test('CONTEXT_SUGGEST_FEEDBACK_TEXT exports strict D1 합니다체 copy and shares references on CONTEXT_SUGGEST_SETTINGS_TEXT', () => {
  const F = ContextSuggestSettings.CONTEXT_SUGGEST_FEEDBACK_TEXT;
  const T = ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT;
  assert.ok(Object.isFrozen(F));
  assert.strictEqual(T.modeSaved, F.modeSaved);
  assert.strictEqual(T.added, F.added);
  assert.strictEqual(T.removed, F.removed);

  assert.equal(F.modeSaved('항상 추천'), "자료 추천 방식을 '항상 추천' 상태로 저장했습니다.");
  assert.equal(F.modeSaved('첫 메시지에서만'), "자료 추천 방식을 '첫 메시지에서만' 상태로 저장했습니다.");
  assert.equal(F.modeSaved('추천 끄기'), "자료 추천 방식을 '추천 끄기' 상태로 저장했습니다.");
  assert.equal(F.modeSaved(''), '자료 추천 방식을 저장했습니다.');
  assert.equal(F.added('사이트 · bank.example.com'), "'사이트 · bank.example.com' 항목을 추천 제외 목록에 추가했습니다.");
  assert.equal(F.added(''), '추천 제외 목록에 항목을 추가했습니다.');
  assert.equal(F.removed('폴더 · /private'), "'폴더 · /private' 항목을 추천 제외 목록에서 뺐습니다.");
  assert.equal(F.removed(''), '추천 제외 목록에서 항목을 뺐습니다.');

  assertStrictD1([
    F.modeSaved('항상 추천'),
    F.modeSaved('첫 메시지에서만'),
    F.modeSaved('추천 끄기'),
    F.modeSaved(''),
    F.added('사이트 · bank.example.com'),
    F.added(''),
    F.removed('폴더 · /private'),
    F.removed(''),
  ], 'CONTEXT_SUGGEST_FEEDBACK_TEXT');
});

test('renderContextSuggestSettings supports tone === ok inline feedback while preserving error and empty behavior', async () => {
  const value = ContextSuggestSettings.normalizeSuggestSettings({
    mode: 'always',
    neverSuggest: [{ kind: 'site', host: 'bank.example.com' }],
    persisted: true,
  });

  // Success tone with message applies inline feedback ok classes
  const okMsg = ContextSuggestSettings.CONTEXT_SUGGEST_FEEDBACK_TEXT.modeSaved('항상 추천');
  const okSection = ContextSuggestSettings.renderContextSuggestSettings({
    document: makeDocument(),
    view: { status: 'ready', value, message: okMsg, tone: 'ok' },
  });
  const okStatus = okSection.byTestid('settings-context-suggest-status')[0];
  assert.equal(okStatus.textContent, okMsg);
  assert.equal(okStatus.getAttribute('role'), 'status');
  assert.equal(okStatus.getAttribute('data-tone'), 'ok');
  assert.ok(okStatus.classes().includes('egd-settings-inline-feedback'));
  assert.ok(okStatus.classes().includes('egd-settings-inline-feedback-ok'));

  // Subsequent validation error clears ok tone cleanly (even without removeAttribute)
  const minimalOk = ContextSuggestSettings.renderContextSuggestSettings({
    document: makeDocument({ withRemoveAttribute: false }),
    view: { status: 'ready', value, message: okMsg, tone: 'ok' },
  });
  const minInput = minimalOk.byTestid('settings-context-suggest-input')[0];
  const minAdd = minimalOk.byTestid('settings-context-suggest-add')[0];
  const minStatus = minimalOk.byTestid('settings-context-suggest-status')[0];
  minInput.value = 'not valid';
  await minAdd.fire('click');
  assert.equal(minStatus.textContent, ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT.invalid);
  assert.equal(minStatus.classes().includes('egd-settings-inline-feedback-ok'), false);
  assert.equal(minStatus.classes().includes('egd-settings-inline-feedback'), false);

  // Empty message with tone === ok does not apply ok classes
  const blankOk = ContextSuggestSettings.renderContextSuggestSettings({
    document: makeDocument(),
    view: { status: 'ready', value, message: '', tone: 'ok' },
  });
  const blankStatus = blankOk.byTestid('settings-context-suggest-status')[0];
  assert.equal(blankStatus.textContent, '');
  assert.equal(blankStatus.classes().includes('egd-settings-inline-feedback-ok'), false);
  assert.equal(blankStatus.getAttribute('data-tone'), null);

  // Legacy error / notPersisted message without tone keeps base class only
  const warnSection = ContextSuggestSettings.renderContextSuggestSettings({
    document: makeDocument(),
    view: { status: 'ready', value, message: ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT.notPersisted },
  });
  const warnStatus = warnSection.byTestid('settings-context-suggest-status')[0];
  assert.equal(warnStatus.textContent, ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT.notPersisted);
  assert.equal(warnStatus.className, 'egd-settings-form-hint egd-settings-context-suggest-status');
  assert.equal(warnStatus.getAttribute('data-tone'), null);
});

test('ONTOLOGY_MAP_V2_TEXT.title uses D3 기억 지도 진단 보기 with zero em-dashes', () => {
  assert.equal(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.title, '기억 지도 진단 보기');
  assert.equal(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.title.includes('온톨로지'), false);
  assert.equal(OntologyMapV2.ONTOLOGY_MAP_V2_TEXT.title.includes(EM_DASH), false);
});
