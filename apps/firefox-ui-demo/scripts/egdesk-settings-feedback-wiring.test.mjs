import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ContextSuggestSettings from '../overlay/resources/EGDeskContextSuggestSettings.sys.mjs';
import * as DisplaySettings from '../overlay/resources/EGDeskDisplaySettings.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function slice(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `missing slice: ${start}`);
  return source.slice(a, b);
}

const fragments = [
  ['  function el(tag,', '  function svgEl('],
  ['  function normalizeSourcePart(', '\n  function '],
  ['  function sourceRefKey(', '  function browserSourceRef('],
  ['  function singletonSourceRef(', '  function normalizeOpenMode('],
  ['  function codexProfileAvatar(', '  function codexAvatarPhotoSource('],
  ['  function settingsProfileAccountKey(', '  function createSettingsProfileTransfer('],
  ['  function spawnSettingsCard(', '  function resolveBrowserCard('],
  ['  function codexBridgeNotice(', '  function codexBridgeSummary('],
].map(pair => slice(...pair)).join('\n');

function createDocumentFixture() {
  const doc = { activeElement: null };
  function makeEvents() {
    const handlers = new Map();
    return {
      addEventListener(type, fn) {
        if (!handlers.has(type)) handlers.set(type, new Set());
        handlers.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        handlers.get(type)?.delete(fn);
      },
      fire(type, extra = {}) {
        const event = {
          type,
          target: extra.target || this,
          currentTarget: this,
          stopPropagation() {},
          preventDefault() {},
          ...extra,
        };
        for (const fn of handlers.get(type) || []) fn(event);
      },
    };
  }
  function makeNode(tag, text = '') {
    const attrs = new Map();
    let ownText = text;
    const node = {
      ...makeEvents(),
      tag,
      tagName: tag.toUpperCase(),
      dataset: {},
      children: [],
      parent: null,
      style: {},
      className: '',
      hidden: false,
      value: '',
      scrollTop: 0,
      scrollLeft: 0,
      scrollCalls: [],
      ownerDocument: doc,
      setAttribute(k, v) {
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, m) => m.toUpperCase());
          this.dataset[camel] = String(v);
        }
        attrs.set(k, String(v));
      },
      removeAttribute(k) {
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, m) => m.toUpperCase());
          delete this.dataset[camel];
        }
        attrs.delete(k);
      },
      getAttribute(k) {
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, m) => m.toUpperCase());
          if (camel in this.dataset) return this.dataset[camel];
        }
        return attrs.get(k);
      },
      get id() { return this.getAttribute('id'); },
      get disabled() { return attrs.has('disabled'); },
      get isConnected() { return this === doc.documentElement || Boolean(this.parent?.isConnected); },
      appendChild(child) {
        if (child == null) return child;
        if (typeof child === 'string') child = makeNode('#text', child);
        child.remove();
        child.parent = this;
        this.children.push(child);
        return child;
      },
      append(...items) {
        for (const item of items) {
          if (item != null) this.appendChild(item);
        }
      },
      replaceChildren(...items) {
        for (const old of [...this.children]) old.remove();
        ownText = '';
        for (const item of items) {
          if (item != null) this.appendChild(item);
        }
      },
      remove() {
        if (doc.activeElement && this.contains(doc.activeElement)) doc.activeElement = null;
        if (this.parent) {
          const idx = this.parent.children.indexOf(this);
          if (idx >= 0) this.parent.children.splice(idx, 1);
        }
        this.parent = null;
      },
      contains(other) {
        return other === this || this.children.some(child => child.contains(other));
      },
      get textContent() {
        return ownText + this.children.map(child => child.textContent).join('');
      },
      set textContent(v) {
        this.replaceChildren();
        ownText = String(v ?? '');
      },
      closest(selector) {
        let cur = this;
        while (cur && cur.tag !== '#text') {
          if (cur.matches(selector)) return cur;
          cur = cur.parent;
        }
        return null;
      },
      matches(selectors) {
        return selectors.split(',').some(sel => {
          const trimmed = sel.trim();
          const parsed = /^(?:([\w-]+)|\.([\w-]+)|#([\w-]+))?((?:\[[\w-]+(?:="[^"]*")?\])*)$/.exec(trimmed);
          assert.ok(parsed, `unimplemented selector: ${sel}`);
          const [, t, cls, id, filters] = parsed;
          if (t && this.tag !== t) return false;
          if (cls && !this.classList.contains(cls)) return false;
          if (id && this.id !== id) return false;
          for (const match of filters.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
            const [, key, val] = match;
            const actual = this.getAttribute(key);
            if (val === undefined ? actual === undefined : actual !== val) return false;
          }
          return true;
        });
      },
      querySelectorAll(selector) {
        return this.children.flatMap(child => [
          ...(child.tag !== '#text' && child.matches(selector) ? [child] : []),
          ...child.querySelectorAll(selector),
        ]);
      },
      querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
      },
      focus() {
        if (this.isConnected && !this.disabled) doc.activeElement = this;
      },
      blur() {
        if (doc.activeElement === this) doc.activeElement = null;
      },
      scrollIntoView(opts) {
        assert.ok(this.isConnected, 'scrollIntoView target must be connected');
        this.scrollCalls.push(opts || true);
      },
      click() {
        assert.ok(this.isConnected && !this.hidden && !this.disabled, 'actionable connected control');
        this.fire('click');
      },
    };
    node.classList = {
      contains: key => node.className.split(/\s+/).includes(key),
      toggle(key, enabled) {
        const parts = new Set(node.className.split(/\s+/).filter(Boolean));
        if (enabled) parts.add(key);
        else parts.delete(key);
        node.className = [...parts].join(' ');
      },
      add(...keys) { for (const k of keys) this.toggle(k, true); },
      remove(...keys) { for (const k of keys) this.toggle(k, false); },
    };
    return node;
  }
  doc.documentElement = makeNode('html');
  doc.body = doc.documentElement.appendChild(makeNode('body'));
  return Object.assign(doc, makeEvents(), {
    createElement: makeNode,
    createTextNode: t => makeNode('#text', t),
    getElementById: id => doc.documentElement.querySelector(`#${id}`),
    querySelector: sel => doc.documentElement.querySelector(sel),
    querySelectorAll: sel => doc.documentElement.querySelectorAll(sel),
  });
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const drain = async () => { for (let i = 0; i < 8; i++) await settle(); };
const q = (root, sel) => root.querySelector(sel);

