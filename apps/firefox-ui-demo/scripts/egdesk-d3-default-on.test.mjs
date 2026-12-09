// D3: default-on promotion for W9 (EGDESK_STATE_TOKEN_UNIFICATION),
// W10 (EGDESK_CANVAS_ANSWER_BRIEFING), W14 (EGDESK_FOCUS_VIEW_QUIET_CHROME),
// and W15 (EGDESK_ZOOM_TILE_AND_RAIL_CRAFT) with explicit =off/0/false opt-out,
// preservation of D1 (W1..W5) and D2 (W6, S11, S10 Stage-1) default-on flags,
// and strict default-off preservation for W7, W8, W11/W17, W12, W13, W16,
// zoomRailCardClearance, remaining perf/membrain flags, and S10 Stage-2 (RESUME, MCP, MCP_LIVE)
// (W18 promoted in Z-DESIGN-B4).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import {
  isAntigravityEngineEnabled,
  isAntigravityResumeEnabled,
  isAntigravityMcpEnabled,
  isAntigravityMcpLiveEnabled,
} from '../helper/antigravity-engine-auth.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
const checkSrc = readApp('helper/egdesk-real-engine-check.mjs');

const D3_CAP_DEFAULT_ON_FLAGS = Object.freeze([
  { wave: 'W9', flag: 'EGDESK_STATE_TOKEN_UNIFICATION', cap: 'stateTokenUnification' },
  { wave: 'W10', flag: 'EGDESK_CANVAS_ANSWER_BRIEFING', cap: 'canvasAnswerBriefing' },
  { wave: 'W14', flag: 'EGDESK_FOCUS_VIEW_QUIET_CHROME', cap: 'focusViewQuietChrome' },
  { wave: 'W15', flag: 'EGDESK_ZOOM_TILE_AND_RAIL_CRAFT', cap: 'zoomTileAndRailCraft' },
]);

const PRIOR_DEFAULT_ON_CAPS = Object.freeze([
  { wave: 'E7A', flag: 'EGDESK_DESK_AUTOSAVE_413_NOTICE', cap: 'deskAutosaveNotice' },
  { wave: 'PERFE', flag: 'EGDESK_PERF_ZOOM_COMPOSITE', cap: 'perfZoomComposite' },
  { wave: 'PERFF', flag: 'EGDESK_PERF_CAMERA_BATCH', cap: 'perfCameraBatch' },
  { wave: 'PERFG', flag: 'EGDESK_PERF_DRAWER_REUSE', cap: 'perfDrawerReuse' },
  { wave: 'PERFA', flag: 'EGDESK_IDLE_QUIET_POLLING', cap: 'idleQuietPolling' },
  { wave: 'W1', flag: 'EGDESK_DESK_REVEAL_TRANSITION', cap: 'deskRevealTransition' },
  { wave: 'W2', flag: 'EGDESK_ONTOLOGY_HUMAN_MAP', cap: 'ontologyHumanMap' },
  { wave: 'W3', flag: 'EGDESK_DESK_OBJECT_PHYSICS', cap: 'deskObjectPhysics' },
  { wave: 'W4', flag: 'EGDESK_AGENT_ONSITE_PRESENCE', cap: 'agentOnsitePresence' },
  { wave: 'W5', flag: 'EGDESK_AMBIENT_DESK_CHROME', cap: 'ambientDeskChrome' },
  { wave: 'W6', flag: 'EGDESK_ZOOM_CONTENT_LANDMARKS', cap: 'zoomContentLandmarks' },
  { wave: 'S11', flag: 'EGDESK_PROGRESSIVE_DISCLOSURE', cap: 'progressiveDisclosure' },
  { wave: 'B4-ICON', flag: 'EGDESK_BOARD_OPEN_ICON', cap: 'boardOpenIcon' },
  { wave: 'B4-TYPE', flag: 'EGDESK_TYPE_SCALE_INTEGER', cap: 'typeScaleInteger' },
  { wave: 'B4-CALM', flag: 'EGDESK_CALM_CONTENT_SURFACE', cap: 'calmContentSurface' },
  { wave: 'W18', flag: 'EGDESK_ACCENT_ROLE_DISCIPLINE', cap: 'accentRoleDiscipline' },
  { wave: 'V3-CH1', flag: 'EGDESK_CHAT_HEADER_SINGLE_LINE', cap: 'chatHeaderSingleLine' },
  { wave: 'V4-MENUVIEW', flag: 'EGDESK_MENU_IN_VIEW', cap: 'menuInView' },
  { wave: 'W1-REOPEN', flag: 'EGDESK_REOPEN_CLOSED', cap: 'reopenClosed' },
  { wave: 'W1-JUMPBACK', flag: 'EGDESK_JUMP_BACK', cap: 'jumpBack' },
  { wave: 'W1-SPAWNBACK', flag: 'EGDESK_SPAWN_BACK', cap: 'spawnBack' },
  { wave: 'W1-RCPTJUMP', flag: 'EGDESK_RECEIPT_CARD_JUMP', cap: 'receiptCardJump' },
  { wave: 'W1-QUIETRETRY', flag: 'EGDESK_QUIET_SUGGEST_RETRY', cap: 'quietSuggestRetry' },
  { wave: 'W1-CONFLICT', flag: 'EGDESK_MULTI_AGENT_CONFLICT', cap: 'multiAgentConflict' },
  { wave: 'W1-LONGWAIT', flag: 'EGDESK_LONG_WAIT_LINE', cap: 'longWaitLine' },
  { wave: 'W1-MEMUSED', flag: 'EGDESK_MEMORY_USED_MARK', cap: 'memoryUsedMark' },
  { wave: 'W1-MEMSOURCE', flag: 'EGDESK_MEMORY_SOURCE_LINK', cap: 'memorySourceLink' },
  { wave: 'W1-ONTOSINCE', flag: 'EGDESK_ONTOLOGY_SINCE', cap: 'ontologySince' },
  { wave: 'E7B', flag: 'EGDESK_PERF_BOARD_SCALE', cap: 'perfBoardScale' },
  { wave: 'W12', flag: 'EGDESK_FIRST_RUN_CALM_ONBOARDING', cap: 'firstRunCalmOnboarding' },
  { wave: 'W13', flag: 'EGDESK_CHAT_FIRST_COMPOSER', cap: 'chatFirstComposer' },
  { wave: 'W16', flag: 'EGDESK_BOARD_SWITCHER_CALM', cap: 'boardSwitcherCalm' },
  { wave: 'W8B', flag: 'EGDESK_ZOOM_RAIL_CARD_CLEARANCE', cap: 'zoomRailCardClearance' },
  { wave: 'W7', flag: 'EGDESK_ONTOLOGY_WORLD_LOOP', cap: 'ontologyWorldLoop' },
  { wave: 'W11/W17', flag: 'EGDESK_UNIFIED_DEBUG_DRAWER', cap: 'unifiedDebugDrawer' },
  { wave: 'L127', flag: 'EGDESK_BOARD_CHAT_RESTORE', cap: 'boardChatRestore' },
]);

