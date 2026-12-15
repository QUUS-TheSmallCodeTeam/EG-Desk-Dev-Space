#!/usr/bin/env node
// Export an operational ontology graph (ontology.sqlite via the store, or a graph.json) into the SEED format:
//   <out>/ontology/**/*.md   frontmatter + body, one file per non-synthetic document
//   <out>/graph.json         generated from those md files with the same generator code as the repo seed
//   <out>/export-report.json what was written, warnings, and the self-check (structure/semantics) of the round trip
// Writes only under --out (never the repo ontology/). Development tool; no app behaviour.
//
// Usage (from apps/firefox-ui-demo; use a COPY of the database, not a live one):
//   node scripts/egdesk-ontology-seed-export.mjs --db /path/to/copy/ontology.sqlite --out /tmp/seed-out
//   node scripts/egdesk-ontology-seed-export.mjs --graph some-graph.json --out /tmp/seed-out
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraphFromMarkdown, labelForId, titleFromBody } from './generate-ontology-graph.mjs';
import { compareGraphs } from './egdesk-ontology-compare.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
// Statuses the operational store writes that the repo seed vocabulary does not list.
export const STORE_STATUSES = ['superseded', 'cancelled'];
const KEY = /^[A-Za-z0-9_.-]+$/;

// A scalar the seed parser reads back unchanged (it strips one pair of quotes, converts numbers and true/false, trims).
export function seedScalar(value, warnings, where) {
  let text = String(value ?? '');
  if (/[\r\n]/.test(text)) { warnings?.push(`${where}: 줄바꿈을 공백으로 바꿈`); text = text.replace(/\s*[\r\n]+\s*/g, ' '); }
  const risky = text === '' || text !== text.trim() || text === 'true' || text === 'false' || /^-?\d+(\.\d+)?$/.test(text) || /^["']/.test(text);
  return risky ? `"${text}"` : text;
}
const num = value => (Number.isFinite(value) ? value : null);

function listBlock(key, values, warnings, where) {
  const items = (Array.isArray(values) ? values : values == null || values === '' ? [] : [values]).filter(item => item != null && item !== '');
  return items.length ? [`${key}:`, ...items.map(item => `  - ${seedScalar(item, warnings, where)}`)] : [];
}
function objectBlock(key, object, warnings, where) {
  const lines = [];
  for (const [name, raw] of Object.entries(object || {})) {
    const items = (Array.isArray(raw) ? raw : raw == null || raw === '' ? [] : [raw]).filter(item => item != null && item !== '');
    if (!items.length) continue;
    if (!KEY.test(name)) { warnings.push(`${where}: ${key} 키 '${name}'는 씨앗 형식으로 쓸 수 없음`); continue; }
    lines.push(`  ${name}:`, ...items.map(item => `    - ${seedScalar(item, warnings, where)}`));
  }
  return lines.length ? [`${key}:`, ...lines] : [];
}
function recordBlock(key, records, fields, warnings, where) {
  if (!records?.length) return [];
  const lines = [`${key}:`];
  for (const record of records) {
    let first = true;
    for (const [field, value] of fields(record)) {
      if (value == null || value === '') continue;
      lines.push(`${first ? '  - ' : '    '}${field}: ${typeof value === 'number' ? value : seedScalar(value, warnings, where)}`);
      first = false;
    }
  }
  return lines;
}

// Pure: one graph node -> markdown text of the seed form.
export function nodeToMarkdown(node, warnings = []) {
  const where = node.id;
  const lines = ['---',
    `id: ${seedScalar(node.id, warnings, where)}`, `type: ${seedScalar(node.type ?? 'concept', warnings, where)}`, `layer: ${seedScalar(node.layer ?? 'ontology', warnings, where)}`,
    `summary: ${seedScalar(node.summary ?? '', warnings, where)}`];
  const bodyText = String(node.body ?? '').replace(/\r\n?/g, '\n').trim();
  if (node.label != null && node.label !== titleFromBody(bodyText, labelForId(node.id))) lines.push(`label: ${seedScalar(node.label, warnings, where)}`);
  lines.push(...listBlock('aliases', node.aliases, warnings, where));
  lines.push(...objectBlock('abbreviations', node.abbreviations, warnings, where));
  lines.push(...objectBlock('relations', node.relations, warnings, where));
  for (const [key, value] of [['subject_id', node.subjectId], ['snapshot_id', node.snapshotId], ['time_slice', node.timeSlice], ['status', node.snapshotStatus], ['continues_from', node.continuesFrom], ['root_ref', node.rootRef]]) {
    if (value != null && value !== '') lines.push(`${key}: ${seedScalar(value, warnings, where)}`);
  }
  lines.push(...recordBlock('relation_edges', node.relationEdges, e => [['source', e.source], ['relation', e.relation], ['target', e.target], ['note', e.note]], warnings, where));
  lines.push(...recordBlock('view_cells', node.viewCells, c => [['node', c.node], ['view', c.view], ['time_slice', c.timeSlice], ['runtime_stratum', c.runtimeStratum], ['role', c.role], ['x', num(c.x)], ['y', num(c.y)], ['order', num(c.order)]], warnings, where));
  lines.push(...recordBlock('occurrences', node.occurrences, o => [['ref_id', o.refId], ['concept_id', o.conceptId], ['parent_ref', o.parentRef], ['relation', o.relation], ['layer', o.layer], ['label', o.label], ['order', o.order]], warnings, where));
  lines.push(...recordBlock('reference_edges', node.referenceEdges, e => [['source_ref', e.sourceRef], ['relation', e.relation], ['target_ref', e.targetRef], ['note', e.note]], warnings, where));
  lines.push('---', '', `${String(node.body ?? '').replace(/\r\n?/g, '\n').trim()}`, '');
  return lines.join('\n');
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value.endsWith('.md') || path.isAbsolute(value) || value.split(/[\\/]/).includes('..')) return null;
  return value.split(path.sep).join('/');
}

