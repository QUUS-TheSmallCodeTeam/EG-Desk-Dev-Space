import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const read = rel => readFileSync(new URL('../overlay/' + rel, import.meta.url), 'utf8');
const source = read('JS/eg-desk-surface.uc.js');
const ask = source.slice(source.indexOf('      onAskAboutBrief: (brief, prompt) => {'),
  source.indexOf('      onOpenUrl:', source.indexOf('      onAskAboutBrief: (brief, prompt) => {')));
function retry(change, deferred = false) {
  const state = { codex: { chatCardEntityId: 'chat', activeThreadId: 'a' }, boardRoomSelectionRevision: 4 };
  let mounted = deferred, focus = 0, events = 0;
  const tasks = [];
  const input = { value: 'draft', focus() { focus++; }, dispatchEvent() { events++; } };
  const card = { isConnected: true, querySelector: () => mounted ? input : null };
  const win = { setTimeout: fn => tasks.push(fn), requestAnimationFrame: fn => tasks.push(fn) };
  const handlers = new Function('state','document','window', `
    const sideDockInstance = null, visualBriefHostInstance = null;
    const focusCanvasCard = () => {}, revealOpenCanvasCard = () => {};
    return { ${ask} };`)(state, { getElementById: () => card }, win);
  handlers.onAskAboutBrief({}, 'question');
  assert.equal(tasks.length, 1);
  change(state);
  mounted = true;
  while (tasks.length) tasks.shift()();
  return [input.value, events, focus];
}
test('same room mounts the delayed composer and dispatches once', () => {
  assert.deepEqual(retry(() => {}), ['draft\nquestion', 1, 2]);
});
for (const [key, change] of Object.entries({
  revision: s => { s.boardRoomSelectionRevision += 2; },
  generation: s => { s.codex.activityRoomGeneration = 1; },
})) {
  test(`room ${key} invalidates timer`, () => assert.deepEqual(retry(change), ['draft',0,0]));
  test(`room ${key} invalidates deferred focus`, () => assert.deepEqual(retry(change,true), ['draft\nquestion',1,1]));
}

const actions = {
  edit: h => h.saveSpatialNodeNote('board', { blockId: 'hero', blockIndex: 0, text: 'old' }),
  add: h => h.addSpatialUserNoteCard('board', { blockId: 'user-note-b', body: 'old' }),
  remove: h => h.removeSpatialUserNoteCard('board', 'user-note-a'),
};
for (const [action, begin] of Object.entries(actions)) {
  test(`dismiss then reopen blocks rejected ${action} fallback on the new brief`, async () => {
    let reject;
    const brief = { id: 'board', title: 'before', summary: 'summary', displayMode: 'spatial-canvas',
      blocks: [{ type: 'hero', id: 'hero', title: 'First', lead: 'text' },
        { type: 'callout', id: 'user-note-a', title: 'Note', body: 'keep' }] };
    const host = createVisualBriefHost({ enabled: true, onSpatialExpand() {}, onSpatialCollapse() {},
      fetchJson: url => url.endsWith('/note') ? new Promise((_, fail) => { reject = fail; }) : Promise.resolve({ ok: true }) });
    host.present(brief, { seq: 1 });
    const pending = begin(host);
    assert.equal(typeof reject, 'function');
    await host.dismiss('board', { remote: false });
    host.present({ ...brief, title: 'after' }, { seq: 3 });
    assert.equal(host.getActive()?.title, 'after');
    const saved = JSON.stringify(host.getActive());
    reject(new Error('offline'));
    assert.deepEqual(await pending, { ok: false, reason: 'brief-not-found' });
    assert.equal(JSON.stringify(host.getActive()), saved);
    host.dispose?.();
  });
}
