// Z-FLAG-W1 (D4 Wave 1): default-on promotion for 11 zero-API-spend UI/ergonomics/memory/perf flags
// with explicit =off/0/false/no/disabled opt-out across bridge capabilities and backend wiring,
// plus strict default-off preservation for held/opt-in flags.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { decisionGeminiTierEnabled } from '../helper/egdesk-decision-http.mjs';
import { openDeskStore } from '../helper/egdesk-desk-store.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { syncPlaceGraph } from '../helper/egdesk-place-topics-graph.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
const checkSrc = readApp('helper/egdesk-real-engine-check.mjs');
const deskStoreSrc = readApp('helper/egdesk-desk-store.mjs');
const placeGraphSrc = readApp('helper/egdesk-place-topics-graph.mjs');
const RAW_GRAPH = JSON.parse(readApp('overlay/resources/ontology/graph.json'));

const ON_VALUES = Object.freeze([undefined, '', 'on', '1', 'true', 'ON', 'yes']);
const OFF_VALUES = Object.freeze([
  'off', '0', 'false', 'no', 'disabled',
  'OFF', 'False', 'FALSE', ' NO ', 'Disabled', 'DISABLED',
  ' off ', ' 0 ', ' false ', ' disabled ',
]);

const WAVE1_DEFAULT_ON_FLAGS = Object.freeze([
  { group: 'ergonomics', flag: 'EGDESK_REOPEN_CLOSED', cap: 'reopenClosed' },
  { group: 'ergonomics', flag: 'EGDESK_JUMP_BACK', cap: 'jumpBack' },
  { group: 'ergonomics', flag: 'EGDESK_SPAWN_BACK', cap: 'spawnBack' },
  { group: 'ergonomics', flag: 'EGDESK_RECEIPT_CARD_JUMP', cap: 'receiptCardJump' },
  { group: 'ergonomics', flag: 'EGDESK_QUIET_SUGGEST_RETRY', cap: 'quietSuggestRetry' },
  { group: 'ergonomics', flag: 'EGDESK_MULTI_AGENT_CONFLICT', cap: 'multiAgentConflict' },
  { group: 'ergonomics', flag: 'EGDESK_LONG_WAIT_LINE', cap: 'longWaitLine' },
  { group: 'memory', flag: 'EGDESK_MEMORY_USED_MARK', cap: 'memoryUsedMark' },
  { group: 'memory', flag: 'EGDESK_MEMORY_SOURCE_LINK', cap: 'memorySourceLink' },
  { group: 'ontology', flag: 'EGDESK_ONTOLOGY_SINCE', cap: 'ontologySince' },
  { group: 'perf', flag: 'EGDESK_PERF_BOARD_SCALE', cap: 'perfBoardScale' },
]);

const KEPT_DEFAULT_OFF_CAPS = Object.freeze([
  { reason: 'opt-in', flag: 'EGDESK_MEMBRAIN_FACT_SPLIT', cap: 'membrainFactSplit' },
  { reason: 'opt-in', flag: 'EGDESK_RECEIPT_VALUE', cap: 'receiptValue' },
  { reason: 'opt-in', flag: 'EGDESK_PERF_ASYNC_STARTUP_PROBE', cap: 'perfAsyncStartupProbe' },
  { reason: 'wave2-hold', flag: 'EGDESK_BOARD_SWITCHER_CALM', cap: 'boardSwitcherCalm' },
  { reason: 'wave2-hold', flag: 'EGDESK_ZOOM_RAIL_CARD_CLEARANCE', cap: 'zoomRailCardClearance' },
  { reason: 'wave2-hold', flag: 'EGDESK_FIRST_RUN_CALM_ONBOARDING', cap: 'firstRunCalmOnboarding' },
  { reason: 'wave2-hold', flag: 'EGDESK_CHAT_FIRST_COMPOSER', cap: 'chatFirstComposer' },
]);

function evalCapabilitySpread(flag, cap, env) {
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'codex-bridge-server.mjs must define isDefaultOnFlag');
  const line = bridgeSrc
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('...(') && l.includes(`process.env.${flag}`) && l.includes(`{ ${cap}: true }`));
  assert.ok(line, `capability spread for ${flag} -> ${cap} must exist`);
  return new Function('process', `${helperDecl}; return { ${line.replace(/,$/, '')} };`)({ env });
}

