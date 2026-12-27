import test from 'node:test';
import assert from 'node:assert/strict';
import { createUI } from '../overlay/resources/EGDeskJointBoardView.sys.mjs';

const INSTANCE_ID = '11111111-1111-4111-8111-111111111111';
const BOARD_ID = '22222222-2222-4222-8222-222222222222';
const EPOCH_ID = '33333333-3333-4333-8333-333333333333';
const CARD_ID = '44444444-4444-4444-8444-444444444444';
const TEST_KEY = 'jb1.' + 'a'.repeat(43);

function makeMiniDom() {
  const byId = new Map();
  const makeNode = (tag, attrs = {}, ...children) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      id: '',
      className: '',
      dataset: {},
      attrs: {},
      children: [],
      parentNode: null,
      hidden: false,
      value: '',
      textContent: '',
      isConnected: true,
      listeners: {},
      setAttribute(k, v) {
        this.attrs[k] = String(v);
        if (k === 'id') {
          if (this.id) byId.delete(this.id);
          this.id = String(v);
          byId.set(this.id, this);
        }
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = String(v);
        }
      },
      getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      removeEventListener() {},
      focus() {},
      append(...items) {
        for (const item of items) {
          if (item == null || item === false) continue;
          if (typeof item === 'string' || typeof item === 'number') {
            this.children.push({ text: String(item) });
          } else {
            item.parentNode = this;
            this.children.push(item);
            if (item.id) byId.set(item.id, item);
          }
        }
      },
      replaceChildren(...items) {
        this.children = [];
        this.append(...items);
      },
      remove() {
        if (this.id && byId.get(this.id) === this) byId.delete(this.id);
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter(c => c !== this);
          this.parentNode = null;
        }
        this.isConnected = false;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => {
          if (!n || typeof n !== 'object' || n.text !== undefined) return false;
          const mTest = sel.match(/^\[data-testid="([^"]+)"\]$/);
          if (mTest) return n.dataset.testid === mTest[1];
          const mRole = sel.match(/^\[role="([^"]+)"\]$/);
          if (mRole) return n.attrs.role === mRole[1];
          if (sel === '[data-joint-managed]') return n.dataset.jointManaged !== undefined;
          return n.tagName.toLowerCase() === sel.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.text !== undefined) continue;
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      textAll() {
        return this.children.map(c => c.text !== undefined ? c.text : c.textAll()).join('');
      },
    };
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null) continue;
      if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          node.dataset[dk] = String(dv);
          node.attrs['data-' + dk.replace(/[A-Z]/g, m => '-' + m.toLowerCase())] = String(dv);
        }
      } else if (k === 'onclick' && typeof v === 'function') {
        node.onclick = v;
      } else if (k === 'class') {
        node.className = String(v);
      } else if (k === 'id') {
        node.setAttribute('id', String(v));
      } else {
        node.setAttribute(k, v);
      }
    }
    node.append(...children);
    return node;
  };
  const rootEl = makeNode('html');
  const document = {
    documentElement: rootEl,
    body: rootEl,
    activeElement: null,
    getElementById(id) { return byId.get(id) || null; },
    querySelector(sel) {
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return rootEl.querySelector(sel);
    },
    querySelectorAll(sel) { return rootEl.querySelectorAll(sel); },
  };
  return { document, el: makeNode, register: (n) => { if (n.id) byId.set(n.id, n); } };
}

function makeView(pos = null, layoutVersion = 0) {
  return {
    version: 1,
    instance: INSTANCE_ID,
    self: { id: 'seoyun', name: '서윤' },
    appCatalog: [],
    boards: [{
      id: BOARD_ID,
      title: '공동 보드',
      epoch: EPOCH_ID,
      role: 'founder',
      cards: [{
        id: CARD_ID,
        access: EPOCH_ID,
        author: 'seoyun',
        title: '전표 A',
        body: '본문',
        kind: 'task',
        version: 1,
        layoutVersion,
        ...(pos ? { position: pos } : {}),
        own: true,
        claimed: false,
        replied: false,
        grants: [],
        replies: [],
      }],
      links: [],
      people: [{ person: 'seoyun', role: 'founder' }],
    }],
    singles: [],
    invites: [],
    sent: [],
  };
}