const MUST_STAY_DEFAULT_OFF_CAPS = Object.freeze([
  { wave: 'W8', flag: 'EGDESK_PLACE_OBJECT_ONTOLOGY', cap: 'placeObjectOntology' },
  { wave: 'W10B', flag: 'EGDESK_MEMBRAIN_FACT_SPLIT', cap: 'membrainFactSplit' },
  { wave: 'E5B', flag: 'EGDESK_PERF_ASYNC_STARTUP_PROBE', cap: 'perfAsyncStartupProbe' },
]);

const S10_STAGE2_DEFAULT_OFF_FLAGS = Object.freeze([
  'EGDESK_ENGINE_ANTIGRAVITY_RESUME',
  'EGDESK_ENGINE_ANTIGRAVITY_MCP',
  'EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE',
]);

function evalCapabilitySpread(flag, cap, env) {
  const helperDecl = bridgeSrc.match(/const isDefaultOnFlag\s*=\s*[^\n]+/)?.[0];
  assert.ok(helperDecl, 'isDefaultOnFlag declaration must exist');
  const line = bridgeSrc
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('...(') && l.includes(`process.env.${flag}`) && l.includes(`{ ${cap}: true }`));
  assert.ok(line, `capability line for ${flag} -> ${cap} must exist in codex-bridge-server.mjs`);
  const spread = line.replace(/,$/, '');
  return new Function('process', `${helperDecl}; return { ${spread} };`)({ env });
}

