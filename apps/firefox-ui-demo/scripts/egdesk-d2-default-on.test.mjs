// D2: default-on promotion for S11 (EGDESK_PROGRESSIVE_DISCLOSURE), W6 (EGDESK_ZOOM_CONTENT_LANDMARKS),
// and S10 Stage-1 base engine (EGDESK_ENGINE_ANTIGRAVITY) with explicit =off/0/false opt-out,
// strict default-off preservation for S10 Stage-2 (RESUME, MCP, MCP_LIVE) and W7..W16/W18/zoomRailCardClearance,
// and preservation of D1 (W1..W5) default-on flags.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import {
  ANTIGRAVITY_ENGINE_FLAG,
  isAntigravityEngineEnabled,
  isAntigravityResumeEnabled,
  isAntigravityMcpEnabled,
  isAntigravityMcpLiveEnabled,
} from '../helper/antigravity-engine-auth.mjs';
import { ENGINE_IDS, isKnownEngineId, validateEngineAdapter } from '../helper/engine-adapter.mjs';
import { EngineRegistry } from '../helper/engine-registry.mjs';
import { createAntigravityBridgeWiring } from '../helper/antigravity-engine-bridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
const checkSrc = readApp('helper/egdesk-real-engine-check.mjs');

const D2_CAP_DEFAULT_ON_FLAGS = Object.freeze([
  { wave: 'W6', flag: 'EGDESK_ZOOM_CONTENT_LANDMARKS', cap: 'zoomContentLandmarks' },
  { wave: 'S11', flag: 'EGDESK_PROGRESSIVE_DISCLOSURE', cap: 'progressiveDisclosure' },
]);

const D1_CAP_DEFAULT_ON_FLAGS = Object.freeze([
  { wave: 'W1', flag: 'EGDESK_DESK_REVEAL_TRANSITION', cap: 'deskRevealTransition' },
  { wave: 'W2', flag: 'EGDESK_ONTOLOGY_HUMAN_MAP', cap: 'ontologyHumanMap' },
  { wave: 'W3', flag: 'EGDESK_DESK_OBJECT_PHYSICS', cap: 'deskObjectPhysics' },
  { wave: 'W4', flag: 'EGDESK_AGENT_ONSITE_PRESENCE', cap: 'agentOnsitePresence' },
  { wave: 'W5', flag: 'EGDESK_AMBIENT_DESK_CHROME', cap: 'ambientDeskChrome' },
]);

