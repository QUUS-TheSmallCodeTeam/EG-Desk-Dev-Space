// Round 20261215 EXITFIX stage 1 (임시 이름: this file name). The six CLI entry points that used to call process.exit() while the ESM
// entry was still evaluating (report EXITREPRO 2.2 / 4.4 step 1; Node 24.22.1 can deadlock inside process.exit) now set process.exitCode
// and return. This file pins, as real processes, that each one keeps the same exit code and the same stdout/stderr text as before
// (texts copied from the pre-change run, results-cli-head.json of the lane), and that none of them is held open by a handle afterwards.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP = path.join(HERE, '..')
const SEED = path.join(APP, 'overlay/resources/ontology/graph.json')
const FILES = {
  exportCli: 'scripts/egdesk-ontology-seed-export.mjs',
  importCli: 'scripts/egdesk-ontology-seed-import.mjs',
  compareCli: 'scripts/egdesk-ontology-compare-cli.mjs',
  screenMap: 'scripts/egdesk-screen-map.mjs',
  screenReach: 'scripts/egdesk-screen-reach.mjs',
  cardMcp: 'helper/antigravity-card-mcp-stdio.mjs',
}
// Each run must end well before this (the slowest case below takes about 0.5 s); a CLI held open by a handle would hit it.
const RUN_LIMIT_MS = 8000

function tmp(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-exitfix-cli-')))
  t.after(() => { assert.match(path.basename(dir), /^egdesk-exitfix-cli-/); rmSync(dir, { recursive: true, force: true }) })
  return dir
}
function run(rel, args, env = {}) {
  const t0 = Date.now()
  const r = spawnSync(process.execPath, [path.join(APP, rel), ...args], { cwd: APP, encoding: 'utf8', timeout: RUN_LIMIT_MS, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ...env } })
  return { ...r, ms: Date.now() - t0 }
}
function assertEnded(r, label) {
  assert.equal(r.error, undefined, `${label}: ${r.error?.code ?? ''} (timed out = held open)`)
  assert.equal(r.signal, null, `${label}: ended by a signal`)
  assert.ok(r.ms < RUN_LIMIT_MS, `${label}: ${r.ms} ms`)
}

