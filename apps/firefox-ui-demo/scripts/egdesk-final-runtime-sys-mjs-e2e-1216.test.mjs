// 임시 이름(승인 대기): Cycle BE permanent security & resilience regression test
// Covers the final 18 remaining runtime overlay/resources/*.sys.mjs modules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as ReviewHandoff from '../overlay/resources/EGDeskReviewHandoff.sys.mjs';
import * as CardChromeA11y from '../overlay/resources/EGDeskCardChromeA11y.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as LayoutPhoto from '../overlay/resources/EGDeskLayoutPhoto.sys.mjs';
import * as HostActivityView from '../overlay/resources/EGDeskHostActivityView.sys.mjs';
import * as WorkPlacement from '../overlay/resources/EGDeskWorkPlacement.sys.mjs';
import * as ReceiptCardJump from '../overlay/resources/EGDeskReceiptCardJump.sys.mjs';
import * as AnnotationState from '../overlay/resources/EGDeskAnnotationState.sys.mjs';
import * as ChatFirstComposer from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as ChatComposer from '../overlay/resources/EGDeskChatComposer.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as LayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as BrowserStepsView from '../overlay/resources/EGDeskBrowserStepsView.sys.mjs';
import * as ChatChangeReview from '../overlay/resources/EGDeskChatChangeReview.sys.mjs';
import * as BoardDraw from '../overlay/resources/EGDeskBoardDraw.sys.mjs';
import * as TrackpadThreeFinger from '../overlay/resources/EGDeskTrackpadThreeFinger.sys.mjs';
import * as CardSleep from '../overlay/resources/EGDeskCardSleep.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES_DIR = path.resolve(HERE, '../overlay/resources');

const GATE120 = '13,579토큰: PG';
const SECRET_AIZA = 'AI' + 'zaSyABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdef';
const SECRET_AIZA_LOWER = 'aizasyabcdefghijklmnopqrstuvwxyz_abcdef';
const SECRET_YA29 = 'ya29.a0AfB_byC1234567890abcdef';
const SECRET_REFRESH = '1//0gAbCdEfGhIjKlMnOpQrStUvWxYz';
const SECRET_SK = 'sk-proj-abc1234567890XYZ';
const SECRET_COOKIE = 'Cookie: session_id=supersecretcookie123';
const SECRET_KO_NFD = '비밀번호: mySecretPass99'.normalize('NFD');
const BIDI_RLO = '\u202e';
const LONE_SURR = '\ud800';

const OWNED_MODULES = [
  'EGDeskInputContext.sys.mjs',
  'EGDeskReviewHandoff.sys.mjs',
  'EGDeskCardChromeA11y.sys.mjs',
  'EGDeskFirstRun.sys.mjs',
  'EGDeskLayoutPhoto.sys.mjs',
  'EGDeskHostActivityView.sys.mjs',
  'EGDeskWorkPlacement.sys.mjs',
  'EGDeskReceiptCardJump.sys.mjs',
  'EGDeskAnnotationState.sys.mjs',
  'EGDeskChatFirstComposer.sys.mjs',
  'EGDeskChatComposer.sys.mjs',
  'EGDeskProgressiveDisclosure.sys.mjs',
  'EGDeskLayerStack.sys.mjs',
  'EGDeskBrowserStepsView.sys.mjs',
  'EGDeskChatChangeReview.sys.mjs',
  'EGDeskBoardDraw.sys.mjs',
  'EGDeskTrackpadThreeFinger.sys.mjs',
  'EGDeskCardSleep.sys.mjs',
];

function assertSecretsRedacted(text, label) {
  assert.equal(typeof text, 'string', `${label}: expected string`);
  for (const [name, needle] of [
    ['AIza', 'AIzaSy'],
    ['aiza', 'aizasy'],
    ['ya29', 'ya29.a0'],
    ['1//0', '1//0gAb'],
    ['sk-', 'sk-proj-'],
    ['cookie', 'supersecretcookie123'],
    ['ko-nfd', 'mySecretPass99'],
  ]) {
    assert.equal(text.includes(needle), false, `${label}: leaked ${name} in ${JSON.stringify(text)}`);
  }
}

function makeFakeDoc() {
  const makeNode = (tag) => {
    const attrs = new Map();
    const children = [];
    const listeners = new Map();
    const node = {
      nodeType: 1,
      localName: tag,
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      open: false,
      type: '',
      style: {},
      dataset: {},
      children,
      parentNode: null,
      ownerDocument: null,
      isConnected: true,
      get firstChild() { return children[0] || null; },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k.startsWith('data-')) {
          this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
        }
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      append(...nodes) { for (const n of nodes) this.appendChild(n); },
      appendChild(n) { if (!n) return n; n.parentNode = this; children.push(n); return n; },
      removeChild(n) {
        const i = children.indexOf(n);
        if (i >= 0) { children.splice(i, 1); n.parentNode = null; }
        return n;
      },
      replaceChildren(...nodes) {
        for (const c of children) c.parentNode = null;
        children.length = 0;
        this.append(...nodes);
      },
      insertBefore(n, ref) {
        n.parentNode = this;
        const i = ref ? children.indexOf(ref) : -1;
        if (i >= 0) children.splice(i, 0, n);
        else children.push(n);
        return n;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatchEvent(ev) { for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev); },
    };
    node.ownerDocument = doc;
    return node;
  };
  const doc = {
    createElement: (tag) => makeNode(tag),
    createTextNode: (text) => ({ nodeType: 3, data: String(text), textContent: String(text), parentNode: null }),
  };
  return doc;
}