test('Z-FLAG-W1: all 11 promoted flags default ON and opt out cleanly with =off/0/false/no/disabled', () => {
  for (const { group, flag, cap } of WAVE1_DEFAULT_ON_FLAGS) {
    for (const onVal of ON_VALUES) {
      const env = onVal === undefined ? {} : { [flag]: onVal };
      assert.deepEqual(
        evalCapabilitySpread(flag, cap, env),
        { [cap]: true },
        `${group} ${flag}=${String(onVal)} must enable ${cap}`,
      );
    }
    for (const offVal of OFF_VALUES) {
      const caps = evalCapabilitySpread(flag, cap, { [flag]: offVal });
      assert.deepEqual(caps, {}, `${group} ${flag}=${offVal} must omit ${cap}`);
      assert.equal(Object.hasOwn(caps, cap), false, `${flag}=${offVal} leaves ${cap} absent`);
    }
    assert.ok(
      BRIDGE_COMPOSITION.notReproduced.flags.includes(flag),
      `${flag} stays registered in BRIDGE_COMPOSITION.notReproduced.flags`,
    );
    assert.match(checkSrc, new RegExp(`'${flag}'`));
  }
});

test('Z-FLAG-W1: multi-site backend wiring for EGDESK_MEMORY_SOURCE_LINK and EGDESK_PERF_BOARD_SCALE honors default-on and opt-out', (t) => {
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'isDefaultOnFlag declaration must exist');

  // EGDESK_MEMORY_SOURCE_LINK: route option sourceLink + capability spread
  assert.match(bridgeSrc, /sourceLink:\s*\(\)\s*=>\s*isDefaultOnFlag\(process\.env\.EGDESK_MEMORY_SOURCE_LINK\)/);
  assert.equal(
    bridgeSrc.split('EGDESK_MEMORY_SOURCE_LINK').length - 1,
    3,
    'comment + route option + capability spread',
  );
  const evalSourceLink = env => new Function(
    'process',
    `${helperDecl}; return isDefaultOnFlag(process.env.EGDESK_MEMORY_SOURCE_LINK);`,
  )({ env });
  for (const onVal of ON_VALUES) {
    assert.equal(evalSourceLink(onVal === undefined ? {} : { EGDESK_MEMORY_SOURCE_LINK: onVal }), true);
  }
  for (const offVal of OFF_VALUES) {
    assert.equal(evalSourceLink({ EGDESK_MEMORY_SOURCE_LINK: offVal }), false);
  }

  // EGDESK_PERF_BOARD_SCALE: all 3 codex-bridge-server.mjs sites use isDefaultOnFlag
  const bridgePerfMatches = bridgeSrc.match(/isDefaultOnFlag\(process\.env\.EGDESK_PERF_BOARD_SCALE\)/g) || [];
  assert.equal(bridgePerfMatches.length, 3, 'syncPlaceGraphSoon + startup syncPlaceGraph + capability spread');
  assert.doesNotMatch(
    bridgeSrc,
    /process\.env\.EGDESK_PERF_BOARD_SCALE\s*===\s*'on'/,
    'no stale === "on" check for EGDESK_PERF_BOARD_SCALE in codex-bridge-server.mjs',
  );

  // Runtime parity for egdesk-desk-store.mjs and egdesk-place-topics-graph.mjs under unset (default-on) and =off/disabled
  assert.doesNotMatch(deskStoreSrc, /process\.env\.EGDESK_PERF_BOARD_SCALE\s*===\s*'on'/);
  assert.doesNotMatch(placeGraphSrc, /process\.env\.EGDESK_PERF_BOARD_SCALE\s*===\s*'on'/);

  const dir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-w1-perf-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const prev = process.env.EGDESK_PERF_BOARD_SCALE;
  try {
    delete process.env.EGDESK_PERF_BOARD_SCALE;
    const deskDefault = openDeskStore({ dataDir: path.join(dir, 'desk-def'), ownerScope: 'w1-v1', utcOffsetMinutes: 0 });
    const ontoDefault = openOntologyStore({ dbPath: path.join(dir, 'onto-def.sqlite') });
    t.after(() => { deskDefault.close(); ontoDefault.close(); });
    ontoDefault.importGraph(RAW_GRAPH);
    deskDefault.saveBoard('b-w1', {
      expectedRevision: null,
      title: 'Wave 1 Board',
      body: { version: 1, agenda: { id: 'b-w1', title: 'Wave 1 Board' }, cards: [], shapes: [] },
    });
    const listDefault = deskDefault.listBoards();
    assert.equal(listDefault.boards.length, 1);
    const syncDefault = syncPlaceGraph({ ontology: ontoDefault, desk: deskDefault });
    assert.equal(typeof syncDefault?.changed, 'number');

    for (const offVal of ['off', '0', 'false', 'no', 'disabled']) {
      process.env.EGDESK_PERF_BOARD_SCALE = offVal;
      const deskOff = openDeskStore({ dataDir: path.join(dir, `desk-${offVal}`), ownerScope: 'w1-v1', utcOffsetMinutes: 0 });
      t.after(() => { deskOff.close(); });
      deskOff.saveBoard('b-w1', {
        expectedRevision: null,
        title: 'Wave 1 Board',
        body: { version: 1, agenda: { id: 'b-w1', title: 'Wave 1 Board' }, cards: [], shapes: [] },
      });
      assert.equal(deskOff.listBoards().boards.length, 1, `openDeskStore works cleanly with EGDESK_PERF_BOARD_SCALE=${offVal}`);
      const syncOff = syncPlaceGraph({ ontology: ontoDefault, desk: deskDefault });
      assert.equal(typeof syncOff?.changed, 'number', `syncPlaceGraph works cleanly with EGDESK_PERF_BOARD_SCALE=${offVal}`);
    }
  } finally {
    if (prev === undefined) delete process.env.EGDESK_PERF_BOARD_SCALE;
    else process.env.EGDESK_PERF_BOARD_SCALE = prev;
  }
});

