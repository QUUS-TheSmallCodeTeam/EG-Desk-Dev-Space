// Unit tests for helper/egdesk-talk-undo-layout.mjs (flag EGDESK_TALK_UNDO_LAYOUT, default off).
// Fake decision client, no real model; verifies structured decision-model routing, deduplication, and wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import {
  TALK_UNDO_LAYOUT_LABELS,
  TALK_UNDO_LAYOUT_QUESTION,
  TALK_UNDO_LAYOUT_TEXT,
  askTalkUndoLayout,
  createTalkUndoLayout,
  talkUndoLayoutInput,
} from './egdesk-talk-undo-layout.mjs';
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs';
import { handleOntologyHttp } from './egdesk-ontology-http.mjs';
import { EGRESS_SITES } from './egdesk-decision-egress.mjs';
import {
  createTalkUndoLayoutController,
  talkUndoLayoutEnabled,
  talkUndoLayoutFacts,
  talkUndoLayoutRequest,
  talkUndoLayoutTarget,
} from '../overlay/resources/EGDeskTalkUndoLayout.sys.mjs';

const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
const url = new URL('http://127.0.0.1:39218/ontology/talk-undo-layout-intent');

function makeReq(body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')]);
  req.method = 'POST';
  req.url = '/ontology/talk-undo-layout-intent';
  req.headers = {
    host: '127.0.0.1:39218',
    'content-type': 'application/json',
    'x-egdesk-ontology-profile': binding.profileId,
    'x-egdesk-ontology-token': binding.token,
  };
  req.socket = { remoteAddress: '127.0.0.1' };
  return req;
}

const fakeClient = (choice, confidence = 0.92, second = 0.05) => {
  const calls = [];
  return {
    calls,
    async decide(req) {
      calls.push(req);
      return {
        answers: {
          talk_undo_layout_intent: {
            type: 'choice',
            choice,
            confidence,
            probabilities: [
              { value: choice, probability: confidence },
              { value: choice === 'none' ? 'undo_layout' : 'none', probability: second },
            ],
          },
        },
        usage: { input_tokens: 18 },
      };
    },
  };
};

test('askTalkUndoLayout: structured choices for undo_layout, redo_layout, empty, none, uncertain, fallback', async () => {
  assert.deepEqual(
    await askTalkUndoLayout({ message: '원래대로', canUndo: true, client: null }),
    { status: 'fallback', reason: 'not_configured' }
  );
  assert.deepEqual(
    await askTalkUndoLayout({ message: '   ', canUndo: true, client: fakeClient('undo_layout') }),
    { status: 'none', reason: 'invalid_input' }
  );

  const undo = await askTalkUndoLayout({ message: '방금 옮긴 거 되돌려줘', canUndo: true, canRedo: false, lastLabel: 'move', client: fakeClient('undo_layout') });
  assert.equal(undo.status, 'undo_layout');
  assert.equal(undo.action, 'undo_layout');
  assert.equal(undo.receiptText, TALK_UNDO_LAYOUT_TEXT.undone);
  assert.equal(undo.receipt.useCase, 'chat.talk_undo_layout');

  const undoEmpty = await askTalkUndoLayout({ message: '방금 옮긴 거 되돌려줘', canUndo: false, canRedo: false, client: fakeClient('undo_layout') });
  assert.equal(undoEmpty.status, 'empty');
  assert.equal(undoEmpty.action, 'undo_layout');
  assert.equal(undoEmpty.reason, 'no_undo_history');
  assert.equal(undoEmpty.message, TALK_UNDO_LAYOUT_TEXT.emptyUndo);

  const redo = await askTalkUndoLayout({ message: '다시 실행해줘', canUndo: false, canRedo: true, client: fakeClient('redo_layout') });
  assert.equal(redo.status, 'redo_layout');
  assert.equal(redo.action, 'redo_layout');
  assert.equal(redo.receiptText, TALK_UNDO_LAYOUT_TEXT.redone);

  const redoEmpty = await askTalkUndoLayout({ message: '다시 실행해줘', canUndo: false, canRedo: false, client: fakeClient('redo_layout') });
  assert.equal(redoEmpty.status, 'empty');
  assert.equal(redoEmpty.action, 'redo_layout');
  assert.equal(redoEmpty.reason, 'no_redo_history');
  assert.equal(redoEmpty.message, TALK_UNDO_LAYOUT_TEXT.emptyRedo);

  const none = await askTalkUndoLayout({ message: '안녕하세요', canUndo: true, canRedo: true, client: fakeClient('none') });
  assert.equal(none.status, 'none');

  const uncertain = await askTalkUndoLayout({ message: '음', canUndo: true, canRedo: false, client: fakeClient('undo_layout', 0.52, 0.48) });
  assert.equal(uncertain.status, 'uncertain');
});