function mountSettings({
  tab = 'account',
  displayInit = { theme: 'system', motion: 'system' },
  decisionStatus = null,
  decisionErrors = {},
  suggestInit = null,
  suggestPersisted = true,
  engines = [],
  authStatus = { isLoggedIn: true, accountEmail: 'owner@example.test', planType: 'pro' },
  profiles = [],
  profileDetail = null,
  profileRevisions = [],
  accountViewOverride = null,
  displayModuleOverride = null,
  suggestModuleOverride = null,
} = {}) {
  const document = createDocumentFixture();
  const host = document.body.appendChild(document.createElement('main'));
  host.setAttribute('id', 'egd-canvas-layer');

  let displayState = DisplaySettings.normalizeDisplaySettings(displayInit);
  const calls = [];
  const focusCalls = [];
  let confirmCalls = 0;
  let activeEntity = null;

  const decisionServer = decisionStatus ? structuredClone(decisionStatus) : {
    configured: false,
    mode: 'on',
    store: 'configured',
    keyHint: null,
    model: 'gemini-decision-1',
    providers: {
      main: { provider: 'gemini', model: 'gemini-decision-1' },
      models: { gemini: 'gemini-decision-1', openai: 'gpt-6-luna' },
      fallback: { state: 'off', reason: null, until: null },
      keys: { gemini: { saved: false, source: null }, openai: { saved: false, source: null } },
    },
    geminiTier: {
      tier: 'paid',
      saved: false,
      persisted: true,
      tiers: ['paid', 'free'],
      keys: {
        paid: { saved: true, hint: '…PAID', source: 'saved' },
        free: { saved: false, hint: null, source: null },
      },
    },
  };

  let suggestValue = suggestInit || { mode: 'always', neverSuggest: [{ kind: 'site', host: 'keep.example.test' }], persisted: suggestPersisted };

  const state = {
    sourceRefs: { cardsByKey: {} },
    contextSuggestSettings: { status: 'ready', value: structuredClone(suggestValue), message: '' },
    codex: {
      connected: true,
      isStartingLogin: false,
      authStatus: structuredClone(authStatus),
      engines: structuredClone(engines),
      threads: [],
    },
  };

  const listeners = new Set();
  state.codexBridge = {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async refreshAuthStatus() { calls.push(['refreshAuthStatus']); },
    async refreshClaudeEngine() { calls.push(['refreshClaudeEngine']); },
    async refreshAntigravityEngine() { calls.push(['refreshAntigravityEngine']); },
    async refreshEngineProfile(id) { calls.push(['refreshEngineProfile', id]); },
    async activateEngineProfile(engineId, id) { calls.push(['activateEngineProfile', engineId, id]); },
    async removeEngineProfile(id) { calls.push(['removeEngineProfile', id]); },
    async decisionRequest(path, init = {}) {
      const method = init.method || 'GET';
      const body = init.body || null;
      calls.push(['decisionRequest', method, path, body]);
      await settle();
      if (path === '/decision/status') return structuredClone(decisionServer);
      if (path === '/decision/gemini-tier' && method === 'POST') {
        if (decisionErrors.tier) throw new Error('tier failed');
        decisionServer.geminiTier.tier = body.tier;
        return { ...structuredClone(decisionServer), ...structuredClone(decisionServer.geminiTier) };
      }
      if (path === '/decision/mode' && method === 'POST') {
        if (decisionErrors.mode) throw new Error('mode failed');
        decisionServer.mode = body.mode;
        return { mode: body.mode };
      }
      if (path.startsWith('/decision/credential') && method === 'DELETE') {
        const provider = new URL(`http://127.0.0.1${path}`).searchParams.get('provider');
        if (provider === 'gemini_paid') decisionServer.geminiTier.keys.paid = { saved: false, hint: null, source: null };
        if (provider === 'gemini_free') decisionServer.geminiTier.keys.free = { saved: false, hint: null, source: null };
        if (provider === 'openai') decisionServer.providers.keys.openai = { saved: false, source: null };
        return structuredClone(decisionServer);
      }
      if (path === '/decision/credential' && method === 'POST') {
        return { ...structuredClone(decisionServer), verification: 'verified' };
      }
      throw new Error(`unexpected decision path ${method} ${path}`);
    },
    async loadContextSuggestSettings() {
      calls.push(['loadContextSuggestSettings']);
      state.contextSuggestSettings = { status: 'ready', value: structuredClone(suggestValue), message: '' };
      return suggestValue;
    },
    async saveContextSuggestSettings(patch) {
      calls.push(['saveContextSuggestSettings', patch]);
      await settle();
      suggestValue = {
        mode: patch.mode ?? suggestValue.mode,
        neverSuggest: patch.neverSuggest ?? suggestValue.neverSuggest,
        persisted: suggestPersisted,
      };
      state.contextSuggestSettings = {
        status: 'ready',
        value: structuredClone(suggestValue),
        message: suggestPersisted ? '' : ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT.notPersisted,
      };
      return suggestValue;
    },
    profileCatalog: () => ({ status: 'ready', profiles }),
    async loadProfiles() { calls.push(['loadProfiles']); },
    createProfileTransferScope: () => ({ signal: new AbortController().signal, current: () => true, dispose() {} }),
    async profileRequest(path, init = {}) {
      const method = init.method || 'GET';
      calls.push(['profileRequest', method, path, init.body || null]);
      await settle();
      if (profileDetail && path === `/profiles/${profileDetail.id}`) return structuredClone(profileDetail);
      if (profileDetail && path === `/profiles/${profileDetail.id}/revisions`) return { revisions: structuredClone(profileRevisions) };
      if (profileDetail && path === `/profiles/${profileDetail.id}/revisions/1`) {
        return { revision: 1, body: structuredClone(profileDetail.head.body) };
      }
      if (profileDetail && path === `/profiles/${profileDetail.id}/draft` && method === 'PUT') {
        return { id: profileDetail.id, revision: profileDetail.headRevision + 1, unchanged: false };
      }
      if (profileDetail && path === `/profiles/${profileDetail.id}/lifecycle` && method === 'POST') {
        return { ok: true };
      }
      throw new Error(`unexpected profileRequest ${method} ${path}`);
    },
  };

  const ctx = {
    document,
    state,
    console,
    AccountSettingsView: accountViewOverride || AccountSettingsView,
    ChatState,
    DisplaySettings: displayModuleOverride || DisplaySettings,
    ContextSuggestSettings: suggestModuleOverride || ContextSuggestSettings,
    SurfaceState: { bridgeConnectionNotice: () => ({ state: 'online' }) },
    window: {
      setTimeout,
      clearTimeout,
      confirm() {
        confirmCalls++;
        return true;
      },
    },
    cardSeq: 0,
    cardZ: 0,
    readDisplaySettings: () => ({ ...displayState }),
    saveDisplaySettings: next => {
      displayState = DisplaySettings.normalizeDisplaySettings(next);
      calls.push(['saveDisplaySettings', displayState]);
      return displayState;
    },
    deskIcon: () => document.createElement('i'),
    closeCanvasCard() {},
    bindCardSourceRef() {},
    markAgendaDirty() {},
    setActiveEntity(node) {
      activeEntity = node;
      node?.classList?.add('egd-entity-active');
    },
    focusCanvasCard(node, opts) {
      focusCalls.push({ node, opts });
      activeEntity = node;
      node?.classList?.add('egd-entity-active');
    },
    focusOpenSourceCard: () => null,
    isCardFullscreen: () => false,
    toggleCardFullscreen() {},
    installCardHeaderFullscreenToggle() {},
    canvasZoom: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 540, height: 480 }),
    revealPlacedCanvasCard() {},
    createSettingsProfileTransfer: () => ({ mount() {}, sync() {}, dispose() {} }),
    spawnTerminalCard: () => ({ isConnected: true }),
    openHostActivityCard() {},
  };

  const out = runInNewContext(`${fragments}\n({ spawnSettingsCard })`, ctx);
  const card = out.spawnSettingsCard({ tab });
  return {
    document,
    card,
    state,
    calls,
    focusCalls,
    getConfirmCalls: () => confirmCalls,
    getDisplayState: () => displayState,
    getActiveEntity: () => activeEntity,
  };
}