test('joint place confirm rejects stale proposed coordinates if author moved card before confirming', async () => {
  const dom = makeMiniDom();
  const cardEl = dom.el('div', { id: 'view-card-1' });
  dom.document.documentElement.append(cardEl);

  const localBoardKey = `joint-${INSTANCE_ID}-${BOARD_ID}`;
  const projection = {
    id: 'proj-joint-1',
    boardId: localBoardKey,
    jointAccess: EPOCH_ID,
    offset: { x: 40, y: 20 },
    members: [{ sourceId: CARD_ID, viewId: 'view-card-1' }],
  };

  let liveGeom = { x: 140, y: 220, width: 342, height: 228, zIndex: 1 };
  let serverView = makeView(null, 0);
  const sentActions = [];
  const notices = [];
  let seq = 0;

  const win = {
    fetch: async (url, opts) => {
      if (opts?.method === 'POST' && url.endsWith('/v1/joint/action')) {
        const body = JSON.parse(opts.body);
        sentActions.push(body);
        if (body.action === 'place') {
          serverView = makeView({ x: body.x, y: body.y }, 1);
        }
      }
      return { ok: true, status: 200, json: async () => serverView };
    },
    AbortSignal: { timeout: () => undefined },
    crypto: { randomUUID: () => `55555555-5555-4555-8555-${String(++seq).padStart(12, '0')}` },
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: () => {},
  };

  const ui = createUI({
    window: win,
    document: dom.document,
    el: dom.el,
    readLayout: () => ({}),
    writeLayout: () => {},
    allProjections: () => [projection],
    byId: (k) => (k === localBoardKey ? projection : null),
    selected: () => projection,
    select: () => {},
    geometry: () => ({ ...liveGeom }),
    refreshRegion: () => {},
    removeProjection: () => {},
    updateRows: () => {},
    reconcile: () => {},
    open: () => projection,
    dispose: () => {},
    notice: (msg) => notices.push(msg),
    memos: () => [],
  });

  // Connect through the hub dialog
  ui.panel('hub');
  const panelBox = () => dom.document.getElementById('egd-joint-panel');
  panelBox().querySelector('[data-testid="joint-origin"]').value = 'http://127.0.0.1:47631';
  panelBox().querySelector('[data-testid="joint-key"]').value = TEST_KEY;
  panelBox().querySelector('[data-testid="joint-connect"]').onclick({});
  await new Promise(r => setTimeout(r, 20));

  // Open card manage panel and propose current position (140-40=100, 220-20=200)
  ui.panel('card', CARD_ID);
  panelBox().querySelector('[data-testid="joint-place"]').onclick({});
  await new Promise(r => setTimeout(r, 10));

  // Author drags the card locally while the confirm dialog is still open
  liveGeom = { x: 340, y: 420, width: 342, height: 228, zIndex: 1 };

  // Confirming must NOT publish stale (100, 200) coordinates
  panelBox().querySelector('[data-testid="joint-confirm"]').onclick({});
  await new Promise(r => setTimeout(r, 20));

  assert.equal(sentActions.length, 0, 'stale place proposal must not be sent after card moved');
  const statusEl = panelBox().querySelector('[role="status"]');
  assert.ok(statusEl && statusEl.textAll().includes('자료가 바뀌었습니다'), 'must warn that geometry changed');

  // Re-proposing from the new position (340-40=300, 420-20=400) and confirming without moving succeeds
  ui.panel('card', CARD_ID);
  panelBox().querySelector('[data-testid="joint-place"]').onclick({});
  await new Promise(r => setTimeout(r, 10));
  panelBox().querySelector('[data-testid="joint-confirm"]').onclick({});
  await new Promise(r => setTimeout(r, 20));

  assert.equal(sentActions.length, 1);
  assert.equal(sentActions[0].action, 'place');
  assert.equal(sentActions[0].x, 300);
  assert.equal(sentActions[0].y, 400);
});

