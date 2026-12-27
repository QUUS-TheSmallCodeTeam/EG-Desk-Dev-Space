// A web card between two uses: an Agent's face is only on the card it works on now and crosses to the next one, and after a restart the cards out of view load one after another.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const AgentOn = await import('../overlay/resources/EGDeskAgentOn.sys.mjs');
const cut = (from, to) => { const i = source.indexOf(from); assert.ok(i > 0, from); const j = source.indexOf(to, i); assert.ok(j > i, to); return source.slice(i, j); };
const fn = name => { const i = source.indexOf(`  function ${name}(`); assert.ok(i > 0, name); return source.slice(i, source.indexOf('\n  }\n', i) + 5); };

function desk({ reduced = false } = {}) {
  const cards = new Map(), log = [], bindings = new Map(), travelled = [];
  const layer = { getBoundingClientRect: () => ({ left: 0, top: 0 }), querySelector: () => null, appendChild(node) { travelled.push(node); } };
  const add = (id, x) => {
    const face = { offsetWidth: 18, offsetHeight: 18, cloneNode: () => ({ copyOf: id }), getBoundingClientRect: () => ({ left: x, top: 10, right: x + 18, bottom: 28, width: 18, height: 18 }) };
    const card = { id, dataset: {}, parentNode: layer, mark: null, querySelector: query => !card.mark ? null : query.endsWith('face') ? face : card.mark };
    face.parentNode = { getAttribute: () => '2' };
    cards.set(id, card);
    return card;
  };
  const env = {
    AgentOn, CSS: { escape: value => value }, state: { zoom: 1, codex: {} }, prefersReducedMotion: () => reduced, agentOnsitePresenceOn: () => true,
    document: { hidden: false, querySelector: () => null, getElementById: id => (id === 'egd-canvas-layer' ? layer : cards.get(id) || null) },
    window: { innerWidth: 1440, innerHeight: 900, setTimeout: run => run() },
    el: (tag, attrs, child) => ({ attrs, child, setAttribute() {}, remove() {}, animate(frames, options) { this.frames = frames; this.options = options; return {}; } }),
    browserToolCardPermission: () => 'observe', browserToolRunBindings: bindings, browserToolCancelledRuns: new Map(),
    getCodexThreadById: () => null, codexRuns: () => [], agentOnsiteRunIdentity: () => ({}), ChatState: {}, codexThreadAgentProfile: () => null,
    AgentIdentityView: { resolveCardAgentIdentity: entries => entries[0] ? { name: `Agent ${entries[0].runId}`, runId: entries[0].runId } : null },
    agentOnsiteSyncCardWithRun(card, fact, runId, opts) {
      log.push([card.id, fact ? 'working' : 'gone', opts?.completeOnClear !== false]);
      if (fact) { card.mark ||= { isConnected: true, dataset: {} }; card._agentOnsiteRunId = runId; } else { card.mark = null; delete card._agentOnsiteRunId; }
      return !!fact;
    },
  };
  const api = new Function(...Object.keys(env), `${fn('codexCardAgentIdentity')}\n${cut('  // Where each run is at work now', '  function agentOnsiteBrowserStep(')}
    return { codexCardAgentIdentity, agentOnsiteLeft, agentOnsiteGoTo, agentOnsiteElsewhere, agentOnsiteBrowser, agentOnsitePlaces };`)(...Object.values(env));
  const draw = id => { const who = api.codexCardAgentIdentity(id); return api.agentOnsiteBrowser(id, { mode: 'operating' }, { shown: !!who, name: who?.name, remember: who }); };
  const read = (run, id) => { bindings.set(`${run}\u0000${id}\u0000e`, { binding: { cardId: id }, clientThreadId: run, permission: 'observe' }); const done = api.agentOnsiteGoTo(run, cards.get(id)); draw(id); return done; };
  return { add, api, log, travelled, draw, read, cards, stand: () => [...cards.values()].filter(card => card.mark).map(card => `${card._agentOnsiteRunId}@${card.id}`) };
}

test('an Agent that goes on to the next web card leaves the one it read, without saying it finished there', () => {
  const d = desk(); d.add('a', 100); d.add('b', 700);
  d.read('r1', 'a')();
  assert.deepEqual(d.stand(), ['r1@a']);
  assert.equal(d.travelled.length, 0, 'the first card is no journey');
  d.read('r1', 'b')();
  assert.deepEqual(d.stand(), ['r1@b']);
  assert.deepEqual(d.log.find(row => row[1] === 'gone'), ['a', 'gone', false]);
  assert.equal(d.travelled.length, 1);
  assert.deepEqual([d.travelled[0].child.copyOf, d.travelled[0].frames[0].translate, d.travelled[0].frames.at(-1).translate], ['a', '100px 10px', '700px 10px']);
  assert.ok(d.travelled[0].options.duration <= 720);
  assert.deepEqual([d.api.agentOnsiteLeft('a'), d.api.agentOnsiteLeft('b'), d.api.agentOnsiteLeft('none')], [true, false, false], 'the head of the first card no longer says it is being read');
  d.draw('a'); // its permission there still lives and the card looks again every second
  assert.deepEqual(d.stand(), ['r1@b']);
  assert.equal(d.travelled.length, 1, 'looking again moves nothing');
});