test('0. Static hygiene across all 18 Cycle BE modules: zero innerHTML and zero bare setTimeout', () => {
  for (const name of OWNED_MODULES) {
    const src = fs.readFileSync(path.join(RES_DIR, name), 'utf8');
    const code = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, /\binnerHTML\b/, `${name}: innerHTML forbidden`);
    assert.doesNotMatch(code, /(^|[^.\w$])setTimeout\(/m, `${name}: bare setTimeout forbidden in .sys.mjs`);
  }
});

test('1. EGDeskInputContext: cycle-safe clone, surrogate-safe document capture, secret redaction (Gate 120) & null DOM resilience', async () => {
  assert.deepEqual(InputContext.addInputSources(null, null), []);
  assert.deepEqual(InputContext.removeInputSource([null, { id: 'a' }], 'b'), [{ id: 'a' }]);
  assert.throws(() => InputContext.projectionRange(null), /캡처 행 범위/);
  assert.equal(InputContext.inputSourceTrackingConversation(null, null, null, null), null);
  assert.deepEqual(InputContext.contextSourceRefreshPlan(null), { read: true, delayMs: null });
  assert.equal(InputContext.sendScopePreview(null).sentCount, 0);
  assert.equal(InputContext.inputReadContext({}, undefined).restored, false);

  const cyc = { id: 'c1', kind: 'file', label: 'f', sourceRef: { path: '/a' } };
  cyc.self = cyc;
  assert.equal(InputContext.addInputSources([], [cyc]).length, 1);

  const cycA = { tagName: 'SPAN', isContentEditable: false, hidden: false, parentElement: null, getAttribute: () => null };
  const cycB = { tagName: 'SPAN', isContentEditable: false, hidden: false, parentElement: cycA, getAttribute: () => null };
  cycA.parentElement = cycB;
  let idx = 0;
  const nodes = [{ nodeValue: 'a😀b', parentElement: cycA }];
  const cap = InputContext.captureDocumentText({
    body: { tagName: 'DIV' },
    title: 'T',
    defaultView: {
      NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
      location: { href: 'https://example.com' },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    },
    createTreeWalker: () => ({ nextNode: () => nodes[idx++] || null }),
  }, { maxChars: 2 });
  assert.equal(cap.text.isWellFormed(), true);
  assert.equal(cap.truncated, true);
  assert.throws(() => InputContext.captureDocumentText({ get defaultView() { throw new Error('dead'); } }), /페이지 본문을 읽을 수 없습니다/);

  const src = { id: 's1', kind: 'browser', label: `Card ${BIDI_RLO}`, sourceRef: { uri: 'https://example.com' } };
  await assert.rejects(
    () => InputContext.captureInputSources([src], {
      browser: async () => {
        throw new Error(`fail ${SECRET_AIZA} ${SECRET_YA29} ${SECRET_REFRESH} ${SECRET_SK} ${SECRET_COOKIE} ${SECRET_KO_NFD} ${GATE120}`);
      },
    }, { nextId: () => 'id1' }),
    (err) => {
      assertSecretsRedacted(err.message, 'InputContext error');
      assert.ok(err.message.includes(GATE120));
      return true;
    },
  );

  const doc = makeFakeDoc();
  const node = doc.createElement('p');
  node.ownerDocument = null;
  InputContext.updateInputSourceChange(node, { state: 'stale', reason: 'fileChanged', changedAt: Date.now() }, {
    getBoundingClientRect() { throw new Error('dead'); },
  });
  assert.equal(node.getAttribute('data-source-id'), '');
  const article = InputContext.inputSnapshotView(doc, {
    id: 'snap-1',
    label: `제목${BIDI_RLO}${LONE_SURR}`,
    capturedAt: NaN,
    sourceRef: { uri: `https://example.com/${BIDI_RLO}` },
    content: { text: 'raw-body', truncated: false, boundary: `b${BIDI_RLO}` },
  }, null);
  assert.equal(article.children[0].children[0].data.includes(BIDI_RLO), false);
  assert.equal(article.children[0].children[0].data.isWellFormed(), true);
});

test('2. EGDeskReviewHandoff: throwing getters never deadlock busy, displayPath traversal/BiDi blocked & canonicalReview TOCTOU-safe', async () => {
  const store = ReviewHandoff.createReviewStore({ read: () => '', write: () => true });
  const flow = ReviewHandoff.createReviewFlow({
    request: async () => ({ get status() { throw new Error('dead'); } }),
    pickFile: async () => { throw { get code() { throw new Error('boom-code'); } }; },
    getContext: () => ({ id: 'ctx' }),
    isContextCurrent: () => true,
    getBoard: () => ({ id: 'b1', title: 'B1' }),
    isBoardCurrent: () => true,
    store,
  });
  flow.openFile();
  await flow.chooseFile();
  assert.equal(flow.view().busy, false);
  assert.equal(flow.view().step, 'choose');
  assert.equal(flow.beginAgentReply({}, null, null), false);

  const uuid = '11111111-1111-4111-8111-111111111111';
  const digest = 'a'.repeat(64);
  const flowExport = ReviewHandoff.createReviewFlow({
    request: async () => ({
      status: 201,
      body: {
        encrypted: false,
        displayPath: `~/../../etc/passwd${BIDI_RLO}`,
        fileName: `evil${BIDI_RLO}\x00.egdesk`,
        review: { kind: 'request', recipient: 'R', question: 'Q', excerpt: '', expectedReply: 'E', requestId: uuid, requestDigest: digest },
      },
    }),
    pickFile: async () => ({ cancelled: true }),
    getContext: () => ({ id: 'ctx' }),
    isContextCurrent: () => true,
    getBoard: () => ({ id: 'b1', title: `Board${BIDI_RLO}` }),
    isBoardCurrent: () => true,
    store,
  });
  flowExport.openRequest({ id: 'b1', title: `Board${BIDI_RLO}` });
  assert.equal(flowExport.previewRequest({ recipient: 'R', question: 'Q', excerpt: '', expectedReply: 'E' }), true);
  await flowExport.exportFile({ passwordProtected: false });
  assert.equal(flowExport.view().where, null);
  assert.equal(flowExport.view().fileName, null);

  const el = (tag, props, ...children) => ({ tag, props, children });
  assert.ok(ReviewHandoff.reviewDialogContent(el, flowExport.view(), flowExport, null).title);
  store.forgetBoards(null);
  assert.equal(store.accept('b1', { kind: 'reply', requestId: uuid, requestDigest: digest, get answer() { throw new Error('boom'); } }), 'unmatched');
});

