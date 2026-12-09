// Z-FLAG-W3 (D4 Wave 3b): default-on promotion for 5 visually verified zero-API flags
// (W7 EGDESK_ONTOLOGY_WORLD_LOOP, EGDESK_ONTOLOGY_WINDOW_LOG, EGDESK_ONTOLOGY_LOG_LINK,
// EGDESK_BOARD_CHAT_RESTORE, W11 EGDESK_UNIFIED_DEBUG_DRAWER)
// with explicit =off/0/false/no/disabled opt-out and strict opt-in preservation
// for W8 (EGDESK_PLACE_OBJECT_ONTOLOGY), Z-S10 (EGDESK_PLAN_SINGLE_APPROVAL), and remaining opt-in flags.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { createOntologyHttpHandler } from '../helper/egdesk-ontology-http.mjs';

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

const WAVE3_CAP_FLAGS = Object.freeze([
  { wave: 'W7', flag: 'EGDESK_ONTOLOGY_WORLD_LOOP', cap: 'ontologyWorldLoop' },
  { wave: 'CONFLICT2', flag: 'EGDESK_ONTOLOGY_LOG_LINK', cap: 'ontologyLogLink' },
  { wave: 'L127', flag: 'EGDESK_BOARD_CHAT_RESTORE', cap: 'boardChatRestore' },
  { wave: 'W11', flag: 'EGDESK_UNIFIED_DEBUG_DRAWER', cap: 'unifiedDebugDrawer' },
]);

