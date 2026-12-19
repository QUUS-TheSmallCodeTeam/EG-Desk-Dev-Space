import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ucJsPath = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const ucJs = fs.readFileSync(ucJsPath, 'utf8');

function extractRange(startMarker, endMarker) {
  const start = ucJs.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = ucJs.indexOf(endMarker, start);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return ucJs.slice(start, end);
}

test('real updateThreadById preserves updatedAt when preserveThreadUpdatedAt is active and bumps Date.now() otherwise', () => {
  const src = extractRange('    let preserveThreadUpdatedAt = false;', '    const appendMessageToThread =');
  const oldTs = 1795866594180; // 2026-11-28
  const state = {
    codex: {
      threads: [
        { id: 't-old', title: 'Codex', updatedAt: oldTs, messages: [] },
        { id: 't-zero', title: 'Zero', updatedAt: 0, messages: [] },
      ],
    },
  };
  const memoReadWatches = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const observeMemoReadWatch = () => {};

  const api = new Function(
    'state', 'memoReadWatches', 'findThreadIndexById', 'observeMemoReadWatch',
    `${src}\nreturn { updateThreadById, setPreserve: (v) => { preserveThreadUpdatedAt = v; }, setQuiet: (v) => { historyQuietEmitDepth = v; }, getQuiet: () => historyQuietEmitDepth };`,
  )(state, memoReadWatches, findThreadIndexById, observeMemoReadWatch);

  api.setPreserve(true);
  const h1 = api.updateThreadById('t-old', (cur) => ({ ...cur, messages: [{ role: 'assistant', text: 'hi' }] }));
  assert.equal(h1.updatedAt, oldTs, 'historical timestamp must stay intact');

  const hNan = api.updateThreadById('t-old', (cur) => ({ ...cur, updatedAt: NaN }));
  assert.equal(hNan.updatedAt, oldTs, 'non-finite updatedAt must fall back to current.updatedAt');

  const hZero = api.updateThreadById('t-zero', (cur) => ({ ...cur, messages: [{ role: 'assistant', text: 'zero' }] }));
  assert.equal(hZero.updatedAt, 0, 'epoch-0 updatedAt must be preserved');

  api.setPreserve(false);
  const live = api.updateThreadById('t-old', (cur) => ({ ...cur, unreadCount: 1 }));
  assert.ok(live.updatedAt > oldTs + 1000, 'live mutations must still bump updatedAt to Date.now()');
});

test('local history hydration preserves historical timestamps and batches emit() calls inside loadLocalHistory', () => {
  assert.match(ucJs, /createdAt:\s*Number\.isFinite\(summary\.createdAt\)\s*\?\s*summary\.createdAt\s*:\s*base\.createdAt,/);
  assert.match(ucJs, /updatedAt:\s*Number\.isFinite\(summary\.updatedAt\)\s*\?\s*summary\.updatedAt\s*:\s*base\.updatedAt,/);
  assert.match(ucJs, /if \(typeof historyQuietEmitDepth === 'undefined' \|\| historyQuietEmitDepth === 0\) emit\(\);/);
  assert.match(ucJs, /if \(typeof historyQuietEmitDepth !== 'undefined'\) historyQuietEmitDepth\+\+;\s*try \{\s*for \(const summary of summaries\) if \(!BoardThread\.isBoardMemberThreadId\(summary\.clientThreadId\)\) await loadLocalHistoryThread\(summary\);/);
  assert.match(ucJs, /finally \{\s*if \(typeof historyQuietEmitDepth !== 'undefined'\) historyQuietEmitDepth = Math\.max\(0, historyQuietEmitDepth - 1\);\s*\}/);

  // Exact original signatures preserved for repo test extractors
  assert.ok(ucJs.includes('    const updateThreadById = (threadId, updater) => {'));
  assert.ok(ucJs.includes('    function ensureLocalHistoryThread(summary, detail = {}) {'));
  assert.ok(ucJs.includes('    async function loadLocalHistoryThread(summary) {'));
  assert.ok(ucJs.includes('    async function restoreBoardMemberAnswers(summary) {'));
});