test('3. EGDeskCardChromeA11y: throwing DOM getters, destroy() full listener cleanup, post-destroy guard & backward/NaN clock', () => {
  assert.equal(CardChromeA11y.focusIsLost({ get activeElement() { throw new Error('dead'); } }), true);
  assert.deepEqual(CardChromeA11y.chromeBarRovingItems({
    querySelectorAll: () => [{ checkVisibility() { throw new Error('dead'); }, getClientRects() { throw new Error('dead'); } }],
  }), []);
  assert.deepEqual(CardChromeA11y.sortChromeItems(null, null, null), []);
  assert.equal(CardChromeA11y.planFocusHandoff(null), null);
  assert.equal(CardChromeA11y.attachCardChromeA11y(null), null);
  assert.equal(CardChromeA11y.chromeBarLabel(`카드${BIDI_RLO}${LONE_SURR}`).includes(BIDI_RLO), false);
  assert.equal(CardChromeA11y.chromeBarLabel(Symbol('x')), CardChromeA11y.CHROME_A11Y_BAR_LABEL);

  const docListeners = new Map();
  const winListeners = new Map();
  let clock = 5000;
  let focused = null;
  const grip = {
    isConnected: true, tabIndex: 0, dataset: {},
    classList: { contains: c => c === 'egd-card-chrome-grip' },
    closest: sel => sel === '.egd-card-chrome-item' ? item : null,
    getAttribute: () => null, setAttribute() {}, focus() { focused = grip; },
  };
  const item = {
    isConnected: true, hidden: false, dataset: { cardId: 'c1' },
    getAttribute: () => null, querySelector: s => s === '.egd-card-chrome-grip' ? grip : null,
    querySelectorAll: () => [], contains: el => el === grip,
  };
  const host = { parentNode: null, getAttribute: () => null, setAttribute() {}, contains: el => el === grip || el === item, querySelectorAll: () => [item] };
  const layer = { parentNode: null, children: [] };
  const doc = {
    body: { tagName: 'BODY' },
    get activeElement() { return focused; },
    getElementById: () => null,
    addEventListener(t, fn) { docListeners.set(t, fn); },
    removeEventListener() { throw new Error('doc-dead'); },
  };
  const win = {
    addEventListener(t, fn) { winListeners.set(t, fn); },
    removeEventListener(t, fn) { if (winListeners.get(t) === fn) winListeners.delete(t); },
  };
  const ctrl = CardChromeA11y.attachCardChromeA11y({ window: win, document: doc, host, layer, bindToolbar: () => {}, now: () => clock });
  winListeners.get('keydown')({ key: 'Tab' });
  focused = grip;
  docListeners.get('focusin')({ target: grip });
  clock = 100;
  focused = doc.body;
  ctrl.runPass();
  assert.equal(ctrl.getState().handoffs.length, 0);
  clock = NaN;
  ctrl.runPass();
  assert.equal(ctrl.getState().handoffs.length, 0);

  const focusInFn = docListeners.get('focusin');
  ctrl.destroy();
  assert.equal(winListeners.size, 0);
  focusInFn(null);
  focusInFn({ target: grip });
  assert.equal(ctrl.getState().hasFocusMemory, false);
});

