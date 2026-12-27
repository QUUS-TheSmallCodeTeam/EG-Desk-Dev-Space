import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';

// No prebuilt Settings/control nodes: only the document, mount point and DM draft
// are furnished. All account contents and shell actions come from Surface source.
function documentFixture() {
  const doc = { activeElement: null };
  function events() {
    const handlers = new Map();
    return {
      addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type).add(fn); },
      removeEventListener(type, fn) { handlers.get(type)?.delete(fn); },
      fire(type, target = this) { for (const fn of handlers.get(type) || []) fn({ type, target, currentTarget: this, stopPropagation() {}, preventDefault() {} }); },
    };
  }
  function node(tag, text = '') {
    const attrs = new Map();
    const n = { ...events(), tag, dataset: {}, children: [], parent: null, style: {}, className: '', hidden: false,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return k.startsWith('data-') ? this.dataset[k.slice(5).replace(/-([a-z])/g, (_, m) => m.toUpperCase())] : attrs.get(k); },
      get id() { return this.getAttribute('id'); }, get disabled() { return attrs.has('disabled'); },
      get isConnected() { return this === doc.documentElement || !!this.parent?.isConnected; },
      appendChild(child) { child.remove(); child.parent = this; this.children.push(child); return child; },
      replaceChildren(...children) { for (const old of [...this.children]) old.remove(); text = ''; for (const child of children) this.appendChild(child); },
      remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; },
      contains(other) { return other === this || this.children.some(child => child.contains(other)); },
      get textContent() { return text + this.children.map(child => child.textContent).join(''); },
      set textContent(value) { this.replaceChildren(); text = value; },
      matches(selectors) { return selectors.split(',').some(selector => {
        const parsed = /^(?:([\w-]+)|\.([\w-]+)|#([\w-]+))?((?:\[[\w-]+="[^"]*"\])*)$/.exec(selector.trim());
        assert.ok(parsed, `unimplemented selector: ${selector}`);
        const [, tag, cls, id, filters] = parsed;
        return (!tag || this.tag === tag) && (!cls || this.classList.contains(cls)) && (!id || this.id === id)
          && [...filters.matchAll(/\[([\w-]+)="([^"]*)"\]/g)].every(([, key, value]) => this.getAttribute(key) === value);
      }); },
      querySelectorAll(selector) { return this.children.flatMap(child => [...(child.tag !== '#text' && child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); },
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
      focus() { if (this.isConnected && !this.disabled) doc.activeElement = this; },
      blur() { if (doc.activeElement === this) doc.activeElement = null; },
      scrollIntoView() { assert.ok(this.isConnected); this.scrolled = true; },
      click() { assert.ok(this.isConnected && !this.hidden && !this.disabled, 'connected actionable product control'); this.fire('click'); },
    };
    n.classList = {
      contains: key => n.className.split(/\s+/).includes(key),
      toggle(key, enabled) { const parts = new Set(n.className.split(/\s+/).filter(Boolean)); if (enabled) parts.add(key); else parts.delete(key); n.className = [...parts].join(' '); },
      add(...keys) { for (const key of keys) this.toggle(key, true); },
      remove(...keys) { for (const key of keys) this.toggle(key, false); },
    };
    return n;
  }
  doc.documentElement = node('html');
  return Object.assign(doc, events(), { createElement: node, createTextNode: text => node('#text', text),
    getElementById: id => doc.documentElement.querySelector(`#${id}`), querySelectorAll: selector => doc.documentElement.querySelectorAll(selector) });
}

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function slice(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}
// Evaluate only the key handler. Its action names resolve to counters, never
// to the account, provider or agent implementations in the surrounding form.
function settingsKeyHandler(id, counters) {
  const anchor = `testid: 'settings-${id}'`;
  const start = source.indexOf(anchor);
  assert.ok(start >= 0, anchor);
  const block = source.slice(start, start + 1400);
  const match = /(?:onkeydown: |\.addEventListener\('keydown', )(\(ev(?:ent)?\) => \{)/.exec(block);
  assert.ok(match, anchor);
  const body = block.slice(match.index + match[0].length - match[1].length);
  let depth = 0;
  for (let i = body.indexOf('{'); i < body.length; i++) {
    if (body[i] === '{') depth++;
    if (body[i] === '}' && --depth === 0) return runInNewContext(`(${body.slice(0, i + 1)})`, counters);
  }
  assert.fail(`missing key handler end: ${id}`);
}

for (const [id, key, action] of [
  ['account-confirm', 'Escape', 'cancel'], ['claude-key-confirm', 'Escape', 'keyDecline'],
  ['decision-key', 'Enter', 'single'], ['decision-gemini-key', 'Enter', 'slot'],
  ['agent-delete-confirm', 'Escape', 'redraw'], ['agent-chip-input', 'Enter', 'add'],
  ['agent-save', 'Escape', 'cancelForm'], ['agent-save', 's', 'saveDraft'],
]) {
  test(`settings ${id} ${key} acts once without consuming IME, repeat or handled keys`, () => {
    const calls = [], input = {}, slotInput = {};
    const counters = {
      agents: { busy: false }, claudeBusy: false, input, slotInput, slot: { provider: 'slot' },
      cancelAccountConfirm: () => calls.push('cancel'), runClaudeAction: name => calls.push(name),
      saveDecisionKey: (field, provider) => {
        assert.equal(field, provider ? slotInput : input);
        calls.push(provider ?? 'single');
      },
      renderAgentsTab: () => calls.push('redraw'), add: () => calls.push('add'),
      cancelAgentForm: () => calls.push('cancelForm'), saveDraft: () => calls.push('saveDraft'),
      contentArea: { querySelector: selector => ({ focus: opts => {
        assert.equal(selector, '[data-testid="settings-agent-delete"]');
        assert.equal(opts.preventScroll, true);
        calls.push('restoreFocus');
      } }) },
    };
    const onKey = settingsKeyHandler(id, counters);
    const press = flags => {
      calls.length = 0;
      counters.agents.confirmDelete = {};
      onKey({ key, code: key === 's' ? 'KeyS' : key, metaKey: key === 's', ...flags,
        preventDefault: () => calls.push('prevent'), stopPropagation: () => calls.push('stop') });
      if (counters.agents.confirmDelete === null) calls.push('closed');
      return [...calls];
    };
    const expected = key === 'Enter' ? ['prevent', action] : ['prevent', 'stop', action];
    if (action === 'redraw') expected.push('restoreFocus', 'closed');
    assert.deepEqual(press({}), expected);
    if (key === 's') {
      assert.deepEqual(press({ key: 'S', metaKey: false, ctrlKey: true }), expected);
      assert.deepEqual(press({ metaKey: false }), []);
      assert.deepEqual(press({ altKey: true }), []);
    }
    for (const flags of [{ key: 'Tab' }, { key: '한' }, { key: 'Process' }, { isComposing: true },
      { keyCode: 229 }, { which: 229 }, { repeat: true }, { defaultPrevented: true }]) {
      assert.deepEqual(press(flags), [], JSON.stringify(flags));
    }
    if (['keyDecline', 'redraw', 'cancelForm'].includes(action)) {
      counters.claudeBusy = counters.agents.busy = true;
      assert.deepEqual(press({}), []);
    }
  });
}

// Dispatch one event through the actual window listeners and local key handlers.
// No real Settings actions, view transitions or browser objects are connected.
function settingsEscapePath(mode, ids, localName, reveal) {
  const calls = [], phases = {};
  const target = { localName, isConnected: true };
  const document = { activeElement: target, querySelector: () => null, getElementById: () => null };
  target.ownerDocument = document;
  const state = { cardFullscreen: { mode }, surface: {} };
  const mark = name => () => calls.push(name);
  const window = { addEventListener(type, fn, capture) {
    if (type === 'keydown') phases[capture ? 'capture' : 'bubble'] = fn;
  } };
  const install = slice('  const escapeLayers = EscapeLayerStack.createLayerStack(', '  installEscapeLayers();');
  const stack = runInNewContext(`${install}\ninstallEscapeLayers(); escapeLayers`, {
    EscapeLayerStack, SurfaceKeys, window, document, state, boardRegionMenu: null, deskMenu: null, memoRelink: null,
    exitCardFullscreen: mark('exit'), deskRevealHandleEscape: reveal && (() => { calls.push('reveal'); return true; }),
  });
  assert.equal(stack.top()?.kind, mode === 'focus' ? 'focus' : 'fullscreen');
  const counters = {
    cancelAccountConfirm: mark('account'), runClaudeAction: mark('decline'), claudeBusy: false,
    agents: { busy: false }, renderAgentsTab: mark('redraw'), contentArea: { querySelector: () => null },
    cancelAgentForm: mark('cancel'), saveDraft: mark('save'), add: mark('add'),
  };
  const locals = ids.map(id => settingsKeyHandler(id, counters));
  function press(flags) {
    calls.length = 0;
    let stopped = false;
    const ev = { key: 'Escape', target, ...flags,
      preventDefault() { calls.push('prevent'); this.defaultPrevented = true; },
      stopPropagation() { calls.push('stop'); stopped = true; } };
    phases.capture(ev);
    for (const fn of locals) if (!stopped) fn(ev);
    if (!stopped) phases.bubble(ev);
    return [...calls];
  }
  return { press, stack };
}

for (const mode of ['focus', 'maximized']) {
  for (const [id, action] of [['account-confirm', 'account'], ['claude-key-confirm', 'decline'],
    ['agent-delete-confirm', 'redraw'], ['agent-save', 'cancel']]) {
    test(`settings ${id} composing Escape does not leave ${mode} on bubble`, () => {
      const draft = id === 'agent-save';
      const { press } = settingsEscapePath(mode, draft ? ['agent-chip-input', id] : [id], draft ? 'input' : 'button');
      assert.deepEqual(press({}), ['prevent', 'stop', action]);
      for (const flags of [{ which: 229 }, { keyCode: 229 }, { isComposing: true }, { key: 'Process' },
        { repeat: true }, { defaultPrevented: true }, { key: 'Tab' }]) assert.deepEqual(press(flags), [], JSON.stringify(flags));
    });
  }
}

test('settings composing Escape leaves the capture menu, reveal and content fallback untouched', () => {
  const menu = settingsEscapePath('focus', ['account-confirm'], 'button');
  let dismissed = 0;
  menu.stack.push({ id: 'outer-menu', kind: 'menu', dismiss: () => { dismissed++; } });
  const reveal = settingsEscapePath('focus', [], 'browser', true);
  const content = settingsEscapePath('focus', [], 'browser');
  for (const flags of [{ which: 229 }, { keyCode: 229 }, { isComposing: true }]) {
    for (const path of [menu, reveal, content]) assert.deepEqual(path.press(flags), []);
  }
  assert.equal(dismissed, 0);
  assert.deepEqual(menu.press({}), ['prevent', 'stop']);
  assert.equal(dismissed, 1);
  assert.deepEqual(reveal.press({}), ['reveal', 'prevent']);
  assert.deepEqual(content.press({}), ['prevent', 'exit']);
});

const fragments = [
  ['  function el(tag,', '  function svgEl('],
  ['  function normalizeSourcePart(', '\n  function '],
  ['  function sourceRefKey(', '  function browserSourceRef('],
  ['  function singletonSourceRef(', '  function normalizeOpenMode('],
  ['  function setActiveEntity(', '  function setSelectedEntities('],
  ['  function focusCanvasCard(', '  // CU-05:'],
  ['  function revealOpenCanvasCard(', '  // \'채팅에서 보기\':'],
  ['  function chatChoiceExplanationDraft(', '  function mountCodexHUD('],
  ['  function settingsProfileAccountKey(', '  function createSettingsProfileTransfer('],
  ['  function spawnSettingsCard(', '  function resolveBrowserCard('],
  ['  function codexBridgeNotice(', '  function codexBridgeSummary('],
].map(pair => slice(...pair)).join('\n');
const bridgeMethods = slice('      chatChoiceScope(', '      createProfileTransferScope(');
const hudMount = slice('    const choice = mountChatChoiceComposer({ el,', '    let focusOpenedRoom = false;');

const settle = () => new Promise(resolve => setImmediate(resolve));
const one = (parent, selector) => { const hits = parent.querySelectorAll(selector); assert.equal(hits.length, 1, selector); return hits[0]; };
// Browsers move focus to the body when the focused element leaves the document; the fixture does not, so do it here.
{ const doc0 = null; }
async function mount({ mode = 'on', configured = true, savedKey = true, providers = null, geminiTier = null, model = 'gpt-6-luna' } = {}) {
  const document = documentFixture();
  // browser behaviour: removing the focused element (or its ancestor) drops focus
  const origCreate = document.createElement;
  document.createElement = tag => { const n = origCreate(tag); const rm = n.remove; n.remove = function () { if (document.activeElement && this.contains(document.activeElement)) document.activeElement = null; return rm.call(this); }; return n; };
  const host = document.documentElement.appendChild(document.createElement('main'));
  host.setAttribute('id', 'egd-canvas-layer');
  const question = '어느 일정이 맞나요?';
  const options = ['오전 일정', '오후 일정'];
  const profile = { id: 'review-verifier', origin: 'template', revision: 1 };
  const auth = { isLoggedIn: true, authMode: 'chatgpt', accountId: 'synthetic-account' };
  const accountKey = ChatState.codexAccountKey(auth);
  const room = { id: 'room', type: 'dm', engineId: 'codex', profileEnabled: true, agentProfileId: profile.id,
    bindingAccountKey: accountKey, bindingState: 'verified', conversationId: 'synthetic-dm', agent: { profileId: profile.id, revision: 1 } };
  const state = { sourceRefs: { cardsByKey: {} }, codex: { activeThreadId: room.id, hudView: 'conversation', chatCapabilities: ['choice'], authStatus: auth, connected: true,
    threadDraftRevisions: { room: 0 }, activityRoomGeneration: 1 }, contextSuggest: { byThread: {} } };
  const server = { configured, mode, model, keyHint: savedKey ? '…WXYZ' : null, boardRevision: 'b'.repeat(64), posts: [], choicePosts: 0, scenario: 'verified', externalWriteWaits: 0, providers: providers ? () => providers : null, geminiTier: geminiTier ? structuredClone(geminiTier) : null };
  const statusBody = () => ({ configured: server.configured, mode: server.mode, store: server.configured ? 'configured' : 'missing', keyHint: server.keyHint, savedAt: 1, model: server.model, boardRevision: server.boardRevision, budget: { month: '2026-11', inputTokens: 0, cap: null }, ...(server.providers ? { providers: server.providers() } : {}), ...(server.geminiTier ? { geminiTier: structuredClone(server.geminiTier) } : {}) });
  const listeners = new Set(); const notices = []; let choice = null;
  const ctx = {
    bridgeUrl: url => url, state, document, AccountSettingsView, ChatState, console, cardSeq: 0, cardZ: 0,
    protocol: ChatState.createChatProtocolState(), choiceSettingsWriting: 0, choiceSettingsGeneration: 0,
    getCodexThreadById: (_, id) => id === room.id ? room : null, getCodexThreadDraft: () => ctx.draft,
    codexThreadAgentProfile: () => profile, CODEX_AGENT_PROFILES: { [profile.id]: {} },
    threadBusy: () => false, chatRoomProjectState: () => ({ status: 'ready', value: { status: 'none' } }),
    chatProjectDraftActions: new Map(), manualOwnerIdentity: () => accountKey,
    window: { AbortController, crypto: { randomUUID: () => 'uuid' }, setTimeout, clearTimeout },
    SurfaceState: { bridgeConnectionNotice: () => ({ state: 'online' }) },
    boardNotice: message => notices.push(message),
    deskIcon: () => document.createElement('i'), isCardFullscreen: () => false, installCardHeaderFullscreenToggle() {},
    createSettingsProfileTransfer: () => ({ dispose() {}, sync() {} }),
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 500, height: 400 }),
    persistentEntityGeometry: () => ({ x: 0, y: 0, width: 500, height: 400 }),
    safeViewportWorldRect: () => ({ left: 0, right: 600, top: 0, bottom: 500 }),
    revealPlacedCanvasCard: () => {}, markAgendaDirty() {}, syncViewportAgendaRail() {},
    draft: question,
    fetchJson: async (path, init) => {
      if (path === '/chat/choice') { server.choicePosts++; return { status: 'recommended', index: 0 }; }
      if (path === '/decision/status') return statusBody();
      throw Error(`unexpected fetchJson ${path}`);
    },
    fetch: async (url, init) => {
      const path = new URL(url).pathname; const body = init.body ? JSON.parse(init.body) : null; const reply = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
      await settle();
      if (path === '/decision/status') return reply(200, statusBody());
      if (path === '/decision/gemini-tier' && init.method === 'POST') {
        server.geminiTier.tier = body.tier; server.geminiTier.saved = true; server.posts.push(`tier:${body.tier}`);
        const slot = server.geminiTier.keys[body.tier];
        server.configured = !!slot?.saved; server.keyHint = slot?.hint ?? null;
        return reply(200, { ...statusBody(), ...structuredClone(server.geminiTier) });
      }
      if (path === '/decision/mode' && init.method === 'POST') { server.mode = body.mode; server.posts.push(`mode:${body.mode}`); return reply(200, { mode: server.mode }); }
      if (path === '/decision/credential' && init.method === 'DELETE') {
        const provider = new URL(url).searchParams.get('provider');
        if (server.geminiTier && (provider === 'gemini_paid' || provider === 'gemini_free')) {
          const slotName = provider === 'gemini_paid' ? 'paid' : 'free';
          server.geminiTier.keys[slotName] = { saved: false, hint: null, source: null };
          if (server.geminiTier.tier === slotName) { server.configured = false; server.keyHint = null; }
        } else if (server.providers && provider === 'openai') {
          const pv = server.providers();
          if (pv?.keys) pv.keys.openai = { saved: false, source: null };
        } else { server.configured = false; server.keyHint = null; }
        server.posts.push(`delete${new URL(url).search}`); return reply(200, statusBody());
      }
      if (path === '/decision/credential' && init.method === 'POST') {
        server.posts.push(`save:${body.apiKey}${body.provider ? `:${body.provider}` : ''}`);
        const sc = server.scenario;
        if (sc === 'verified') {
          const hint = `…${body.apiKey.slice(-4)}`;
          if (server.geminiTier && (body.provider === 'gemini_paid' || body.provider === 'gemini_free')) {
            const slotName = body.provider === 'gemini_paid' ? 'paid' : 'free';
            server.geminiTier.keys[slotName] = { saved: true, hint, source: 'saved' };
            if (server.geminiTier.tier === slotName) { server.configured = true; server.keyHint = hint; }
          } else if (server.providers && body.provider === 'openai') {
            const pv = server.providers();
            if (pv?.keys) pv.keys.openai = { saved: true, source: 'saved' };
          } else { server.configured = true; server.keyHint = hint; }
          return reply(200, { ...statusBody(), verification: 'verified' });
        }
        if (sc === 'rate_limited') { server.configured = true; server.keyHint = `…${body.apiKey.slice(-4)}`; return reply(200, { ...statusBody(), verification: 'rate_limited' }); }
        if (sc === 'invalid_key') return reply(422, { code: 'DECISION_KEY_REJECTED', verification: 'invalid_key', error: 'x' });
        if (sc === 'unreachable') return reply(422, { code: 'DECISION_KEY_REJECTED', verification: 'unreachable', error: 'x' });
        if (sc === 'not_replaced') return reply(422, { code: 'DECISION_KEY_NOT_REPLACED', verification: 'no_credit', error: 'x' });
        if (sc === 'is_openai' || sc === 'is_gemini') return reply(400, { code: `DECISION_KEY_${sc.toUpperCase()}`, error: 'x' });
        if (sc === 'bridge_down') throw Error('down');
      }
      throw Error(`unexpected ${init.method} ${path}`);
    },
    emit: () => { for (const f of [...listeners]) f(state.codex); choice?.sync(); },
  };
  const extra = `;\nconst codexBridge = {${bridgeMethods}};\n${hudMount}\n({choice, el, codexBridge, openChatChoiceSettings})`;
  const out = runInNewContext(`${fragments}${extra}`, ctx);
  choice = out.choice;
  state.codexBridge = Object.assign(out.codexBridge, { subscribe: f => { listeners.add(f); return () => listeners.delete(f); }, sendMessage() { throw Error('no send'); } });
  const input = out.el('textarea'); input.value = question;
  host.appendChild(out.el('div', { id: 'fixture-dm' }, input, choice.trigger, choice.panel));
  choice.attach({ input, readScope: () => state.codexBridge.chatChoiceScope(room.id, input.value), setDraft: () => {} });
  choice.sync();
  return { document, state, server, choice, input, ctx, notices, options, openSettings: out.openChatChoiceSettings, codexBridge: state.codexBridge };
}
const text = n => n?.textContent ?? null;
const q = (root, sel) => root.querySelector(sel);
const settingsCard = m => q(m.document.documentElement, '.egd-settings-card');
const drain = async () => { for (let i = 0; i < 8; i++) await settle(); };

// Mounted real surface code (Settings account tab, DM chooser composer) over a fake DOM and a fake bridge.
// Not the installed app: no Firefox, no network, no real focus manager.
for (const [scenario, hasKey, role, saved] of [['verified', false, 'status', true], ['rate_limited', false, 'status', true],
  ['invalid_key', false, 'alert', false], ['unreachable', false, 'alert', false], ['not_replaced', true, 'alert', true], ['bridge_down', false, 'alert', false]]) {
  test(`key save (${scenario}): focus returns to the key field, the secret is not kept, the result is a live region`, async () => {
    const m = await mount({ mode: 'on', configured: hasKey, savedKey: hasKey });
    m.openSettings('key'); await drain();
    const card = settingsCard(m);
    m.server.scenario = scenario;
    const first = q(card, '[data-testid="settings-decision-key"]');
    first.focus(); first.value = 'egd-synthetic-new-key-0003-BBBB';
    q(card, '[data-testid="settings-decision-save"]').click(); await drain();
    const field = q(card, '[data-testid="settings-decision-key"]');
    assert.equal(m.document.activeElement, field, 'focus is on the key field, not the page');
    assert.equal(field.value ?? '', '', 'a secret is never left in the field, success or failure');
    const result = q(card, '[data-testid="settings-decision-result"]');
    assert.equal(result.getAttribute('role'), role);
    assert.equal(field.getAttribute('aria-describedby'), role === 'alert' ? result.id : undefined);
    assert.equal(q(card, '[data-testid="settings-decision-mode"][aria-checked="true"]').getAttribute('data-mode'), 'on', 'mode untouched');
    assert.equal(text(q(card, '[data-testid="settings-decision-hint"]')).includes('BBBB'), saved && scenario !== 'not_replaced');
  });
}
test('focus the person moved elsewhere during a save is not taken back', async () => {
  const m = await mount({ mode: 'on', configured: false, savedKey: false });
  m.openSettings('key'); await drain();
  const card = settingsCard(m); m.server.scenario = 'verified';
  const field = q(card, '[data-testid="settings-decision-key"]'); field.focus(); field.value = 'egd-synthetic-new-key-0003-BBBB';
  q(card, '[data-testid="settings-decision-save"]').click();
  const elsewhere = m.input; elsewhere.focus();
  await drain();
  assert.equal(m.document.activeElement, elsewhere);
});

async function recommended() {
  const m = await mount({ mode: 'on', configured: true, savedKey: true });
  m.choice.trigger.click();
  m.choice.panel.querySelectorAll('[data-testid="chat-choice-option"]').forEach((n, i) => { n.value = m.options[i]; n.fire('input'); });
  q(m.choice.panel, '[data-testid="chat-choice-review"]').click(); await settle(); await settle();
  q(m.choice.panel, '[data-testid="chat-choice-confirm"]').click(); await drain();
  assert.equal(text(q(m.choice.panel, '[data-testid="chat-choice-result"]')), 'EG-Desk 추천: 오전 일정 · 실행하지 않음');
  return m;
}
for (const [label, open, act] of [
  ['on to off', 'mode', card => q(card, '[data-testid="settings-decision-mode"][data-mode="off"]')],
  ['on to advisory', 'mode', card => q(card, '[data-testid="settings-decision-mode"][data-mode="advisory"]')],
  ['key removed', 'key', card => q(card, '[data-testid="settings-decision-delete"]')],
]) {
  test(`a shown recommendation and its [이유 묻기] go inert when settings change (${label}); the typed question stays`, async () => {
    const m = await recommended();
    m.openSettings(open); await drain();
    act(settingsCard(m)).click(); await drain();
    assert.equal(m.choice.panel.hidden, true);
    assert.equal(q(m.choice.panel, '[data-testid="chat-choice-result"]'), null);
    assert.equal(q(m.choice.panel, '[data-testid="chat-choice-explain"]'), null);
    assert.equal(m.input.value, '어느 일정이 맞나요?');
    assert.equal(m.server.choicePosts, 1, 'no new provider request');
  });
}
test('a mode change in another window: [이유 묻기] re-checks and falls back to manual without sending or clearing the question', async () => {
  const m = await recommended();
  m.server.mode = 'off';
  q(m.choice.panel, '[data-testid="chat-choice-explain"]').click(); await drain();
  assert.equal(q(m.choice.panel, '[data-testid="chat-choice-explain"]'), null);
  assert.equal(q(m.choice.panel, '[data-testid="chat-choice-result"]'), null);
  assert.match(text(q(m.choice.panel, '[role="status"]')), /추천을 표시할 수 없습니다/);
  assert.equal(m.input.value, '어느 일정이 맞나요?');
  assert.equal(m.server.choicePosts, 1);
});

// L121 (flag EGDESK_DECISION_PROVIDER_UI): the provider line, per-provider key rows, and the Gemini key save/clear. Flag off: the panel has none of it.
const providerBlock = (fallback, keys = { gemini: { saved: true, source: 'saved' }, openai: { saved: false, source: null } }) =>
  ({ main: { provider: 'gemini', model: 'gemini-test' }, models: { gemini: 'gemini-test', openai: 'openai-test' }, fallback, keys });
test('provider line: 꺼짐 / 준비됨 / 지금 대체 중, one line, no key value, nothing extra when the flag is off', async () => {
  const off = await mount({ mode: 'on' }); off.openSettings('key'); await drain()
  const offCard = settingsCard(off)
  assert.equal(q(offCard, '[data-testid="settings-decision-provider-line"]'), null); assert.equal(q(offCard, '[data-testid="settings-decision-target"]'), null)
  assert.equal(offCard.querySelectorAll('[data-testid="settings-decision-hint"]').length, 1, 'the old single key row')
  for (const [fallback, expected] of [[{ state: 'off', reason: null, until: null }, '대체 꺼짐'], [{ state: 'ready', reason: null, until: null }, '대체 준비됨'],
    [{ state: 'active', reason: 'rate_limited', until: Date.now() + 40_000 }, '대체 지금 대체 중 (요청 한도, ']]) {
    const m = await mount({ mode: 'on', providers: providerBlock(fallback) }); m.openSettings('key'); await drain()
    const card = settingsCard(m), line = q(card, '[data-testid="settings-decision-provider-line"]')
    assert.equal(card.querySelectorAll('[data-testid="settings-decision-provider-line"]').length, 1)
    assert.ok(text(line).startsWith('주력 Gemini gemini-test · ') && text(line).includes(expected), text(line))
    assert.ok(text(line).includes('Gemini 키 저장됨') && text(line).includes('OpenAI 키 없음'))
    assert.equal(card.querySelectorAll('[data-testid="settings-decision-provider-key"]').length, 2)
    assert.ok(!text(card).includes('설정 파일'), 'no hint about changing the main provider')
  }
})
test('a Gemini model without the provider block: the settings screen speaks of Gemini, before the status is read of no company', async () => {
  const m = await mount({ mode: 'on', configured: false, savedKey: false, model: 'gemini-decision-2' })
  m.openSettings('key')
  const section = () => q(settingsCard(m), '[data-testid="settings-decision"]')
  assert.equal(text(q(section(), '.egd-settings-section-title')), '결정 모델'); assert.ok(!/OpenAI|Gemini/.test(text(section())), text(section()))
  assert.equal(q(section(), '[data-testid="settings-decision-key"]').getAttribute('aria-label'), 'API 키')
  await drain()
  assert.equal(text(q(section(), '.egd-settings-section-title')), '결정 모델 · Gemini'); assert.ok(!/OpenAI/.test(text(section())), text(section()))
  const field = q(section(), '[data-testid="settings-decision-key"]')
  assert.equal(field.getAttribute('aria-label'), 'Gemini API 키'); assert.equal(field.getAttribute('placeholder'), 'AIza… 또는 AQ.…')
  m.server.scenario = 'unreachable'; field.value = 'egd-synthetic-new-key-0003-BBBB'
  q(section(), '[data-testid="settings-decision-save"]').click(); await drain()
  assert.equal(m.server.posts.at(-1), 'save:egd-synthetic-new-key-0003-BBBB', 'the request is as before')
  assert.equal(text(q(section(), '[data-testid="settings-decision-result"]')), 'Gemini에 연결하지 못했습니다 · 키를 저장하지 않았습니다.')
})
test('Gemini key saved from the screen names its provider; deleting names it in the path; the field is emptied', async () => {
  const m = await mount({ mode: 'on', configured: false, savedKey: false, providers: providerBlock({ state: 'off' }, { gemini: { saved: false, source: null }, openai: { saved: true, source: 'saved' } }) })
  m.openSettings('key'); await drain(); const card = settingsCard(m); m.server.scenario = 'verified'
  assert.equal(q(card, '[data-testid="settings-decision-key"]').getAttribute('aria-label'), 'Gemini API 키', 'defaults to the main provider')
  const field = q(card, '[data-testid="settings-decision-key"]'); field.value = 'AIzaSyntheticGeminiKey-0123456789abcd'
  q(card, '[data-testid="settings-decision-save"]').click(); await drain()
  assert.deepEqual(m.server.posts, ['save:AIzaSyntheticGeminiKey-0123456789abcd:gemini']); assert.equal(q(card, '[data-testid="settings-decision-key"]').value ?? '', '')
  assert.ok(!text(card).includes('AIzaSyntheticGeminiKey'), 'the typed key is not shown anywhere')
  // pick OpenAI as the target, then delete its row
  q(card, '[data-testid="settings-decision-target"][data-provider="openai"]').click(); await drain()
  assert.equal(q(card, '[data-testid="settings-decision-key"]').getAttribute('aria-label'), 'OpenAI API 키')
  q(card, '[data-testid="settings-decision-delete"][data-provider="openai"]').click(); await drain()
  assert.deepEqual(m.server.posts.at(-1), 'delete?provider=openai'); assert.match(text(q(card, '[data-testid="settings-decision-result"]')), /OpenAI 키를 삭제했습니다/)
})
test('a Gemini key file in use: no delete, Gemini is not a save target, the field goes to OpenAI', async () => {
  const m = await mount({ mode: 'on', providers: providerBlock({ state: 'ready' }, { gemini: { saved: true, source: 'file' }, openai: { saved: false, source: null } }) })
  m.openSettings('key'); await drain(); const card = settingsCard(m)
  assert.ok(text(q(card, '[data-testid="settings-decision-provider-key"][data-provider="gemini"]')).includes('Gemini 키 저장됨 (키 파일)'))
  assert.equal(q(card, '[data-testid="settings-decision-delete"][data-provider="gemini"]'), null)
  assert.ok(q(card, '[data-testid="settings-decision-target"][data-provider="gemini"]').disabled)
  assert.equal(q(card, '[data-testid="settings-decision-key"]').getAttribute('aria-label'), 'OpenAI API 키')
})

test('Z-GEMINI-DUAL-KEY: surface renders dual paid/free slots and tier toggle only when enabled, empties fields, and never leaks raw keys', async () => {
  const off = await mount({ mode: 'on' }); off.openSettings('key'); await drain()
  assert.equal(q(settingsCard(off), '[data-testid="settings-decision-gemini-tier"]'), null)
  assert.equal(q(settingsCard(off), '[data-testid="settings-decision-gemini-key"]'), null)

  const PAID_KEY = 'egd-synthetic-gemini-paid-key-0001-PAID'
  const FREE_KEY = 'egd-synthetic-gemini-free-key-0002-FREE'
  const m = await mount({
    mode: 'on', configured: false, savedKey: false, model: 'gemini-decision-1',
    geminiTier: { tier: 'paid', saved: false, persisted: true, tiers: ['paid', 'free'],
      keys: { paid: { saved: false, hint: null, source: null }, free: { saved: false, hint: null, source: null } } },
  })
  m.openSettings('key'); await drain()
  const card = settingsCard(m)
  assert.ok(q(card, '[data-testid="settings-decision-gemini-tier"]'))
  assert.match(text(q(card, '[data-testid="settings-decision-gemini-warning"]')), /저장된 유료 키가 없습니다/)

  // Save paid key
  const paidInput = q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_paid"]')
  assert.equal(paidInput.getAttribute('placeholder'), 'AIza… 또는 AQ.…')
  assert.equal(q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_free"]').getAttribute('placeholder'), 'AIza… 또는 AQ.…')
  paidInput.focus(); paidInput.value = PAID_KEY
  q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_paid"]').click(); await drain()
  assert.equal(m.server.posts.at(-1), `save:${PAID_KEY}:gemini_paid`)
  assert.equal(q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_paid"]').value ?? '', '')
  assert.ok(!text(card).includes(PAID_KEY), 'raw paid key must never appear in DOM')
  assert.equal(q(card, '[data-testid="settings-decision-gemini-warning"]'), null, 'warning clears once active paid key is saved')
  assert.ok(text(q(card, '[data-testid="settings-decision-gemini-slot"][data-provider="gemini_paid"]')).includes('저장됨 (…PAID)'))

  // Switch to free while free is empty → shows free missing warning
  q(card, '[data-testid="settings-decision-gemini-tier-option"][data-tier="free"]').click(); await drain()
  assert.equal(m.server.posts.at(-1), 'tier:free')
  assert.match(text(q(card, '[data-testid="settings-decision-gemini-warning"]')), /저장된 무료 키가 없습니다/)

  // Save free key
  const freeInput = q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_free"]')
  freeInput.value = FREE_KEY
  q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_free"]').click(); await drain()
  assert.equal(m.server.posts.at(-1), `save:${FREE_KEY}:gemini_free`)
  assert.equal(q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_free"]').value ?? '', '')
  assert.ok(!text(card).includes(FREE_KEY), 'raw free key must never appear in DOM')
  assert.equal(q(card, '[data-testid="settings-decision-gemini-warning"]'), null)

  // Delete paid key leaves free key intact
  q(card, '[data-testid="settings-decision-gemini-delete"][data-provider="gemini_paid"]').click(); await drain()
  assert.equal(m.server.posts.at(-1), 'delete?provider=gemini_paid')
  assert.match(text(q(card, '[data-testid="settings-decision-result"]')), /Gemini 유료 키를 삭제했습니다/)
  assert.ok(text(q(card, '[data-testid="settings-decision-gemini-slot"][data-provider="gemini_paid"]')).includes('없음'))
  assert.ok(text(q(card, '[data-testid="settings-decision-gemini-slot"][data-provider="gemini_free"]')).includes('저장됨 (…FREE)'))
})

test('Z-GEMINI-DUAL-KEY-UX-polish: with both geminiTier and providers active, hides duplicate Gemini row/toggle, pins lower input to OpenAI, and aligns summary line', async () => {
  // Regression check: geminiTier OFF + providers ON keeps the full [Gemini | OpenAI] toggle and both provider key rows
  const tierOff = await mount({
    mode: 'on', configured: true, savedKey: true, model: 'gemini-decision-1',
    providers: providerBlock({ state: 'off', reason: null, until: null }, { gemini: { saved: true, source: 'saved' }, openai: { saved: false, source: null } }),
  })
  tierOff.openSettings('key'); await drain()
  const tierOffCard = settingsCard(tierOff)
  assert.equal(tierOffCard.querySelectorAll('[data-testid="settings-decision-target"]').length, 2, 'flag off keeps [Gemini | OpenAI] radiogroup')
  assert.equal(tierOffCard.querySelectorAll('[data-testid="settings-decision-provider-key"]').length, 2, 'flag off keeps both Gemini and OpenAI rows')
  assert.equal(tierOffCard.querySelectorAll('[data-testid="settings-decision-gemini-key"]').length, 0)

  // Both flags ON: 2 Gemini slots (paid/free) + 1 OpenAI slot = 3 inputs total, zero duplicate Gemini UI
  const OPENAI_KEY = 'egd-synthetic-openai-key-0009-OAI9'
  const m = await mount({
    mode: 'on', configured: false, savedKey: false, model: 'gemini-decision-1',
    providers: providerBlock({ state: 'off', reason: null, until: null }, { gemini: { saved: false, source: null }, openai: { saved: false, source: null } }),
    geminiTier: {
      tier: 'paid', saved: false, persisted: true, tiers: ['paid', 'free'],
      keys: {
        paid: { saved: false, hint: null, source: null },
        free: { saved: true, hint: '…FREE', source: 'saved' },
      },
    },
  })
  m.openSettings('key'); await drain()
  const card = settingsCard(m)
  const decisionSection = q(card, '[data-testid="settings-decision"]')

  // Summary line reflects active paid tier rather than ambiguous 'Gemini 키 없음'
  const summaryLine = text(q(card, '[data-testid="settings-decision-provider-line"]'))
  assert.equal(summaryLine, '주력 Gemini gemini-test · 대체 꺼짐 · Gemini 유료 키 없음 · OpenAI 키 없음')
  assert.ok(!summaryLine.includes('Gemini 키 없음'))

  // No [Gemini | OpenAI] target radiogroup and no duplicate lower Gemini key row
  assert.equal(card.querySelectorAll('[data-testid="settings-decision-target"]').length, 0, 'duplicate [Gemini | OpenAI] toggle is hidden')
  assert.equal(q(card, '[data-testid="settings-decision-provider-key"][data-provider="gemini"]'), null, 'duplicate Gemini row is hidden')
  const lowerRows = card.querySelectorAll('[data-testid="settings-decision-provider-key"]')
  assert.equal(lowerRows.length, 1, 'only the OpenAI row remains in the lower providers block')
  assert.equal(lowerRows[0].getAttribute('data-provider'), 'openai')
  assert.ok(text(lowerRows[0]).includes('OpenAI 키 · 없음'))

  // Exactly 3 password key inputs total: paid Gemini, free Gemini, and OpenAI
  const geminiInputs = card.querySelectorAll('[data-testid="settings-decision-gemini-key"]')
  assert.deepEqual(geminiInputs.map(n => n.getAttribute('data-provider')), ['gemini_paid', 'gemini_free'])
  const lowerInputs = card.querySelectorAll('[data-testid="settings-decision-key"]')
  assert.equal(lowerInputs.length, 1)
  assert.equal(decisionSection.querySelectorAll('input').length, 3, 'exactly 3 key inputs: Gemini paid, Gemini free, OpenAI')
  assert.equal(lowerInputs[0].getAttribute('aria-label'), 'OpenAI API 키')
  assert.equal(lowerInputs[0].getAttribute('placeholder'), 'sk-proj-…')

  // Saving from the lower input always posts provider: 'openai' and never touches Gemini slots
  m.server.scenario = 'verified'
  lowerInputs[0].focus(); lowerInputs[0].value = OPENAI_KEY
  q(card, '[data-testid="settings-decision-save"]').click(); await drain()
  assert.equal(m.server.posts.at(-1), `save:${OPENAI_KEY}:openai`)
  assert.equal(q(card, '[data-testid="settings-decision-key"]').value ?? '', '')
  assert.ok(!text(card).includes(OPENAI_KEY), 'raw OpenAI key must never appear in DOM')
  assert.ok(text(q(card, '[data-testid="settings-decision-provider-key"][data-provider="openai"]')).includes('OpenAI 키 · 저장됨'))
  assert.ok(text(q(card, '[data-testid="settings-decision-gemini-slot"][data-provider="gemini_paid"]')).includes('없음'))
  assert.ok(text(q(card, '[data-testid="settings-decision-gemini-slot"][data-provider="gemini_free"]')).includes('저장됨 (…FREE)'))

  // Switching to free tier updates summary line to 'Gemini 무료 키 저장됨 · OpenAI 키 저장됨'
  q(card, '[data-testid="settings-decision-gemini-tier-option"][data-tier="free"]').click(); await drain()
  assert.equal(text(q(card, '[data-testid="settings-decision-provider-line"]')), '주력 Gemini gemini-test · 대체 꺼짐 · Gemini 무료 키 저장됨 · OpenAI 키 저장됨')

  // Deleting OpenAI key posts provider=openai and leaves Gemini free slot intact
  q(card, '[data-testid="settings-decision-delete"][data-provider="openai"]').click(); await drain()
  assert.equal(m.server.posts.at(-1), 'delete?provider=openai')
  assert.ok(text(q(card, '[data-testid="settings-decision-gemini-slot"][data-provider="gemini_free"]')).includes('저장됨 (…FREE)'))
})

test('a key put in the other company\'s field: the answer stands at that field and names the field that takes it', async () => {
  const m = await mount({
    mode: 'on', configured: false, savedKey: false, model: 'gemini-decision-2',
    providers: providerBlock({ state: 'off', reason: null, until: null }, { gemini: { saved: false, source: null }, openai: { saved: false, source: null } }),
    geminiTier: { tier: 'paid', saved: false, persisted: true, tiers: ['paid', 'free'], keys: { paid: { saved: false, hint: null, source: null }, free: { saved: false, hint: null, source: null } } },
  })
  m.openSettings('key'); await drain()
  const card = settingsCard(m), slot = provider => q(card, `[data-testid="settings-decision-gemini-key"][data-provider="${provider}"]`)
  m.server.scenario = 'is_openai'; slot('gemini_free').value = 'egd-synthetic-key-0010-SLOT'
  q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_free"]').click(); await drain()
  const inline = q(card, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_free"]')
  assert.equal(text(inline), 'OpenAI 키로 보입니다. Gemini에 보내지 않았습니다. 아래 OpenAI 키 칸에 넣어 주세요.'); assert.equal(inline.getAttribute('role'), 'alert')
  assert.equal(slot('gemini_free').value ?? '', '', 'the key is not left in the field')
  m.server.scenario = 'is_gemini'; q(card, '[data-testid="settings-decision-key"]').value = 'egd-synthetic-key-0011-LOWR'
  q(card, '[data-testid="settings-decision-save"]').click(); await drain()
  assert.equal(text(q(card, '[data-testid="settings-decision-result"]')), 'Gemini 키로 보입니다. OpenAI에 보내지 않았습니다. 위의 Gemini 유료 키나 무료 키 칸에 넣어 주세요.')
})
test('Z-GEMINI-KEY-FEEDBACK-UX: inline slot outcome directly below input with no bottom duplicate, active badge, button transition, and inline error', async () => {
  const PAID_KEY = 'egd-synthetic-gemini-paid-key-0008-PAID'
  const FREE_KEY = 'egd-synthetic-gemini-free-key-0008-FREE'
  const BAD_KEY = 'egd-synthetic-gemini-bad-key-0008-BAD0'
  const OPENAI_KEY = 'egd-synthetic-openai-key-0008-OAI8'
  const m = await mount({
    mode: 'on', configured: false, savedKey: false, model: 'gemini-decision-1',
    providers: providerBlock({ state: 'off', reason: null, until: null }, { gemini: { saved: false, source: null }, openai: { saved: false, source: null } }),
    geminiTier: {
      tier: 'paid', saved: false, persisted: true, tiers: ['paid', 'free'],
      keys: {
        paid: { saved: false, hint: null, source: null },
        free: { saved: false, hint: null, source: null },
      },
    },
  })
  m.openSettings('key'); await drain()
  const card = settingsCard(m)

  // Before save: both buttons say '확인 후 저장', no active badge, no inline outcome
  assert.equal(text(q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_paid"]')), '확인 후 저장')
  assert.equal(text(q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_free"]')), '확인 후 저장')
  assert.equal(card.querySelectorAll('[data-testid="settings-decision-gemini-active-badge"]').length, 0)
  assert.equal(card.querySelectorAll('[data-testid="settings-decision-gemini-outcome"]').length, 0)

  // Save paid key (verified)
  m.server.scenario = 'verified'
  const paidInput = q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_paid"]')
  paidInput.focus(); paidInput.value = PAID_KEY
  q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_paid"]').click(); await drain()

  // Inline banner appears directly below gemini_paid input row; no duplicate in bottom result
  const paidOutcome = q(card, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_paid"]')
  assert.ok(paidOutcome, 'inline outcome rendered for gemini_paid')
  assert.equal(paidOutcome.getAttribute('role'), 'status')
  assert.ok(paidOutcome.classList.contains('egd-settings-decision-result-ok'))
  assert.equal(text(paidOutcome), 'Gemini 유료 키(…PAID)를 확인하고 저장했습니다.')
  assert.equal(q(card, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_free"]'), null)
  assert.equal(q(card, '[data-testid="settings-decision-result"]'), null, 'no duplicate outcome in bottom common area')

  // Verify DOM order: gemini_paid input row immediately precedes inline outcome, which precedes gemini_free slot row
  const section = q(card, '[data-testid="settings-decision"]')
  const paidInputRow = q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_paid"]').parent
  const freeSlotRow = q(card, '[data-testid="settings-decision-gemini-slot"][data-provider="gemini_free"]')
  const idxInput = section.children.indexOf(paidInputRow)
  const idxOutcome = section.children.indexOf(paidOutcome)
  const idxFreeSlot = section.children.indexOf(freeSlotRow)
  assert.ok(idxInput >= 0 && idxOutcome === idxInput + 1 && idxOutcome < idxFreeSlot, 'inline outcome sits immediately below paid input row')

  // Active badge '사용 중' on paid slot only, and paid save button becomes '키 변경'
  const paidBadge = q(card, '[data-testid="settings-decision-gemini-active-badge"][data-provider="gemini_paid"]')
  assert.equal(text(paidBadge), '사용 중')
  assert.equal(q(card, '[data-testid="settings-decision-gemini-active-badge"][data-provider="gemini_free"]'), null)
  assert.equal(text(q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_paid"]')), '키 변경')
  assert.equal(text(q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_free"]')), '확인 후 저장')

  // Error on gemini_paid save shows inline error banner directly below gemini_paid input row, no bottom duplicate
  m.server.scenario = 'invalid_key'
  const paidInputAfter = q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_paid"]')
  paidInputAfter.focus(); paidInputAfter.value = BAD_KEY
  q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_paid"]').click(); await drain()
  const paidErr = q(card, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_paid"]')
  assert.ok(paidErr, 'inline error rendered for gemini_paid')
  assert.ok(paidErr.classList.contains('egd-settings-decision-result-error'))
  assert.equal(paidErr.getAttribute('role'), 'alert')
  assert.match(text(paidErr), /키가 올바르지 않습니다/)
  assert.equal(q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_paid"]').getAttribute('aria-describedby'), paidErr.id)
  assert.equal(q(card, '[data-testid="settings-decision-result"]'), null, 'no duplicate error in bottom area')

  // Save free key (verified) moves inline banner under gemini_free; active badge remains on paid until tier switches
  m.server.scenario = 'verified'
  const freeInput = q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_free"]')
  freeInput.focus(); freeInput.value = FREE_KEY
  q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_free"]').click(); await drain()
  const freeOutcome = q(card, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_free"]')
  assert.ok(freeOutcome)
  assert.equal(text(freeOutcome), 'Gemini 무료 키(…FREE)를 확인하고 저장했습니다.')
  assert.equal(q(card, '[data-testid="settings-decision-gemini-outcome"][data-provider="gemini_paid"]'), null)
  assert.equal(q(card, '[data-testid="settings-decision-result"]'), null)
  assert.equal(text(q(card, '[data-testid="settings-decision-gemini-save"][data-provider="gemini_free"]')), '키 변경')
  assert.equal(text(q(card, '[data-testid="settings-decision-gemini-active-badge"][data-provider="gemini_paid"]')), '사용 중')
  assert.equal(q(card, '[data-testid="settings-decision-gemini-active-badge"][data-provider="gemini_free"]'), null)

  // Tier switch outcome displays in bottom result and moves active badge to free
  q(card, '[data-testid="settings-decision-gemini-tier-option"][data-tier="free"]').click(); await drain()
  assert.equal(card.querySelectorAll('[data-testid="settings-decision-gemini-outcome"]').length, 0)
  assert.equal(text(q(card, '[data-testid="settings-decision-result"]')), 'Gemini 무료 키로 전환했습니다.')
  assert.equal(q(card, '[data-testid="settings-decision-gemini-active-badge"][data-provider="gemini_paid"]'), null)
  assert.equal(text(q(card, '[data-testid="settings-decision-gemini-active-badge"][data-provider="gemini_free"]')), '사용 중')

  // OpenAI save still displays legacy '확인됨' in bottom result with no Gemini inline outcome
  const openaiInput = q(card, '[data-testid="settings-decision-key"]')
  openaiInput.focus(); openaiInput.value = OPENAI_KEY
  q(card, '[data-testid="settings-decision-save"]').click(); await drain()
  assert.equal(card.querySelectorAll('[data-testid="settings-decision-gemini-outcome"]').length, 0)
  assert.equal(text(q(card, '[data-testid="settings-decision-result"]')), '확인됨')
})

test('chat choice [계정 설정 열기] focuses the active provider key field (Gemini slot or OpenAI input)', async () => {
  const emptyTier = tier => ({
    tier, saved: false, persisted: true, tiers: ['paid', 'free'],
    keys: { paid: { saved: false, hint: null, source: null }, free: { saved: false, hint: null, source: null } },
  })
  const emptyProviders = main => ({
    main: { provider: main, model: main === 'gemini' ? 'gemini-decision-2' : 'gpt-6-luna' },
    models: { gemini: 'gemini-decision-2', openai: 'gpt-6-luna' },
    fallback: { state: 'off', reason: null, until: null },
    keys: { gemini: { saved: false, source: null }, openai: { saved: false, source: null } },
  })
  const openViaChoice = async m => {
    m.choice.trigger.click()
    m.choice.panel.querySelectorAll('[data-testid="chat-choice-option"]').forEach((n, i) => { n.value = m.options[i]; n.fire('input') })
    q(m.choice.panel, '[data-testid="chat-choice-review"]').click(); await drain()
    q(m.choice.panel, '[data-testid="chat-choice-settings"]').click(); await drain()
  }

  // 1) Gemini main + dual-slot Gemini tier (paid / free) + providers: focuses active Gemini slot, not lower OpenAI field
  for (const tier of ['paid', 'free']) {
    const m = await mount({ mode: 'on', configured: false, savedKey: false, model: 'gemini-decision-2', providers: emptyProviders('gemini'), geminiTier: emptyTier(tier) })
    await openViaChoice(m)
    const card = settingsCard(m)
    const want = q(card, `[data-testid="settings-decision-gemini-key"][data-provider="gemini_${tier}"]`)
    assert.equal(m.document.activeElement, want, `fresh open focuses gemini_${tier}`)
    assert.deepEqual(m.notices, [])
    // When Settings is already open and user focuses elsewhere inside it, opening again moves focus right to gemini_<tier>
    q(card, '[data-testid="settings-decision-key"]').focus()
    await openViaChoice(m)
    assert.equal(m.document.activeElement, q(card, `[data-testid="settings-decision-gemini-key"][data-provider="gemini_${tier}"]`), `already-open focuses gemini_${tier}`)
  }

  // 2) Gemini main + dual-slot Gemini tier WITHOUT providers (hideLegacySingleKey): focuses active Gemini slot with no error notice
  {
    const m = await mount({ mode: 'on', configured: false, savedKey: false, model: 'gemini-decision-2', geminiTier: emptyTier('paid') })
    await openViaChoice(m)
    const card = settingsCard(m)
    assert.equal(m.document.activeElement, q(card, '[data-testid="settings-decision-gemini-key"][data-provider="gemini_paid"]'))
    assert.deepEqual(m.notices, [])
  }

  // 3) OpenAI main + dual-slot Gemini tier + providers: focuses lower OpenAI key field, not Gemini
  {
    const m = await mount({ mode: 'on', configured: false, savedKey: false, model: 'gpt-6-luna', providers: emptyProviders('openai'), geminiTier: emptyTier('paid') })
    await openViaChoice(m)
    const card = settingsCard(m)
    assert.equal(m.document.activeElement, q(card, '[data-testid="settings-decision-key"]'))
    assert.deepEqual(m.notices, [])
  }

  // 4) providers ON without geminiTier (single input + provider radio): switches target to active company and focuses it
  {
    const m = await mount({ mode: 'on', configured: false, savedKey: false, model: 'gemini-decision-2', providers: emptyProviders('gemini') })
    m.openSettings('key', 'openai'); await drain()
    const card = settingsCard(m)
    assert.equal(q(card, '[data-testid="settings-decision-key"]').getAttribute('aria-label'), 'OpenAI API 키')
    await openViaChoice(m)
    assert.equal(q(card, '[data-testid="settings-decision-key"]').getAttribute('aria-label'), 'Gemini API 키')
    assert.equal(m.document.activeElement, q(card, '[data-testid="settings-decision-key"]'))
  }
})
