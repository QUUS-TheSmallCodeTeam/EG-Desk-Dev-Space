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
import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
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
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeJsonParse(text) {
  return JSON.parse(text, (key, value) => (FORBIDDEN_KEYS.has(key) ? undefined : value));
}

function realOfNearest(target) {
  let current = path.resolve(target);
  const tail = [];
  let hops = 0;
  for (;;) {
    let stat = null;
    try { stat = lstatSync(current); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat) {
      if (stat.isSymbolicLink()) {
        if (++hops > 40) throw Object.assign(new Error(`Too many symbolic links: ${target}`), { code: 'ELOOP' });
        current = path.resolve(path.dirname(current), readlinkSync(current));
        continue;
      }
      return path.join(realpathSync(current), ...tail);
    }
    const up = path.dirname(current);
    if (up === current) return path.join(realpathSync(current), ...tail);
    tail.unshift(path.basename(current));
    current = up;
  }
}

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
    if (!KEY.test(name) || FORBIDDEN_KEYS.has(name)) { warnings.push(`${where}: ${key} 키 '${name}'는 씨앗 형식으로 쓸 수 없음`); continue; }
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
  if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\')
      || !value.endsWith('.md') || path.isAbsolute(value) || /^[A-Za-z]:/.test(value)) return null;
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\r\n]/.test(part))) return null;
  const leaf = parts.at(-1);
  if (!leaf || leaf === '.md') return null;
  return parts.join('/');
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
  const canonicalOut = realOfNearest(out);
  const canonicalRepoOntology = realOfNearest(path.join(path.resolve(repoRoot), 'ontology'));
  const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
  if (inside(canonicalOut, canonicalRepoOntology) || inside(canonicalRepoOntology, canonicalOut)) {
    throw Object.assign(new Error('Refusing to write into or over the repository ontology/ folder'), { code: 'EXPORT_REFUSED_REPO_ONTOLOGY' });
  }
  let outStat = null;
  try { outStat = lstatSync(out); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (outStat) {
    if (outStat.isSymbolicLink()) throw Object.assign(new Error('Refusing symlinked output directory'), { code: 'EXPORT_REFUSED_SYMLINK' });
    if (!outStat.isDirectory() || readdirSync(out).length) throw Object.assign(new Error('Output directory must not exist or must be empty'), { code: 'EXPORT_OUT_NOT_EMPTY' });
  }
  const ontologyRoot = path.join(out, 'ontology');
  const plannedFiles = [];
  for (const file of exported.files) {
    const safeRel = safeRelativePath(file.ontologyRelativePath);
    if (!safeRel) throw Object.assign(new Error('Path escaped output'), { code: 'EXPORT_REFUSED_PATH' });
    const target = path.join(ontologyRoot, safeRel);
    if (!target.startsWith(ontologyRoot + path.sep)) throw Object.assign(new Error('Path escaped output'), { code: 'EXPORT_REFUSED_PATH' });
    plannedFiles.push({ target, markdown: file.markdown });
  }
  await mkdir(out, { recursive: true });
  for (const { target, markdown } of plannedFiles) {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, markdown, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  }
  await writeFile(path.join(out, 'graph.json'), exported.graphJson, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const report = { files: exported.files.length, nodes: exported.graph.nodeCount, edges: exported.graph.edgeCount, warnings: exported.warnings,
    selfCheck: { summary: exported.check.summary, structure: exported.check.structure.verdict, semantics: exported.check.semantics.verdict } };
  await writeFile(path.join(out, 'export-report.json'), `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return { out, report };
}

async function markdownEntries(dir) {
  const nested = path.join(dir, 'ontology');
  let nestedStat = null;
  try { nestedStat = lstatSync(nested); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (nestedStat?.isSymbolicLink()) throw Object.assign(new Error('Refusing symlinked ontology directory'), { code: 'LOAD_REFUSED_SYMLINK' });
  const root = nestedStat?.isDirectory() ? nested : dir;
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
  let targetStat = null;
  try { targetStat = lstatSync(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!targetStat) throw Object.assign(new Error(`Not found: ${target}`), { code: 'LOAD_NOT_FOUND' });
  if (targetStat.isSymbolicLink()) throw Object.assign(new Error(`Refusing symlinked source: ${target}`), { code: 'LOAD_REFUSED_SYMLINK' });
  if (targetStat.isDirectory()) return buildGraphFromMarkdown(await markdownEntries(target), { extraSnapshotStatuses: STORE_STATUSES });
  if (!targetStat.isFile()) throw Object.assign(new Error(`Unsupported non-regular source: ${target}`), { code: 'LOAD_UNSUPPORTED_SOURCE' });
  if (target.endsWith('.sqlite')) {
    const { openOntologyStore } = await import('../helper/egdesk-ontology-store.mjs');
    const store = openOntologyStore({ dbPath: target });
    try {
      const graph = store.readGraph();
      if (!graph) throw Object.assign(new Error('The store has no graph yet'), { code: 'LOAD_EMPTY_STORE' });
      return graph;
    } finally { store.close(); }
  }
  const parsed = safeJsonParse(await readFile(target, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.nodes)) {
    throw Object.assign(new Error('Invalid graph JSON'), { code: 'LOAD_INVALID_GRAPH' });
  }
  return parsed;
}

async function main(argv) {
  const usage = 'usage: egdesk-ontology-seed-export.mjs (--db <ontology.sqlite> | --graph <graph.json>) --out <new-or-empty-dir>';
  let dbArg, graphArg, out;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag !== '--db' && flag !== '--graph' && flag !== '--out') { console.error(usage); process.exitCode = 2; return; }
    const val = argv[++i];
    if (val === undefined || val === '' || val.startsWith('--')) { console.error(usage); process.exitCode = 2; return; }
    if (flag === '--db') dbArg = val;
    else if (flag === '--graph') graphArg = val;
    else out = val;
  }
  const source = dbArg ?? graphArg;
  if (!source || (dbArg && graphArg) || !out) { console.error(usage); process.exitCode = 2; return; }
  if (dbArg && !existsSync(path.resolve(dbArg))) { console.error('database not found (the CLI never creates one)'); process.exitCode = 2; return; }
  const graph = await loadGraph(source);
  const exported = exportGraphToSeed(graph);
  const { report } = await writeSeedExport(exported, out);
  console.log(JSON.stringify({ out: path.resolve(out), ...report }, null, 2));
  process.exitCode = exported.check.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(`${error.code ?? 'ERROR'}: ${error.message}`); process.exitCode = 2; });
}
