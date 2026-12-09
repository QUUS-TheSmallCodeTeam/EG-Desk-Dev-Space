// Z-FLAG-W2 (D4 Wave 2): default-on promotion for 4 visually verified UX flags
// (W16 EGDESK_BOARD_SWITCHER_CALM, EGDESK_ZOOM_RAIL_CARD_CLEARANCE,
// W12 EGDESK_FIRST_RUN_CALM_ONBOARDING, W13 EGDESK_CHAT_FIRST_COMPOSER)
// with explicit =off/0/false/no/disabled opt-out and strict opt-in boundary preservation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
const checkSrc = readApp('helper/egdesk-real-engine-check.mjs');

const ON_VALUES = Object.freeze([undefined, '', 'on', '1', 'true', 'ON', 'yes']);
const OFF_VALUES = Object.freeze([
  'off', '0', 'false', 'no', 'disabled',
  'OFF', 'False', 'FALSE', ' NO ', 'Disabled', 'DISABLED',
  ' off ', ' 0 ', ' false ', ' disabled ',
]);

const WAVE2_DEFAULT_ON_FLAGS = Object.freeze([
  { wave: 'W16', flag: 'EGDESK_BOARD_SWITCHER_CALM', cap: 'boardSwitcherCalm' },
  { wave: 'W8B', flag: 'EGDESK_ZOOM_RAIL_CARD_CLEARANCE', cap: 'zoomRailCardClearance' },
  { wave: 'W12', flag: 'EGDESK_FIRST_RUN_CALM_ONBOARDING', cap: 'firstRunCalmOnboarding' },
  { wave: 'W13', flag: 'EGDESK_CHAT_FIRST_COMPOSER', cap: 'chatFirstComposer' },
]);

const REMAINING_OPT_IN_CAPS = Object.freeze([
  { wave: 'W7', flag: 'EGDESK_ONTOLOGY_WORLD_LOOP', cap: 'ontologyWorldLoop' },
  { wave: 'W8', flag: 'EGDESK_PLACE_OBJECT_ONTOLOGY', cap: 'placeObjectOntology' },
  { wave: 'W11', flag: 'EGDESK_UNIFIED_DEBUG_DRAWER', cap: 'unifiedDebugDrawer' },
  { wave: 'W10B', flag: 'EGDESK_MEMBRAIN_FACT_SPLIT', cap: 'membrainFactSplit' },
  { wave: 'RCPTV', flag: 'EGDESK_RECEIPT_VALUE', cap: 'receiptValue' },
  { wave: 'E5B', flag: 'EGDESK_PERF_ASYNC_STARTUP_PROBE', cap: 'perfAsyncStartupProbe' },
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

test('Z-FLAG-W2: all 4 visually verified UX flags default ON and opt out cleanly with =off/0/false/no/disabled', () => {
  for (const { wave, flag, cap } of WAVE2_DEFAULT_ON_FLAGS) {
    for (const onVal of ON_VALUES) {
      const env = onVal === undefined ? {} : { [flag]: onVal };
      assert.deepEqual(
        evalCapabilitySpread(flag, cap, env),
        { [cap]: true },
        `${wave} ${flag}=${String(onVal)} must enable ${cap}`,
      );
    }
    for (const offVal of OFF_VALUES) {
      const caps = evalCapabilitySpread(flag, cap, { [flag]: offVal });
      assert.deepEqual(caps, {}, `${wave} ${flag}=${offVal} must omit ${cap}`);
      assert.equal(Object.hasOwn(caps, cap), false, `${flag}=${offVal} leaves ${cap} absent`);
    }
    assert.ok(
      BRIDGE_COMPOSITION.notReproduced.flags.includes(flag),
      `${flag} stays registered in BRIDGE_COMPOSITION.notReproduced.flags`,
    );
    assert.match(checkSrc, new RegExp(`'${flag}'`));
  }
});

test('Z-FLAG-W2: overlay capability gates for W12, W13, W16, and zoomRailCardClearance honor default-on and explicit opt-out', async () => {
  const SurfaceState = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskSurfaceState.sys.mjs')));
  const ChatFirstComposer = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskChatFirstComposer.sys.mjs')));
  const FirstRun = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskFirstRun.sys.mjs')));

  const defaultCaps = Object.assign(
    {},
    ...WAVE2_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, {})),
  );
  const offCaps = Object.assign(
    {},
    ...WAVE2_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: 'off' })),
  );
  const disabledCaps = Object.assign(
    {},
    ...WAVE2_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: 'disabled' })),
  );

  // W16
  assert.equal(defaultCaps.boardSwitcherCalm === true, true);
  assert.equal(offCaps.boardSwitcherCalm === true, false);
  assert.equal(disabledCaps.boardSwitcherCalm === true, false);

  // Zoom-out left rail card clearance
  assert.equal(SurfaceState.zoomRailCardClearanceEnabled({ capabilities: defaultCaps }), true);
  assert.equal(SurfaceState.zoomRailCardClearanceEnabled({ capabilities: offCaps }), false);
  assert.equal(SurfaceState.zoomRailCardClearanceEnabled({ capabilities: disabledCaps }), false);

  // W12
  assert.equal(FirstRun.firstRunCalmOnboardingEnabled({ capabilities: defaultCaps }), true);
  assert.equal(FirstRun.firstRunCalmOnboardingEnabled({ capabilities: offCaps }), false);
  assert.equal(FirstRun.firstRunCalmOnboardingEnabled({ capabilities: disabledCaps }), false);

  // W13
  assert.equal(ChatFirstComposer.chatFirstComposerEnabled({ capabilities: defaultCaps }), true);
  assert.equal(ChatFirstComposer.chatFirstComposerEnabled({ capabilities: offCaps }), false);
  assert.equal(ChatFirstComposer.chatFirstComposerEnabled({ capabilities: disabledCaps }), false);
});

test('Z-FLAG-W2 boundary: remaining opt-in flags stay strictly default-off', () => {
  for (const { wave, flag, cap } of REMAINING_OPT_IN_CAPS) {
    assert.deepEqual(evalCapabilitySpread(flag, cap, {}), {}, `${wave} ${flag} must stay default-off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: '1' }), {}, `${wave} ${flag}=1 must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'true' }), {}, `${wave} ${flag}=true must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'on' }), { [cap]: true }, `${wave} ${flag}=on enables ${cap}`);
  }
});