test('4. EGDeskFirstRun: startFailureView & calmEmptyStateView redact secrets (Gate 120), safe startUri & Korean NFD search', () => {
  const err = new Error(`boom ${SECRET_AIZA} ${SECRET_AIZA_LOWER} ${SECRET_YA29} ${SECRET_REFRESH} ${SECRET_SK} ${SECRET_COOKIE} ${SECRET_KO_NFD} ${GATE120} ${BIDI_RLO}${LONE_SURR}`);
  err.stack = `at fn (${SECRET_AIZA})\nat fn2 (${SECRET_SK})`;
  const view = FirstRun.startFailureView(err);
  assertSecretsRedacted(view.diagnostics, 'FirstRun startFailureView');
  assert.ok(view.diagnostics.includes(GATE120));
  assert.equal(view.diagnostics.includes(BIDI_RLO), false);
  assert.equal(view.diagnostics.isWellFormed(), true);
  assert.ok(FirstRun.startFailureView({ get message() { throw new Error('m'); }, get stack() { throw new Error('s'); } }).diagnostics.includes('원인을 알 수 없습니다'));

  const calm = FirstRun.calmEmptyStateView('board', { error: true, errorMessage: `err ${SECRET_AIZA} ${SECRET_KO_NFD} ${GATE120} ${BIDI_RLO}` });
  assertSecretsRedacted(calm.factLine, 'FirstRun calmEmptyStateView');
  assert.ok(calm.factLine.includes(GATE120));

  for (const bad of ['javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'file:///etc/passwd', `https://example.com/${BIDI_RLO}`]) {
    assert.equal(FirstRun.buildBrowserFocusLaunchPlan({ startUri: bad }).startUri, FirstRun.BROWSER_FIRST_DEFAULT_START_URI);
  }
  assert.ok(FirstRun.matchCalmSearchToolCommands('터미널'.normalize('NFD')).some(h => h.id === 'terminal'));
  assert.deepEqual(FirstRun.matchCalmSearchToolCommands(Symbol('q')), []);
  assert.equal(FirstRun.startPageEventDocument({ get target() { throw new Error('dead'); } }, FirstRun.BROWSER_FIRST_DEFAULT_START_URI), null);
  assert.equal(FirstRun.codexConnectionState({ get connected() { throw new Error('dead'); } }), 'unknown');
  const reveal = FirstRun.buildFirstDeskRevealPlan({
    viewport: { width: true, height: 1e308 },
    browserCard: { x: 1e308, y: -1e308, width: 1e308, height: true },
    sideDockWidth: true,
  });
  assert.equal(Number.isFinite(reveal.camera.pan.x) && Number.isFinite(reveal.camera.pan.y), true);
  assert.equal(FirstRun.buildFirstDeskRevealPlan(null).camera.zoom > 0, true);
});

test('5. EGDeskLayoutPhoto: safeCopy blocks digitless AIza/ya29/1//0/Cookie/Korean 암호 (Gate 120 preserved, O(N)), null/finally safe', async () => {
  const src = fs.readFileSync(path.join(RES_DIR, 'EGDeskLayoutPhoto.sys.mjs'), 'utf8');
  const block = src.slice(src.indexOf('const SENSITIVE ='), src.indexOf('function leaf('));
  const safeCopy = new Function(`${block}\nreturn safeCopy;`)();
  assert.equal(safeCopy(SECRET_AIZA), false);
  assert.equal(safeCopy(SECRET_AIZA_LOWER), false);
  assert.equal(safeCopy('ya29.1abcdefghijklmnopqr'), false);
  assert.equal(safeCopy('1//0gAbCdEfGhIjKlMn'), false);
  assert.equal(safeCopy('Cookie: sid=abc'), false);
  assert.equal(safeCopy('암호: mypass123'.normalize('NFD')), false);
  assert.equal(safeCopy(GATE120), true);
  const t0 = performance.now();
  assert.equal(safeCopy('z'.repeat(40000) + '!'), true);
  assert.ok(performance.now() - t0 < 50);

  assert.equal(await LayoutPhoto.captureLayoutPhoto(null), null);
  assert.equal(await LayoutPhoto.capturePositivePhoto(null), null);
  assert.equal(await LayoutPhoto.captureLayoutPhoto({ get document() { throw new Error('dead'); } }), null);
});

test('6. EGDeskHostActivityView: secret redaction (Gate 120), post-dispose update guard, partial clear() throw & corrupt state resilience', () => {
  const stopMsg = HostActivityView.hostControlResultText('stopApp', {
    ack: { app: `App ${SECRET_AIZA} ${SECRET_YA29} ${SECRET_REFRESH} ${SECRET_SK} ${SECRET_COOKIE} ${SECRET_KO_NFD} ${GATE120} ${BIDI_RLO}${LONE_SURR}` },
  });
  assertSecretsRedacted(stopMsg, 'HostActivityView stopApp');
  assert.ok(stopMsg.includes(GATE120));
  assert.equal(stopMsg.includes(BIDI_RLO), false);
  assert.equal(stopMsg.isWellFormed(), true);

  const norm = HostActivityView.normalizeHostActivity({
    controller: 'person',
    target: { name: `Term ${SECRET_AIZA} ${GATE120} ${BIDI_RLO}` },
    rows: [{ seq: 1, at: Date.now(), kind: 'front-app', app: { name: `App ${SECRET_SK} ${BIDI_RLO}` } }],
  });
  assert.equal(norm.target.name.includes('AIzaSy'), false);
  assert.ok(norm.target.name.includes(GATE120));
  assert.equal(norm.rows[0].app.name.includes('sk-proj-'), false);

  const doc = makeFakeDoc();
  const viewCtrl = HostActivityView.createEGDeskHostActivityView({ document: doc });
  const model = HostActivityView.hostActivityView(HostActivityView.normalizeHostActivity({
    controller: 'none',
    lease: { state: 'ready', epoch: 1, yielded: false, reasons: [] },
    gate: { state: 'open', epoch: 1 },
    rows: [],
  }));
  viewCtrl.update(model, { onAction: () => {} });
  const enabledBtns = viewCtrl.element.children.flatMap(c => c.children || []).filter(n => n.localName === 'button' && !n.disabled);
  assert.ok(enabledBtns.length >= 2);
  let secondRemoved = false;
  enabledBtns[0].removeEventListener = () => { throw new Error('dead-btn'); };
  const origRemove = enabledBtns[1].removeEventListener.bind(enabledBtns[1]);
  enabledBtns[1].removeEventListener = (...a) => { secondRemoved = true; return origRemove(...a); };
  viewCtrl.dispose();
  assert.equal(secondRemoved, true);
  viewCtrl.update(model, { onAction: () => {} });
  assert.equal(viewCtrl.element.children.length, 0);

  assert.equal(HostActivityView.isEmergencyStopChord({ get ctrlKey() { throw new Error('dead'); } }), false);
  assert.doesNotThrow(() => HostActivityView.hostActivityView({ controller: 'none', rows: null, lease: { state: 'ready', reasons: null } }, null));
});

test('7. EGDeskWorkPlacement: overflow rejection, bounded obstacles, secret/BiDi redaction (Gate 120), proto keys & placeSurface resilience', async () => {
  assert.deepEqual(WorkPlacement.normalizePresence([
    { member: 'self', self: true, active: true, viewport: { x: 1e308, y: 0, width: 1e308, height: 800 }, lastInputAgeMs: 0 },
  ]), []);
  const p = WorkPlacement.createSingleUserPresence({
    viewport: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    lastInputAt: () => 1000,
    now: () => 1500,
    activeWithinMs: NaN,
  });
  assert.equal(p.snapshot()[0]?.active, true);
  const obs = Array.from({ length: 2000 }, (_, i) => ({ x: i * 100, y: 0, width: 50, height: 50 }));
  const sceneObs = WorkPlacement.enumerateWorkScene({ presence: p.snapshot(), obstacles: obs });
  assert.ok(sceneObs.occupied.length <= 1000);

  const scene = WorkPlacement.enumerateWorkScene({
    presence: [
      { member: '__proto__', self: false, active: true, viewport: { x: 0, y: 0, width: 1000, height: 700 }, lastInputAgeMs: 0 },
      { member: 'self', self: true, active: true, viewport: { x: 0, y: 0, width: 1000, height: 700 }, lastInputAgeMs: 0 },
    ],
    cards: [
      { id: '__proto__', rect: { x: 50, y: 50, width: 200, height: 200 }, kind: 'file' },
      { id: 'c1', rect: { x: 1100, y: 100, width: 200, height: 200 }, kind: 'file', maySend: true, label: `L ${SECRET_AIZA} ${GATE120} ${BIDI_RLO}${LONE_SURR}`, excerpt: `E ${SECRET_SK} ${SECRET_KO_NFD} ${GATE120}` },
    ],
    tasks: [{ id: 't1', state: 'running', requester: 'self', waiting: ['self'], surfaces: [] }],
  });
  assert.equal(scene.members.some(m => m.member === '__proto__'), false);
  assert.equal(scene.cards.some(c => c.id === '__proto__'), false);
  assert.equal(scene.cards[0].quote.label.includes('AIzaSy'), false);
  assert.ok(scene.cards[0].quote.label.includes(GATE120));
  assert.equal(scene.cards[0].quote.label.includes(BIDI_RLO), false);
  assert.equal(scene.cards[0].quote.label.isWellFormed(), true);
  assert.equal(scene.cards[0].quote.excerpt.includes('sk-proj-'), false);
  assert.equal(scene.cards[0].quote.excerpt.includes('mySecretPass99'), false);
  assert.ok(scene.cards[0].quote.excerpt.includes(GATE120));

  assert.equal(await WorkPlacement.placeSurface(null), null);
  assert.equal(await WorkPlacement.placeSurface({ scene: () => { throw new Error('dead'); } }), null);
  assert.equal(WorkPlacement.advisoryPlacement(null), null);
});

test('8. EGDeskReceiptCardJump: IME which===229/Process, pre-resolved target bypass blocked & secret/BiDi redaction (Gate 120)', () => {
  const doc = makeFakeDoc();
  const el = (tag, _props, text) => { const n = doc.createElement(tag); if (text != null) n.textContent = text; return n; };
  let jumped = 0;
  const link = ReceiptCardJump.createReceiptCardJumpControl({
    el,
    target: { cardId: 'card-1', kind: 'browser', label: 'Docs', ariaLabel: 'Docs 카드로 이동' },
    onJump: () => { jumped++; return { ok: true }; },
  });
  link.dispatchEvent({ type: 'keydown', key: 'Enter', which: 229, keyCode: 0, isComposing: false });
  link.dispatchEvent({ type: 'keydown', key: 'Process', isComposing: false });
  link.dispatchEvent({ type: 'keydown', get key() { throw new Error('dead'); } });
  assert.equal(jumped, 0);

  let foundCalls = 0;
  for (const bad of [
    { cardId: '__proto__', kind: 'browser', ariaLabel: 'x' },
    { cardId: 'constructor', kind: 'browser', ariaLabel: 'x' },
    { cardId: 'card-1', kind: 'chat', ariaLabel: 'x' },
    { cardId: `card${BIDI_RLO}1`, kind: 'browser', ariaLabel: 'x' },
  ]) {
    const res = ReceiptCardJump.executeReceiptCardJump(bad, { findCard: () => { foundCalls++; return {}; } });
    assert.equal(res.reason, 'no-target');
  }
  assert.equal(foundCalls, 0);

  const resolved = ReceiptCardJump.resolveReceiptCardTarget({
    cardId: 'card-1',
    kind: 'file',
    label: `Doc ${SECRET_AIZA} ${SECRET_SK} ${SECRET_KO_NFD} ${GATE120} ${BIDI_RLO}${LONE_SURR}`,
  }, null);
  assert.equal(resolved.label.includes('AIzaSy'), false);
  assert.equal(resolved.label.includes('sk-proj-'), false);
  assert.ok(resolved.label.includes(GATE120));
  assert.equal(resolved.label.includes(BIDI_RLO), false);
  assert.equal(resolved.label.isWellFormed(), true);
});

test('9. EGDeskAnnotationState: prototype keys, BiDi/control/surrogates, NaN now, overflow projection & cyclic board set', () => {
  assert.throws(() => AnnotationState.normalizeAnnotationSet({
    id: 'constructor',
    items: [{ type: 'box', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }],
  }), /표식 묶음 id/);
  const norm = AnnotationState.normalizeAnnotationSet({
    id: 'set-1',
    targetCardId: 'card-1',
    source: { documentId: `doc${BIDI_RLO}\x00id` },
    items: [{ id: 'prototype', type: 'box', status: 'accepted', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, label: `lbl${BIDI_RLO}${LONE_SURR}`, note: 'n\u009bx' }],
  }, { now: NaN });
  assert.notEqual(norm.items[0].id, 'prototype');
  assert.equal(Number.isSafeInteger(norm.createdAt), true);
  assert.equal(norm.items[0].label.includes(BIDI_RLO), false);
  assert.equal(norm.items[0].label.isWellFormed(), true);
  assert.equal(norm.source?.documentId, undefined);

  assert.equal(AnnotationState.projectItem(
    { id: 'i1', type: 'box', status: 'proposed', rect: { x: 1e7, y: 1, w: 1e7, h: 10 } },
    { x: 0, y: 0, width: 1e305, height: 1e305 },
    { space: 'card' },
  ), null);
  const cyc = { ...norm };
  cyc.extra = cyc;
  assert.ok(AnnotationState.annotationSetForBoard(cyc));
  assert.equal(AnnotationState.acceptAnnotations(null, null), null);
  assert.equal(AnnotationState.dismissAnnotations(null, null), null);
});

test('10. EGDeskChatFirstComposer: IME which===229/Process, Korean NFD speech intent, 500KB bound & Symbol/null resilience', () => {
  assert.equal(ChatFirstComposer.isComposerRevealShortcut({ altKey: true, code: 'Period', key: '.', which: 229, keyCode: 0, isComposing: false }), false);
  assert.equal(ChatFirstComposer.isComposerRevealShortcut({ altKey: true, code: 'Period', key: 'Process' }), false);
  assert.equal(ChatFirstComposer.isComposerCollapseKey({ key: 'Escape', which: 229, keyCode: 0, isComposing: false }), false);
  assert.equal(ChatFirstComposer.isComposerCollapseKey({ key: 'Process' }), false);
  assert.equal(ChatFirstComposer.isComposerCollapseKey({ get key() { throw new Error('dead'); } }), false);

  assert.equal(ChatFirstComposer.detectSpeechIntentHint('이 파일 첨부해서 봐줘'.normalize('NFD')).attachIntent, true);
  assert.equal(ChatFirstComposer.detectSpeechIntentHint('실행 프로젝트 바꿔줘'.normalize('NFD')).projectIntent, true);
  const t0 = performance.now();
  ChatFirstComposer.detectSpeechIntentHint('가'.repeat(500000));
  assert.ok(performance.now() - t0 < 50);

  assert.equal(ChatFirstComposer.extractComposerControlSignals(null).attachmentCount, 0);
  assert.equal(ChatFirstComposer.isEngineInP7ErrorState(null, {
    engines: [{ id: 'codex', status: Symbol('s'), profiles: [{ active: true, auth: { status: Object.create(null) } }] }],
    authStatus: { access: { state: Symbol('a') } },
  }), false);
});

test('11. EGDeskChatComposer: IME which===229/Process, Korean NFD mention, secret redaction (Gate 120), chrome: block & class injection block', () => {
  assert.equal(ChatComposer.mentionKeyAction({ key: 'Enter', which: 229, keyCode: 0, isComposing: false }, true), null);
  assert.equal(ChatComposer.mentionKeyAction({ key: 'Process' }, true), null);
  assert.equal(ChatComposer.mentionKeyAction({ get key() { throw new Error('dead'); } }, true), null);

  assert.deepEqual(ChatComposer.mentionMatches(['디자이너', '리뷰어'], '디자'.normalize('NFD')), ['디자이너']);
  assert.deepEqual(ChatComposer.mentionMatches([Symbol('x'), Object.create(null), 'Alpha'], 'a'), ['Alpha']);
  assert.deepEqual(ChatComposer.mentionNames(null, '나', null), []);

  const title = ChatComposer.formatAttachmentChipTitle(
    { kind: 'browser', label: `Doc ${SECRET_AIZA} ${GATE120} ${BIDI_RLO}${LONE_SURR}` },
    `https://user:superpass@example.com/?api_key=${SECRET_AIZA}`,
  );
  assert.equal(title.includes('superpass'), false);
  assert.equal(title.includes('AIzaSy'), false);
  assert.ok(title.includes(GATE120));
  assert.equal(title.includes(BIDI_RLO), false);
  assert.equal(title.isWellFormed(), true);

  assert.equal(ChatComposer.formatAttachmentChipLabel({ kind: 'browser', label: '브라우저', sourceRef: { uri: 'chrome://browser/content/browser.xhtml' } }), '브라우저');
  assert.equal(ChatComposer.formatAttachmentChipLabel({ kind: 'file', label: '파일', sourceRef: { uri: 'file:///tmp/report%E2%80%AEtxt.exe' } }).includes(BIDI_RLO), false);

  const doc = makeFakeDoc();
  const rendered = ChatComposer.renderSendScope({
    document: doc,
    model: { sentCount: 1, changedCount: 0, summary: 's', boundary: 'b', items: [{ origin: 'attached evil-class', label: `L${BIDI_RLO}`, action: 'remove' }] },
    onRemove: () => {},
  });
  assert.equal(rendered.children[1].children[0].className.includes('evil-class'), false);
});

test('12. EGDeskProgressiveDisclosure: IME keyCode/which/Process, NaN escape hatch clamp & Symbol/null resilience', () => {
  assert.equal(ProgressiveDisclosure.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyT', key: 't', keyCode: 229 }), null);
  assert.equal(ProgressiveDisclosure.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyT', key: 't', which: 229 }), null);
  assert.equal(ProgressiveDisclosure.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyT', key: 'Process' }), null);
  assert.equal(ProgressiveDisclosure.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyT', key: 't' }, null), 'terminal');

  const hatch = ProgressiveDisclosure.disclosureEscapeHatchView({ revealedCount: NaN, totalCount: NaN, allRevealed: false, expandedAll: false });
  assert.equal(hatch.detail.includes('NaN'), false);
  assert.equal(ProgressiveDisclosure.countReadyEngines([{ status: Symbol('r') }, { status: Object.create(null) }]), 0);
  assert.equal(ProgressiveDisclosure.disclosureSignalForToolAction(Symbol('x')), null);
  assert.equal(ProgressiveDisclosure.evaluateP7FactExceptions(null).anyFact, false);
  assert.deepEqual(ProgressiveDisclosure.diffNewlyUnlockedGroups({}, {}, null), []);
});

test('13. EGDeskLayerStack: macOS IME which===229, prototype-key block, bounded stack & throwing getters', () => {
  const stack = LayerStack.createLayerStack({ get onChange() { throw new Error('dead'); } });
  let dismissed = 0;
  assert.equal(stack.push({ id: 'constructor', kind: 'menu' }), null);
  assert.equal(stack.push({ id: 'prototype', kind: 'menu' }), null);
  stack.push({ id: 'menu-1', kind: 'menu', dismiss: () => { dismissed++; } });
  const r = stack.handleEscape({ key: 'Escape', which: 229, keyCode: 0, isComposing: false });
  assert.equal(r.handled, false);
  assert.equal(r.reason, 'composing');
  assert.equal(dismissed, 0);

  for (let i = 0; i < 300; i++) stack.push({ id: `layer-${i}`, kind: 'menu' });
  assert.ok(stack.size() <= 256);
  assert.equal(LayerStack.escapeRoute({ get key() { throw new Error('dead'); } }).act, false);
});

test('14. EGDeskBrowserStepsView: secret redaction (Gate 120), NUL key-collision & proto keys blocked, NaN/null resilience', () => {
  const step = BrowserStepsView.normalizeBrowserStep({
    clientThreadId: 'th-1', taskId: 'task-1', seq: 1, op: 'fill',
    target: `검색 ${SECRET_AIZA} ${GATE120} ${BIDI_RLO}${LONE_SURR}`,
    valueName: `값 ${SECRET_SK} ${SECRET_KO_NFD}`,
    displayValue: `입력 ${SECRET_YA29} ${SECRET_REFRESH} ${SECRET_COOKIE} ${GATE120}`,
  }, { live: true });
  assert.equal(step.target.includes('AIzaSy'), false);
  assert.ok(step.target.includes(GATE120));
  assert.equal(step.target.includes(BIDI_RLO), false);
  assert.equal(step.target.isWellFormed(), true);
  assert.equal(step.valueName.includes('sk-proj-'), false);
  assert.equal(step.displayValue.includes('ya29.a0'), false);
  assert.ok(step.displayValue.includes(GATE120));

  const cap = BrowserStepsView.browserActionCaption({ action: { type: 'navigate', host: `javascript:alert(1) ${SECRET_AIZA} ${BIDI_RLO}` } });
  assert.equal(cap.includes('javascript:'), false);
  assert.equal(cap.includes('AIzaSy'), false);
  assert.equal(cap.includes(BIDI_RLO), false);

  assert.equal(BrowserStepsView.normalizeBrowserStep({ clientThreadId: 'a\u0000b', taskId: 'c', seq: 0, op: 'click' }), null);
  assert.equal(BrowserStepsView.normalizeBrowserStep({ clientThreadId: '__proto__', taskId: 't1', seq: 0, op: 'click' }), null);
  assert.equal(BrowserStepsView.browserStepOp(Symbol('op')), 'other');
  const blk = BrowserStepsView.browserStepsBlockView({
    key: 'k',
    steps: Array.from({ length: 6 }, (_, i) => ({ op: 'click', seq: i, ts: i, by: 'decision' })),
  }, { collapseAfter: NaN });
  assert.equal(blk.foldable, true);
  assert.deepEqual(BrowserStepsView.browserStepPlacement([null, { taskId: 'k1', seq: 1, ts: NaN }]).take(), []);
});

test('15. EGDeskChatChangeReview: validId proto/BiDi, sparse files rejected, dispose() no resurrection & stillCurrent getter safety', async () => {
  const doc = makeFakeDoc();
  const review = ChatChangeReview.createChatChangeReview({
    document: doc,
    fetchRunChanges: async () => ({
      protocolVersion: 1, conversationId: 'c1', runId: 'r1', retained: true,
      items: [{ itemId: 'i1', status: 'completed', files: new Array(3) }],
    }),
    isCurrent: () => true,
  });
  for (const badId of ['__proto__', 'constructor', `id${BIDI_RLO}`, 'id\u009b']) {
    assert.equal(review.renderActivity({ conversationId: badId, runId: 'r1', itemId: 'i1' }).getAttribute('data-state'), 'unavailable');
  }
  const c1 = review.renderActivity({ conversationId: 'c1', runId: 'r1', itemId: 'i1' });
  const c2 = review.renderActivity({ conversationId: 'c1', runId: 'r1', itemId: 'i2' });
  c1.children[0].open = true;
  c1.children[0].dispatchEvent({ type: 'toggle' });
  await new Promise(r => setImmediate(r));
  assert.equal(c1.getAttribute('data-state'), 'unavailable');

  c1.children[0].removeEventListener = () => { throw new Error('dead-dom'); };
  review.dispose();
  assert.equal(c2.getAttribute('data-state'), 'stale');
  assert.throws(() => review.renderActivity({ conversationId: 'c1', runId: 'r1', itemId: 'i3' }), /disposed/);
});

test('16. EGDeskBoardDraw: 1e308 overflow, BiDi/control/surrogates, prototype keys & IME nameKeyAction', () => {
  assert.equal(BoardDraw.drawRect({ x: -1e308, y: 0 }, { x: 1e308, y: 100 }), null);
  assert.equal(BoardDraw.drawnRegionRect({ x: 1e308, y: 0, width: 1e308, height: 100 }), null);
  assert.equal(BoardDraw.confirmedBoardName(`A사${BIDI_RLO}악성`), null);
  assert.equal(BoardDraw.confirmedBoardName('A\x00B'), null);
  assert.equal(BoardDraw.confirmedBoardName(`bad${LONE_SURR}`), null);
  assert.equal(BoardDraw.boardPathText([`A사${BIDI_RLO}`, `전산${LONE_SURR}`]).includes(BIDI_RLO), false);
  assert.deepEqual(BoardDraw.containedViewIds({ x: 0, y: 0, width: 500, height: 500 }, [
    { id: '__proto__', rect: { x: 10, y: 10, width: 50, height: 50 } },
    { id: 'v1', rect: { x: 10, y: 10, width: 50, height: 50 } },
  ]), ['v1']);
  assert.equal(BoardDraw.nameKeyAction('Enter', '보드', { which: 229 }).action, 'none');
  assert.equal(BoardDraw.nameKeyAction('Enter', '보드', { keyCode: 229 }).action, 'none');
  assert.equal(BoardDraw.boardMovePlan(null), null);
});

test('17. EGDeskTrackpadThreeFinger: null/Symbol/boolean/1e308 overflow, throwing getters, dead-card flush & post-dispose pointer freeze', async () => {
  assert.deepEqual(TrackpadThreeFinger.scrollVectorFromMove(null), { x: 0, y: 0 });
  assert.deepEqual(TrackpadThreeFinger.scrollVectorFromMove({ dx: Symbol('x'), dy: true }), { x: 0, y: 0 });
  const big = TrackpadThreeFinger.scrollVectorFromMove({ dx: 1e308, dy: 1e308 }, 2);
  assert.equal(Number.isFinite(big.x) && Number.isFinite(big.y), true);
  assert.equal(TrackpadThreeFinger.canScrollToward({ get nodeType() { throw new Error('dead'); } }, 0, 10), false);
  assert.equal(TrackpadThreeFinger.pickThreeFingerScrollTarget(null), null);

  let moveHandler = null;
  const ctrl = TrackpadThreeFinger.createThreeFingerScrollController({
    win: {
      addEventListener(t, fn) { if (t === 'mousemove') moveHandler = fn; },
      removeEventListener() {},
    },
  });
  ctrl.notePointer(50, 60);
  ctrl.dispose();
  ctrl.notePointer(999, 888);
  moveHandler?.({ clientX: 777, clientY: 666 });
  assert.equal(ctrl.stats().pointer, null);
});

test('18. EGDeskCardSleep: NaN/backward clock hysteresis, single-card throw isolation, secret redaction (Gate 120) & Infinity delay clamp', async () => {
  let clock = NaN;
  let healthySlept = false;
  const sleeper = CardSleep.createCardSleeper({
    cards: () => [
      null,
      { id: 'broken', excluded: () => { throw new Error('dead'); }, rect: () => ({ left: 0, right: 10, top: 0, bottom: 10 }), setAwake() {} },
      { id: 'healthy', excluded: () => false, rect: () => ({ left: 0, right: 10, top: 0, bottom: 10 }), setAwake(v) { if (!v) healthySlept = true; } },
    ],
    viewport: () => ({ width: 1280, height: 720 }),
    now: () => clock,
  });
  sleeper.tick();
  sleeper.tick();
  assert.equal(healthySlept, false);
  clock = 1000;
  sleeper.tick();
  clock = 1000 + CardSleep.SLEEP_DELAY_MS + 10;
  sleeper.tick();
  assert.equal(healthySlept, true);

  const b = {
    clientWidth: 800, clientHeight: 600,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
    browsingContext: { currentWindowGlobal: { drawSnapshot: async () => { throw new Error(`fail ${SECRET_AIZA} ${SECRET_SK} ${SECRET_KO_NFD} ${GATE120}`); } } },
  };
  const r = await CardSleep.captureSleepFrame(b, null);
  assert.equal(r.error.includes('AIzaSy'), false);
  assert.equal(r.error.includes('sk-proj-'), false);
  assert.ok(r.error.includes(GATE120));
  assert.equal((await CardSleep.captureSleepFrame({ ...b, clientWidth: Infinity })).error, 'no-size');
  assert.equal(CardSleep.setBrowserAwake({ get docShellIsActive() { throw new Error('dead'); } }, true), false);

  const delays = [];
  CardSleep.wakeBrowserWithFrame({ _egdSleepFrame: { width: 10, height: 10, remove() {} } }, {
    setTimer: (_fn, ms) => delays.push(ms),
    delay: Infinity,
  });
  assert.deepEqual(delays, [CardSleep.FRAME_REMOVE_DELAY_MS]);
});