const MUST_STAY_DEFAULT_OFF_CAPS = Object.freeze([
  { wave: 'W7', flag: 'EGDESK_ONTOLOGY_WORLD_LOOP', cap: 'ontologyWorldLoop' },
  { wave: 'W8', flag: 'EGDESK_PLACE_OBJECT_ONTOLOGY', cap: 'placeObjectOntology' },
  { wave: 'W9', flag: 'EGDESK_STATE_TOKEN_UNIFICATION', cap: 'stateTokenUnification' },
  { wave: 'W10', flag: 'EGDESK_CANVAS_ANSWER_BRIEFING', cap: 'canvasAnswerBriefing' },
  { wave: 'W11', flag: 'EGDESK_UNIFIED_DEBUG_DRAWER', cap: 'unifiedDebugDrawer' },
  { wave: 'W12', flag: 'EGDESK_FIRST_RUN_CALM_ONBOARDING', cap: 'firstRunCalmOnboarding' },
  { wave: 'W13', flag: 'EGDESK_CHAT_FIRST_COMPOSER', cap: 'chatFirstComposer' },
  { wave: 'W14', flag: 'EGDESK_FOCUS_VIEW_QUIET_CHROME', cap: 'focusViewQuietChrome' },
  { wave: 'W15', flag: 'EGDESK_ZOOM_TILE_AND_RAIL_CRAFT', cap: 'zoomTileAndRailCraft' },
  { wave: 'W16', flag: 'EGDESK_BOARD_SWITCHER_CALM', cap: 'boardSwitcherCalm' },
  { wave: 'W18', flag: 'EGDESK_ACCENT_ROLE_DISCIPLINE', cap: 'accentRoleDiscipline' },
  { wave: 'W8B', flag: 'EGDESK_ZOOM_RAIL_CARD_CLEARANCE', cap: 'zoomRailCardClearance' },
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
    .find(l => !l.startsWith('//') && l.includes(`process.env.${flag}`) && l.includes(`{ ${cap}: true }`));
  assert.ok(line, `capability line for ${flag} -> ${cap} must exist in codex-bridge-server.mjs`);
  const spread = line.replace(/,$/, '');
  return new Function('process', `${helperDecl}; return { ${spread} };`)({ env });
}

test('D2: W6 (EGDESK_ZOOM_CONTENT_LANDMARKS) and S11 (EGDESK_PROGRESSIVE_DISCLOSURE) default ON and opt out cleanly with =off/0/false', () => {
  for (const { wave, flag, cap } of [...D2_CAP_DEFAULT_ON_FLAGS, ...D1_CAP_DEFAULT_ON_FLAGS]) {
    for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
      const env = onVal === undefined ? {} : { [flag]: onVal };
      assert.deepEqual(evalCapabilitySpread(flag, cap, env), { [cap]: true }, `${wave} ${flag}=${String(onVal)} must enable ${cap}`);
    }
    for (const offVal of ['off', '0', 'false', 'OFF', 'False', 'FALSE', ' off ', ' 0 ', ' false ']) {
      assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: offVal }), {}, `${wave} ${flag}=${offVal} must omit ${cap}`);
    }
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} stays registered in BRIDGE_COMPOSITION`);
    assert.match(checkSrc, new RegExp(`'${flag}'`));
  }
});

test('D2: S10 Stage-1 (EGDESK_ENGINE_ANTIGRAVITY) defaults ON with =off/0/false opt-out while Stage-2 (RESUME, MCP, MCP_LIVE) stays default-off', async () => {
  assert.equal(ANTIGRAVITY_ENGINE_FLAG, 'EGDESK_ENGINE_ANTIGRAVITY');
  assert.deepEqual(ENGINE_IDS, ['codex', 'claude']);
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY'));

  const dummyAdapter = {
    id: 'antigravity',
    describe: () => ({}),
    refresh: async () => ({}),
    capabilities: () => new Set(['stream']),
    ownerKey: () => null,
    isReady: () => false,
    startThread: () => {},
    resumeThread: () => {},
    releaseThread: () => {},
    startTurn: () => {},
    interruptTurn: () => {},
    respond: () => true,
    subscribe: () => () => {},
    dispose: async () => {},
  };

  // Stage-1 enabled by default (unset, '', 'on', '1', 'true')
  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
    const env = onVal === undefined ? {} : { EGDESK_ENGINE_ANTIGRAVITY: onVal };
    assert.equal(isAntigravityEngineEnabled(env), true, `Stage-1 enabled for ${String(onVal)}`);
    assert.equal(isKnownEngineId('antigravity', env), true, `isKnownEngineId true for ${String(onVal)}`);
    assert.doesNotThrow(() => validateEngineAdapter(dummyAdapter, { env }));

    // Stage-2 stays strictly OFF unless explicitly === 'on'
    assert.equal(isAntigravityResumeEnabled(env), false, `RESUME stays off for ${String(onVal)}`);
    assert.equal(isAntigravityMcpEnabled(env), false, `MCP stays off for ${String(onVal)}`);
    assert.equal(isAntigravityMcpLiveEnabled(env), false, `MCP_LIVE stays off for ${String(onVal)}`);
  }

  // Default env wires Antigravity bridge cleanly without spawning real binary
  const defaultReg = new EngineRegistry({ defaultEngineId: 'codex' });
  const defaultWiring = createAntigravityBridgeWiring({
    env: {},
    engineRegistry: defaultReg,
    publicEngines: () => defaultReg.publicEngines(),
    sendJson: () => {},
    probe: async () => ({ installed: false, version: null, versionStatus: 'missing', auth: { status: 'unknown', method: null, label: null, account: null, planType: null }, models: [], checkedAt: Date.now() }),
  });
  assert.ok(defaultWiring, 'default env creates Antigravity bridge wiring');
  assert.equal(defaultReg.has('antigravity'), true);
  await defaultWiring.dispose();

  // Explicit opt-out (=off/0/false) shuts down Stage-1 and cascades to all Stage-2 flags
  for (const offVal of ['off', '0', 'false', 'OFF', 'False', ' off ']) {
    const env = { EGDESK_ENGINE_ANTIGRAVITY: offVal };
    assert.equal(isAntigravityEngineEnabled(env), false, `Stage-1 disabled for ${offVal}`);
    assert.equal(isKnownEngineId('antigravity', env), false, `isKnownEngineId false for ${offVal}`);
    assert.throws(() => validateEngineAdapter(dummyAdapter, { env }), { code: 'INVALID_ENGINE_ADAPTER' });
    assert.equal(isAntigravityResumeEnabled({ ...env, EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }), false);
    assert.equal(isAntigravityMcpEnabled({ ...env, EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), false);
    assert.equal(isAntigravityMcpLiveEnabled({ ...env, EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }), false);

    const offReg = new EngineRegistry({ defaultEngineId: 'codex' });
    const offWiring = createAntigravityBridgeWiring({
      env,
      engineRegistry: offReg,
      publicEngines: () => offReg.publicEngines(),
      sendJson: () => {},
    });
    assert.equal(offWiring, null, `wiring must be null for EGDESK_ENGINE_ANTIGRAVITY=${offVal}`);
    assert.equal(offReg.has('antigravity'), false);
  }

  // Stage-2 flags require explicit === 'on' and stay registered
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'true' }), false);
  assert.equal(isAntigravityResumeEnabled({ EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }), true);
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: '1' }), false);
  assert.equal(isAntigravityMcpEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }), true);
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }), false);
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'true' }), false);
  assert.equal(isAntigravityMcpLiveEnabled({ EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }), true);
  for (const flag of S10_STAGE2_DEFAULT_OFF_FLAGS) {
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} stays registered in BRIDGE_COMPOSITION`);
  }
});