test('EXITFIX stage 1 (static): the six CLI entry points no longer call process.exit() on these paths', () => {
  for (const key of ['exportCli', 'importCli', 'compareCli', 'screenMap', 'screenReach']) {
    const src = readFileSync(path.join(APP, FILES[key]), 'utf8')
    assert.deepEqual(src.split("\n").filter(line => /process\.exit\(/.test(line)), [], `${FILES[key]} has no process.exit() call`) // lists only the offending lines
    assert.match(src, /process\.exitCode = /, `${FILES[key]} sets process.exitCode`)
  }
  const card = readFileSync(path.join(APP, FILES.cardMcp), 'utf8')
  const runCli = card.slice(card.indexOf('async function runCli() {'), card.indexOf('const eofController = new AbortController()'))
  assert.match(runCli, /process\.exitCode = 2[^\n]*\n\s+return\n/, 'the env check of the card MCP sets exitCode 2 and returns')
  assert.doesNotMatch(runCli, /process\.exit\(/, 'no process.exit() before the first await of runCli()')
})

test('EXITFIX stage 1: seed export CLI keeps its exit codes and output (usage 2, missing db 2, missing graph 2, ok 0, non-empty out 2)', t => {
  const dir = tmp(t)
  let r = run(FILES.exportCli, [])
  assertEnded(r, 'usage'); assert.equal(r.status, 2); assert.equal(r.stdout, '')
  assert.equal(r.stderr, 'usage: egdesk-ontology-seed-export.mjs (--db <ontology.sqlite> | --graph <graph.json>) --out <new-or-empty-dir>\n')
  r = run(FILES.exportCli, ['--db', path.join(dir, 'nope.sqlite'), '--out', path.join(dir, 'x')])
  assertEnded(r, 'missing db'); assert.equal(r.status, 2); assert.equal(r.stdout, '')
  assert.equal(r.stderr, 'database not found (the CLI never creates one)\n')
  r = run(FILES.exportCli, ['--graph', path.join(dir, 'nope.json'), '--out', path.join(dir, 'x')])
  assertEnded(r, 'missing graph'); assert.equal(r.status, 2); assert.equal(r.stdout, '')
  assert.equal(r.stderr, `LOAD_NOT_FOUND: Not found: ${path.join(dir, 'nope.json')}\n`)
  const out = path.join(dir, 'seed-out')
  r = run(FILES.exportCli, ['--graph', SEED, '--out', out])
  assertEnded(r, 'ok'); assert.equal(r.status, 0, r.stderr); assert.equal(r.stderr, '')
  const report = JSON.parse(r.stdout)
  assert.equal(report.out, out)
  assert.ok(r.stdout.endsWith('}\n'), 'the whole JSON report is written before the process ends')
  r = run(FILES.exportCli, ['--graph', SEED, '--out', out])
  assertEnded(r, 'non-empty out'); assert.equal(r.status, 2); assert.equal(r.stdout, '')
  assert.match(r.stderr, /^[A-Z_]+: .+\n$/)
})

test('EXITFIX stage 1: seed import CLI keeps its exit codes and output (unknown option 2, no args 2, missing db --json 2)', t => {
  const dir = tmp(t)
  const usage = '사용법: egdesk-ontology-seed-import.mjs --db <ontology.sqlite> --from <md 씨앗 폴더> [--apply] [--allow-remove] [--expect-hash <해시>] [--json]\n'
  let r = run(FILES.importCli, ['--bogus'])
  assertEnded(r, 'unknown'); assert.equal(r.status, 2); assert.equal(r.stdout, ''); assert.equal(r.stderr, usage)
  r = run(FILES.importCli, [])
  assertEnded(r, 'no args'); assert.equal(r.status, 2); assert.equal(r.stdout, ''); assert.equal(r.stderr, usage)
  r = run(FILES.importCli, ['--db', path.join(dir, 'nope.sqlite'), '--from', dir, '--json'])
  assertEnded(r, 'missing db'); assert.equal(r.status, 2); assert.equal(r.stderr, '')
  assert.deepEqual(JSON.parse(r.stdout), { exitCode: 2, error: 'db_missing', messages: ['데이터베이스가 없습니다(이 도구는 새로 만들지 않음)'] })
})

test('EXITFIX stage 1: compare CLI keeps its exit codes and output (usage 2, missing 2, structure-only 3, same 0)', t => {
  const dir = tmp(t)
  let r = run(FILES.compareCli, [])
  assertEnded(r, 'usage'); assert.equal(r.status, 2); assert.equal(r.stdout, '')
  assert.equal(r.stderr, 'usage: egdesk-ontology-compare-cli.mjs <A> <B> [--subject-map a=b] [--structure-only] [--json]\n')
  r = run(FILES.compareCli, [path.join(dir, 'nope.json'), path.join(dir, 'nope2.json')])
  assertEnded(r, 'missing'); assert.equal(r.status, 2); assert.equal(r.stdout, '')
  assert.equal(r.stderr, `LOAD_NOT_FOUND: Not found: ${path.join(dir, 'nope.json')}\n`)
  r = run(FILES.compareCli, [SEED, SEED, '--structure-only'])
  assertEnded(r, 'structure-only'); assert.equal(r.status, 3); assert.equal(r.stderr, '')
  assert.match(r.stdout, /^결과: 구조 통과, 의미 미확인\n구조: pass \(A 노드 \d+ \/ B 노드 \d+\)\n의미: unverified /)
  r = run(FILES.compareCli, [SEED, SEED, '--json'])
  assertEnded(r, 'json'); assert.equal(r.status, 0); assert.equal(r.stderr, '')
  const json = JSON.parse(r.stdout)
  assert.equal(json.structure.verdict, 'pass'); assert.equal(json.semantics.verdict, 'pass')
})

test('EXITFIX stage 1: screen map and screen reach CLIs keep exit code 2 and the same message for bad arguments', t => {
  const dir = tmp(t)
  let r = run(FILES.screenMap, ['--bogus'])
  assertEnded(r, 'map unknown'); assert.equal(r.status, 2); assert.equal(r.stdout, ''); assert.equal(r.stderr, 'unknown argument: --bogus\n')
  r = run(FILES.screenReach, ['--bogus'])
  assertEnded(r, 'reach unknown'); assert.equal(r.status, 2); assert.equal(r.stdout, ''); assert.equal(r.stderr, 'unknown argument: --bogus\n')
  r = run(FILES.screenReach, [])
  assertEnded(r, 'reach usage'); assert.equal(r.status, 2); assert.equal(r.stdout, ''); assert.equal(r.stderr, 'usage: egdesk-screen-reach.mjs --eval <jsonl> --map <json> [--json]\n')
  // a successful reach run on a tiny map: exit 0, one JSON line (this path never called process.exit and is unchanged)
  writeFileSync(path.join(dir, 'eval.jsonl'), JSON.stringify({ id: 'c1', elements: ['#x-root'], code: [{ file: 'a.js', symbol: 'drawRoot' }] }) + '\n')
  writeFileSync(path.join(dir, 'map.json'), JSON.stringify({ elements: [], areas: [], edges: [] }))
  r = run(FILES.screenReach, ['--eval', path.join(dir, 'eval.jsonl'), '--map', path.join(dir, 'map.json')])
  assertEnded(r, 'reach ok'); assert.equal(r.status, 0, r.stderr); assert.equal(r.stderr, '')
  assert.equal(r.stdout, '{"cases":1,"goldFiles":1,"casesWithGoldElement":0,"fileLevel":{"a":"0/1","b":"0/1","c":"0/1"},"caseAny":{"a":0,"b":0,"c":0},"caseAll":{"a":0,"b":0,"c":0},"candidatesPerArea":{"areas":0,"mean":0,"p50":0,"p90":0,"max":0},"candidatesPerElement":{"elements":0,"mean":0,"p90":0,"max":0},"linkedElements":0}\n')
})

test('EXITFIX stage 1: card MCP stdio without loopback env keeps exit code 2 and its message, and ends by itself', () => {
  const msg = 'EG-Desk card MCP stdio bridge requires loopback EGDESK_CARD_MCP_URL and EGDESK_CARD_MCP_NONCE\n'
  let r = run(FILES.cardMcp, [])
  assertEnded(r, 'missing env'); assert.equal(r.status, 2); assert.equal(r.stdout, ''); assert.equal(r.stderr, msg)
  r = run(FILES.cardMcp, [], { EGDESK_CARD_MCP_URL: 'http://example.com/mcp', EGDESK_CARD_MCP_NONCE: 'n' })
  assertEnded(r, 'non-loopback url'); assert.equal(r.status, 2); assert.equal(r.stdout, ''); assert.equal(r.stderr, msg)
})