test('Z-FLAG-W1: overlay capability gates honor default-on and disable cleanly on explicit opt-out', async () => {
  const ReceiptCardJump = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskReceiptCardJump.sys.mjs')));
  const QuietSuggestRetry = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskQuietSuggestRetry.sys.mjs')));
  const MultiAgentConflict = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskMultiAgentConflict.sys.mjs')));
  const MemoryUsed = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskMemoryUsed.sys.mjs')));

  const defaultCaps = Object.assign(
    {},
    ...WAVE1_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, {})),
  );
  const offCaps = Object.assign(
    {},
    ...WAVE1_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: 'off' })),
  );
  const disabledCaps = Object.assign(
    {},
    ...WAVE1_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: 'disabled' })),
  );

  assert.equal(ReceiptCardJump.receiptCardJumpEnabled({ capabilities: defaultCaps }), true);
  assert.equal(ReceiptCardJump.receiptCardJumpEnabled({ capabilities: offCaps }), false);
  assert.equal(ReceiptCardJump.receiptCardJumpEnabled({ capabilities: disabledCaps }), false);

  assert.equal(QuietSuggestRetry.quietSuggestRetryEnabled({ capabilities: defaultCaps }), true);
  assert.equal(QuietSuggestRetry.quietSuggestRetryEnabled({ capabilities: offCaps }), false);
  assert.equal(QuietSuggestRetry.quietSuggestRetryEnabled({ capabilities: disabledCaps }), false);

  assert.equal(MultiAgentConflict.multiAgentConflictEnabled({ capabilities: defaultCaps }), true);
  assert.equal(MultiAgentConflict.multiAgentConflictEnabled({ capabilities: offCaps }), false);
  assert.equal(MultiAgentConflict.multiAgentConflictEnabled({ capabilities: disabledCaps }), false);

  assert.equal(MemoryUsed.memoryUsedEnabled({ capabilities: defaultCaps }), true);
  assert.equal(MemoryUsed.memoryUsedEnabled({ capabilities: offCaps }), false);
  assert.equal(MemoryUsed.memoryUsedEnabled({ capabilities: disabledCaps }), false);
});

test('Z-FLAG-W1 boundary: opt-in and Wave 2 held flags stay strictly default-off', () => {
  for (const { reason, flag, cap } of KEPT_DEFAULT_OFF_CAPS) {
    assert.deepEqual(evalCapabilitySpread(flag, cap, {}), {}, `${reason} ${flag} must stay default-off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: '1' }), {}, `${reason} ${flag}=1 must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'true' }), {}, `${reason} ${flag}=true must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'on' }), { [cap]: true }, `${reason} ${flag}=on enables ${cap}`);
  }

  // EGDESK_DECISION_GEMINI_TIER stays strictly opt-in (fail-closed single-slot compatibility)
  assert.equal(decisionGeminiTierEnabled({}), false);
  assert.equal(decisionGeminiTierEnabled({ EGDESK_DECISION_GEMINI_TIER: '1' }), false);
  assert.equal(decisionGeminiTierEnabled({ EGDESK_DECISION_GEMINI_TIER: 'true' }), false);
  assert.equal(decisionGeminiTierEnabled({ EGDESK_DECISION_GEMINI_TIER: 'on' }), true);

  // EGDESK_ONTOLOGY_LOG_LINK stays strictly opt-in (gated with EGDESK_ONTOLOGY_WINDOW_LOG)
  assert.match(
    bridgeSrc,
    /\.\.\.\(process\.env\.EGDESK_ONTOLOGY_LOG_LINK === 'on' && process\.env\.EGDESK_ONTOLOGY_WINDOW_LOG === 'on' \? \{ ontologyLogLink: true \} : \{\}\),/,
  );

  // EGDESK_PERF_FAST_BRIDGE_BOOT stays strictly opt-in
  assert.match(bridgeSrc, /if \(process\.env\.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on'\) await waitForBridgeBuild\(bridgeBuild\)/);
});