test('allowing a card in layout photos names the company this computer asks, and is given for that company only', async () => {
  const GRANT_ID = '66666666-6666-4666-8666-666666666666';
  const run = async (company, photos) => {
    const dom = makeMiniDom(), sent = [];
    const serverView = makeView();
    serverView.boards[0].people.push({ person: 'minji', role: 'member' });
    serverView.boards[0].cards[0].grants = [{ id: GRANT_ID, person: 'minji', scope: 'board', photo: photos.includes('openai'), photos }];
    let seq = 0;
    const ui = createUI({
      window: {
        fetch: async (url, opts) => { if (opts?.method === 'POST' && url.endsWith('/v1/joint/action')) sent.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => serverView }; },
        AbortSignal: { timeout: () => undefined }, crypto: { randomUUID: () => `55555555-5555-4555-8555-${String(++seq).padStart(12, '0')}` },
        setInterval: () => 1, clearInterval: () => {}, addEventListener: () => {},
      },
      document: dom.document, el: dom.el, readLayout: () => ({}), writeLayout: () => {}, allProjections: () => [], byId: () => null, selected: () => null, select: () => {}, geometry: () => null,
      refreshRegion: () => {}, removeProjection: () => {}, updateRows: () => {}, reconcile: () => {}, open: () => null, dispose: () => {}, notice: () => {}, memos: () => [],
      ...(company === undefined ? {} : { decisionCompany: async () => company }),
    });
    ui.panel('hub');
    const box = () => dom.document.getElementById('egd-joint-panel'), q = id => box().querySelector(`[data-testid="joint-${id}"]`);
    q('origin').value = 'http://127.0.0.1:47631'; q('key').value = TEST_KEY; q('connect').onclick({});
    await new Promise(r => setTimeout(r, 20));
    const open = () => ui.panel('card', CARD_ID);
    const press = async id => { open(); q(id).onclick({}); await new Promise(r => setTimeout(r, 10)); const text = box().textAll(); q('confirm').onclick({}); await new Promise(r => setTimeout(r, 10)); return text; };
    open();
    return { sent, press, has: id => { open(); return !!q(id); } };
  };
  const gemini = { provider: 'gemini', destination: 'Gemini' }, openai = { provider: 'openai', destination: 'OpenAI Decisions' };
  const words = (to, verb) => `minji · 전표 A의 보이는 글자와 위치를 ${to}용 배치 사진에 넣을 수 있는 권한을 ${verb}합니다. 당사자가 사진을 확인하고 전송해야 하며, 이미 전송한 사진을 지우지는 못합니다.`;
  const fields = ({ request, ...rest }) => rest;

  let r = await run(openai, []);
  assert.equal(r.has('photo-withdraw'), false);
  assert.ok((await r.press('photo-permission')).includes(words('OpenAI Decisions', '허용')));
  assert.deepEqual(r.sent.map(fields), [{ action: 'photoPermission', card: CARD_ID, grant: GRANT_ID, version: 1, allow: true }]);

  r = await run(gemini, []);
  const asked = await r.press('photo-permission');
  assert.ok(asked.includes(words('Gemini', '허용')));
  assert.ok(!asked.includes('OpenAI'));
  assert.deepEqual(r.sent.map(fields), [{ action: 'photoPermissionFor', card: CARD_ID, grant: GRANT_ID, version: 1, provider: 'gemini' }]);

  // Allowed for OpenAI earlier, this computer asks Gemini now: the old permission can be withdrawn by its own name, a new one is a separate step.
  r = await run(gemini, ['openai']);
  assert.equal(r.has('photo-permission'), true);
  assert.ok((await r.press('photo-withdraw')).includes(words('OpenAI Decisions', '회수')));
  assert.deepEqual(r.sent.map(fields), [{ action: 'photoPermission', card: CARD_ID, grant: GRANT_ID, version: 1, allow: false }]);

  r = await run(gemini, ['openai', 'gemini']);
  assert.equal(r.has('photo-permission'), false);
  assert.ok((await r.press('photo-withdraw')).includes(words('OpenAI Decisions·Gemini', '회수')));

  // The company cannot be read: the earlier words, and the permission is recorded for exactly the company they name.
  for (const unknown of [null, undefined]) {
    r = await run(unknown, []);
    assert.ok((await r.press('photo-permission')).includes(words('OpenAI Decisions', '허용')));
    assert.equal(r.sent[0].action, 'photoPermission');
  }
});