test('two cards read at the same time both keep the face, and nothing travels', () => {
  const d = desk(); d.add('a', 100); d.add('b', 700);
  const doneA = d.read('r1', 'a'); d.read('r1', 'b');
  assert.deepEqual(d.stand(), ['r1@a', 'r1@b']);
  doneA(); d.draw('a');
  assert.deepEqual(d.stand(), ['r1@b']);
  assert.equal(d.travelled.length, 0);
});

test('each Agent has its own place: one going on does not move the other', () => {
  const d = desk(); d.add('a', 100); d.add('b', 700); d.add('c', 1100);
  d.read('r1', 'a')(); d.read('r2', 'b')(); d.read('r1', 'c')();
  assert.deepEqual(d.stand(), ['r2@b', 'r1@c']);
  d.read('r2', 'a')(); d.draw('b');
  assert.deepEqual(d.stand(), ['r2@a', 'r1@c'], 'the card both have read shows the one that reads it now');
});

test('with less motion the face is simply on the next card; out of sight on both ends it does not fly', () => {
  const still = desk({ reduced: true }); still.add('a', 100); still.add('b', 700);
  still.read('r1', 'a')(); still.read('r1', 'b')();
  assert.deepEqual([still.stand(), still.travelled.length, still.cards.get('b').mark.dataset], [['r1@b'], 0, {}]);
  const far = desk(); far.add('a', -900); far.add('b', 3000);
  far.read('r1', 'a')(); far.read('r1', 'b')();
  assert.deepEqual([far.stand(), far.travelled.length, far.cards.get('b').mark.dataset], [['r1@b'], 0, {}]);
});

test('once the run has ended its card is not marked as working again', () => {
  const d = desk(); d.add('a', 100);
  d.read('r1', 'a')();
  d.api.agentOnsitePlaces.get('r1').over = true;
  d.draw('a');
  assert.deepEqual(d.stand(), []);
});

test('after a restart the cards in view open once the Desk is laid out, the others one at a time, a card moved into view first', () => {
  const timers = [], opened = []; let tick = null;
  const window = { innerWidth: 1000, innerHeight: 800, setTimeout: run => timers.push(run), setInterval: run => { tick = run; return 1; }, clearInterval: () => { tick = null; } };
  const queue = new Function('window', `${cut('  const restoredBrowserLoadQueue = [];', '  function spawnBrowserCard(')}\nreturn queueRestoredBrowserLoad;`)(window);
  const at = {}, add = name => { at[name] = 10; let src = null; // every card is made in the same place, in view, and put where it belongs after that
    queue({ isConnected: true, getAttribute: () => src, setAttribute: (_, url) => { src = url; opened.push(name); } }, name, { getBoundingClientRect: () => ({ width: 100, left: at[name], right: at[name] + 100, top: 0, bottom: 100 }) }); };
  for (const name of ['seen', 'far1', 'far2', 'far3']) add(name);
  assert.deepEqual(opened, []);
  Object.assign(at, { far1: 5000, far2: 6000, far3: 7000 });
  timers.forEach(run => run());
  assert.deepEqual(opened, ['seen']);
  tick(); assert.deepEqual(opened, ['seen', 'far1']);
  at.far3 = 200; tick(); assert.deepEqual(opened, ['seen', 'far1', 'far3']);
  tick(); assert.deepEqual([opened.at(-1), tick], ['far2', null]);
});

test('a card whose turn to load has not come says the address it will open, not the empty page there now', () => {
  const read = (card, src = null) => new Function('xulBrowser', 'card', 'normalizeBrowserNavigationUri', `${cut('    const readRequestedBrowserUri = () => {', '    const readBrowserTitle = () => {')}\nreturn readRequestedBrowserUri();`)({ getAttribute: () => src }, card, url => url);
  assert.equal(read({ _addressToOpen: 'https://a.example/' }), 'https://a.example/');
  assert.equal(read({ _addressToOpen: 'https://a.example/' }, 'https://b.example/'), 'https://b.example/', 'an address typed meanwhile wins');
  assert.equal(read({}), '');
  assert.ok(source.includes('if (staggerLoad) card._addressToOpen = normalizedUrl;'));
});

