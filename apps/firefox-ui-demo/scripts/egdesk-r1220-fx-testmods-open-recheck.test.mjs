import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { createCanvasConnectorStore } from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const noop = () => {};

// Keep the whole declaration, including nested callbacks, and execute it with the real state modules.
function extractFn(name) {
  const start = source.indexOf(`\n  function ${name}(`);
  assert.notEqual(start, -1, name);
  const end = source.indexOf('\n  }\n', start);
  assert.notEqual(end, -1, name);
  return source.slice(start, end + 4);
}

function compile(bindings, body) {
  return new Function(...Object.keys(bindings), '"use strict"; let cardSeq = 0;\n' + body)(...Object.values(bindings));
}

const method = source.match(/^      async openPublishedOutput\([^\n]*\) \{\n[\s\S]*?^      \},/m)?.[0];
assert.ok(method, 'openPublishedOutput');
const placement = Object.freeze({ x: 42, y: 17, width: 400, height: 300, quiet: true });
const output = {
  id: '11111111-1111-4111-8111-111111111111', outputKey: 'q3-report', version: 1,
  title: '보고서', conversationId: 'conv-1', runId: 'run-1', answerId: 'conv-1/run-1', createdAt: 1000,
};

function cardHarness() {
  const thread = {
    id: 'room-1', title: '방', engineId: 'codex', conversationId: output.conversationId,
    messages: [{ id: 'msg-1', role: 'assistant', conversationId: output.conversationId,
      runId: output.runId, answerId: output.answerId, content: '본문' }],
  };
  const state = { codex: { threads: [thread], activeThreadId: thread.id } };
  const shells = [];
  const open = compile({
    state, ChatState, codexMessageAuthorLabel: () => 'Codex',
    fetchJson: async () => ({ output, markdown: '# 본문' }),
    makeSourceRef: (_, ref) => ref, focusOpenSourceCard: () => null,
    resolveCanvasCardPlacement: () => ({ x: 7, y: 9, width: 380, height: 290 }),
    spawnDeskWindowShell(options) {
      const root = {};
      const identity = { appendChild(title) { this.title = title; } };
      shells.push({ options, root, identity });
      return { root, slots: { identity, content: { replaceChildren: noop } } };
    },
    el: () => ({ setAttribute: noop }), deskIcon: noop, appendChatAnswerBlocks: noop,
    revealPlacedCanvasCard: noop, formatMessageTime: () => '',
  }, `${extractFn('getCodexThreadById')}\n${extractFn('spawnResultCard')}\nreturn ({${method}}).openPublishedOutput;`);
  const invoke = () => open(thread.id, 'msg-1', output);

  // Pause after the GET and record conversion, not during the GET. No clocks or polling.
  async function pending() {
    const entered = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    state.resultCardPlacement = () => { entered.resolve(); return waiting.promise; };
    const result = invoke();
    const reached = await Promise.race([entered.promise.then(() => true), result.then(() => false)]);
    assert.equal(reached, true, 'opened or returned before placement');
    assert.equal(shells.length, 0, 'must not mount before placement settles');
    return { result, waiting };
  }
  return { state, thread, shells, invoke, pending };
}

function checkOpened(shells, card, quiet) {
  assert.equal(shells.length, 1);
  const [{ root, identity, options }] = shells;
  assert.equal(card, root);
  assert.equal(card._resultRecord.source.outputId, output.id);
  assert.equal(identity.title.textContent, output.title);
  assert.deepEqual(options.style, quiet
    ? { left: '42px', top: '17px', width: '400px', height: '300px' }
    : { left: '7px', top: '9px', width: '380px', height: '290px' });
  if (quiet) assert.equal(options.activate, false);
}

test('openPublishedOutput: unchanged room opens once at the waited placement without activation', async () => {
  const { pending, shells } = cardHarness();
  const { waiting, result } = await pending();
  waiting.resolve(placement);
  checkOpened(shells, await result, true);
});