test('account decision: tier switch, empty key validation, Gemini delete, and mode switch all render proximate inline feedback', async () => {
  const m = mountSettings({ tab: 'account' });
  await drain();
  const section = q(m.card, '[data-testid="settings-decision"]');
  assert.ok(section);

  // 1. Tier switch renders inline directly after settings-decision-gemini-tier with no bottom #egd-settings-decision-result duplicate
  q(m.card, '[data-testid="settings-decision-gemini-tier-option"][data-tier="free"]').click();
  await drain();
  const sectionAfterTier = q(m.card, '[data-testid="settings-decision"]');
  const tierGroup = q(sectionAfterTier, '[data-testid="settings-decision-gemini-tier"]');
  const tierOutcome = q(sectionAfterTier, '[data-testid="settings-decision-gemini-tier-outcome"]');
  assert.ok(tierOutcome, 'tier outcome rendered');
  assert.equal(tierOutcome.getAttribute('role'), 'status');
  assert.ok(tierOutcome.classList.contains('egd-settings-inline-feedback-ok'));
  assert.equal(tierOutcome.textContent, 'Gemini 무료 키로 전환했습니다.');
  assert.equal(sectionAfterTier.children.indexOf(tierOutcome), sectionAfterTier.children.indexOf(tierGroup) + 1, 'tier outcome sits immediately below tier toggle');
  assert.equal(q(sectionAfterTier, '#egd-settings-decision-result'), null, 'no bottom duplicate result');

  // 2. Empty save on Gemini slot shows inline guidance directly below that slot and focuses its input without posting
  const postsBeforeEmpty = m.calls.filter(c => c[0] === 'decisionRequest' && c[1] === 'POST').length;
  q(m.card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_free"]').click();
  const sectionAfterEmptyGemini = q(m.card, '[data-testid="settings-decision"]');
  const emptyGeminiOutcome = q(sectionAfterEmptyGemini, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_free"]');
  assert.ok(emptyGeminiOutcome, 'inline empty-key notice rendered below gemini_free');
  assert.equal(emptyGeminiOutcome.getAttribute('role'), 'alert');
  assert.equal(emptyGeminiOutcome.textContent, '저장할 API 키를 입력해 주세요.');
  const freeInput = q(sectionAfterEmptyGemini, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_free"]');
  assert.equal(m.document.activeElement, freeInput, 'empty save focuses the corresponding Gemini key input');
  assert.equal(freeInput.getAttribute('aria-describedby'), emptyGeminiOutcome.id);
  assert.equal(m.calls.filter(c => c[0] === 'decisionRequest' && c[1] === 'POST').length, postsBeforeEmpty, 'no POST on empty key');

  // 3. Empty save on OpenAI lower input shows inline guidance and focuses the OpenAI input
  q(m.card, '[data-testid="settings-decision-save"]').click();
  const sectionAfterEmptyOpenai = q(m.card, '[data-testid="settings-decision"]');
  const emptyOpenaiOutcome = q(sectionAfterEmptyOpenai, '#egd-settings-decision-result');
  assert.ok(emptyOpenaiOutcome);
  assert.equal(emptyOpenaiOutcome.getAttribute('role'), 'alert');
  assert.equal(emptyOpenaiOutcome.textContent, '저장할 API 키를 입력해 주세요.');
  assert.equal(m.document.activeElement, q(sectionAfterEmptyOpenai, '[data-testid="settings-decision-key"]'));
  assert.equal(m.calls.filter(c => c[0] === 'decisionRequest' && c[1] === 'POST').length, postsBeforeEmpty);

  // 4. Gemini paid delete renders inline directly below gemini_paid slot with no bottom #egd-settings-decision-result duplicate
  q(m.card, '[data-testid="settings-decision-gemini-delete"][data-provider="gemini_paid"]').click();
  await drain();
  const sectionAfterDelete = q(m.card, '[data-testid="settings-decision"]');
  const paidDelOutcome = q(sectionAfterDelete, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_paid"]');
  assert.ok(paidDelOutcome, 'delete outcome sits inline below gemini_paid slot');
  assert.equal(paidDelOutcome.getAttribute('role'), 'status');
  assert.match(paidDelOutcome.textContent, /Gemini 유료 키를 삭제했습니다/);
  const paidInputRow = q(sectionAfterDelete, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_paid"]').parent;
  assert.equal(sectionAfterDelete.children.indexOf(paidDelOutcome), sectionAfterDelete.children.indexOf(paidInputRow) + 1);
  assert.equal(q(sectionAfterDelete, '#egd-settings-decision-result'), null, 'no bottom duplicate after Gemini slot delete');
  assert.match(q(sectionAfterDelete, '[data-testid="settings-decision-result"]').textContent, /Gemini 유료 키를 삭제했습니다/);

  // 5. Mode switch renders inline directly below mode toggle with role="status"
  q(m.card, '[data-testid="settings-decision-mode"][data-mode="advisory"]').click();
  await drain();
  const sectionAfterMode = q(m.card, '[data-testid="settings-decision"]');
  const modeGroup = q(sectionAfterMode, '[data-testid="settings-decision-mode"]').parent;
  const modeOutcome = q(sectionAfterMode, '[data-testid="settings-decision-mode-outcome"]');
  assert.ok(modeOutcome, 'mode outcome rendered');
  assert.equal(modeOutcome.getAttribute('role'), 'status');
  assert.ok(modeOutcome.classList.contains('egd-settings-inline-feedback-ok'));
  assert.equal(modeOutcome.textContent, "결정 모델 모드를 '기록만' 상태로 저장했습니다.");
  assert.equal(sectionAfterMode.children.indexOf(modeOutcome), sectionAfterMode.children.indexOf(modeGroup) + 1, 'mode outcome sits immediately below mode radiogroup');
});

test('account cards: ChatGPT, Claude, Antigravity refresh and Engine profile use/refresh/remove show status feedback', async () => {
  const engines = [
    {
      id: 'codex',
      installed: true,
      status: 'ready',
      profiles: [
        { id: 'codex-default', label: 'ChatGPT', owned: false, active: true, auth: { status: 'signedIn' } },
        { id: 'codex-11112222', label: '업무용', owned: true, active: false, status: 'available', auth: { status: 'signedIn' } },
      ],
    },
    {
      id: 'claude',
      installed: true,
      status: 'ready',
      version: '2.1.300',
      versionStatus: 'supported',
      profileAddAndLogin: true,
      profiles: [
        { id: 'claude-default', label: 'Claude', owned: false, active: true, auth: { status: 'signedIn', method: 'claudeai', account: 'me@example.test' } },
        { id: 'claude-aa112233', label: '회사', owned: true, active: false, status: 'available', auth: { status: 'signedIn', method: 'claudeai', account: 'work@example.test' } },
      ],
    },
    {
      id: 'antigravity',
      installed: true,
      status: 'ready',
      profiles: [
        { id: 'antigravity-default', label: 'Antigravity', owned: false, active: true, auth: { status: 'signedIn' } },
      ],
    },
  ];
  const m = mountSettings({ tab: 'account', engines });
  await drain();

  // ChatGPT refresh
  q(m.card, '[data-testid="settings-account-refresh"]').click();
  await drain();
  const chatgptRes = q(m.card, '[data-testid="settings-account-result"]');
  assert.ok(chatgptRes);
  assert.equal(chatgptRes.getAttribute('role'), 'status');
  assert.equal(chatgptRes.textContent, '연결 상태를 다시 확인했습니다.');

  // Claude refresh
  q(m.card, '[data-testid="settings-claude-refresh"]').click();
  await drain();
  const claudeRes = q(m.card, '[data-testid="settings-claude-result"]');
  assert.ok(claudeRes);
  assert.equal(claudeRes.getAttribute('role'), 'status');
  assert.equal(claudeRes.textContent, '연결 상태를 다시 확인했습니다.');

  // Antigravity refresh
  q(m.card, '[data-testid="settings-antigravity-refresh"]').click();
  await drain();
  const agyRes = q(m.card, '[data-testid="settings-antigravity-result"]');
  assert.ok(agyRes);
  assert.equal(agyRes.getAttribute('role'), 'status');
  assert.equal(agyRes.textContent, '연결 상태를 다시 확인했습니다.');

  // Codex owned profile refresh
  q(q(m.card, '[data-testid="settings-profiles-codex"]'), '[data-testid="settings-profile-refresh"]').click();
  await drain();
  const codexProfileRes = q(q(m.card, '[data-testid="settings-profiles-codex"]'), '[data-testid="settings-profile-result"]');
  assert.ok(codexProfileRes);
  assert.equal(codexProfileRes.getAttribute('role'), 'status');
  assert.equal(codexProfileRes.textContent, '연결 상태를 다시 확인했습니다.');

  // Claude owned profile activate ('사용')
  const claudeProfiles = q(m.card, '[data-testid="settings-profiles-claude"]');
  q(claudeProfiles, '[data-testid="settings-profile-use"]').click();
  await drain();
  let claudeProfileRes = q(q(m.card, '[data-testid="settings-profiles-claude"]'), '[data-testid="settings-profile-result"]');
  assert.ok(claudeProfileRes);
  assert.equal(claudeProfileRes.getAttribute('role'), 'status');
  assert.equal(claudeProfileRes.textContent, "'회사' 계정으로 전환했습니다.");

  // Claude owned profile remove ('삭제')
  q(q(m.card, '[data-testid="settings-profiles-claude"]'), '[data-testid="settings-profile-remove"]').click();
  await drain();
  claudeProfileRes = q(q(m.card, '[data-testid="settings-profiles-claude"]'), '[data-testid="settings-profile-result"]');
  assert.ok(claudeProfileRes);
  assert.equal(claudeProfileRes.getAttribute('role'), 'status');
  assert.equal(claudeProfileRes.textContent, "'회사' 계정을 삭제했습니다.");
});

test('display tab: choice feedback, context-suggest completion feedback, and reset feedback/focus', async () => {
  const m = mountSettings({ tab: 'display', displayInit: { theme: 'system', motion: 'system' } });
  await drain();

  // Theme choice shows proximate inline feedback directly below theme radiogroup
  q(m.card, '[data-testid="settings-display-theme-dark"]').click();
  const themeGroup = q(m.card, '[data-testid="settings-display-theme"]');
  const themeFeedback = q(m.card, '[data-testid="settings-display-feedback"][data-field="theme"]');
  assert.ok(themeFeedback);
  assert.equal(themeFeedback.getAttribute('role'), 'status');
  assert.ok(themeFeedback.classList.contains('egd-settings-inline-feedback-ok'));
  assert.equal(themeFeedback.textContent, "화면 모드를 '어둡게' 상태로 적용했습니다.");
  assert.equal(themeGroup.parent.children.indexOf(themeFeedback), themeGroup.parent.children.indexOf(themeGroup) + 1);

  // Motion choice shows proximate inline feedback directly below motion radiogroup
  q(m.card, '[data-testid="settings-display-motion-reduce"]').click();
  const motionFeedback = q(m.card, '[data-testid="settings-display-feedback"][data-field="motion"]');
  assert.ok(motionFeedback);
  assert.equal(motionFeedback.getAttribute('role'), 'status');
  assert.equal(motionFeedback.textContent, "동작 줄이기를 '항상 줄이기' 상태로 적용했습니다.");

  // Context suggest onMode, onAdd, onRemove populate state.contextSuggestSettings.message + tone='ok'
  q(m.card, '[data-testid="settings-context-suggest-mode-off"]').click();
  await drain();
  assert.equal(m.state.contextSuggestSettings.tone, 'ok');
  let csStatus = q(m.card, '[data-testid="settings-context-suggest-status"]');
  assert.equal(csStatus.getAttribute('role'), 'status');
  assert.ok(csStatus.classList.contains('egd-settings-inline-feedback-ok'));
  assert.match(csStatus.textContent, /추천 끄기.*저장했습니다/);

  const csInput = q(m.card, '[data-testid="settings-context-suggest-input"]');
  csInput.value = 'private.example.test';
  q(m.card, '[data-testid="settings-context-suggest-add"]').click();
  await drain();
  assert.equal(m.state.contextSuggestSettings.tone, 'ok');
  csStatus = q(m.card, '[data-testid="settings-context-suggest-status"]');
  assert.match(csStatus.textContent, /private\.example\.test.*추가했습니다/);

  const removeBtns = m.card.querySelectorAll('.egd-settings-context-suggest-remove');
  removeBtns[0].click();
  await drain();
  assert.equal(m.state.contextSuggestSettings.tone, 'ok');
  csStatus = q(m.card, '[data-testid="settings-context-suggest-status"]');
  assert.match(csStatus.textContent, /뺐습니다/);

  // Display reset displays explicit confirmation next to button and keeps focus on the status line
  q(m.card, '[data-testid="settings-display-reset"]').click();
  const resetNote = q(m.card, '[data-testid="settings-display-reset-note"]');
  assert.equal(resetNote.getAttribute('role'), 'status');
  assert.equal(resetNote.getAttribute('tabindex'), '-1');
  assert.equal(resetNote.textContent, '화면·입력 설정을 초기 상태로 되돌렸습니다.');
  assert.equal(m.document.activeElement, resetNote);
});

test('data tab: display reset keeps proximate focus on status line instead of jumping to top tab bar', async () => {
  const m = mountSettings({ tab: 'data', displayInit: { theme: 'dark', motion: 'system' } });
  await drain();

  const dataTabBtn = q(m.card, '[data-testid="settings-tab-data"]');
  q(m.card, '[data-testid="settings-display-reset"]').click();
  const resetNote = q(m.card, '[data-testid="settings-display-reset-note"]');
  assert.equal(resetNote.getAttribute('role'), 'status');
  assert.equal(resetNote.getAttribute('tabindex'), '-1');
  assert.equal(resetNote.textContent, '화면·입력 설정을 초기 상태로 되돌렸습니다.');
  assert.equal(m.document.activeElement, resetNote, 'focus stays on proximate reset status line');
  assert.notEqual(m.document.activeElement, dataTabBtn, 'focus does not jump back to top tab bar');
});

test('agents tab: inline danger confirm replaces window.confirm and revertTo scrolls notice into view', async () => {
  const detail = {
    id: 'agent-qa-1',
    lifecycle: 'active',
    origin: 'user',
    activeRevision: 2,
    headRevision: 2,
    hasDraft: false,
    active: { revision: 2, body: { name: '검토 도우미', role: '문서 검토', personality: { tone: 'plain' }, expertise: [], instructions: '' } },
    head: { revision: 2, body: { name: '검토 도우미', role: '문서 검토', personality: { tone: 'plain' }, expertise: [], instructions: '' } },
  };
  const revisions = [
    { revision: 2, parentRevision: 1, createdAt: Date.now() },
    { revision: 1, parentRevision: null, createdAt: Date.now() - 60000 },
  ];
  const m = mountSettings({
    tab: 'agents',
    profiles: [{ id: detail.id, name: '검토 도우미', role: '문서 검토', lifecycle: 'active', activeRevision: 2, headRevision: 2 }],
    profileDetail: detail,
    profileRevisions: revisions,
  });
  m.card._settingsOpenProfile(detail.id);
  await drain();

  // Clicking revertTo scrolls noticeLine into view
  const revertBtn = m.card.querySelectorAll('button').find(btn => btn.textContent === '이 버전으로 되돌리기');
  assert.ok(revertBtn, 'revert button present for revision 1');
  revertBtn.click();
  await drain();
  const revertNotice = q(m.card, '[data-testid="settings-agent-notice"]');
  assert.ok(revertNotice);
  assert.match(revertNotice.textContent, /버전 1 내용으로 새 초안/);
  assert.equal(revertNotice.scrollCalls.at(-1)?.block, 'nearest', 'revertTo scrolls notice into view');

  // Clicking delete opens Calm Desk inline danger confirm without calling window.confirm
  const lifecycleBefore = m.calls.filter(c => c[0] === 'profileRequest' && String(c[2]).endsWith('/lifecycle')).length;
  q(m.card, '[data-testid="settings-agent-delete"]').click();
  assert.equal(m.getConfirmCalls(), 0, 'native window.confirm is never called');
  assert.equal(m.calls.filter(c => c[0] === 'profileRequest' && String(c[2]).endsWith('/lifecycle')).length, lifecycleBefore);
  const confirmPanel = q(m.card, '[data-testid="settings-agent-delete-confirm"]');
  assert.ok(confirmPanel, 'inline danger confirm panel rendered');
  assert.ok(confirmPanel.classList.contains('egd-settings-account-confirm-danger'));

  // Cancel closes inline confirm with zero delete calls
  q(confirmPanel, '[data-testid="settings-agent-delete-confirm-cancel"]').click();
  assert.equal(q(m.card, '[data-testid="settings-agent-delete-confirm"]'), null);
  assert.equal(m.calls.filter(c => c[0] === 'profileRequest' && String(c[2]).endsWith('/lifecycle')).length, lifecycleBefore);

  // Confirm executes delete and scrolls list notice into view
  q(m.card, '[data-testid="settings-agent-delete"]').click();
  q(m.card, '[data-testid="settings-agent-delete-confirm-ok"]').click();
  await drain();
  assert.equal(m.getConfirmCalls(), 0);
  assert.equal(m.calls.filter(c => c[0] === 'profileRequest' && String(c[2]).endsWith('/lifecycle')).length, lifecycleBefore + 1);
  const deletedNotice = q(m.card, '[data-testid="settings-agent-notice"]');
  assert.ok(deletedNotice);
  assert.match(deletedNotice.textContent, /검토 도우미 Agent를 삭제했습니다/);
  assert.equal(deletedNotice.scrollCalls.at(-1)?.block, 'nearest');
});

test('settings card D-12 focus retention, Batch 2 optional copy hooks, and memo placeholder', async () => {
  // Batch 2 optional constants are used automatically when present
  const m = mountSettings({
    tab: 'display',
    displayInit: { theme: 'dark', motion: 'system' },
    displayModuleOverride: {
      ...DisplaySettings,
      DISPLAY_FEEDBACK_TEXT: {
        themeSaved: label => `[B2] 화면: ${label}`,
        motionSaved: label => `[B2] 동작: ${label}`,
        resetDone: '[B2] 초기화 완료',
      },
    },
  });
  await drain();

  // D-12: mousedown on .egd-settings-shell calls focusCanvasCard(card, { skipClearance: true })
  const shell = q(m.card, '.egd-settings-shell');
  assert.ok(shell);
  m.card.classList.remove('egd-entity-active');
  const beforeFocus = m.focusCalls.length;
  shell.fire('mousedown');
  assert.equal(m.focusCalls.length, beforeFocus + 1);
  assert.equal(m.focusCalls.at(-1).node, m.card);
  assert.equal(m.focusCalls.at(-1).opts?.skipClearance, true);
  assert.ok(m.card.classList.contains('egd-entity-active'));

  // Batch 2 display hook check
  q(m.card, '[data-testid="settings-display-theme-light"]').click();
  assert.equal(q(m.card, '[data-testid="settings-display-feedback"][data-field="theme"]').textContent, '[B2] 화면: 밝게');
  q(m.card, '[data-testid="settings-display-reset"]').click();
  assert.equal(q(m.card, '[data-testid="settings-display-reset-note"]').textContent, '[B2] 초기화 완료');

  // Memo placeholder uses 합니다체 and delete UI routes through inline confirm panel
  const settingsSource = slice('  function spawnSettingsCard(', '  function resolveBrowserCard(');
  assert.match(settingsSource, /settings-agent-delete-confirm-ok[\s\S]*changeLifecycle\(detail, 'delete', agents\.confirmDelete\?\.name \|\| body\.name \|\| 'Agent', \{ confirmed: true \}\)/);
  assert.match(source, /class: 'egd-memo-text', placeholder: '메모를 입력합니다'/);
});

test('error paths and non-persisted context suggest keep alert/warning semantics and Batch 2 account/suggest hooks work', async () => {
  const errMount = mountSettings({
    tab: 'account',
    decisionErrors: { tier: true, mode: true },
  });
  await drain();
  q(errMount.card, '[data-testid="settings-decision-gemini-tier-option"][data-tier="free"]').click();
  await drain();
  const tierErr = q(errMount.card, '[data-testid="settings-decision-gemini-tier-outcome"]');
  assert.ok(tierErr);
  assert.equal(tierErr.getAttribute('role'), 'alert');
  assert.equal(tierErr.textContent, 'Gemini 키 선택을 저장하지 못했습니다.');

  q(errMount.card, '[data-testid="settings-decision-mode"][data-mode="off"]').click();
  await drain();
  const modeErr = q(errMount.card, '[data-testid="settings-decision-mode-outcome"]');
  assert.ok(modeErr);
  assert.equal(modeErr.getAttribute('role'), 'alert');
  assert.equal(modeErr.textContent, '모드를 저장하지 못했습니다.');

  // Non-persisted context suggest preserves notPersisted warning rather than overwriting with ok text
  const npMount = mountSettings({ tab: 'display', suggestPersisted: false });
  await drain();
  q(npMount.card, '[data-testid="settings-context-suggest-mode-off"]').click();
  await drain();
  assert.equal(
    q(npMount.card, '[data-testid="settings-context-suggest-status"]').textContent,
    ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT.notPersisted,
  );

  // Batch 2 DECISION_FEEDBACK_TEXT and CONTEXT_SUGGEST_FEEDBACK_TEXT hooks
  const b2Account = mountSettings({
    tab: 'account',
    accountViewOverride: {
      ...AccountSettingsView,
      DECISION_FEEDBACK_TEXT: {
        emptyKey: '[B2] 키를 입력해 주세요.',
        modeSaved: label => `[B2] 모드: ${label}`,
        refreshed: '[B2] 다시 확인 완료',
      },
    },
  });
  await drain();
  q(b2Account.card, '[data-testid="settings-decision-save"]').click();
  assert.equal(q(b2Account.card, '#egd-settings-decision-result').textContent, '[B2] 키를 입력해 주세요.');
  q(b2Account.card, '[data-testid="settings-decision-mode"][data-mode="off"]').click();
  await drain();
  assert.equal(q(b2Account.card, '[data-testid="settings-decision-mode-outcome"]').textContent, '[B2] 모드: 끔');
  q(b2Account.card, '[data-testid="settings-account-refresh"]').click();
  await drain();
  assert.equal(q(b2Account.card, '[data-testid="settings-account-result"]').textContent, '[B2] 다시 확인 완료');

  const b2Suggest = mountSettings({
    tab: 'display',
    suggestModuleOverride: {
      ...ContextSuggestSettings,
      CONTEXT_SUGGEST_FEEDBACK_TEXT: {
        modeSaved: label => `[B2] 추천 모드: ${label}`,
        added: label => `[B2] 추가: ${label}`,
        removed: label => `[B2] 제거: ${label}`,
      },
    },
  });
  await drain();
  q(b2Suggest.card, '[data-testid="settings-context-suggest-mode-off"]').click();
  await drain();
  assert.equal(q(b2Suggest.card, '[data-testid="settings-context-suggest-status"]').textContent, '[B2] 추천 모드: 추천 끄기');
});

test('Z-DESIGN-V2-UX: OpenAI dot displayText, empty key warn tone, delete null-guard fallback, and data tab link class', async () => {
  // 1. OpenAI key row renders middle-dot displayText when geminiTier is active, and keeps plain row.text when geminiTier is off
  const dualMount = mountSettings({ tab: 'account' });
  await drain();
  const dualOpenAiRow = q(dualMount.card, '[data-testid="settings-decision-provider-key"][data-provider="openai"]');
  assert.ok(dualOpenAiRow, 'OpenAI provider row rendered in dual-tier mode');
  assert.equal(dualOpenAiRow.textContent, 'OpenAI 키 · 없음');

  const dualSavedMount = mountSettings({
    tab: 'account',
    decisionStatus: {
      configured: true,
      mode: 'on',
      store: 'configured',
      keyHint: null,
      model: 'gemini-decision-1',
      providers: {
        main: { provider: 'gemini', model: 'gemini-decision-1' },
        models: { gemini: 'gemini-decision-1', openai: 'gpt-6-luna' },
        fallback: { state: 'ready', reason: null, until: null },
        keys: { gemini: { saved: true, source: 'saved' }, openai: { saved: true, source: 'saved' } },
      },
      geminiTier: {
        tier: 'paid',
        saved: true,
        persisted: true,
        tiers: ['paid', 'free'],
        keys: {
          paid: { saved: true, hint: '…PAID', source: 'saved' },
          free: { saved: false, hint: null, source: null },
        },
      },
    },
  });
  await drain();
  const dualSavedOpenAiRow = q(dualSavedMount.card, '[data-testid="settings-decision-provider-key"][data-provider="openai"]');
  assert.ok(dualSavedOpenAiRow.textContent.includes('OpenAI 키 · 저장됨'));

  const tierOffMount = mountSettings({
    tab: 'account',
    decisionStatus: {
      configured: false,
      mode: 'on',
      store: 'configured',
      keyHint: null,
      model: 'gemini-decision-1',
      providers: {
        main: { provider: 'gemini', model: 'gemini-decision-1' },
        models: { gemini: 'gemini-decision-1', openai: 'gpt-6-luna' },
        fallback: { state: 'off', reason: null, until: null },
        keys: { gemini: { saved: false, source: null }, openai: { saved: false, source: null } },
      },
    },
  });
  await drain();
  const tierOffOpenAiRow = q(tierOffMount.card, '[data-testid="settings-decision-provider-key"][data-provider="openai"]');
  assert.ok(tierOffOpenAiRow, 'OpenAI provider row rendered when geminiTier is off');
  assert.equal(tierOffOpenAiRow.textContent, 'OpenAI 키 없음', 'flag-off falls back to row.text unchanged');

  // 2. Empty API key inline feedback has data-tone="warn" and egd-settings-inline-feedback-warn while keeping role="alert", classes, testid, and clearing input
  const freeInputBefore = q(dualMount.card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_free"]');
  freeInputBefore.value = '   ';
  q(dualMount.card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_free"]').click();
  const emptyGeminiOutcome = q(dualMount.card, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_free"]');
  assert.ok(emptyGeminiOutcome);
  assert.equal(emptyGeminiOutcome.getAttribute('role'), 'alert');
  assert.equal(emptyGeminiOutcome.getAttribute('data-tone'), 'warn');
  assert.ok(emptyGeminiOutcome.classList.contains('egd-settings-decision-result'));
  assert.ok(emptyGeminiOutcome.classList.contains('egd-settings-inline-feedback'));
  assert.ok(emptyGeminiOutcome.classList.contains('egd-settings-inline-feedback-warn'));
  assert.equal(q(dualMount.card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_free"]').value, '');

  const openaiInputBefore = q(dualMount.card, '[data-testid="settings-decision-key"]');
  openaiInputBefore.value = '   ';
  q(dualMount.card, '[data-testid="settings-decision-save"]').click();
  const emptyOpenAiOutcome = q(dualMount.card, '[data-testid="settings-decision-result"]');
  assert.ok(emptyOpenAiOutcome);
  assert.equal(emptyOpenAiOutcome.getAttribute('role'), 'alert');
  assert.equal(emptyOpenAiOutcome.getAttribute('data-tone'), 'warn');
  assert.ok(emptyOpenAiOutcome.classList.contains('egd-settings-decision-result'));
  assert.ok(emptyOpenAiOutcome.classList.contains('egd-settings-inline-feedback'));
  assert.ok(emptyOpenAiOutcome.classList.contains('egd-settings-inline-feedback-warn'));
  assert.equal(q(dualMount.card, '[data-testid="settings-decision-key"]').value, '');

  // Non-empty delete/save outcomes do not carry data-tone="warn"
  q(dualMount.card, '[data-testid="settings-decision-gemini-delete"][data-provider="gemini_paid"]').click();
  await drain();
  const paidDelOutcome = q(dualMount.card, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_paid"]');
  assert.equal(paidDelOutcome.getAttribute('data-tone'), undefined);
  assert.equal(paidDelOutcome.classList.contains('egd-settings-inline-feedback-warn'), false);

  // 3. Agent delete confirm fallback safely handles unnamed agent detail
  const unnamedDetail = {
    id: 'agent-qa-unnamed',
    lifecycle: 'active',
    origin: 'user',
    activeRevision: 1,
    headRevision: 1,
    hasDraft: false,
    active: { revision: 1, body: { name: '', role: '', personality: { tone: 'plain' }, expertise: [], instructions: '' } },
    head: { revision: 1, body: { name: '', role: '', personality: { tone: 'plain' }, expertise: [], instructions: '' } },
  };
  const agentMount = mountSettings({
    tab: 'agents',
    profiles: [{ id: unnamedDetail.id, name: '', role: '', lifecycle: 'active', activeRevision: 1, headRevision: 1 }],
    profileDetail: unnamedDetail,
    profileRevisions: [{ revision: 1, parentRevision: null, createdAt: Date.now() }],
  });
  agentMount.card._settingsOpenProfile(unnamedDetail.id);
  await drain();
  q(agentMount.card, '[data-testid="settings-agent-delete"]').click();
  q(agentMount.card, '[data-testid="settings-agent-delete-confirm-ok"]').click();
  await drain();
  assert.match(q(agentMount.card, '[data-testid="settings-agent-notice"]').textContent, /Agent Agent를 삭제했습니다/);

  // 4. Data & Reset tab navigation buttons carry egd-settings-data-tab-link while preserving class, text, and tab switch
  const dataMount = mountSettings({ tab: 'data' });
  await drain();
  const openAccountBtn = q(dataMount.card, '[data-testid="settings-data-open-account"]');
  const openAgentsBtn = q(dataMount.card, '[data-testid="settings-data-open-agents"]');
  assert.ok(openAccountBtn, 'open account tab link present');
  assert.ok(openAgentsBtn, 'open agents tab link present');
  for (const [btn, expectedText] of [[openAccountBtn, '계정 탭 열기'], [openAgentsBtn, 'Agent 관리 탭 열기']]) {
    assert.ok(btn.classList.contains('egd-settings-link'), `${expectedText} keeps egd-settings-link`);
    assert.ok(btn.classList.contains('egd-settings-data-tab-link'), `${expectedText} has egd-settings-data-tab-link`);
    assert.equal(btn.textContent, expectedText);
  }
  openAccountBtn.click();
  assert.equal(q(dataMount.card, '[data-testid="settings-tab-account"]').getAttribute('aria-selected'), 'true');
  q(dataMount.card, '[data-testid="settings-tab-data"]').click();
  q(dataMount.card, '[data-testid="settings-data-open-agents"]').click();
  assert.equal(q(dataMount.card, '[data-testid="settings-tab-agents"]').getAttribute('aria-selected'), 'true');
});
