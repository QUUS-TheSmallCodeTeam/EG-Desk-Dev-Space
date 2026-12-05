// WIP: W10 live-read receipt. Pure builder only; the surface hook (live observation send) is not wired yet.
import test from 'node:test';
import assert from 'node:assert/strict';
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