test('talkUndoLayoutInput restricts lastLabel to closed enum and never leaks unknown strings', () => {
  assert.ok(TALK_UNDO_LAYOUT_LABELS.includes('move'));
  assert.ok(TALK_UNDO_LAYOUT_LABELS.includes('resize'));
  const clean = talkUndoLayoutInput({ message: 'hi', canUndo: true, canRedo: false, lastLabel: 'resize' });
  assert.match(clean, /Last manual layout step kind: resize/);
  const sanitized = talkUndoLayoutInput({ message: 'hi', canUndo: true, canRedo: false, lastLabel: 'SECRET_CARD_TITLE' });
  assert.equal(sanitized.includes('SECRET_CARD_TITLE'), false);
  assert.match(sanitized, /Last manual layout step kind: none/);
});

test('createTalkUndoLayout: once per turn, apply=true first then apply=false on repeat, logs closed receipt', async () => {
  const client = fakeClient('undo_layout');
  const logged = [];
  const handler = createTalkUndoLayout({ enabled: () => true, client, log: r => logged.push(r) });
  const body = { clientThreadId: 'dm-1', message: '원래 위치로', canUndo: true, canRedo: false, lastLabel: 'move', turn: { runId: 'r1' } };

  const first = await handler.intent(body);
  const second = await handler.intent(body);
  assert.equal(first.status, 'undo_layout');
  assert.equal(first.apply, true);
  assert.equal(second.status, 'undo_layout');
  assert.equal(second.apply, false);
  assert.equal(client.calls.length, 1);
  assert.equal(logged.length, 1);
  assert.equal(logged[0].useCase, 'chat.talk_undo_layout');

  // Invalid inputs return none without calling decision client
  assert.deepEqual(await handler.intent({ clientThreadId: '', message: 'x', turn: { runId: 'r2' } }), { status: 'none', reason: 'invalid_input' });
  assert.deepEqual(await handler.intent({ clientThreadId: 'dm-1', message: 'x', turn: {} }), { status: 'none', reason: 'invalid_input' });
  assert.equal(client.calls.length, 1);
});

test('overlay module rules: facts, request gating, target parsing, and controller watch/due/ensure', async () => {
  assert.equal(talkUndoLayoutEnabled({ capabilities: { talkUndoLayout: true } }), true);
  assert.equal(talkUndoLayoutEnabled({ capabilities: {} }), false);

  const facts = talkUndoLayoutFacts({ canUndo: () => true, canRedo: () => false, top: () => ({ label: 'move' }) });
  assert.deepEqual(facts, { canUndo: true, canRedo: false, lastLabel: 'move' });

  const run = { status: 'completed', runId: 'r1', conversationId: 'c1', answerId: 'a1' };
  const thread = { messages: [{ role: 'user', text: '되돌려줘' }] };
  assert.deepEqual(talkUndoLayoutRequest({ run, thread, dm: true, clientThreadId: 'dm-1', facts }), {
    message: '되돌려줘',
    clientThreadId: 'dm-1',
    canUndo: true,
    canRedo: false,
    lastLabel: 'move',
    turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' },
  });
  assert.equal(talkUndoLayoutRequest({ run: { ...run, status: 'running' }, thread, dm: true, clientThreadId: 'dm-1', facts }), null);
  assert.equal(talkUndoLayoutRequest({ run, thread, dm: false, clientThreadId: 'dm-1', facts }), null);

  assert.deepEqual(talkUndoLayoutTarget({ status: 'undo_layout', receiptText: '최근 카드 배치를 되돌렸습니다.' }), {
    status: 'undo_layout',
    action: 'undo_layout',
    receiptText: '최근 카드 배치를 되돌렸습니다.',
  });
  assert.deepEqual(talkUndoLayoutTarget({ status: 'empty', action: 'undo_layout', message: TALK_UNDO_LAYOUT_TEXT.emptyUndo }), {
    status: 'empty',
    action: 'undo_layout',
    message: TALK_UNDO_LAYOUT_TEXT.emptyUndo,
  });
  assert.equal(talkUndoLayoutTarget({ status: 'none' }), null);

  // Controller gates unwatched turns and calls apply only when result.apply === true
  const applied = [];
  let invalidated = 0;
  const ctrl = createTalkUndoLayoutController({
    fetch: async u => {
      if (String(u).includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: binding.profileId, token: binding.token }) };
      return { ok: true, json: async () => ({ status: 'undo_layout', action: 'undo_layout', receiptText: TALK_UNDO_LAYOUT_TEXT.undone, apply: true }) };
    },
    apply: target => { applied.push(target); return { ok: true, status: 'undone', action: 'undo_layout', message: target.receiptText }; },
    invalidate: () => { invalidated += 1; },
  });
  await ctrl.ensure('dm-1/unwatched', { message: 'x', clientThreadId: 'dm-1', canUndo: true, canRedo: false, turn: { runId: 'unwatched' } });
  assert.equal(applied.length, 0);

  ctrl.watch('dm-1/r1');
  assert.equal(ctrl.due('dm-1/r1'), true);
  await ctrl.ensure('dm-1/r1', { message: 'x', clientThreadId: 'dm-1', canUndo: true, canRedo: false, turn: { runId: 'r1' } });
  assert.equal(applied.length, 1);
  assert.equal(invalidated, 1);
  assert.equal(ctrl.entry('dm-1/r1').status, 'undone');
});

