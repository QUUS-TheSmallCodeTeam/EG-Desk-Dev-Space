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

// Off-path identity against the base commit (git show, no HEAD / branch names): the surface only gains lines, the single call is
// behind designVirtualWatch?.isOn?.(), and the new helper touches no DOM.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const BASE_COMMIT = 'c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43';
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REL = 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js';
test('off path: base lines all preserved in order; the only call site is flag-gated; helper has no DOM access', () => {
  const base = execFileSync('git', ['show', `${BASE_COMMIT}:${REL}`], { cwd: APP_DIR, maxBuffer: 1 << 28 }).toString().split(/\r?\n/);
  const cur = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').split(/\r?\n/);
  let i = 0; const added = [];
  for (const line of cur) { if (i < base.length && line === base[i]) i++; else added.push(line); }
  assert.equal(i, base.length, 'every base line survives in order');
  const calls = cur.filter(l => /recordLiveReadReceipt\(request/.test(l) && !/function recordLiveReadReceipt/.test(l));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /designVirtualWatch\?\.isOn\?\.\(\) === true\) recordLiveReadReceipt/);
  const helper = added.join('\n');
  assert.doesNotMatch(helper, /\bdocument\b|\bwindow\b|querySelector|createElement|addEventListener|setTimeout|MutationObserver/);
});
