// WIP: W10 live-read receipt. Pure builder only; the surface hook (live observation send) is not wired yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import { buildLiveReadReceipt } from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';

const card = { id: 'c1', kind: 'browser', url: 'https://example.test/a', sourceId: 'src-1', title: 'A' };
const ids = { answerId: 'a1', runId: 'r1', conversationId: 'cv1' };

test('successful live read yields a receipt tied to answer, run and card instance', () => {
  const r = buildLiveReadReceipt({ ...ids, card, read: { ok: true, hash: 'h' } });
  assert.equal(r.sourceId, 'src-1'); assert.equal(r.runId, 'r1'); assert.equal(r.sourceRef.viewId, 'c1');
});
test('no receipt without a card instance id, failed read, or private card (no URL / number relinking)', () => {
  assert.equal(buildLiveReadReceipt({ ...ids, card: { ...card, sourceId: '' }, read: { ok: true, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...ids, card, read: { ok: false, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...ids, card: { ...card, isPrivate: true }, read: { ok: true, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...ids, runId: '', card, read: { ok: true, hash: 'h' } }), null);
});

// Spy test: run the real recordLiveReadReceipt source with stubs; it records the receipt in captures and packets, once, and nowhere else.
test('recordLiveReadReceipt writes one flag-independent receipt record per read into the run (spy)', () => {
  const src = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const grab = (name) => { const i = src.indexOf(`  function ${name}(`); const j = src.indexOf('\n  }', i); return src.slice(i, j + 4); };
  const run = { runId: 'r1', answerId: 'a1', conversationId: 'cv1' };
  const state = { codex: { chatProtocol: { runs: { k: run } } }, sourceRefs: {} };
  const calls = [];
  const canvasAnswerBriefingModule = () => ({ buildLiveReadReceipt: (a) => { calls.push(a); return buildLiveReadReceipt(a); } });
  const fn = new Function('state', 'canvasAnswerBriefingModule', `${grab('liveReadHash')}\n${grab('recordLiveReadReceipt')}\nreturn recordLiveReadReceipt;`)(state, canvasAnswerBriefingModule);
  const card = { dataset: { sourceId: 'src-9', title: 'T' }, _browserState: { uri: 'https://example.test/x' }, _sourceRef: { profileId: 'p', accountId: 'acc' } };
  const receipt = fn({ runId: 'r1', cardId: 'c9' }, card, { text: 'hello' });
  assert.equal(receipt.sourceId, 'src-9');
  assert.equal(calls[0].card.profileId, 'p'); assert.equal(calls[0].card.url, 'https://example.test/x');
  assert.equal(run.contextCaptures.length, 1); assert.equal(run.contextPackets.length, 1);
  assert.equal(run.contextPackets[0].deliveryStatus, 'sent-to-app-server'); assert.equal(run.contextPackets[0].receiptId, receipt.receiptId);
  fn({ runId: 'r1', cardId: 'c9' }, card, { text: 'hello' });
  assert.equal(run.contextPackets.length, 1, 'same read is not recorded twice');
  assert.equal(fn({ runId: 'nope', cardId: 'c9' }, card, {}), null);
});

// W10 off + designVirtual on: the real gate statement runs against the real recordLiveReadReceipt; the run record is unchanged.
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
const SURFACE = () => fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
function gateHarness({ cap, designOn }) {
  const src = SURFACE();
  const grab = (name) => { const i = src.indexOf(`  function ${name}(`); const j = src.indexOf('\n  }', i); return src.slice(i, j + 4); };
  const gate = src.split(/\r?\n/).find(l => /canvasAnswerBriefingCap === true\) recordLiveReadReceipt\(request/.test(l)).trim().replace(/\/\/.*$/, '');
  const run = { runId: 'r1', answerId: 'a1', conversationId: 'cv1' };
  const state = { codex: { chatProtocol: { runs: { k: run } } }, sourceRefs: {} };
  const canvasAnswerBriefingModule = () => ({ buildLiveReadReceipt });
  const before = JSON.stringify(run);
  new Function('state', 'canvasAnswerBriefingModule', 'canvasAnswerBriefingCap', 'designVirtualWatch', 'request', 'card', 'snapshot',
    `${grab('liveReadHash')}\n${grab('recordLiveReadReceipt')}\n${gate}`)(state, canvasAnswerBriefingModule, cap,
    { isOn: () => designOn }, { runId: 'r1', cardId: 'c' }, { dataset: { sourceId: 's1' }, _browserState: { uri: 'https://example.test' } }, { text: 't' });
  return { run, before };
}
test('W10 off + designVirtual on: the run record is unchanged; W10 on records; designVirtual is not consulted', () => {
  const off = gateHarness({ cap: false, designOn: true });
  assert.equal(JSON.stringify(off.run), off.before);
  const undef = gateHarness({ cap: undefined, designOn: true });
  assert.equal(JSON.stringify(undef.run), undef.before);
  const on = gateHarness({ cap: true, designOn: false });
  assert.equal(on.run.contextPackets.length, 1);
  assert.doesNotMatch(SURFACE().split(/\r?\n/).find(l => /recordLiveReadReceipt\(request/.test(l) && !/function /.test(l)), /designVirtualWatch/);
});

test('ChatState re-receipt keeps live-read receipts and replaces server records; no receipts means plain replacement', () => {
  const protocol = ChatState.createChatProtocolState();
  const snap = (context) => ({ conversationId: 'cv1', runs: [{ runId: 'r1', answerId: 'a1', status: 'completed', messages: [], context }] });
  ChatState.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv' }], packets: [] }), 't1');
  const run = protocol.runs[ChatState.runKey('cv1', 'r1')];
  const receipt = buildLiveReadReceipt({ ...ids, card, read: { ok: true, hash: 'h' } });
  run.contextCaptures.push(receipt);
  run.contextPackets.push({ packetId: `live-${receipt.receiptId}`, receiptId: receipt.receiptId, sourceId: 'src-1', deliveryStatus: 'sent-to-app-server' });
  ChatState.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv2' }], packets: [] }), 't1');
  assert.deepEqual(run.contextCaptures.map(c => c.sourceId), ['srv2', 'src-1']);
  assert.equal(run.contextPackets.length, 1);
  ChatState.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv2' }], packets: [] }), 't1');
  assert.equal(run.contextCaptures.length, 2, 'not duplicated on a second re-receipt');
  const plain = ChatState.createChatProtocolState();
  ChatState.mergeChatSnapshot(plain, snap({ captures: [{ sourceId: 'a' }], packets: [{ packetId: 'p' }] }), 't1');
  ChatState.mergeChatSnapshot(plain, snap({ captures: [{ sourceId: 'b' }], packets: [] }), 't1');
  const pr = plain.runs[ChatState.runKey('cv1', 'r1')];
  assert.deepEqual(pr.contextCaptures.map(c => c.sourceId), ['b']); assert.equal(pr.contextPackets.length, 0);
});
