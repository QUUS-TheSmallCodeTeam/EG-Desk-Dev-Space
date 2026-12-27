import assert from 'node:assert/strict';
import test from 'node:test';
import * as Map2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { buildOntologyResourceNodes, projectResourceNodesIntoOntologyGraph } from '../helper/resource-utilization.mjs';

test('the memory map counts the links that were recorded, not the dashed lines it draws to this computer and its quotas', () => {
  const base = {
    nodes: [
      { type: 'world_subject', id: 's1', label: '회사 서버', layer: 'physical' },
      { type: 'world_subject', id: 's2', label: '견적', layer: 'virtual' },
    ],
    edges: [{ type: 'relates', id: 'e1', source: 's1', target: 's2' }],
  };
  const nowMs = Date.now();
  const live = buildOntologyResourceNodes({
    nowMs,
    telemetry: { cpuPct: 27, memUsedRatio: 0.64, diskFreeGb: 188, batteryPct: 91 },
    quotas: [{ engineId: 'codex', label: 'Codex 주간 한도', usedRatio: 0.55, perishable: true, resetsAtMs: nowMs + 4 * 60 * 60 * 1000 }],
  });
  const model = options => Map2.buildOntologyVisualGraphModel(base, { nowMs, width: 920, height: 480, ...options });
  const plain = model({}), projected = model({ resourceGraph: projectResourceNodesIntoOntologyGraph(base, live) });
  const drawn = projected.edges.filter(e => e.dashed && /^resource-/.test(e.kind)).length;
  assert.equal(drawn, 0, 'no dashed line is drawn to this computer or its quotas any more');
  assert.equal(projected.edgeCount, plain.edgeCount);
  assert.equal(projected.edgeCount, projected.edges.length - drawn);
});
