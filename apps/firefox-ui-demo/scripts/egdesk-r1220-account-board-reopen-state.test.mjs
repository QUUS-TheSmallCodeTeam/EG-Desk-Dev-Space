import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function extractFn(name) {
  const sig = `  function ${name}(`;
  const start = surfaceSrc.indexOf(sig);
  assert.ok(start >= 0, `missing function ${name}`);
  let parenDepth = 0;
  let openBrace = -1;
  for (let i = surfaceSrc.indexOf('(', start); i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '(') parenDepth += 1;
    else if (surfaceSrc[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        openBrace = surfaceSrc.indexOf('{', i + 1);
        break;
      }
    }
  }
  assert.ok(openBrace >= 0, `missing body for ${name}`);
  let depth = 0;
  let i = openBrace;
  for (; i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '{') depth += 1;
    else if (surfaceSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) return surfaceSrc.slice(start, i + 1);
    }
  }
  assert.fail(`unclosed function ${name}`);
}

test('restoreBoardConnectors preserves an edited live A->B connector label instead of overwriting with stale snapshot label', () => {
  const src = extractFn('restoreBoardConnectors');
  const added = [];
  const state = {
    canvasConnectors: {
      list: () => [
        { id: 'c1', from: { kind: 'card', id: 'vA' }, to: { kind: 'card', id: 'vB' }, label: '확정' },
      ],
      add: (spec) => { added.push(spec); return { ok: true }; },
      syncAll: () => {},
    },
  };
  const restoreBoardConnectors = new Function('state', `${src}\nreturn restoreBoardConnectors;`)(state);

  restoreBoardConnectors({
    id: 'egd-board-1',
    members: [
      { sourceId: 'sA', viewId: 'vA' },
      { sourceId: 'sB', viewId: 'vB' },
      { sourceId: 'sC', viewId: 'vC' },
    ],
    source: {
      canvasConnectors: [
        { from: { kind: 'card', id: 'sA' }, to: { kind: 'card', id: 'sB' }, label: '초안' },
        { from: { kind: 'card', id: 'sB' }, to: { kind: 'card', id: 'sC' }, label: 'C연결' },
      ],
    },
  });

  assert.equal(
    added.some(c => c.from.id === 'vA' && c.to.id === 'vB'),
    false,
    'existing live A->B connector with edited label must not be re-added/overwritten by stale snapshot label',
  );
  assert.equal(
    added.some(c => c.from.id === 'vB' && c.to.id === 'vC' && c.label === 'C연결'),
    true,
    'missing B->C connector for restored card C must still be restored',
  );
});

test('restoreBoardEntityFrames does not duplicate an in-place saved live frame while still creating an independent frame for a Save-As copy', () => {
  const src = extractFn('restoreBoardEntityFrames');
  const restored = [];
  const state = {
    entityFrames: {
      listFrames: () => [
        { frameId: 'eframe:topic-x', subjectId: 'topic-x', cardIds: ['vX'] },
      ],
      restoreFrame: (spec) => { restored.push(spec); return { frame: { frameId: spec.frameId } }; },
      syncAll: () => {},
      toggleCollapse: () => {},
    },
    canvasConnectors: { attachPortsToAll: () => {}, syncAll: () => {} },
  };
  const restoreBoardEntityFrames = new Function('state', `${src}\nreturn restoreBoardEntityFrames;`)(state);

  // Re-opening in-place saved board A (same live card vX already owned by eframe:topic-x): must NOT duplicate!
  restoreBoardEntityFrames({
    id: 'egd-board-1',
    offset: { x: 0, y: 0 },
    members: [{ sourceId: 'vX', viewId: 'vX' }, { sourceId: 'vC', viewId: 'vC' }],
    source: {
      entityFrames: [
        { frameId: 'eframe:topic-x', subjectId: 'topic-x', label: '묶음', cardIds: ['vX'] },
      ],
    },
  });
  assert.equal(
    restored.length,
    0,
    'in-place live frame holding vX must not be duplicated under eframe:topic-x-egd-board-1',
  );

  // Opening Save-As copy B with its own distinct card view vX-copy: MUST create independent frame!
  restoreBoardEntityFrames({
    id: 'egd-board-2',
    offset: { x: 500, y: 0 },
    members: [{ sourceId: 'vX', viewId: 'vX-copy' }],
    source: {
      entityFrames: [
        { frameId: 'eframe:topic-x', subjectId: 'topic-x', label: '묶음', cardIds: ['vX'] },
      ],
    },
  });
  assert.equal(restored.length, 1, 'Save-As copy B with distinct card IDs must get its own frame');
  assert.equal(restored[0].frameId, 'eframe:topic-x-egd-board-2');
  assert.deepEqual(restored[0].cardIds, ['vX-copy']);
});

test('clearCanvasEntitiesForRestore and finishAgendaClose sync edgeContextBar after clearing or closing cards', () => {
  const clearStart = surfaceSrc.indexOf('  async function clearCanvasEntitiesForRestore() {');
  const clearEnd = surfaceSrc.indexOf('  function restoreCardFromState(', clearStart);
  assert.ok(clearStart >= 0 && clearEnd > clearStart);
  const clearBody = surfaceSrc.slice(clearStart, clearEnd);
  assert.match(clearBody, /state\.edgeContextBar\?\.sync\?\.\(\)/, 'clearCanvasEntitiesForRestore must sync state.edgeContextBar');

  const closeStart = surfaceSrc.indexOf('  async function finishAgendaClose(');
  const closeEnd = surfaceSrc.indexOf('  function boardCloseFacts(', closeStart);
  assert.ok(closeStart >= 0 && closeEnd > closeStart);
  const closeBody = surfaceSrc.slice(closeStart, closeEnd);
  assert.match(closeBody, /state\.edgeContextBar\?\.sync\?\.\(\)/, 'finishAgendaClose must sync state.edgeContextBar even when activeEntityId lives on another board');
});