test('first open of card management modal refreshes photo-permission button when decisionCompany resolves to Gemini, and click handler avoids duplicate confirm if already allowed', async () => {
  const GRANT_ID = '77777777-7777-4777-8777-777777777777';
  const mountWithProvider = async ({ photos, initialProvider = 'openai' }) => {
    const dom = makeMiniDom();
    const serverView = makeView();
    serverView.boards[0].people.push({ person: 'minji', role: 'member' });
    serverView.boards[0].cards[0].grants = [{ id: GRANT_ID, person: 'minji', scope: 'board', photo: photos.includes('openai'), photos }];
    let seq = 0;
    let resolver = null;
    let nextProvider = initialProvider;
    let deferNext = false;
    const ui = createUI({
      window: {
        fetch: async () => ({ ok: true, status: 200, json: async () => serverView }),
        AbortSignal: { timeout: () => undefined },
        crypto: { randomUUID: () => `55555555-5555-4555-8555-${String(++seq).padStart(12, '0')}` },
        setInterval: () => 1, clearInterval: () => {}, addEventListener: () => {},
      },
      document: dom.document, el: dom.el, readLayout: () => ({}), writeLayout: () => {}, allProjections: () => [],
      byId: () => null, selected: () => null, select: () => {}, geometry: () => null,
      refreshRegion: () => {}, removeProjection: () => {}, updateRows: () => {}, reconcile: () => {},
      open: () => null, dispose: () => {}, notice: () => {}, memos: () => [],
      decisionCompany: () => {
        if (!deferNext) return Promise.resolve({ provider: nextProvider });
        return new Promise(resolve => {
          const prev = resolver;
          resolver = (val) => { prev?.(val); resolve(val); };
        });
      },
    });
    ui.panel('hub');
    const box = () => dom.document.getElementById('egd-joint-panel');
    const q = id => box()?.querySelector(`[data-testid="joint-${id}"]`) || null;
    q('origin').value = 'http://127.0.0.1:47631'; q('key').value = TEST_KEY; q('connect').onclick({});
    await new Promise(r => setTimeout(r, 20));
    return {
      ui,
      box,
      q,
      setProvider(p, defer = false) { nextProvider = p; deferNext = defer; resolver = null; },
      resolveProvider(p) { const r = resolver; resolver = null; r?.({ provider: p }); },
    };
  };

  // Case 1: grant has ['openai'] only; computer switches to Gemini and opens card modal for the first time
  {
    const m = await mountWithProvider({ photos: ['openai'] });
    m.setProvider('gemini', true);
    m.ui.panel('card', CARD_ID);
    assert.equal(m.q('photo-permission'), null, 'before async readPhotoCompany completes, initial photoCompany is still openai');
    m.resolveProvider('gemini');
    await new Promise(r => setTimeout(r, 10));
    assert.ok(m.q('photo-permission'), 'after readPhotoCompany resolves to gemini, card modal must redraw to show allow button');
  }

  // Case 2: grant already has ['gemini']; first open while photoCompany is still openai briefly shows button, then redraw hides it once gemini resolves
  {
    const m = await mountWithProvider({ photos: ['gemini'] });
    m.setProvider('gemini', true);
    m.ui.panel('card', CARD_ID);
    assert.ok(m.q('photo-permission'), 'stale initial render shows allow button before gemini resolves');
    m.resolveProvider('gemini');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(m.q('photo-permission'), null, 'after readPhotoCompany resolves to gemini, stale allow button must disappear');
  }

  // Case 3: user clicks stale photo-permission button BEFORE readPhotoCompany finishes when grant already includes gemini -> must redraw instead of opening confirm dialog
  {
    const m = await mountWithProvider({ photos: ['gemini'] });
    m.setProvider('gemini', true);
    m.ui.panel('card', CARD_ID);
    const staleBtn = m.q('photo-permission');
    assert.ok(staleBtn);
    staleBtn.onclick({});
    await Promise.resolve();
    m.resolveProvider('gemini');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(m.q('confirm'), null, 'must not open confirm dialog when g.photos already includes resolved provider');
    assert.equal(m.q('photo-permission'), null, 'card view must redraw without stale allow button');
  }
});