test('a web card at rest hides only its controls; the title, the address and the state of the connection are not in the rule', () => {
  const i = css.indexOf('/* A web card at rest is its page'); assert.ok(i > 0);
  const rule = css.slice(i, css.indexOf('/* The face of an Agent on its way', i));
  assert.match(rule, /@media \(hover: hover\) and \(not \(forced-colors: active\)\) and \(not \(prefers-contrast: more\)\)/);
  assert.match(rule, /:not\(:hover, \.egd-entity-active, \.egd-card-fullscreen, :focus-within/);
  assert.ok(!rule.slice(0, rule.indexOf('\n}\n')).includes('egd-window-kind-icon'), 'the picture of the kind and the grip share one place, for every card (the rule beside data-near)');
  assert.match(rule, /\.egd-card-nav-btn:not\(\[aria-busy="true"\]\)/, 'the button of a page on its way stays');
  for (const fact of ['egd-card-page-title', 'egd-card-page-status', 'egd-card-url', 'egd-card-security', 'egd-browser-environment']) assert.ok(!rule.includes(fact), fact);
  assert.doesNotMatch(rule, /display: none|width:|visibility/, 'nothing moves');
});

test('the button that stops the Agent is there for as long as it works, hand on the card or not', () => {
  const i = css.indexOf('/* A web card at rest is its page');
  const waits = css.slice(i, css.indexOf('/* The face of an Agent on its way', i)).split('\n').filter(line => line.includes('opacity: 0'));
  assert.equal(waits.length, 2);
  assert.ok(waits[1].includes('.egd-browser-agent-status'), 'the words the badge says already may wait');
  for (const line of waits) assert.ok(!line.includes('egd-browser-agent-hand'));
});

test('a card read before its turn opens first; the others keep theirs', () => {
  const opened = [], told = []; let tick = null;
  const window = { innerWidth: 1000, innerHeight: 800, setTimeout() {}, setInterval: run => { tick = run; return 1; }, clearInterval: () => { tick = null; } };
  const { queue, now } = new Function('window', `${cut('  const restoredBrowserLoadQueue = [];', '  function spawnBrowserCard(')}\nreturn { queue: queueRestoredBrowserLoad, now: openRestoredBrowserNow };`)(window);
  const cards = ['a', 'b', 'c'].map(name => { let src = null; const card = { isConnected: true, getAttribute: () => src, setAttribute: (_, url) => { src = url; opened.push(url); } };
    queue(card, name, { getBoundingClientRect: () => ({ width: 100, left: 5000, right: 5100, top: 0, bottom: 100 }) }, null, () => told.push(name)); return card; });
  assert.equal(now(cards[2]), true);
  assert.deepEqual([opened, told], [['c'], ['c']]);
  assert.equal(now(cards[2]), false, 'open already: nothing is loaded twice');
  tick(); tick();
  assert.deepEqual(opened, ['c', 'a', 'b']);
  assert.ok(source.includes('await whenToolWindowGlobalReady(Date.now() + 8000).catch(() => {});'), 'a card handed to a conversation is opened first as well');
});

test('a page opened for its reader is read once it has loaded, not while it is still empty', async () => {
  const body = cut('    let restoredPageReadFrom = 0;', '    const toolWindowGlobalWaiters = new Set();') + cut('    const readyToolWindowGlobal = () => {', '    const pollToolWindowGlobal = ');
  const at = { now: 1000 }, page = { innerWindowId: 1, isCurrentGlobal: true, isInitialDocument: false, getActor() {} };
  const state = { uri: 'https://a.example/', loading: false }, card = {};
  const xulBrowser = { isConnected: true, browsingContext: { currentWindowGlobal: page } };
  const ready = new Function('Date', 'card', 'browserState', 'xulBrowser', 'setBrowserLoading', `${body}\nreturn readyToolWindowGlobal;`)({ now: () => at.now }, card, state, xulBrowser, on => { state.loading = on; });
  assert.equal(ready(), page);
  card._restoredPageOpening();
  assert.equal(ready(), null);
  state.loading = false; assert.equal(ready(), page, 'loaded');
  state.loading = true; at.now += 5001; assert.equal(ready(), page, 'a page that never ends loading is read as it is');
});

test('an Agent that begins its work moves nothing in the head of a web card, and its badge stands under the head', () => {
  const i = css.indexOf('/* An Agent that begins or ends its work moves nothing'); assert.ok(i > 0);
  const rules = css.slice(i, css.indexOf('/* The face of an Agent on its way', i));
  assert.match(rules, /\[data-egd-agent-control="operating"\], \[data-egd-agent-control="user"\]\)[^{]*> \.egd-window-grip \{ display: inline-grid; \}/);
  assert.match(rules, /\.egd-window-kind-icon \{ display: block; \}/);
  assert.match(rules, /data-egd-onsite-inset="true"\] \{ top: max\(var\(--egd-onsite-inset-top, 6px\), var\(--egd-onsite-under-head, 46px\)\); \}/);
  const picture = css.split('\n').find(line => line.endsWith('.egd-card-security[title="보안되지 않음"] { display: none; }'));
  assert.ok(picture && !picture.includes('data-egd-agent-control'), 'the picture before the address does not come and go with the Agent');
});
