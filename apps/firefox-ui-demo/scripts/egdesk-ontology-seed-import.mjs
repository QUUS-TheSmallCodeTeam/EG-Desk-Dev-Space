#!/usr/bin/env node
// Round l (L122): bring an edited md seed folder (made by egdesk-ontology-seed-export.mjs) back into a LIVE ontology.sqlite that already has history.
// Default is a preview (nothing is written). --apply writes the differences as one recorded change (kind 'seed_import', provenance carries the folder hash),
// revertible with store.revertChange(). The database is never created here, and an applied import is refused when the database changed after the preview.
// Development/admin tool; no app screen. Use a COPY of the database for trials.
//
// Usage (from apps/firefox-ui-demo):
//   node scripts/egdesk-ontology-seed-import.mjs --db <ontology.sqlite> --from <md seed folder> [--apply] [--allow-remove] [--expect-hash <graph hash of an earlier preview>] [--json]
// Exit: 0 no difference / applied, 1 preview shows differences (nothing written), 2 input error, 3 refused (database changed since the preview, dangerous removal).
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planSeedImport } from '../helper/egdesk-ontology-seed-plan.mjs';
import { timeAssignment } from './egdesk-ontology-compare.mjs';
import { loadGraph } from './egdesk-ontology-seed-export.mjs';

// Every sentence the tool prints for a person, in one place.
export const SEED_IMPORT_TEXT = {
  usage: '사용법: egdesk-ontology-seed-import.mjs --db <ontology.sqlite> --from <md 씨앗 폴더> [--apply] [--allow-remove] [--expect-hash <해시>] [--json]',
  dbMissing: '데이터베이스가 없습니다(이 도구는 새로 만들지 않음)',
  fromMissing: 'md 씨앗 폴더가 없습니다',
  notInitialized: '데이터베이스에 아직 그래프가 없습니다',
  noDifference: '차이 없음: 데이터베이스가 md 씨앗과 같습니다',
  previewHeader: '미리보기(쓰지 않음): 다음이 달라집니다',
  applied: '적용함',
  refusedChanged: '거절: 미리보기 이후 데이터베이스가 바뀌었습니다. 다시 미리보기를 보세요',
  refusedDanger: '거절: 위험한 삭제가 있어 적용하지 않았습니다. 확인 후 --allow-remove로 다시 실행하세요',
  refusedOther: '거절',
  dangerLabel: '위험한 삭제',
  warningLabel: '주의',
  skippedLabel: '씨앗이 담을 수 없어 건너뛴 DB 전용 노드',
  hint: '적용하려면 같은 명령에 --apply를 붙이세요',
};

const sha256 = text => createHash('sha256').update(text).digest('hex');