test('ontology HTTP wiring, bridge capability gating, real-engine-check registration, and egress registration', async () => {
  const replies = [];
  await handleOntologyHttp(
    makeReq({ clientThreadId: 'dm-1', message: '되돌려줘', canUndo: true, canRedo: false, turn: { runId: 'r9' } }),
    url,
    { binding, store: null, talkUndoLayout: createTalkUndoLayout({ enabled: () => true, client: fakeClient('undo_layout') }), send: (s, d) => replies.push([s, d.status, d.apply]) }
  );
  assert.deepEqual(replies, [[200, 'undo_layout', true]]);

  assert.ok(Array.isArray(EGRESS_SITES['egdesk-talk-undo-layout.mjs']));
  const realEngineCheck = readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8');
  assert.match(realEngineCheck, /'EGDESK_TALK_UNDO_LAYOUT'/);
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8');
  assert.ok(bridge.includes('...(talkUndoLayout && decisionUsable() ? { talkUndoLayout: true } : {}),'));
});

test('decision question semantic boundaries: colloquial redo when canUndo=false/canRedo=true and strict non-layout exclusions', async () => {
  const client = fakeClient('redo_layout');
  const colloquialRedo = await askTalkUndoLayout({
    message: '그냥 아까 옮긴 대로 다시 돌려놔',
    canUndo: false,
    canRedo: true,
    lastLabel: 'move',
    client,
  });
  assert.equal(colloquialRedo.status, 'redo_layout');
  assert.equal(colloquialRedo.action, 'redo_layout');
  assert.equal(colloquialRedo.receiptText, TALK_UNDO_LAYOUT_TEXT.redone);
  assert.equal(client.calls.length, 1);

  const req = client.calls[0];
  assert.match(req.input, /can be undone: no/);
  assert.match(req.input, /can be redone: yes/);
  assert.match(req.input, /Last manual layout step kind: move/);
  assert.equal(req.questions.length, 1);
  const q = req.questions[0];
  assert.equal(q.name, 'talk_undo_layout_intent');
  assert.equal(q.instructions, TALK_UNDO_LAYOUT_QUESTION);
  assert.deepEqual(q.choices.map(c => c.value), ['undo_layout', 'redo_layout', 'none']);

  const byValue = Object.fromEntries(q.choices.map(c => [c.value, c.description]));
  assert.match(byValue.undo_layout, /before that change/i);
  assert.match(byValue.redo_layout, /colloquial/i);
  assert.match(byValue.redo_layout, /undo is no and redo is yes/i);
  for (const exclusion of [/text/i, /memory/i, /Board membership/i, /switching Boards/i, /memo/i, /new card move/i, /git or code/i]) {
    assert.match(TALK_UNDO_LAYOUT_QUESTION, exclusion);
    assert.match(byValue.none, exclusion);
  }
  assert.match(TALK_UNDO_LAYOUT_QUESTION, /both Facts are no/i);
  assert.match(TALK_UNDO_LAYOUT_QUESTION, /never let Facts turn a non-layout message/i);

  // Colloquial redo message still respects model refusal/uncertainty (no keyword bypass)
  const denied = await askTalkUndoLayout({
    message: '그냥 아까 옮긴 대로 다시 돌려놔',
    canUndo: false,
    canRedo: true,
    lastLabel: 'move',
    client: fakeClient('none'),
  });
  assert.equal(denied.status, 'none');
  const unsure = await askTalkUndoLayout({
    message: '그냥 아까 옮긴 대로 다시 돌려놔',
    canUndo: false,
    canRedo: true,
    lastLabel: 'move',
    client: fakeClient('redo_layout', 0.55, 0.45),
  });
  assert.equal(unsure.status, 'uncertain');
});