// Pure: graph -> { files: [{ ontologyRelativePath, markdown }], graphJson, graph (re-read), warnings, check }.
// Throws code EXPORT_NOT_REREADABLE (nothing is written by this function either way) when the markdown does not re-read to a valid graph.
export function exportGraphToSeed(graph) {
  const warnings = [];
  const files = [], used = new Map();
  for (const node of graph.nodes) {
    if (node.synthetic === true) continue;
    const relative = safeRelativePath(node.ontologyPath ?? (node.path ? String(node.path).replace(/^ontology\//, '') : null));
    if (!relative) { warnings.push(`${node.id}: 안전한 md 경로가 없어 건너뜀(ontologyPath=${node.ontologyPath ?? null})`); continue; }
    if (used.has(relative)) throw Object.assign(new Error(`Duplicate seed path ${relative}: ${used.get(relative)} / ${node.id}`), { code: 'EXPORT_DUPLICATE_PATH' });
    used.set(relative, node.id);
    const own = [];
    const markdown = nodeToMarkdown(node, own);
    own.forEach(item => warnings.push(item));
    files.push({ ontologyRelativePath: relative, markdown, nodeId: node.id });
  }
  files.sort((a, b) => `ontology/${a.ontologyRelativePath}`.localeCompare(`ontology/${b.ontologyRelativePath}`));
  let reread;
  try { reread = buildGraphFromMarkdown(files, { extraSnapshotStatuses: STORE_STATUSES }); } catch (cause) {
    throw Object.assign(new Error(`Exported markdown does not re-read: ${cause.message}`, { cause }), { code: 'EXPORT_NOT_REREADABLE' });
  }
  const check = compareGraphs(graph, reread);
  return { files, graphJson: `${JSON.stringify(reread, null, 2)}\n`, graph: reread, warnings, check };
}

// Write to outDir only. Refuses the repo ontology/ tree and a non-empty directory.
export async function writeSeedExport(exported, outDir, { repoRoot = REPO_ROOT } = {}) {
  const out = path.resolve(outDir);
  const repoOntology = path.join(repoRoot, 'ontology');
  const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
  if (inside(out, repoOntology) || inside(repoOntology, out)) throw Object.assign(new Error('Refusing to write into or over the repository ontology/ folder'), { code: 'EXPORT_REFUSED_REPO_ONTOLOGY' });
  if (existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length)) throw Object.assign(new Error('Output directory must not exist or must be empty'), { code: 'EXPORT_OUT_NOT_EMPTY' });
  await mkdir(out, { recursive: true });
  for (const file of exported.files) {
    const target = path.join(out, 'ontology', file.ontologyRelativePath);
    if (!inside(target, path.join(out, 'ontology'))) throw Object.assign(new Error('Path escaped output'), { code: 'EXPORT_REFUSED_PATH' });
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.markdown, 'utf8');
  }
  await writeFile(path.join(out, 'graph.json'), exported.graphJson, 'utf8');
  const report = { files: exported.files.length, nodes: exported.graph.nodeCount, edges: exported.graph.edgeCount, warnings: exported.warnings,
    selfCheck: { summary: exported.check.summary, structure: exported.check.structure.verdict, semantics: exported.check.semantics.verdict } };
  await writeFile(path.join(out, 'export-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return { out, report };
}

async function markdownEntries(dir) {
  const root = existsSync(path.join(dir, 'ontology')) && statSync(path.join(dir, 'ontology')).isDirectory() ? path.join(dir, 'ontology') : dir;
  const walk = async current => (await Promise.all((await readdir(current, { withFileTypes: true })).map(async entry => {
    const full = path.join(current, entry.name);
    return entry.isDirectory() ? walk(full) : entry.isFile() && entry.name.endsWith('.md') ? [full] : [];
  }))).flat();
  const files = (await walk(root)).sort((a, b) => a.localeCompare(b));
  return Promise.all(files.map(async file => ({ ontologyRelativePath: path.relative(root, file), markdown: await readFile(file, 'utf8') })));
}

// Load a graph from: .sqlite (store, read as-is), .json (graph.json), or a folder of seed markdown (<dir>/ontology or <dir>).
export async function loadGraph(source) {
  const target = path.resolve(source);
  if (!existsSync(target)) throw Object.assign(new Error(`Not found: ${target}`), { code: 'LOAD_NOT_FOUND' });
  if (statSync(target).isDirectory()) return buildGraphFromMarkdown(await markdownEntries(target), { extraSnapshotStatuses: STORE_STATUSES });
  if (target.endsWith('.sqlite')) {
    const { openOntologyStore } = await import('../helper/egdesk-ontology-store.mjs');
    const store = openOntologyStore({ dbPath: target });
    try {
      const graph = store.readGraph();
      if (!graph) throw Object.assign(new Error('The store has no graph yet'), { code: 'LOAD_EMPTY_STORE' });
      return graph;
    } finally { store.close(); }
  }
  return JSON.parse(await readFile(target, 'utf8'));
}

async function main(argv) {
  const arg = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined; };
  const source = arg('--db') ?? arg('--graph');
  const out = arg('--out');
  if (!source || !out) { console.error('usage: egdesk-ontology-seed-export.mjs (--db <ontology.sqlite> | --graph <graph.json>) --out <new-or-empty-dir>'); process.exitCode = 2; return; }
  if (arg('--db') && !existsSync(path.resolve(arg('--db')))) { console.error('database not found (the CLI never creates one)'); process.exitCode = 2; return; }
  const graph = await loadGraph(source);
  const exported = exportGraphToSeed(graph);
  const { report } = await writeSeedExport(exported, out);
  console.log(JSON.stringify({ out: path.resolve(out), ...report }, null, 2));
  process.exitCode = exported.check.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(`${error.code ?? 'ERROR'}: ${error.message}`); process.exitCode = 2; });
}