// The panel over one card, with the keys as a browser has them: focus moves the keys, and they fall back to the page when what they stood on is drawn anew.
async function mountWithKeys(photos) {
  const GRANT_ID = '88888888-8888-4888-8888-888888888888';
  const dom = makeMiniDom(), doc = dom.document, asks = [], sent = [];
  const within = (node, box) => { for (let up = node; up; up = up.parentNode) if (up === box) return true; return false; };
  let held = null, seq = 0, tick = null;
  Object.defineProperty(doc, 'activeElement', { get: () => (held && held.isConnected && within(held, doc.body) ? held : doc.body) });
  const el = (...made) => {
    const node = dom.el(...made), redraw = node.replaceChildren.bind(node);
    node.focus = () => { held = node; };
    node.contains = other => within(other, node);
    node.replaceChildren = (...items) => { for (const child of node.children) if (child.text === undefined) child.parentNode = null; redraw(...items); };
    const all = node.querySelectorAll.bind(node), under = at => at.children.filter(child => child.text === undefined).flatMap(child => [child, ...under(child)]);
    node.querySelectorAll = selector => (selector === '[data-testid]' ? under(node).filter(child => child.dataset.testid)
      : selector.startsWith('input, textarea') ? under(node).filter(child => ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(child.tagName) && child.dataset.testid !== 'joint-panel-close') : all(selector));
    return node;
  };
  const outside = el('button', { data: { testid: 'desk-button' } });
  doc.body.append(outside);
  const view = makeView();
  view.boards[0].people.push({ person: 'minji', role: 'member' });
  view.boards[0].cards[0].grants = [{ id: GRANT_ID, person: 'minji', scope: 'board', photo: photos.includes('openai'), photos }];
  let asking = false;
  const ui = createUI({
    window: {
      fetch: async (url, opts) => { if (opts?.method === 'POST' && url.endsWith('/v1/joint/action')) sent.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => view }; },
      AbortSignal: { timeout: () => undefined }, crypto: { randomUUID: () => `55555555-5555-4555-8555-${String(++seq).padStart(12, '0')}` },
      setInterval: run => { tick = run; return 1; }, clearInterval: () => {}, addEventListener: () => {},
    },
    document: doc, el, readLayout: () => ({}), writeLayout: () => {}, allProjections: () => [], byId: () => null, selected: () => null, select: () => {}, geometry: () => null,
    refreshRegion: () => {}, removeProjection: () => {}, updateRows: () => {}, reconcile: () => {}, open: () => null, dispose: () => {}, notice: () => {}, memos: () => [],
    decisionCompany: () => (asking ? new Promise(resolve => asks.push(provider => resolve({ provider }))) : Promise.resolve({ provider: 'openai' })),
  });
  const box = () => doc.getElementById('egd-joint-panel'), q = id => box()?.querySelector(`[data-testid="joint-${id}"]`) || null, settle = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
  ui.panel('hub');
  q('origin').value = 'http://127.0.0.1:47631'; q('key').value = TEST_KEY; q('connect').onclick({});
  await settle(20);
  ui.hidePanel?.(); ui.closePanel?.();
  asking = true;
  // Escape as the panel hears it: from where the keys are, upwards.
  const escape = () => { for (let node = doc.activeElement; node; node = node.parentNode) for (const run of node.listeners?.keydown || []) run({ key: 'Escape', preventDefault() {}, stopPropagation() {} }); };
  return { ui, q, box, outside, asks, sent, settle, escape, refresh: async () => { tick(); await settle(20); }, keys: () => doc.activeElement.dataset?.testid || 'the page' };
}