test('Z-TALK-REL-B: 4s foreground timeout, aborted/non-function client guards, prompt exclusions, and fallback retry', async () => {
  const client = fakeClient('undo_layout');
  const handler = createTalkUndoLayout({ enabled: () => true, client });
  const body = { clientThreadId: 'dm-rel', message: '원래 위치로', canUndo: true, canRedo: false, lastLabel: 'move', turn: { runId: 'r-timeout' } };
  const first = await handler.intent(body);
  assert.equal(first.status, 'undo_layout');
  assert.equal(first.apply, true);
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0].timeoutMs, FOREGROUND_DECISION_TIMEOUT_MS);

  // Non-function client.decide returns not_configured
  assert.deepEqual(
    await askTalkUndoLayout({ message: '원래대로', canUndo: true, client: {} }),
    { status: 'fallback', reason: 'not_configured' }
  );
  assert.deepEqual(
    await askTalkUndoLayout({ message: '원래대로', canUndo: true, client: { decide: 'bad' } }),
    { status: 'fallback', reason: 'not_configured' }
  );

  // Pre-aborted and mid-call aborted signal returns aborted
  const preAbort = new AbortController();
  preAbort.abort();
  const unusedClient = fakeClient('undo_layout');
  assert.deepEqual(
    await askTalkUndoLayout({ message: '원래대로', canUndo: true, client: unusedClient, signal: preAbort.signal }),
    { status: 'fallback', reason: 'aborted' }
  );
  assert.equal(unusedClient.calls.length, 0);

  const midAbort = new AbortController();
  const midClient = { decide: async () => { midAbort.abort(); throw new Error('aborted'); } };
  assert.deepEqual(
    await askTalkUndoLayout({ message: '원래대로', canUndo: true, client: midClient, signal: midAbort.signal }),
    { status: 'fallback', reason: 'aborted' }
  );

  // Prompt explicitly reinforces pure negations, quoted examples, and non-layout undo exclusions
  assert.match(TALK_UNDO_LAYOUT_QUESTION, /pure negations/i);
  assert.match(TALK_UNDO_LAYOUT_QUESTION, /quoted/i);
  assert.match(TALK_UNDO_LAYOUT_QUESTION, /undoing Board membership/i);
  assert.match(TALK_UNDO_LAYOUT_QUESTION, /undoing a memo card/i);
  assert.match(TALK_UNDO_LAYOUT_QUESTION, /reverting git or code changes/i);

  // Transient fallback and uncertain clear seen so same turn retries; accepted none stays cached
  let attempt = 0;
  const flaky = {
    async decide() {
      attempt += 1;
      if (attempt === 1) throw new Error('timeout');
      if (attempt === 2) {
        return {
          answers: {
            talk_undo_layout_intent: {
              type: 'choice',
              choice: 'undo_layout',
              confidence: 0.52,
              probabilities: [{ value: 'undo_layout', probability: 0.52 }, { value: 'none', probability: 0.48 }],
            },
          },
        };
      }
      return {
        answers: {
          talk_undo_layout_intent: {
            type: 'choice',
            choice: 'undo_layout',
            confidence: 0.94,
            probabilities: [{ value: 'undo_layout', probability: 0.94 }, { value: 'none', probability: 0.06 }],
          },
        },
      };
    },
  };
  const retrying = createTalkUndoLayout({ enabled: () => true, client: flaky });
  const retryBody = { ...body, turn: { runId: 'r-retry' } };
  assert.deepEqual(await retrying.intent(retryBody), { status: 'none' });
  assert.deepEqual(await retrying.intent(retryBody), { status: 'none' });
  const recovered = await retrying.intent(retryBody);
  assert.equal(recovered.status, 'undo_layout');
  assert.equal(recovered.apply, true);
  assert.equal(attempt, 3);

  const noneClient = fakeClient('none');
  const cachedNone = createTalkUndoLayout({ enabled: () => true, client: noneClient });
  const noneBody = { ...body, turn: { runId: 'r-none-cache' } };
  assert.deepEqual(await cachedNone.intent(noneBody), { status: 'none' });
  assert.deepEqual(await cachedNone.intent(noneBody), { status: 'none', apply: false });
  assert.equal(noneClient.calls.length, 1);
});