test('D2: W7..W16, W18, and zoomRailCardClearance strictly remain default-off', () => {
  for (const { wave, flag, cap } of MUST_STAY_DEFAULT_OFF_CAPS) {
    assert.deepEqual(evalCapabilitySpread(flag, cap, {}), {}, `${wave} ${flag} must stay default-off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: '1' }), {}, `${wave} ${flag}=1 must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'true' }), {}, `${wave} ${flag}=true must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'off' }), {}, `${wave} ${flag}=off must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'on' }), { [cap]: true }, `${wave} ${flag}=on enables ${cap}`);
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} stays registered in BRIDGE_COMPOSITION`);
  }
});

test('D2: overlay capability gates for W6 and S11 honor default-on and disable cleanly on =off', async () => {
  const SurfaceState = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskSurfaceState.sys.mjs')));

  const defaultCaps = Object.assign(
    {},
    ...D2_CAP_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, {})),
  );
  const optOutCaps = Object.assign(
    {},
    ...D2_CAP_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: 'off' })),
  );

  // W6
  assert.equal(SurfaceState.zoomContentLandmarksEnabled({ capabilities: defaultCaps }), true);
  assert.equal(SurfaceState.zoomContentLandmarksEnabled({ capabilities: optOutCaps }), false);
  // S11
  assert.equal(defaultCaps.progressiveDisclosure === true, true);
  assert.equal(optOutCaps.progressiveDisclosure === true, false);
});