// Hash of the folder's markdown (relative path + bytes, sorted), the same files loadGraph reads.
export async function seedFolderHash(dir) {
  const base = path.resolve(dir);
  let baseStat = null;
  try { baseStat = lstatSync(base); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!baseStat || baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
    throw Object.assign(new Error('Refusing symlinked or non-directory seed folder'), { code: 'SEED_REFUSED_SYMLINK' });
  }
  const nested = path.join(base, 'ontology');
  let nestedStat = null;
  try { nestedStat = lstatSync(nested); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (nestedStat?.isSymbolicLink()) {
    throw Object.assign(new Error('Refusing symlinked ontology directory'), { code: 'SEED_REFUSED_SYMLINK' });
  }
  const root = nestedStat?.isDirectory() ? nested : base;
  const walk = async current => (await Promise.all((await readdir(current, { withFileTypes: true })).map(async entry => {
    const full = path.join(current, entry.name);
    return entry.isDirectory() ? walk(full) : entry.isFile() && entry.name.endsWith('.md') ? [full] : [];
  }))).flat();
  const files = (await walk(root)).map(file => path.relative(root, file).split(path.sep).join('/')).sort();
  const hash = createHash('sha256');
  for (const relative of files) { hash.update(relative); hash.update('\0'); hash.update(await readFile(path.join(root, relative))); hash.update('\0'); }
  return { hash: hash.digest('hex'), files: files.length };
}

const graphHashOf = graph => sha256(JSON.stringify(graph));

// A person-readable view of a plan (no bodies, no full records).
export function describePlan(plan, dbGraph, seedGraph) {
  const snapshotOf = (graph, id) => graph.snapshots.find(item => item.snapshotId === id);
  const timeChanges = plan.report.snapshots.changed.map(item => {
    const before = snapshotOf(dbGraph, item.key), after = snapshotOf(seedGraph, item.key);
    return before && after && (before.timeSlice !== after.timeSlice || before.status !== after.status)
      ? { snapshotId: item.key, from: timeAssignment(before.timeSlice, before.status), to: timeAssignment(after.timeSlice, after.status) } : null;
  }).filter(Boolean);
  return {
    nodes: { added: plan.report.nodes.added, removed: plan.report.nodes.removed, changed: plan.report.nodes.changed },
    edges: { added: plan.report.edges.added, removed: plan.report.edges.removed, changed: plan.report.edges.changed.map(item => item.key) },
    snapshots: { added: plan.report.snapshots.added, removed: plan.report.snapshots.removed, changed: plan.report.snapshots.changed.map(item => item.key) },
    occurrences: { added: plan.report.occurrences.added.length, removed: plan.report.occurrences.removed.length, changed: plan.report.occurrences.changed.length },
    referenceEdges: { added: plan.report.referenceEdges.added.length, removed: plan.report.referenceEdges.removed.length, changed: plan.report.referenceEdges.changed.length },
    timeAssignmentChanges: timeChanges,
    dangers: plan.dangers, warnings: plan.warnings, skipped: plan.skipped, unsupported: plan.unsupported,
  };
}

function printText(out, view) {
  const lines = [SEED_IMPORT_TEXT.previewHeader];
  const sample = items => items.slice(0, 8).join(', ') + (items.length > 8 ? ` 외 ${items.length - 8}개` : '');
  const nodeChanged = view.nodes.changed.map(item => `${item.key}[${item.fields.join('/')}]`);
  if (view.nodes.changed.length) lines.push(`  노드 바뀜 ${view.nodes.changed.length}: ${sample(nodeChanged)}`);
  if (view.nodes.added.length) lines.push(`  노드 더함 ${view.nodes.added.length}: ${sample(view.nodes.added)}`);
  if (view.nodes.removed.length) lines.push(`  노드 뺌 ${view.nodes.removed.length}: ${sample(view.nodes.removed)}`);
  for (const [name, label] of [['edges', '관계'], ['snapshots', '스냅숏']]) {
    for (const [kind, word] of [['added', '더함'], ['removed', '뺌'], ['changed', '바뀜']]) if (view[name][kind].length) lines.push(`  ${label} ${word} ${view[name][kind].length}: ${sample(view[name][kind])}`);
  }
  for (const [name, label] of [['occurrences', '구성 항목'], ['referenceEdges', '참조 관계']]) {
    const c = view[name];
    if (c.added || c.removed || c.changed) lines.push(`  ${label}: 더함 ${c.added}, 뺌 ${c.removed}, 바뀜 ${c.changed}`);
  }
  for (const item of view.timeAssignmentChanges) lines.push(`  시점 배정 ${item.snapshotId}: ${item.from} -> ${item.to}`);
  for (const text of view.dangers) lines.push(`  ${SEED_IMPORT_TEXT.dangerLabel}: ${text}`);
  for (const text of view.warnings) lines.push(`  ${SEED_IMPORT_TEXT.warningLabel}: ${text}`);
  if (view.skipped.length) lines.push(`  ${SEED_IMPORT_TEXT.skippedLabel}: ${sample(view.skipped)}`);
  out.push(...lines);
}

// Runs the whole flow in-process; returns { exitCode, lines, result }. main() prints it. Throws nothing for expected failures.
export async function runSeedImport({ db, from, apply = false, allowRemove = false, expectHash = null, json = false } = {}) {
  const lines = [];
  const done = (exitCode, extra = {}) => ({ exitCode, lines, result: { exitCode, ...extra } });
  if (!db || !from) return done(2, { error: 'usage' }, lines.push(SEED_IMPORT_TEXT.usage));
  if (expectHash !== null && expectHash !== undefined && (typeof expectHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectHash))) {
    lines.push(SEED_IMPORT_TEXT.usage);
    return done(2, { error: 'invalid_expect_hash' });
  }
  const dbPath = path.resolve(db);
  let dbStat = null;
  try { dbStat = lstatSync(dbPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!dbStat || dbStat.isSymbolicLink() || !dbStat.isFile() || !dbPath.endsWith('.sqlite')) { lines.push(SEED_IMPORT_TEXT.dbMissing); return done(2, { error: 'db_missing' }); }
  const fromPath = path.resolve(from);
  let fromStat = null;
  try { fromStat = lstatSync(fromPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!fromStat || fromStat.isSymbolicLink() || !fromStat.isDirectory()) { lines.push(SEED_IMPORT_TEXT.fromMissing); return done(2, { error: 'from_missing' }); }
  let seedGraph, folder;
  try { seedGraph = await loadGraph(from); folder = await seedFolderHash(from); } catch (error) { lines.push(`${error.code ?? 'ERROR'}: ${error.message}`); return done(2, { error: error.code ?? 'load_failed' }); }
  const { openOntologyStore } = await import('../helper/egdesk-ontology-store.mjs');
  let store;
  try { store = openOntologyStore({ dbPath }); } catch (error) { lines.push(`${error.code ?? 'ERROR'}: ${error.message}`); return done(2, { error: error.code ?? 'open_failed' }); }
  try {
    const dbGraph = store.readGraph();
    if (!dbGraph) { lines.push(SEED_IMPORT_TEXT.notInitialized); return done(2, { error: 'not_initialized' }); }
    const graphHash = graphHashOf(dbGraph);
    const plan = planSeedImport(dbGraph, seedGraph);
    const view = describePlan(plan, dbGraph, seedGraph);
    const different = plan.counts.changed + plan.counts.added + plan.counts.removed > 0;
    const base = { graphHash, seedHash: folder.hash, seedFiles: folder.files, counts: plan.counts, view };
    if (!different) { lines.push(SEED_IMPORT_TEXT.noDifference); return done(0, { ...base, applied: false }); }
    printText(lines, view);
    if (!apply) { lines.push(SEED_IMPORT_TEXT.hint); return done(1, { ...base, applied: false }); }
    try {
      const outcome = store.applySeedImport({
        seedGraph, expectedGraphHash: expectHash ?? graphHash, allowRemove,
        provenance: { seedHash: folder.hash, seedFiles: folder.files, seedFolder: path.basename(path.resolve(from)) },
      });
      lines.push(`${SEED_IMPORT_TEXT.applied}: ${outcome.changeId ?? '-'} (${outcome.changed})`);
      return done(0, { ...base, applied: Boolean(outcome.changeId), changeId: outcome.changeId ?? null });
    } catch (error) {
      if (error.code === 'ONTOLOGY_CHANGED_SINCE') { lines.push(SEED_IMPORT_TEXT.refusedChanged); return done(3, { ...base, applied: false, refused: 'changed' }); }
      if (error.code === 'ONTOLOGY_CHANGE_REFUSED') {
        lines.push(plan.dangers.length && !allowRemove ? SEED_IMPORT_TEXT.refusedDanger : `${SEED_IMPORT_TEXT.refusedOther}: ${error.message}`);
        return done(3, { ...base, applied: false, refused: plan.dangers.length && !allowRemove ? 'danger' : 'other' });
      }
      lines.push(`${error.code ?? 'ERROR'}: ${error.message}`);
      return done(2, { ...base, applied: false, error: error.code ?? 'apply_failed' });
    }
  } finally { store.close(); }
}

async function main(argv) {
  const options = { apply: false, allowRemove: false, json: false };
  const readValue = (index) => {
    const val = argv[index];
    return (val === undefined || val === '' || val.startsWith('--')) ? null : val;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--db') { const v = readValue(++i); if (v === null) { console.error(SEED_IMPORT_TEXT.usage); process.exitCode = 2; return; } options.db = v; }
    else if (arg === '--from') { const v = readValue(++i); if (v === null) { console.error(SEED_IMPORT_TEXT.usage); process.exitCode = 2; return; } options.from = v; }
    else if (arg === '--expect-hash') { const v = readValue(++i); if (v === null || !/^[a-f0-9]{64}$/.test(v)) { console.error(SEED_IMPORT_TEXT.usage); process.exitCode = 2; return; } options.expectHash = v; }
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--allow-remove') options.allowRemove = true;
    else if (arg === '--json') options.json = true;
    else { console.error(SEED_IMPORT_TEXT.usage); process.exitCode = 2; return; }
  }
  const { exitCode, lines, result } = await runSeedImport(options);
  if (options.json) console.log(JSON.stringify({ ...result, messages: lines }, null, 2));
  else for (const line of lines) console[exitCode === 2 || exitCode === 3 ? 'error' : 'log'](line);
  process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(`${error.code ?? 'ERROR'}: ${error.message}`); process.exitCode = 2; });
}