test('D3: W9, W10, W14, W15 default ON and opt out cleanly with =off/0/false while D1/D2 defaults remain intact', () => {
  for (const { wave, flag, cap } of [...D3_CAP_DEFAULT_ON_FLAGS, ...PRIOR_DEFAULT_ON_CAPS]) {
    for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
      const env = onVal === undefined ? {} : { [flag]: onVal };
      assert.deepEqual(
        evalCapabilitySpread(flag, cap, env),
        { [cap]: true },
        `${wave} ${flag}=${String(onVal)} must enable ${cap}`,
      );
    }
    for (const offVal of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', 'FALSE', ' NO ', 'Disabled', ' off ', ' 0 ', ' false ', ' disabled ']) {
      assert.deepEqual(
        evalCapabilitySpread(flag, cap, { [flag]: offVal }),
        {},
        `${wave} ${flag}=${offVal} must omit ${cap}`,
      );
    }
    assert.ok(
      BRIDGE_COMPOSITION.notReproduced.flags.includes(flag),
      `${flag} stays registered in BRIDGE_COMPOSITION`,
    );
    assert.match(checkSrc, new RegExp(`'${flag}'`));
  }

  // S10 Stage-1 (D2) remains default ON with =off/0/false/no/disabled opt-out
  assert.equal(isAntigravityEngineEnabled({}), true);
  for (const offVal of ['off', '0', 'false', 'no', 'disabled', ' NO ', 'Disabled']) {
    assert.equal(isAntigravityEngineEnabled({ EGDESK_ENGINE_ANTIGRAVITY: offVal }), false, `S10 Stage-1 disabled for ${offVal}`);
  }
});

test('D3+B4 boundary: W7, W8, W11/W17, W12, W13, W16, zoomRailCardClearance, remaining perf/membrain flags, and S10 Stage-2 strictly remain default-off', () => {
  for (const { wave, flag, cap } of MUST_STAY_DEFAULT_OFF_CAPS) {
    assert.deepEqual(evalCapabilitySpread(flag, cap, {}), {}, `${wave} ${flag} must stay default-off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: '1' }), {}, `${wave} ${flag}=1 must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'true' }), {}, `${wave} ${flag}=true must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'off' }), {}, `${wave} ${flag}=off must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'on' }), { [cap]: true }, `${wave} ${flag}=on enables ${cap}`);
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} stays registered in BRIDGE_COMPOSITION`);
  }

  // W17 shares W11 flag (EGDESK_UNIFIED_DEBUG_DRAWER) and adds no separate W17 flag
  assert.equal(
    BRIDGE_COMPOSITION.notReproduced.flags.some(f => /DEBUG_ENTRY|ENTRY_UNIFY|W17/i.test(f)),
    false,
    'W17 has no separate flag outside EGDESK_UNIFIED_DEBUG_DRAWER',
  );

  // S10 Stage-2 stays strictly default-off (explicit === 'on' only)
  assert.equal(isAntigravityResumeEnabled({}), false);
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'true' }), false);
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }), true);
  assert.equal(isAntigravityMcpEnabled({}), false);
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: '1' }), false);
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), true);
  assert.equal(isAntigravityMcpLiveEnabled({}), false);
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }), false);
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'true' }), false);
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }), true);
  for (const flag of S10_STAGE2_DEFAULT_OFF_FLAGS) {
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} stays registered in BRIDGE_COMPOSITION`);
  }
});

test('D3: overlay capability gates for W9, W10, W14, W15 honor default-on and disable cleanly on =off/0/false', async () => {
  const BriefingFlow = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskBriefingFlow.sys.mjs')));
  const SurfaceState = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskSurfaceState.sys.mjs')));
  const ZoomTileRailCraft = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskZoomTileRailCraft.sys.mjs')));

  const defaultCaps = Object.assign(
    {},
    ...D3_CAP_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, {})),
  );
  const optOutCapsOff = Object.assign(
    {},
    ...D3_CAP_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: 'off' })),
  );
  const optOutCapsZero = Object.assign(
    {},
    ...D3_CAP_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: '0' })),
  );
  const optOutCapsFalse = Object.assign(
    {},
    ...D3_CAP_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: 'false' })),
  );

  // W9
  assert.equal(defaultCaps.stateTokenUnification === true, true);
  assert.equal(optOutCapsOff.stateTokenUnification === true, false);
  assert.equal(optOutCapsZero.stateTokenUnification === true, false);
  assert.equal(optOutCapsFalse.stateTokenUnification === true, false);

  // W10
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({ capabilities: defaultCaps }), true);
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({ capabilities: optOutCapsOff }), false);
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({ capabilities: optOutCapsZero }), false);
  assert.equal(BriefingFlow.canvasAnswerBriefingEnabled({ capabilities: optOutCapsFalse }), false);

  // W14
  assert.equal(SurfaceState.focusViewQuietChromeEnabled({ capabilities: defaultCaps }), true);
  assert.equal(SurfaceState.focusViewQuietChromeEnabled({ capabilities: optOutCapsOff }), false);
  assert.equal(SurfaceState.focusViewQuietChromeEnabled({ capabilities: optOutCapsZero }), false);
  assert.equal(SurfaceState.focusViewQuietChromeEnabled({ capabilities: optOutCapsFalse }), false);

  // W15
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({ capabilities: defaultCaps }), true);
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({ capabilities: optOutCapsOff }), false);
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({ capabilities: optOutCapsZero }), false);
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({ capabilities: optOutCapsFalse }), false);
});