const HELD_OPT_IN_CAPS = Object.freeze([
  { wave: 'W8', flag: 'EGDESK_PLACE_OBJECT_ONTOLOGY', cap: 'placeObjectOntology' },
  { wave: 'Z-S10', flag: 'EGDESK_PLAN_SINGLE_APPROVAL', cap: 'planSingleApproval' },
  { wave: 'W10B', flag: 'EGDESK_MEMBRAIN_FACT_SPLIT', cap: 'membrainFactSplit' },
  { wave: 'RCPTV', flag: 'EGDESK_RECEIPT_VALUE', cap: 'receiptValue' },
  { wave: 'E5B', flag: 'EGDESK_PERF_ASYNC_STARTUP_PROBE', cap: 'perfAsyncStartupProbe' },
  { wave: 'HDR', flag: 'EGDESK_DESIGN_HEADER_ONE', cap: 'designHeaderOne' },
  { wave: 'B3', flag: 'EGDESK_DESIGN_LOOSE_GRID', cap: 'designLooseGrid' },
  { wave: 'QE', flag: 'EGDESK_DESIGN_QUIET_EMPTY', cap: 'designQuietEmpty' },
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

test('Z-FLAG-W3: W7, ontologyLogLink, boardChatRestore, and W11 default ON and opt out cleanly with =off/0/false/no/disabled', () => {
  for (const { wave, flag, cap } of WAVE3_CAP_FLAGS) {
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

test('Z-FLAG-W3: EGDESK_ONTOLOGY_WINDOW_LOG + EGDESK_ONTOLOGY_LOG_LINK coupling honors default-on and independent opt-out on /ontology/graph', async () => {
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'isDefaultOnFlag declaration must exist');

  // Both windowLog wiring sites (membrain + ontology HTTP) and logLink site use isDefaultOnFlag
  assert.equal(
    (bridgeSrc.match(/windowLog: \(\) => isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_WINDOW_LOG\)/g) || []).length,
    2,
    'both membrain and ontology HTTP windowLog options use isDefaultOnFlag',
  );
  assert.equal(
    (bridgeSrc.match(/logLink: \(\) => isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_LOG_LINK\)/g) || []).length,
    1,
    'ontology HTTP logLink option uses isDefaultOnFlag',
  );
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ONTOLOGY_WINDOW_LOG'));

  // Turning off EGDESK_ONTOLOGY_WINDOW_LOG also omits ontologyLogLink capability
  for (const offVal of OFF_VALUES) {
    assert.deepEqual(
      evalCapabilitySpread('EGDESK_ONTOLOGY_LOG_LINK', 'ontologyLogLink', { EGDESK_ONTOLOGY_WINDOW_LOG: offVal }),
      {},
      `EGDESK_ONTOLOGY_WINDOW_LOG=${offVal} must omit ontologyLogLink`,
    );
  }

  const isDefaultOnFlag = new Function(`${helperDecl}; return isDefaultOnFlag;`)();
  const baseGraph = { schemaVersion: 3, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
  const testToken = 'c'.repeat(64);
  const queryGraph = async env => {
    let reply = null;
    const res = {
      setHeader() {},
      writeHead(status) { reply = { status }; },
      end(chunk) { reply.data = JSON.parse(String(chunk || '{}')); },
    };
    const handler = createOntologyHttpHandler({
      binding: () => ({ profileId: 'p-w3', token: testToken }),
      store: async () => ({ readGraph: () => ({ ...baseGraph }), status: () => ({ initialized: true }), integrity: () => ({ ok: true }) }),
      runtime: { ok: true, available: true },
      port: 39997,
      windowLog: () => isDefaultOnFlag(env.EGDESK_ONTOLOGY_WINDOW_LOG),
      logLink: () => isDefaultOnFlag(env.EGDESK_ONTOLOGY_LOG_LINK),
    });
    const req = {
      method: 'GET',
      url: '/ontology/graph',
      headers: {
        host: '127.0.0.1:39997',
        origin: 'chrome://browser',
        'x-egdesk-ontology-profile': 'p-w3',
        'x-egdesk-ontology-token': testToken,
      },
      socket: { remoteAddress: '127.0.0.1' },
    };
    await handler(req, res, new URL('http://127.0.0.1:39997/ontology/graph'));
    return reply;
  };

  // Default (unset): both windowLog and logLink present
  const defRes = await queryGraph({});
  assert.equal(defRes.status, 200);
  assert.equal(defRes.data.windowLog, true);
  assert.equal(defRes.data.logLink, true);

  // Opt out logLink only: windowLog stays true, logLink omitted
  const noLinkRes = await queryGraph({ EGDESK_ONTOLOGY_LOG_LINK: 'off' });
  assert.equal(noLinkRes.status, 200);
  assert.equal(noLinkRes.data.windowLog, true);
  assert.equal('logLink' in noLinkRes.data, false);

  // Opt out windowLog: both windowLog and logLink omitted
  const noLogRes = await queryGraph({ EGDESK_ONTOLOGY_WINDOW_LOG: 'disabled' });
  assert.equal(noLogRes.status, 200);
  assert.equal('windowLog' in noLogRes.data, false);
  assert.equal('logLink' in noLogRes.data, false);
});

test('Z-FLAG-W3: overlay capability gate for W11 unifiedDebugDrawer honors default-on and opt-out', async () => {
  const DebugInspector = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskDebugInspector.sys.mjs')));
  const defaultCaps = evalCapabilitySpread('EGDESK_UNIFIED_DEBUG_DRAWER', 'unifiedDebugDrawer', {});
  const offCaps = evalCapabilitySpread('EGDESK_UNIFIED_DEBUG_DRAWER', 'unifiedDebugDrawer', { EGDESK_UNIFIED_DEBUG_DRAWER: 'off' });
  const disabledCaps = evalCapabilitySpread('EGDESK_UNIFIED_DEBUG_DRAWER', 'unifiedDebugDrawer', { EGDESK_UNIFIED_DEBUG_DRAWER: 'disabled' });

  assert.equal(DebugInspector.unifiedDebugDrawerEnabled({ capabilities: defaultCaps }), true);
  assert.equal(DebugInspector.unifiedDebugDrawerEnabled({ capabilities: offCaps }), false);
  assert.equal(DebugInspector.unifiedDebugDrawerEnabled({ capabilities: disabledCaps }), false);
});

test('Z-FLAG-W3 boundary: W8, Z-S10, and remaining opt-in flags stay strictly default-off', () => {
  for (const { wave, flag, cap } of HELD_OPT_IN_CAPS) {
    assert.deepEqual(evalCapabilitySpread(flag, cap, {}), {}, `${wave} ${flag} must stay default-off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: '1' }), {}, `${wave} ${flag}=1 must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'true' }), {}, `${wave} ${flag}=true must stay off`);
    assert.deepEqual(evalCapabilitySpread(flag, cap, { [flag]: 'on' }), { [cap]: true }, `${wave} ${flag}=on enables ${cap}`);
  }
});
