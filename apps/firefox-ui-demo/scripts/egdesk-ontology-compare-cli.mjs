#!/usr/bin/env node
// Compare two ontology graphs: structure and semantics are judged separately (RWS-0027).
// Usage (from apps/firefox-ui-demo): node scripts/egdesk-ontology-compare-cli.mjs <A> <B> [--subject-map a=b ...] [--structure-only] [--json]
//   <A>/<B>: ontology.sqlite (use a copy), graph.json, or a seed folder (<dir>/ontology/**/*.md or <dir>/**/*.md).
//   --subject-map a=b: treat A's subjectId a as B's subjectId b (for graphs built independently).
// Exit: 0 structure+semantics pass, 1 any fail, 3 structure pass but semantics unverified, 2 usage/load error.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareGraphs } from './egdesk-ontology-compare.mjs';
import { loadGraph } from './egdesk-ontology-seed-export.mjs';

async function main(argv) {
  const positional = [], subjectMap = {};
  let structureOnly = false, json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--subject-map') { const [from, to] = String(argv[++i] ?? '').split('='); if (from && to) subjectMap[from] = to; }
    else if (argv[i] === '--structure-only') structureOnly = true;
    else if (argv[i] === '--json') json = true;
    else positional.push(argv[i]);
  }
  if (positional.length !== 2) { console.error('usage: egdesk-ontology-compare-cli.mjs <A> <B> [--subject-map a=b] [--structure-only] [--json]'); process.exitCode = 2; return; }
  const [a, b] = await Promise.all(positional.map(loadGraph));
  const result = compareGraphs(a, b, { semantics: !structureOnly, subjectMap });
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`결과: ${result.summary}`);
    console.log(`구조: ${result.structure.verdict} (A 노드 ${result.structure.counts.A.nodes} / B 노드 ${result.structure.counts.B.nodes})`);
    for (const diff of result.structure.diffs) console.log(`  - ${diff.kind} x${diff.count}: ${diff.sample.slice(0, 5).join(', ')}`);
    console.log(`의미: ${result.semantics.verdict}${result.semantics.reason ? ` (${result.semantics.reason})` : ''} (판정 단위 ${result.semantics.units}; 범위: ${result.semantics.scope})`);
    for (const diff of result.semantics.diffs) console.log(`  - ${JSON.stringify(diff)}`);
    if (result.semantics.bodyChanged.length) console.log(`  본문이 달라진 스냅숏 ${result.semantics.bodyChanged.length}개(요지는 판정하지 않음, 사람이 확인): ${result.semantics.bodyChanged.map(x => x.A).join(', ')}`);
    console.log(`제외: ${result.semantics.outOfScope}`);
  }
  process.exitCode = (result.structure.verdict === 'pass' && result.semantics.verdict === 'pass' ? 0 : result.semantics.verdict === 'fail' || result.structure.verdict === 'fail' ? 1 : 3);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(`${error.code ?? 'ERROR'}: ${error.message}`); process.exitCode = 2; });
}
