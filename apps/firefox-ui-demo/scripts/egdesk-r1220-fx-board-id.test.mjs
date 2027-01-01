import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = src.indexOf('    let cardId = (typeof options.id', src.indexOf('  function spawnVisualWidgetCard('));
const alloc = src.slice(start, src.indexOf('    const shell = spawnDeskWindowShell(', start));
const restore = src.slice(src.indexOf('  function retargetRestoredEntityId('), src.indexOf('  async function clearCanvasEntitiesForRestore('));
for (const path of ['widget', 'restore']) {
  for (const suffix of ['5', '9007199254740991', '99999999999999999', '9'.repeat(320)]) {
    test(`${path} suffix ${suffix.slice(0,18)} does not stall automatic IDs`, () => {
      const result = runInNewContext(`
        let cardSeq = 0;
        const state = {}, used = new Set(['egd-widget-card-1', 'egd-widget-card-2']);
        const document = { getElementById: id => used.has(id) };
        const unregisterSourceRefCard = () => {}, syncDeskWindowBoardMetadata = () => {};
        const VisualWidgets = {};
        ${restore}
        function widget(options = {}) { ${alloc}\nreturn cardId; }
        const id = 'egd-widget-card-' + suffix;
        if (path === 'restore') retargetRestoredEntityId({ classList: { contains: () => false } }, id);
        else widget({ id });
        used.add(id);
        const a = widget(); used.add(a);
        const b = widget();
        [a, b, Number.isSafeInteger(cardSeq), used.has(b)];
      `, { suffix, path }, { timeout: 200 });
      assert.equal(result[2],true);
      assert.equal(result[3],false);
      if (suffix === '5') assert.equal(result[0],'egd-widget-card-6');
    });
  }
}
