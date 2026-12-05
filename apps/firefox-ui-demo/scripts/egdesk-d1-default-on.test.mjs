// D1: default-on promotion for W1..W5 (EGDESK_DESK_REVEAL_TRANSITION, EGDESK_ONTOLOGY_HUMAN_MAP,
// EGDESK_DESK_OBJECT_PHYSICS, EGDESK_AGENT_ONSITE_PRESENCE, EGDESK_AMBIENT_DESK_CHROME) with
// explicit =off/0/false opt-out, W2 mapV2 coupling verification, and strict default-off preservation
// for W6, S11, S10 (Antigravity), and W7..W16.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { createOntologyHttpHandler } from '../helper/egdesk-ontology-http.mjs';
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

const D1_DEFAULT_ON_FLAGS = Object.freeze([
  { wave: 'W1', flag: 'EGDESK_DESK_REVEAL_TRANSITION', cap: 'deskRevealTransition' },
  { wave: 'W2', flag: 'EGDESK_ONTOLOGY_HUMAN_MAP', cap: 'ontologyHumanMap' },
  { wave: 'W3', flag: 'EGDESK_DESK_OBJECT_PHYSICS', cap: 'deskObjectPhysics' },
  { wave: 'W4', flag: 'EGDESK_AGENT_ONSITE_PRESENCE', cap: 'agentOnsitePresence' },
  { wave: 'W5', flag: 'EGDESK_AMBIENT_DESK_CHROME', cap: 'ambientDeskChrome' },
]);

const MUST_STAY_DEFAULT_OFF_CAPS = Object.freeze([
  { wave: 'W6', flag: 'EGDESK_ZOOM_CONTENT_LANDMARKS', cap: 'zoomContentLandmarks' },
  { wave: 'S11', flag: 'EGDESK_PROGRESSIVE_DISCLOSURE', cap: 'progressiveDisclosure' },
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
]);

const S10_DEFAULT_OFF_FLAGS = Object.freeze([
  'EGDESK_ENGINE_ANTIGRAVITY',
  'EGDESK_ENGINE_ANTIGRAVITY_RESUME',
  'EGDESK_ENGINE_ANTIGRAVITY_MCP',
  'EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE',
]);

function extractDefaultOnHelper() {
  const m = bridgeSrc.match(/const isDefaultOnFlag\s*=\s*[^\n]+/);
  assert.ok(m, 'codex-bridge-server.mjs must define isDefaultOnFlag');
  return new Function(`${m[0]}; return isDefaultOnFlag;`)();
}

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

test('D1: W1..W5 flags are enabled by default and immediately disabled by =off, =0, or =false', () => {
  const isDefaultOnFlag = extractDefaultOnHelper();

  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON', 'yes']) {
    assert.equal(isDefaultOnFlag(onVal), true, `expected ON for ${String(onVal)}`);
  }
  for (const offVal of ['off', '0', 'false', 'OFF', 'False', 'FALSE', ' off ', ' 0 ', ' false ']) {
    assert.equal(isDefaultOnFlag(offVal), false, `expected OFF for ${String(offVal)}`);
  }

  for (const { wave, flag, cap } of D1_DEFAULT_ON_FLAGS) {
    // Unset (default) -> enabled
    assert.deepEqual(evalCapabilitySpread(flag, cap, {}), { [cap]: true }, `${wave} default env must enable ${cap}`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'on' }), { [cap]: true }, `${wave} =on must enable ${cap}`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: '1' }), { [cap]: true }, `${wave} =1 must enable ${cap}`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'true' }), { [cap]: true }, `${wave} =true must enable ${cap}`);

    // Explicit opt-out -> capability key omitted
    for (const offVal of ['off', '0', 'false', 'OFF', 'False']) {
      assert.deepEqual(
        evalCapabilitySpread(flag, cap, { [flag]: offVal }),
        {},
        `${wave} ${flag}=${offVal} must omit ${cap}`,
      );
    }
  }
});

