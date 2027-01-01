import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLayoutHistory } from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const block = (a, b) => { const at = source.indexOf(a), end = source.indexOf(b, at); assert.ok(at >= 0 && end > at, a); return source.slice(at, end); };

test('Agent undo and redo use saved sizes, but a later human move or resize still invalidates history', () => {
  const before = { x: 3100, y: 2200, width: 252, height: 155 };
  const after = { ...before, y: 2520 };
  const node = { id: 'memo', isConnected: true, geometry: { ...after } };
  const rectOf = n => ({ ...n.geometry, width: 256, height: 164 });
  const read = Function('document', 'rectOf', 'persistentEntityGeometry',
    block('const readLiveRect =', 'const atomicUndoSnapshots =') + 'return readLiveRect;')(
      { getElementById: id => id === node.id ? node : null }, rectOf, n => n.geometry);
  const history = createLayoutHistory();
  const record = () => history.record({ items: [{ id: node.id, before, after }], extra: { before: { atomicUndoGroup: true }, after: { atomicUndoGroup: true } } });
  record();
  assert.equal(history.undo(read).status, 'undone');
  node.geometry = before;
  assert.equal(history.redo(read).status, 'redone');
  node.geometry = { ...after, x: after.x + 1 };
  assert.equal(history.undo(read).status, 'stale');
  record();
  node.geometry = { ...after, height: after.height + 1 };
  assert.equal(history.undo(read).status, 'stale');
  assert.equal(read('memo').width, 256);
});

import { validateDeskArrangePayload, validateDeskAnnotatePayload } from '../helper/egdesk-desk-tools-http.mjs';

test('A malformed axis never becomes a partial move, even in a mixed batch', () => {
  const good = { cardId: 'a', x: 100, y: 250 };
  for (const x of ['아님', false, null, 1e22, []]) {
    const invalid = { cardId: 'b', x, y: 101 };
    const result = validateDeskArrangePayload({ placements: [good, invalid] });
    assert.equal(result.ok, false);
    assert.match(result.error, /좌표/);
    assert.equal(validateDeskAnnotatePayload({ kind: 'memo', text: '내용', geometry: invalid }).ok, false);
  }
  assert.equal(validateDeskArrangePayload({ placements: [good] }).ok, true);
  assert.equal(validateDeskArrangePayload({ placements: [{cardId:'a', width: 350}] }).ok, true);
  assert.equal(validateDeskAnnotatePayload({ kind: 'memo', text: '내용', geometry: {x:'-12', y:14} }).ok, true);
});

test('Retrying a card id cannot create a second memo or widget or enter history', () => {
  const occupied = {id:'kept',isConnected:true};
  let writes = 0;
  const execute = Function('state','document','isDeskCanvasCard','spawnMemoCard','VisualWidgets',
    block('function executeDeskToolCommand(', "    if (op === 'audit_visual') {") + '} return executeDeskToolCommand;')(
      {recordAtomicUndoGroup:()=>writes++}, { getElementById:id=>id==='kept'?occupied:null }, n=>n===occupied,
      ()=>{writes++;return null;}, {validateVisualWidgetSpec:()=>({ok:false})});
  for(const kind of ['memo','widget']) {
    const result = execute('annotate',{kind,id:'kept',text:'반복 요청',spec:{widgetType:'chart'}});
    assert.equal(result.status,409);
    assert.equal(result.ok,false);
  }
  assert.equal(writes,0);
});
