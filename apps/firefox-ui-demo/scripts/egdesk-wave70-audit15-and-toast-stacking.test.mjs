import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { extractVisualElementInventory } from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import { proposeOntologyFactFromVpc } from '../helper/egdesk-vpc-ontology-bridge.mjs';
import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const SURFACE_JS = fs.readFileSync(path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const SURFACE_CSS = fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
const BUNDLED_GRAPH = JSON.parse(
  fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/ontology/graph.json'), 'utf8'),
);

test('W70-1 [#A15-1]: direct proposeOntologyFactFromVpc omits null expectedGraphHash against real OntologyStore (no spurious 409)', (t) => {
  const base = process.env.TMPDIR && fs.existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir();
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(base, 'egdesk-w70-')));
  fs.chmodSync(root, 0o700);
  t.after(() => {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  });

  const store = openOntologyStore({ dbPath: path.join(root, 'ontology.sqlite') });
  store.importGraph(BUNDLED_GRAPH, { replace: true });
  t.after(() => { try { store.close(); } catch {} });

  const registry = openVpcSessionRegistry({ dataDir: root });
  const created = registry.createSession({
    vpcId: 'vpc:w70-null-hash',
    label: 'Wave 70 Direct Null Hash',
    agentProfileId: 'agent:w70-test',
    computeAccount: 'acct:w70-test',
    lease: { allowTools: ['ontology_propose'], allowPaths: [root] },
  });
  assert.ok(created && created.vpcId === 'vpc:w70-null-hash');

  const existingConceptId = BUNDLED_GRAPH.nodes?.find((n) => n?.kind === 'concept' || n?.type === 'concept')?.id
    || BUNDLED_GRAPH.nodes?.[0]?.id;
  const result = proposeOntologyFactFromVpc({
    registry,
    ontologyStore: store,
    vpcId: 'vpc:w70-null-hash',
    leaseRevision: created.leaseRevision,
    fact: {
      ...(existingConceptId ? { aboutConceptId: existingConceptId } : { newConcept: { title: 'Wave 70 개념' } }),
      label: '직접 커밋 null 해시 검증',
      text: 'expectedGraphHash가 null일 때 실제 OntologyStore에서 409 오탐이 없어야 합니다.',
      expectedGraphHash: null,
    },
  });

  assert.equal(result.ok, true, `expected ok:true, got ${JSON.stringify(result)}`);
  assert.ok(result.factId || result.changeId, 'commit result should carry factId or changeId');
});

test('W70-2 [#A15-2]: EGDeskVisualAudit parseFontSizePx handles hostile 30k-space ReDoS string in linear time (<50ms)', () => {
  const hostile = '12' + ' '.repeat(30000) + 'X';
  const child = {
    tagName: 'P',
    textContent: '정상 본문 텍스트입니다',
    className: 'egd-card-body-copy',
    style: { fontSize: hostile, color: '#252a26', backgroundColor: '#fffefa' },
    attributes: [],
    children: [],
    childNodes: [],
    getAttribute(name) { return name === 'font-size' ? hostile : null; },
    getBoundingClientRect() { return { left: 96, top: 120, right: 356, bottom: 144, width: 260, height: 24 }; },
    closest() { return null; },
  };
  const root = {
    tagName: 'DIV',
    className: 'egd-canvas-card',
    style: {},
    attributes: [],
    children: [child],
    childNodes: [child],
    getAttribute() { return null; },
    getBoundingClientRect() { return { left: 80, top: 80, right: 400, bottom: 280, width: 320, height: 200 }; },
    querySelectorAll() { return [child]; },
  };
  const t0 = performance.now();
  const inv = extractVisualElementInventory(root, {
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      fontSize: hostile,
      color: 'rgb(37, 42, 38)',
      backgroundColor: 'rgb(255, 254, 250)',
    }),
  });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 50, `parseFontSizePx must complete in linear time (<50ms), took ${elapsedMs.toFixed(2)}ms`);
  assert.ok(inv && Array.isArray(inv.elements));
});

test('W70-3 [#W69-1]: showVpcSourceToast mounts on documentElement first (avoiding Gecko html:body contain:paint occlusion), unrefs timer, and uses z-index 100130', () => {
  const fnIdx = SURFACE_JS.indexOf('const showVpcSourceToast = (message) => {');
  assert.ok(fnIdx > 0, 'showVpcSourceToast must exist');
  const slice = SURFACE_JS.slice(fnIdx, fnIdx + 1800);
  assert.match(
    slice,
    /const host = document\?\.documentElement \|\| document\?\.body \|\| null;/,
    'showVpcSourceToast must prefer document.documentElement over document.body',
  );
  assert.match(
    slice,
    /toast\.parentNode !== host/,
    'showVpcSourceToast must re-parent existing toast onto documentElement if ever mounted elsewhere',
  );
  assert.match(
    slice,
    /sourceToastTimer\?\.unref\?\.\(\)/,
    'showVpcSourceToast must call sourceToastTimer?.unref?.() so Node tests exit promptly',
  );

  const toastBlockStart = SURFACE_CSS.indexOf('/* Round 2026-12-17 Wave 68B P1-8: Purged VPC Source Toast Styling */');
  assert.ok(toastBlockStart > 0, 'Wave 68B/70 toast CSS block marker must exist');
  const toastSlice = SURFACE_CSS.slice(toastBlockStart, toastBlockStart + 700);
  assert.match(toastSlice, /z-index:\s*100130;/, '.egd-vpc-source-toast z-index must be 100130');
});
