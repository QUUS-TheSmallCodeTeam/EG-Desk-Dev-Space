import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function extractFn(name, prefix = '  ') {
  const patterns = [`${prefix}async function ${name}(`, `${prefix}function ${name}(`];
  let start = -1;
  for (const sig of patterns) {
    start = surfaceSrc.indexOf(sig);
    if (start >= 0) break;
  }
  assert.ok(start >= 0, `missing function ${name}`);
  let parenDepth = 0;
  let bodyStart = -1;
  for (let i = surfaceSrc.indexOf('(', start); i < surfaceSrc.length; i += 1) {
    const ch = surfaceSrc[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        bodyStart = surfaceSrc.indexOf('{', i + 1);
        break;
      }
    }
  }
  assert.ok(bodyStart >= 0, `missing body for ${name}`);
  let depth = 0;
  for (let i = bodyStart; i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '{') depth += 1;
    else if (surfaceSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) return surfaceSrc.slice(start, i + 1);
    }
  }
  assert.fail(`unclosed function ${name}`);
}

test('F1: clearCanvasEntitiesForRestore invokes state.edgeContextBar.sync()', async () => {
  const src = extractFn('clearCanvasEntitiesForRestore');
  let syncCalls = 0;
  const state = {
    sourceRefs: { cardsByKey: { k: 'v' } },
    activeEntityId: 'card-1',
    codex: { chatCardEntityId: null, chatDockMode: 'card' },
    edgeContextBar: { sync: () => { syncCalls += 1; } },
    entityFrames: { hydrate: () => {} },
    canvasConnectors: { hydrate: () => {}, clear: () => {} },
    annotations: { clear: () => {} },
    undoStack: [],
    redoStack: [],
    boards: {},
  };
  const fn = new Function(
    'state', 'cardElMap', 'cardRegistry', 'canvas', 'document', 'removeCardFromCanvas',
    'clearSelection', 'setActiveEntity', 'clearFloatingCardOverlays', 'syncCanvasCardCount',
    'syncBoardChips', 'resetBoardUndoState', 'boardUndoStack', 'boardRedoStack',
    'world', 'clearAllBoardCards', 'setBoardSelection', 'clearCardRegistry',
    'closeCard', 'entityMap', 'cardViews', 'boardMembers', 'boardCardRefs',
    'cancelAllActiveCardWork', 'closeCanvasOverlays', 'clearCardDom',
    'clearConnectorDom', 'syncViewportAgendaRail', 'emit', 'saveCurrentBoardIfDirty',
    `${src}\nreturn clearCanvasEntitiesForRestore;`,
  );
  const run = fn(
    state, new Map(), new Map(), { querySelectorAll: () => [] },
    { querySelectorAll: () => [], getElementById: () => null },
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, [], [],
    { querySelectorAll: () => [] }, () => {}, () => {}, () => {}, () => {},
    new Map(), new Map(), new Map(), new Map(), () => {}, () => {}, () => {},
    () => {}, () => {}, () => {}, async () => {},
  );
  await run();
  assert.ok(syncCalls >= 1, `expected state.edgeContextBar.sync() to be called, got ${syncCalls}`);
});

test('F1: finishAgendaClose calls state.edgeContextBar.sync() instead of missing global edgeContextBar', () => {
  const src = extractFn('finishAgendaClose');
  assert.match(src, /state\.edgeContextBar\?\.sync\?\.\(\)/, 'finishAgendaClose must call state.edgeContextBar?.sync?.()');
  assert.doesNotMatch(src, /typeof edgeContextBar\b/, 'finishAgendaClose must not reference non-existent global edgeContextBar');
});

test('F8: restoreBoardEntityFrames does not duplicate an existing empty in-place frame', () => {
  const src = extractFn('restoreBoardEntityFrames');
  const restored = [];
  const state = {
    entityFrames: {
      listFrames: () => [
        { frameId: 'eframe:topic-x', subjectId: 'topic-x', cardIds: [] },
      ],
      restoreFrame: (spec) => { restored.push(spec); return { frame: { frameId: spec.frameId } }; },
      syncAll: () => {},
      toggleCollapse: () => {},
    },
    canvasConnectors: { attachPortsToAll: () => {}, syncAll: () => {} },
  };
  const restoreBoardEntityFrames = new Function('state', `${src}\nreturn restoreBoardEntityFrames;`)(state);

  restoreBoardEntityFrames({
    id: 'egd-board-1',
    offset: { x: 0, y: 0 },
    members: [{ sourceId: 'vX', viewId: 'vX' }],
    source: {
      entityFrames: [
        { frameId: 'eframe:topic-x', subjectId: 'topic-x', label: '묶음', cardIds: ['vX'] },
      ],
    },
  });
  assert.equal(restored.length, 0, 'empty existing in-place frame eframe:topic-x must not be duplicated on board reopen');
});
