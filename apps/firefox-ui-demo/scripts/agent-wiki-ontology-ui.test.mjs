import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ontologySurfacePath = path.join(appDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
const bridgePath = path.join(appDir, 'helper/codex-bridge-server.mjs');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');

test('codex-bridge-server wires live Agent Wiki W0-W5 runtime, workflow event bus auto-ingest, HTTP routes, /health, and clean shutdown', () => {
  const src = fs.readFileSync(bridgePath, 'utf8');
  assert.match(src, /import\s*\{\s*createAgentWikiRuntime,\s*createAgentWikiHttpHandler\s*\}\s*from\s*'\.\/agent-wiki-runtime\.mjs'/);
  assert.match(src, /agentWikiRuntime\.attachWorkflowEventBus\(workflow\.bus,\s*\{\s*owner:\s*'egdesk-local'\s*\}\)/);
  assert.match(src, /if\s*\(await handleAgentWikiHttp\(req,\s*res,\s*url\)\)\s*return/);
  assert.match(src, /agentWiki:\s*\{\s*ready:\s*agentWikiEnabled,\s*api:\s*agentWikiEnabled\s*\?\s*'\/v1\/agent-wiki'\s*:\s*null\s*\}/);
  assert.match(src, /agentWikiRuntime\?\.close\?\.\(\)/);
});

test('EGDeskSurfaceOntology exposes calm Agent Wiki (기억) tab inside existing segmented switcher (One Job, One Home)', () => {
  const src = fs.readFileSync(ontologySurfacePath, 'utf8');
  assert.match(src, /testid:\s*'ontology-view-tab-wiki'/);
  assert.match(src, /\/v1\/agent-wiki\/index\?limit=60/);
  assert.match(src, /\/v1\/agent-wiki\/health/);
  assert.match(src, /\/v1\/agent-wiki\/org-share/);
  assert.match(src, /\/v1\/agent-wiki\/forget/);
  assert.match(src, /testid:\s*'ontology-agent-wiki-panel'/);
  assert.match(src, /testid:\s*'ontology-agent-wiki-share'/);
  assert.match(src, /testid:\s*'ontology-agent-wiki-forget'/);
  // Zero em-dashes in newly added UI copy
  const idx = src.indexOf('agentWikiBridgeFetch');
  assert.ok(idx > 0);
  const tailSlice = src.slice(idx, idx + 9000);
  assert.equal(tailSlice.includes('\u2014'), false);
});

test('Agent Wiki sub-view CSS lives inside EGD-DESIGN-VIRTUAL before REVEAL using design tokens only', () => {
  const css = fs.readFileSync(cssPath, 'utf8');
  const vBegin = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const rStart = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */');
  const wikiIdx = css.indexOf('.egd-ontology-wiki-list');
  assert.ok(wikiIdx > vBegin && wikiIdx < rStart, 'Agent Wiki CSS must stay inside EGD-DESIGN-VIRTUAL before REVEAL');
  const slice = css.slice(wikiIdx, css.indexOf('/* EGD-DESIGN-V9-OVERLAYHYGIENE-END */'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(slice), false, 'token-only colors (zero raw hex)');
  assert.equal(/!important/.test(slice), false, 'zero !important');
});
