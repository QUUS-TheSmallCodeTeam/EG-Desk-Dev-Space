import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';

const base = '330d3170', fix = 'b33ae7c5';
const app = new URL('../', import.meta.url);
const js = 'overlay/JS/eg-desk-surface.uc.js';
const ranges = {
  [js]: ['  function unifiedDebugHasHigherOverlay()', '  function unifiedDebugRenderDrawer('],
  'overlay/CSS/eg-desk-surface.uc.css': [':root.egd-unified-debug-drawer #egd-unified-debug-drawer {', '\n}'],
  'overlay/resources/EGDeskAgentOn.sys.mjs': ['  const layoutTopEntries = ', '      // Pass T4c:'],
  'overlay/resources/EGDeskBriefingFlow.sys.mjs': ['    const candidates = [', '\n    ];'],
};
const git = args => execGitSyncCached(args, { cwd: app, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const show = (rev, file) => git(['show', `${rev}:apps/firefox-ui-demo/${file}`]);
const baseJs = (() => {
  try { return show(base, js); } catch (err) {
    if (err.code !== 'EGUARD') throw err;
    return null;
  }
})();
const needsGit = { skip: baseJs === null && 'gate guard blocks git' };
function bounds(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a);
  return [a, b];
}
test('fixed base and implementation: every production byte outside the four gated edits is identical', needsGit, () => {
  const paths = git(['diff', '--name-only', base, fix]).trim().split('\n').filter(p => !p.startsWith('apps/firefox-ui-demo/scripts/'));
  assert.deepEqual(paths.sort(), Object.keys(ranges).map(p => `apps/firefox-ui-demo/${p}`).sort());
  for (const [file, [start, end]] of Object.entries(ranges)) {
    const outside = rev => {
      const source = show(rev, file), [a, b] = bounds(source, start, end);
      return source.slice(0, a) + source.slice(b);
    };
    assert.equal(outside(fix), outside(base), file);
  }
});
function assertDisabled(source) {
  const parts = ['ONSITEPRESENCE', 'CANVASBRIEFING', 'UNIFIEDDEBUGDRAWER'].map(name => {
    const marker = `  // EGD-DESIGN-V9-${name}-JS-`, [a, b] = bounds(source, marker + 'BEGIN', marker + 'END');
    return source.slice(a, b);
  });
  const accesses = [];
  const blocked = new Proxy({}, { get(_, key) { accesses.push(String(key)); throw Error(String(key)); } });
  const run = new Function('window', 'document', 'ChromeUtils', 'AgentOn', 'dots', 'state', parts.join('\n') + `
    const off = { capabilities: { agentOnsitePresence: false, canvasAnswerBriefing: false, unifiedDebugDrawer: false } };
    const flags = [bridgeAgentOnsitePresenceField(off), bridgeCanvasAnswerBriefingField(off), bridgeUnifiedDebugDrawerField(off)];
    return [flags, agentOnsiteKeepBottomEdgeBesideDock(dots) === dots, agentOnsiteRefineEdgeDotLayout(dots),
      openUnifiedDebugDrawer(), unifiedDebugOnGlobalKeydown({ key: 'Escape' }), canvasAnswerBriefingPlaceChips({}, {}, {}, {})];`);
  const dots = Object.freeze([Object.freeze({ side: 'top', type: 'view' })]);
  const root = { classList: { contains: name => { assert.equal(name, AgentOn.AGENT_ONSITE_ROOT_CLASS); return false; } } };
  const doc = new Proxy({ documentElement: root }, { get: (o, k) => k in o ? o[k] : blocked[k] });
  const win = { addEventListener: () => accesses.push('listen'), removeEventListener: () => accesses.push('unlisten') };
  const state = Object.freeze({ codex: Object.freeze({}) });
  assert.deepEqual(run(win, doc, blocked, AgentOn, dots, state), [[{}, {}, {}], true, undefined, false, undefined, null]);
  assert.deepEqual(accesses, []);
}
test('fixed base, implementation and merged revision: disabled layout, drawer and chip hooks have no effects', needsGit, () => {
  for (const source of [baseJs, show(fix, js), show('e3162c70ee9e895771db5efe70547ba84b168635', js)]) assertDisabled(source);
});
test('current runtime: disabled hooks have no effects', () => {
  assertDisabled(readFileSync(new URL(js, app), 'utf8'));
});
