#!/usr/bin/env node
// Compare two ontology graphs: structure and semantics are judged separately (RWS-0027).
// Usage (from apps/firefox-ui-demo): node scripts/egdesk-ontology-compare-cli.mjs <A> <B> [--subject-map a=b ...] [--structure-only] [--json]
//   <A>/<B>: ontology.sqlite (use a copy), graph.json, or a seed folder (<dir>/ontology/**/*.md or <dir>/**/*.md).
//   --subject-map a=b: treat A's subjectId a as B's subjectId b (for graphs built independently).
// Exit: 0 structure+semantics pass, 1 any fail, 3 structure pass but semantics unverified, 2 usage/load error.
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareGraphs } from './egdesk-ontology-compare.mjs';
import { loadGraph } from './egdesk-ontology-seed-export.mjs';

const USAGE = 'usage: egdesk-ontology-compare-cli.mjs <A> <B> [--subject-map a=b] [--structure-only] [--json]';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CTRL = /[\u0000-\u001f\u007f]/;

function redactSecrets(text) {
  return String(text ?? '')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}/g, '[REDACTED_TOKEN]')
    .replace(/\b(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|CODEX_API_KEY|EGDESK_GATE_HOOK_TOKEN)\s*[=:]\s*\S+/gi, '[REDACTED_ENV]');
}

function canonicalNearest(target) {
  let current = path.resolve(target);
  const tail = [];
  let hops = 0;
  for (;;) {
    let st = null;
    try { st = lstatSync(current); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    if (st) {
      if (st.isSymbolicLink()) {
        if (++hops > 40) throw Object.assign(new Error(`Too many symbolic links: ${target}`), { code: 'LOAD_REFUSED_SYMLINK' });
        current = path.resolve(path.dirname(current), readlinkSync(current));
        continue;
      }
      return path.join(realpathSync.native(current), ...tail);
    }
    const parent = path.dirname(current);
    if (parent === current) return path.join(current, ...tail);
    tail.unshift(path.basename(current));
    current = parent;
  }
}

function isInside(child, parent) {
  const norm = p => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);
  const c = norm(child), p = norm(parent);
  return c === p || c.startsWith(p + path.sep);
}

function isLiveUserDataPath(rawPath, homeDir = os.homedir()) {
  const resolved = path.resolve(rawPath);
  const canonical = canonicalNearest(resolved);
  const roots = [
    path.join(homeDir, 'Library', 'Application Support', 'eg-desk'),
    path.join(homeDir, 'Library', 'Application Support', 'Firefox'),
    path.join(homeDir, '.config', 'eg-desk'),
    path.join(homeDir, '.mozilla', 'firefox'),
  ].flatMap(root => {
    try { return [path.resolve(root), canonicalNearest(root)]; } catch { return [path.resolve(root)]; }
  });
  return roots.some(root => isInside(resolved, root) || isInside(canonical, root));
}

function validateInputPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath || CTRL.test(rawPath)) {
    throw Object.assign(new Error('Invalid source path'), { code: 'LOAD_INVALID_PATH' });
  }
  const trimmed = rawPath.length > 1 ? rawPath.replace(/[\\/]+$/, '') : rawPath;
  const resolved = path.resolve(trimmed);
  if (isLiveUserDataPath(resolved)) {
    throw Object.assign(new Error('Refusing live EG-Desk or Firefox user data path (use a copy)'), { code: 'LOAD_REFUSED_LIVE_PATH' });
  }
  let cur = resolved;
  for (;;) {
    let st = null;
    try { st = lstatSync(cur); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var');
      if (st.isSymbolicLink() && !darwinRootLink) {
        throw Object.assign(new Error(`Refusing symlinked source: ${resolved}`), { code: 'LOAD_REFUSED_SYMLINK' });
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return resolved;
}

export function parseCompareArgs(argv) {
  const positional = [];
  const subjectMap = Object.create(null);
  let structureOnly = false, json = false, afterDash = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== 'string' || CTRL.test(arg)) return null;
    if (!afterDash && arg === '--') { afterDash = true; continue; }
    if (!afterDash && arg === '--subject-map') {
      const raw = argv[++i];
      if (typeof raw !== 'string' || !raw || raw.startsWith('-') || CTRL.test(raw)) return null;
      const parts = raw.split('=');
      if (parts.length !== 2) return null;
      const [from, to] = parts;
      if (!from || !to || FORBIDDEN_KEYS.has(from) || FORBIDDEN_KEYS.has(to) || Object.hasOwn(subjectMap, from)) return null;
      subjectMap[from] = to;
    } else if (!afterDash && arg === '--structure-only') {
      if (structureOnly) return null;
      structureOnly = true;
    } else if (!afterDash && arg === '--json') {
      if (json) return null;
      json = true;
    } else if (!afterDash && arg.startsWith('-')) {
      return null;
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) return null;
  return { positional, subjectMap, structureOnly, json };
}

export async function main(argv, { print = line => console.log(line), printError = line => console.error(line), load = loadGraph } = {}) {
  const parsed = parseCompareArgs(argv);
  if (!parsed) { printError(USAGE); process.exitCode = 2; return 2; }
  const { positional, subjectMap, structureOnly, json } = parsed;
  const pathA = validateInputPath(positional[0]);
  const pathB = validateInputPath(positional[1]);
  const a = await load(pathA);
  const b = await load(pathB);
  const result = compareGraphs(a, b, { semantics: !structureOnly, subjectMap });
  if (json) print(JSON.stringify(result, null, 2));
  else {
    print(`결과: ${result.summary}`);
    print(`구조: ${result.structure.verdict} (A 노드 ${result.structure.counts.A.nodes} / B 노드 ${result.structure.counts.B.nodes})`);
    for (const diff of result.structure.diffs) print(`  - ${diff.kind} x${diff.count}: ${diff.sample.slice(0, 5).join(', ')}`);
    print(`의미: ${result.semantics.verdict}${result.semantics.reason ? ` (${result.semantics.reason})` : ''} (판정 단위 ${result.semantics.units}; 범위: ${result.semantics.scope})`);
    for (const diff of result.semantics.diffs) print(`  - ${JSON.stringify(diff)}`);
    if (result.semantics.bodyChanged.length) print(`  본문이 달라진 스냅숏 ${result.semantics.bodyChanged.length}개(요지는 판정하지 않음, 사람이 확인): ${result.semantics.bodyChanged.map(x => x.A).join(', ')}`);
    print(`제외: ${result.semantics.outOfScope}`);
  }
  const code = (result.structure.verdict === 'pass' && result.semantics.verdict === 'pass' ? 0 : result.semantics.verdict === 'fail' || result.structure.verdict === 'fail' ? 1 : 3);
  process.exitCode = code;
  return code;
}

function isDirectEntry() {
  const arg = process.argv[1];
  if (!arg) return false;
  try { return realpathSync.native(arg) === realpathSync.native(fileURLToPath(import.meta.url)); } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectEntry()) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`${error?.code ?? 'ERROR'}: ${redactSecrets(error?.message ?? 'unknown error')}`);
    process.exitCode = 2;
  });
}