for (const mode of ['rejected', 'null', 'disabled']) {
  test(`openPublishedOutput: ${mode} placement opens once at the default position`, async () => {
    const { pending, shells, invoke } = cardHarness();
    if (mode === 'disabled') return checkOpened(shells, await invoke(), false);
    const { waiting, result } = await pending();
    if (mode === 'rejected') waiting.reject(new Error('placement'));
    else waiting.resolve(null);
    checkOpened(shells, await result, false);
  });
}

for (const mode of ['deleted', 'replaced']) {
  test(`openPublishedOutput: room ${mode} while placement is pending does not mount a stale card`, async () => {
    const { pending, shells, state, thread } = cardHarness();
    const { waiting, result } = await pending();
    state.codex.threads = mode === 'deleted' ? [] : [{ ...thread, conversationId: 'conv-2' }];
    waiting.resolve(placement);
    const stale = await result;
    assert.equal(shells.length, 0, 'stale room must not mount a card');
    assert.equal(stale, null);
  });
}

test('openPublishedOutput: a second request for the same output invalidates the first during placement', async () => {
  const { pending, shells } = cardHarness();
  const first = await pending();
  const second = await pending();
  second.waiting.resolve(placement);
  checkOpened(shells, await second.result, true);
  first.waiting.resolve(placement);
  const stale = await first.result;
  assert.equal(shells.length, 1, 'late request must not mount another card');
  assert.equal(stale, null);
});

function edge(from, to, label) {
  return { from: { kind: 'card', id: from }, to: { kind: 'card', id: to }, label };
}

// Exercise the actual missing-member caller as well as the restore function it invokes.
function reopen(connectors, existing) {
  const source = { agenda: { id: 'board' }, canvasConnectors: connectors };
  const members = ['a', 'b', 'c'].map(sourceId => ({ sourceId, viewId: `v${sourceId}` }));
  const projection = { id: 'p', boardId: source.agenda.id, source, members };
  const views = new Map();
  const mount = (_, { viewId }) => views.set(viewId, { id: viewId, dataset: { projectionId: projection.id } });
  mount(projection, members[0]);
  mount(projection, members[1]);
  const store = createCanvasConnectorStore();
  if (existing) assert.equal(store.addConnector(existing).ok, true);
  const state = {
    boards: { projections: { p: projection } }, agenda: {},
    canvasConnectors: { list: store.listConnectors, add: store.addConnector, syncAll: noop },
  };
  const open = compile({
    state, SurfaceState, document: { getElementById: id => views.get(id) },
    safeLocalBoardSnapshot: snapshot => snapshot, mountBoardMember: mount,
    restoreBoardEntityFrames: noop, syncRestoredMemoReferences: noop, refreshBoardRegion: noop,
    syncViewportAgendaRail: noop, scheduleDeskSessionSave: noop,
  }, `${extractFn('restoreBoardConnectors')}\n${extractFn('openBoardSnapshot')}\nreturn openBoardSnapshot;`);
  assert.equal(open(source, { preserveSelection: true }), projection);
  assert.ok(views.has('vc'));
  return store.listConnectors().map(c => [c.from.id, c.to.id, c.label, c.state]);
}

test('openBoardSnapshot: reopening C restores its incoming and outgoing edges but not deleted A to B', () => {
  const rows = reopen([edge('a', 'b', 'deleted'), edge('b', 'c', 'in'), edge('c', 'a', 'out')]);
  assert.deepEqual(rows.sort(), [['vb', 'vc', 'in', 'idle'], ['vc', 'va', 'out', 'idle']]);
});

test('openBoardSnapshot: reopening C preserves the edited label and state even on an in-scope edge', () => {
  const rows = reopen([edge('b', 'c', 'saved'), edge('c', 'a', 'out')],
    { ...edge('vb', 'vc', 'edited'), state: 'done' });
  assert.deepEqual(rows.sort(), [['vb', 'vc', 'edited', 'done'], ['vc', 'va', 'out', 'idle']]);
});