test('D1/W2: mapV2 coupling is on by default with W2, and both W2 and mapV2 turn off when EGDESK_ONTOLOGY_HUMAN_MAP=off/0/false', async () => {
  const match = bridgeSrc.match(/mapV2:\s*(\(\)\s*=>[\s\S]*?)(?:,\s*\n|\s*\}\))/);
  assert.ok(match, 'mapV2 option must exist on createOntologyHttpHandler');
  const evalMapV2 = env => new Function('process', `return (${match[1]})()`)({ env });

  const baseGraph = { schemaVersion: 3, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
  const testToken = 'd'.repeat(64);
  const queryGraph = async env => {
    let reply = null;
    const res = {
      setHeader() {},
      writeHead(status) { reply = { status }; },
      end(chunk) { reply.data = JSON.parse(String(chunk || '{}')); },
    };
    const handler = createOntologyHttpHandler({
      binding: () => ({ profileId: 'p-d1', token: testToken }),
      store: async () => ({ readGraph: () => ({ ...baseGraph }), status: () => ({ initialized: true }), integrity: () => ({ ok: true }) }),
      runtime: { ok: true, available: true },
      port: 39998,
      mapV2: () => evalMapV2(env),
    });
    const req = {
      method: 'GET',
      url: '/ontology/graph',
      headers: {
        host: '127.0.0.1:39998',
        'x-egdesk-ontology-profile': 'p-d1',
        'x-egdesk-ontology-token': testToken,
      },
      socket: { remoteAddress: '127.0.0.1' },
    };
    const handled = await handler(req, res, new URL('http://127.0.0.1:39998/ontology/graph'));
    assert.equal(handled, true);
    return reply;
  };

  // Default env: both ontologyHumanMap capability and /ontology/graph mapV2 are ON
  assert.deepEqual(evalCapabilitySpread('EGDESK_ONTOLOGY_HUMAN_MAP', 'ontologyHumanMap', {}), { ontologyHumanMap: true });
  const defaultGraph = await queryGraph({});
  assert.equal(defaultGraph.status, 200);
  assert.equal(defaultGraph.data.mapV2, true);

  // Explicit W2 opt-out (=off, =0, =false): BOTH ontologyHumanMap capability AND mapV2 are OFF
  for (const offVal of ['off', '0', 'false']) {
    const env = { EGDESK_ONTOLOGY_HUMAN_MAP: offVal };
    assert.deepEqual(evalCapabilitySpread('EGDESK_ONTOLOGY_HUMAN_MAP', 'ontologyHumanMap', env), {});
    const offGraph = await queryGraph(env);
    assert.equal(offGraph.status, 200);
    assert.equal('mapV2' in offGraph.data, false, `mapV2 must stay off for EGDESK_ONTOLOGY_HUMAN_MAP=${offVal}`);
  }

  // Explicit MAP_V2=off still suppresses mapV2 even under default-on W2
  const mapV2Blocked = await queryGraph({ EGDESK_ONTOLOGY_MAP_V2: 'off' });
  assert.equal(mapV2Blocked.status, 200);
  assert.equal('mapV2' in mapV2Blocked.data, false);

  // Explicit MAP_V2=on with W2=off keeps mapV2 on while W2 human map stays off
  assert.deepEqual(
    evalCapabilitySpread('EGDESK_ONTOLOGY_HUMAN_MAP', 'ontologyHumanMap', { EGDESK_ONTOLOGY_HUMAN_MAP: 'off', EGDESK_ONTOLOGY_MAP_V2: 'on' }),
    {},
  );
  const mapV2Only = await queryGraph({ EGDESK_ONTOLOGY_HUMAN_MAP: 'off', EGDESK_ONTOLOGY_MAP_V2: 'on' });
  assert.equal(mapV2Only.status, 200);
  assert.equal(mapV2Only.data.mapV2, true);
});

test('D1: W6, S11, S10 (Antigravity), and W7..W16 strictly remain default-off', () => {
  // Capability-backed flags: W6, S11, W7..W16 must evaluate to {} on empty env and only turn on for === 'on'
  for (const { wave, flag, cap } of MUST_STAY_DEFAULT_OFF_CAPS) {
    assert.deepEqual(evalCapabilitySpread(flag, cap, {}), {}, `${wave} ${flag} must stay default-off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: '1' }), {}, `${wave} ${flag}=1 must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'true' }), {}, `${wave} ${flag}=true must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'off' }), {}, `${wave} ${flag}=off must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'on' }), { [cap]: true }, `${wave} ${flag}=on enables ${cap}`);
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} stays registered in BRIDGE_COMPOSITION`);
  }

  // S10 Antigravity flags: all four predicates must return false on empty env and only turn on with explicit === 'on'
  assert.equal(isAntigravityEngineEnabled({}), false);
  assert.equal(isAntigravityResumeEnabled({}), false);
  assert.equal(isAntigravityMcpEnabled({}), false);
  assert.equal(isAntigravityMcpLiveEnabled({}), false);
  assert.equal(isAntigravityEngineEnabled({ EGDESK_ENGINE_ANTIGRAVITY: '1' }), false);
  assert.equal(isAntigravityEngineEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'true' }), false);
  assert.match(bridgeSrc, /antigravityBridge = isAntigravityEngineEnabled\(process\.env\)/);
  for (const flag of S10_DEFAULT_OFF_FLAGS) {
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} stays registered in BRIDGE_COMPOSITION`);
  }
});

test('D1: overlay gates honor default-on capabilities and turn off cleanly on opt-out', async () => {
  const DeskReveal = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskRevealTransition.sys.mjs')));
  const MemoLink = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceMemoLink.mjs')));
  const AgentOn = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskAgentOn.sys.mjs')));

  const defaultCaps = Object.assign(
    {},
    ...D1_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, {})),
  );
  const optOutCaps = Object.assign(
    {},
    ...D1_DEFAULT_ON_FLAGS.map(({ flag, cap }) => evalCapabilitySpread(flag, cap, { [flag]: 'off' })),
  );

  // W1
  assert.equal(DeskReveal.deskRevealEnabled({ capabilities: defaultCaps }), true);
  assert.equal(DeskReveal.deskRevealEnabled({ capabilities: optOutCaps }), false);
  // W2
  assert.equal(defaultCaps.ontologyHumanMap === true, true);
  assert.equal(optOutCaps.ontologyHumanMap === true, false);
  // W3
  assert.equal(MemoLink.deskObjectPhysicsEnabled({ capabilities: defaultCaps }), true);
  assert.equal(MemoLink.deskObjectPhysicsEnabled({ capabilities: optOutCaps }), false);
  // W4
  assert.equal(AgentOn.agentOnsiteEnabled({ capabilities: defaultCaps }), true);
  assert.equal(AgentOn.agentOnsiteEnabled({ capabilities: optOutCaps }), false);
  // W5
  assert.equal(defaultCaps.ambientDeskChrome === true, true);
  assert.equal(optOutCaps.ambientDeskChrome === true, false);

  // BRIDGE_COMPOSITION registration & hygiene
  for (const { flag } of D1_DEFAULT_ON_FLAGS) {
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} stays registered in BRIDGE_COMPOSITION`);
    assert.match(checkSrc, new RegExp(`'${flag}'`));
  }
});