test('an answer about the company that comes late does not undo the newer one', async () => {
  const allowed = ({ sent }) => sent.map(({ action, provider }) => [action, provider]);
  // Opening the panel asks once, the press asks again; the press is answered first, the first question after it.
  const at = await mountWithKeys([]);
  at.ui.panel('card', CARD_ID);
  at.q('photo-permission').onclick({}); await at.settle();
  assert.equal(at.asks.length, 2);
  at.asks[1]('gemini'); await at.settle();
  assert.match(at.box().textAll(), /Gemini용 배치 사진/);
  at.asks[0]('openai'); await at.settle();
  at.q('confirm').onclick({}); await at.settle();
  assert.deepEqual(allowed(at), [['photoPermissionFor', 'gemini']]);

  // Already allowed for Gemini: the button that is gone stays gone.
  const twice = await mountWithKeys(['gemini']);
  twice.ui.panel('card', CARD_ID); twice.ui.panel('card', CARD_ID);
  twice.asks[1]('gemini'); await twice.settle();
  assert.equal(twice.q('photo-permission'), null);
  twice.asks[0]('openai'); await twice.settle();
  assert.equal(twice.q('photo-permission'), null, 'the older answer changes nothing');

  // Two presses: the older one is not carried out on its own late answer.
  const pressed = await mountWithKeys([]);
  pressed.ui.panel('card', CARD_ID);
  const button = pressed.q('photo-permission');
  button.onclick({}); button.onclick({}); await pressed.settle();
  pressed.asks[1]('openai'); await pressed.settle();
  assert.equal(pressed.q('confirm'), null, 'the newest question is still open');
  pressed.asks.at(-1)('gemini'); await pressed.settle();
  assert.match(pressed.box().textAll(), /Gemini용 배치 사진/);
});

test('drawn anew, the panel keeps the keys: on the same button, or on 닫기 when that button is gone, and Escape goes on closing it', async () => {
  // The company turns out to be another one: the button under the keys is drawn again.
  const at = await mountWithKeys(['openai']);
  at.ui.panel('card', CARD_ID);
  at.q('photo-withdraw').focus();
  at.asks[0]('gemini'); await at.settle();
  assert.ok(at.q('photo-permission'), 'the panel was drawn anew');
  assert.equal(at.keys(), 'joint-photo-withdraw');
  // The panel is read again every few seconds: the same.
  await at.refresh();
  assert.equal(at.keys(), 'joint-photo-withdraw');
  at.escape();
  assert.equal(at.box(), null);

  const gone = await mountWithKeys(['gemini']);
  gone.ui.panel('card', CARD_ID);
  gone.q('photo-permission').focus();
  gone.asks[0]('gemini'); await gone.settle();
  assert.equal(gone.q('photo-permission'), null);
  assert.equal(gone.keys(), 'joint-panel-close');

  // Keys that are not in the panel are not taken from where they are.
  const elsewhere = await mountWithKeys(['openai']);
  elsewhere.ui.panel('card', CARD_ID);
  elsewhere.outside.focus();
  elsewhere.asks[0]('gemini'); await elsewhere.settle();
  assert.equal(elsewhere.keys(), 'desk-button');
});
