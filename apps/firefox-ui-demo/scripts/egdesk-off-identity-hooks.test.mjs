import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function body(name) {
  const match = source.match(new RegExp(`^( +)(?:async )?function ${name}\\([^\\n]*\\n[\\s\\S]*?^\\1\\}`, 'm'));
  assert.ok(match, name);
  return match[0];
}
function hook(prefix) {
  const lines = source.split('\n').filter(line => line.trimStart().startsWith(prefix));
  assert.ok(lines.length && new Set(lines).size === 1, prefix);
  return lines[0];
}
function offScope(extra) {
  const accesses = [];
  const trap = new Proxy({}, Object.fromEntries(['get', 'set', 'deleteProperty', 'defineProperty'].map(op =>
    [op, (_, key) => { accesses.push([op, String(key)]); throw new Error(`unexpected ${op}: ${String(key)}`); }])));
  return { accesses, trap, scope: { document: trap, window: trap, designVirtualWatch: trap, ...extra } };
}

test('S11: a real receipt does not inspect the screen or record a key with disclosure off', () => {
  const { scope, trap, accesses } = offScope({ progressiveDisclosureCap: false, autoReceipt: {}, message: { conversationId: 'c', answerId: 'a' } });
  scope.progressiveDisclosureMemorySeen = trap;
  runInNewContext([body('progressiveDisclosureOn'), body('progressiveDisclosureNoteMemoryEvent'), hook('if ((autoReceipt || liveMembrain)')].join('\n'), scope);
  assert.deepEqual(accesses, []);
});

test('W7: the off hook preserves the receipt and never inspects the run or the DOM', () => {
  const receiptBlock = Object.freeze({});
  const { scope, trap, accesses } = offScope({ ontologyWorldLoopCap: false, state: Object.freeze({ codex: Object.freeze({}) }), receiptBlock });
  scope.message = trap;
  runInNewContext([body('ontologyWorldLoopOn'), body('drawOntologyWorldLoopReceipt'), hook('if (typeof drawOntologyWorldLoopReceipt')].join('\n'), scope);
  assert.equal(scope.receiptBlock, receiptBlock);
  assert.deepEqual(accesses, []);
});

test('physics: the off scheduling hook neither reads the screen nor queues a frame', () => {
  const deskPhysics = Object.freeze({ enabled: false, relationRaf: 0 });
  const { scope, accesses } = offScope({ deskPhysics });
  runInNewContext([body('deskObjectPhysicsOn'), body('deskPhysicsScheduleRelations'), hook('if (typeof deskPhysicsScheduleRelations')].join('\n'), scope);
  assert.deepEqual(deskPhysics, { enabled: false, relationRaf: 0 });
  assert.deepEqual(accesses, []);
});

test('S10: off hooks leave the token and native envelope untouched; on skips capture and removes only native fields', async () => {
  const selectedInputs = [{ kind: 'browser', selectedByUser: true, browserToolPermission: 'observe' }];
  const prep = hook("if (engineId === 'antigravity' && antigravityLiveDraft(");
  const finish = hook('if (token.antigravityLiveSend === true) omitAntigravityLiveContext(');
  for (const enabled of [false, true]) {
    const engines = [{ id: 'antigravity', runtime: { mcp: { live: { enabled } } } }];
    const token = {}, request = { selectedSources: selectedInputs, browserTransportId: 'transport', executionPolicy: { mode: 'browserBounded' }, contextResolution: {}, contextCapabilities: {}, contextSnapshotIds: [] };
    const before = structuredClone(request);
    if (!enabled) { Object.freeze(token); Object.freeze(request); }
    const { scope, accesses } = offScope({ engineId: 'antigravity', state: { codex: { engines } }, token, chatRequest: request, selectedInputs, submittedDraft: { briefingInputs: [] }, ChatState });
    runInNewContext([body('antigravityLiveDraft'), body('omitAntigravityLiveContext'), prep, finish].join('\n'), scope);
    if (enabled) {
      assert.deepEqual(token, { antigravityLiveSend: true });
      assert.deepEqual(request, { selectedSources: selectedInputs, browserTransportId: 'transport' });
      const captures = await runInNewContext(body('captureThreadInputs') + '\ncaptureThreadInputs({}, selectedInputs, token)', scope);
      assert.equal(captures.length, 0);
    } else {
      assert.deepEqual(token, {});
      assert.deepEqual(request, before);
    }
    assert.deepEqual(accesses, []);
  }
});
