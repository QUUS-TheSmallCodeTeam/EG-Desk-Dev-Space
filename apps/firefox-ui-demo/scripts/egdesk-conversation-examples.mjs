#!/usr/bin/env node
// Collects conversation examples (helper/egdesk-conversation-examples.mjs) from the person's own LLM-app conversations into a directory
// OUTSIDE the repository, and prepares the Decision labelling plan (dry run only; Main sends).
//
//   node scripts/egdesk-conversation-examples.mjs --out <dir> [--since <ISO>] [--codex <dir>] [--claude <dir>] [--pinned <dir>]
//        [--antigravity <dir>] [--aside <file>]... [--resource-report] [--keep-archived-prior] [--chunks <n>] [--chunk-tokens <n>] [--labels <results.json>] [--exclude <file>]
//
// Defaults: --codex ~/.codex/sessions (rollout-*.jsonl, any depth), --claude ~/.claude/projects (directories named for EG-Desk or ontology projects),
// --pinned ~/Projects/CodexThreadAnalysis/Codex-pinned-transcripts-20260724_171134/extracted (*/transcript.raw.jsonl),
// --antigravity ~/.gemini/antigravity-cli/brain (*/.system_generated/logs/transcript.jsonl, interactive human turns only). Every file is
// streamed line by line and only read. Writes (0600 files, 0700 directories): examples/<area>.jsonl, scenarios.json, manifest.json
// (per example id / hash / area / time / tags, per source file size and time), fingerprints.json (hashes only; the real-measure runners'
// guard reads it), changes.json (new / changed against the earlier manifest), plans/chunk-NNN/ (plan.json, requests/, preregistration.json).
// Owner exclusion (c43): sessions under a folder prefix and examples mentioning a term of the LOCAL exclude file (helper/egdesk-scenario-exclusion.mjs; --exclude, EGDESK_SCENARIO_EXCLUDE or its
// default path outside the repository) are dropped and counted in manifest.excludedByOwner ({ sessions, examples }), never named. With exclusions in force --since is refused (earlier examples
// carry no folder to check): extract everything once.
// --labels: a runner results file of a sent chunk; its answers become the labels of those examples' scenarios.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { APPROVAL, AREAS, CONTROL_EXAMPLES, RELABEL_CONTROLS, RELABEL_TYPES, TYPE_NAMES, buildLabelPlan, dedupe, examplesOf, readLabels, scenariosOf, streamTurns } from '../helper/egdesk-conversation-examples.mjs'
const { extractResourceUtilizationCases } = await import(new URL(['../helper/egdesk', 'conversation', 'examples.mjs'].join('-'), import.meta.url))
import { seedFingerprints } from '../helper/egdesk-scenario-seed-guard.mjs'
import { loadOwnerExclusions } from '../helper/egdesk-scenario-exclusion.mjs'
import { DECISION_MODEL } from '../helper/egdesk-decision-client.mjs'

/** main(argv, { print, printError, home }) → exit code (the command line calls it; tests call it in-process). */
export async function main(argv = process.argv.slice(2), { print = line => console.log(line), printError = line => console.error(line), home = os.homedir() } = {}) {
  const opt = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null }
  const opts = name => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []))
  const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '..', '..', '..')
  const out = opt('--out') ? path.resolve(opt('--out')) : null
  if (!out) { printError('--out <dir> is required (outside the repository)'); return 2 }
  const rel = path.relative(repo, out)
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) { printError(`refused: --out ${out} is inside the repository`); return 2 }
  const since = opt('--since')
  if (since && Number.isNaN(Date.parse(since))) { printError('--since must be an ISO date'); return 2 }
  let exclusions
  try { exclusions = loadOwnerExclusions({ env: process.env, file: opt('--exclude') ? path.resolve(opt('--exclude')) : null, home }) } catch (error) { printError(error.message); return 2 }
  if (since && exclusions.active && existsSync(path.join(out, 'manifest.json'))) { printError('refused: with owner exclusions in force --since cannot re-check the earlier examples; run once without --since'); return 2 }

  const walk = (dir, test, depth = 6) => { if (!existsSync(dir) || depth < 0) return []; const list = []
    for (const name of readdirSync(dir).sort()) { const p = path.join(dir, name); const s = statSync(p); if (s.isDirectory()) list.push(...walk(p, test, depth - 1)); else if (test(name, p)) list.push(p) } return list }
  const codexDir = opt('--codex') ?? path.join(home, '.codex', 'sessions'), claudeDir = opt('--claude') ?? path.join(home, '.claude', 'projects')
  const pinnedDir = opt('--pinned') ?? path.join(home, 'Projects', 'CodexThreadAnalysis', 'Codex-pinned-transcripts-20260724_171134', 'extracted')
  const antigravityDir = opt('--antigravity') ?? path.join(home, '.gemini', 'antigravity-cli', 'brain')
  const collectSubagentIds = dir => {
    const ids = new Set()
    if (!existsSync(dir)) return ids
    for (const d of readdirSync(dir)) {
      const subDir = path.join(dir, d, '.system_generated', 'subagents')
      if (!existsSync(subDir)) continue
      for (const name of readdirSync(subDir)) {
        const p = path.join(subDir, name)
        if (!statSync(p).isFile()) continue
        for (const m of readFileSync(p, 'utf8').matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g)) ids.add(m[0])
      }
    }
    return ids
  }
  const collectHistoryWorkspaces = dir => {
    const map = new Map(), hist = path.join(path.dirname(dir), 'history.jsonl')
    if (!existsSync(hist)) return map
    for (const line of readFileSync(hist, 'utf8').split('\n')) {
      if (!line.includes('"')) continue
      try {
        const row = JSON.parse(line)
        if (typeof row?.conversationId === 'string' && typeof row?.workspace === 'string' && row.workspace) {
          if (!map.has(row.conversationId)) map.set(row.conversationId, new Set())
          map.get(row.conversationId).add(row.workspace)
        }
      } catch { /* ignore malformed history line */ }
    }
    return map
  }
  const subagentIds = collectSubagentIds(antigravityDir)
  const historyWorkspaces = collectHistoryWorkspaces(antigravityDir)
  let excludedSessions = 0
  const sources = [
    ...walk(codexDir, n => /^rollout-.*\.jsonl$/.test(n)).map(file => ({ kind: 'codex', file, project: '' })),
    ...(existsSync(claudeDir) ? readdirSync(claudeDir).sort().filter(d => /EG-Desk|Taehwa|태화/i.test(d) && !(exclusions.projectDirExcluded(d) && (excludedSessions += walk(path.join(claudeDir, d), n => n.endsWith('.jsonl'), 0).length, true))).flatMap(d => walk(path.join(claudeDir, d), n => n.endsWith('.jsonl'), 0).map(file => ({ kind: 'claude', file, project: d }))) : []),
    ...walk(pinnedDir, n => n === 'transcript.raw.jsonl', 2).map(file => ({ kind: 'codex', file, project: path.basename(path.dirname(file)) })),
    ...walk(antigravityDir, n => n === 'transcript.jsonl', 4).flatMap(file => {
      const convId = path.relative(antigravityDir, file).split(path.sep)[0]
      if (subagentIds.has(convId)) return []
      return [{ kind: 'antigravity', file, project: '', workspaces: [...(historyWorkspaces.get(convId) ?? [])] }]
    }),
    ...opts('--aside').map(file => ({ kind: 'aside', file: path.resolve(file), project: 'EG-Desk (Aside session)' })),
  ]
  const shown = file => (file.startsWith(home) ? `~${file.slice(home.length)}` : file)
  const all = [], perSource = []
  for (const s of sources) {
    if (s.workspaces?.some(ws => exclusions.cwdExcluded(ws))) { excludedSessions++; continue }
    const defaultCwd = s.workspaces?.length === 1 ? s.workspaces[0] : null
    const turns = []
    for await (const t of streamTurns(s.file, s.kind)) turns.push({ role: t.role, text: t.text, at: t.at, line: t.line, cwd: t.cwd ?? defaultCwd })
    if (turns.some(t => exclusions.cwdExcluded(t.cwd) || exclusions.textExcluded(t.text))) { excludedSessions++; continue } // the whole session, and not a word of it kept (not even its file name)
    if (s.kind === 'antigravity' && !turns.some(t => t.role === 'user')) continue // skip swarm workers and pure automated briefs with zero human turns
    const ex = examplesOf(turns, { source: s.kind, file: shown(s.file), project: s.project })
    const st = statSync(s.file)
    perSource.push({ kind: s.kind, file: shown(s.file), bytes: st.size, mtime: Math.floor(st.mtimeMs), turns: turns.length, examples: ex.length, dropped: ex.dropped })
    all.push(...ex)
  }
  const previous = existsSync(path.join(out, 'manifest.json')) ? JSON.parse(readFileSync(path.join(out, 'manifest.json'), 'utf8')) : null
  if (argv.includes('--keep-archived-prior')) {
    const seenFiles = new Set(perSource.map(s => s.file))
    const byFile = new Map()
    for (const area of AREAS) {
      const f = path.join(out, 'examples', `${area}.jsonl`)
      if (!existsSync(f)) continue
      for (const line of readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
        const e = JSON.parse(line)
        const sf = e?.source?.file
        if (!sf || seenFiles.has(sf)) continue
        const abs = sf.startsWith('~/') ? path.join(home, sf.slice(2)) : sf
        if (existsSync(abs)) continue // file still exists on disk; current scan is authoritative
        if (!byFile.has(sf)) byFile.set(sf, [])
        byFile.get(sf).push(e)
      }
    }
    const prevSourceByFile = new Map((previous?.sources ?? []).map(s => [s.file, s]))
    for (const [sf, list] of [...byFile.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      // Fail closed under owner exclusions: require cwd to check prefixes and drop the entire archived file if any turn matches.
      if (exclusions.active && list.some(e => !e.source?.cwd || exclusions.cwdExcluded(e.source.cwd) || exclusions.textExcluded(JSON.stringify(e)))) {
        excludedSessions++
        continue
      }
      all.push(...list)
      const prevSrc = prevSourceByFile.get(sf)
      if (prevSrc) perSource.push({ ...prevSrc, archivedPrior: true })
    }
  }
  const sinceKept = dedupe(all).filter(e => !since || (e.at && e.at >= since))
  const examples = sinceKept.filter(e => !exclusions.textExcluded(JSON.stringify(e)))
  const excludedByOwner = { sessions: excludedSessions, examples: sinceKept.length - examples.length }

  mkdirSync(out, { recursive: true, mode: 0o700 }); chmodSync(out, 0o700)
  const write = (file, text) => { const target = path.join(out, file); mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 }); const tmp = `${target}.tmp`; writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, target) }
  const prior = new Map((previous?.examples ?? []).map(r => [r.id, r]))
  const kept = since ? (previous?.examples ?? []).filter(r => !examples.some(e => e.id === r.id)) : []
  for (const area of AREAS) {
    const earlier = since && existsSync(path.join(out, 'examples', `${area}.jsonl`)) ? readFileSync(path.join(out, 'examples', `${area}.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => !examples.some(x => x.id === e.id)) : []
    write(path.join('examples', `${area}.jsonl`), [...earlier, ...examples.filter(e => e.area === area)].sort((a, b) => (String(a.at) < String(b.at) ? -1 : 1)).map(e => JSON.stringify(e)).join('\n') + '\n')
  }
  const count = (list, key) => Object.fromEntries([...new Set(list.map(key))].sort().map(k => [k, list.filter(x => key(x) === k).length]))
  // Labels of a sent chunk (runner results: { results: { <request id>: { answers } } }) turn heuristic scenarios into labelled ones.
  const labels = new Map()
  // --labels may be given several times (every chunk's results file)
  for (const file of argv.flatMap((x, i) => (x === '--labels' ? [argv[i + 1]] : []))) { const res = JSON.parse(readFileSync(path.resolve(file), 'utf8')); for (const [id, r] of Object.entries(res.results ?? {})) if (r?.answers && id.startsWith('ex-')) labels.set(id.slice(3), readLabels(r.answers)) }
  const scenarios = examples.flatMap(e => scenariosOf(e, labels.get(e.id) ?? null))
  write('scenarios.json', `${JSON.stringify(scenarios, null, 1)}\n`)
  const rows = examples.map(e => ({ id: e.id, variant: 'example', hash: e.hash, area: e.area, privacy: e.privacy, at: e.at, tags: e.tags }))
  const manifest = { schema: 'egdesk.conversation-examples-manifest/1', ...(since ? { since } : {}), approval: APPROVAL, sources: perSource, excludedByOwner,
    examples: [...rows, ...kept].sort((a, b) => (a.id < b.id ? -1 : 1)) }
  manifest.seeds = manifest.examples.map(({ id, variant, privacy }) => ({ id, variant, privacy })) // the guard's view (helper/egdesk-scenario-seed-guard.mjs)
  const prints = since && existsSync(path.join(out, 'fingerprints.json')) ? JSON.parse(readFileSync(path.join(out, 'fingerprints.json'), 'utf8')) : {}
  for (const e of examples) prints[`${e.id}|example`] = seedFingerprints({ title: '', pages: [], facts: [], turns: [{ text: e.user.text }, ...(e.prev ? [{ text: e.prev.text }] : [])] })
  write('fingerprints.json', `${JSON.stringify(Object.fromEntries(Object.entries(prints).sort()))}\n`)
  write('manifest.json', `${JSON.stringify(manifest, null, 1)}\n`)
  const changes = { new: rows.filter(r => !prior.has(r.id)).length, changed: rows.filter(r => prior.has(r.id) && prior.get(r.id).hash !== r.hash).length, unchanged: rows.filter(r => prior.get(r.id)?.hash === r.hash).length, kept: kept.length }
  write('changes.json', `${JSON.stringify(changes, null, 1)}\n`)
  const resourceReport = argv.includes('--resource-report') ? extractResourceUtilizationCases(examples) : null
  if (resourceReport) write('resource-utilization-cases.json', `${JSON.stringify(resourceReport, null, 1)}\n`)

  // --sample <n> (c20): the stratified sample (round-robin over type x area, chunks already labelled excluded via --labels), the controls in
  // every chunk, each chunk's estimate <= 11,500 and ceiling <= 12,000; written to plans/sample-NNN/.
  if (opt('--sample')) {
    const sample = buildLabelPlan(examples, { model: DECISION_MODEL, chunkTokens: 12_000, estimateCap: 11_500, controlsEvery: true, maxChunks: Number(opt('--sample')), exclude: [...labels.keys()],
      setPrefix: 'conversation-labels-sample', sha: text => createHash('sha256').update(text).digest('hex') })
    for (let i = 0; i < sample.length; i++) {
      const dir = path.join('plans', `sample-${String(i + 1).padStart(3, '0')}`), c = sample[i]
      for (const r of c.requests) write(path.join(dir, r.file), r.body)
      write(path.join(dir, 'plan.json'), `${JSON.stringify(c.plan, null, 1)}\n`)
      write(path.join(dir, 'preregistration.json'), `${JSON.stringify(c.preregistration, null, 1)}\n`)
    }
    const items = sample.flatMap(c => c.preregistration.filter(p => !p.control))
    print(JSON.stringify({ sample: { chunks: sample.length, requests: sample.reduce((n, c) => n + c.plan.requests.length, 0), candidates: items.length,
      estInputTokens: sample.reduce((n, c) => n + c.plan.requests.reduce((m, r) => m + r.estInputTokens, 0), 0), maxCeiling: Math.max(...sample.map(c => c.plan.tokenCeiling)),
      perArea: count(items, x => x.area), perType: Object.fromEntries(TYPE_NAMES.map(t => [t, items.filter(x => x.heuristicTags.includes(t)).length])) } }))
  }
  // --relabel [affected] (c24): the examples named by --labels asked again with only referential, re-ask and check_earlier (reworded in c22/c23, and
  // the new type), three synthetic controls in the first chunk (estimate <= 11,500, ceiling <= 12,000); written to plans/relabel-NNN/.
  if (argv.includes('--relabel')) {
    // --relabel affected: only the examples whose earlier label said referential or re-ask, or whose text looks like a check of an earlier action
    // (the others cannot change on the reworded questions or the new type); controls in the first chunk only.
    const all = examples.filter(e => labels.has(e.id)), affected = e => labels.get(e.id).referential === 'yes' || labels.get(e.id).reask === 'yes' || e.tags.includes('check_earlier')
    const labelled = argv[argv.indexOf('--relabel') + 1] === 'affected' ? all.filter(affected) : all
    const relabel = buildLabelPlan(labelled, { model: DECISION_MODEL, chunkTokens: 12_000, estimateCap: 11_500, controlsEvery: false, types: RELABEL_TYPES, controlSet: RELABEL_CONTROLS,
      setPrefix: 'conversation-relabel', sha: text => createHash('sha256').update(text).digest('hex') })
    for (let i = 0; i < relabel.length; i++) {
      const dir = path.join('plans', `relabel-${String(i + 1).padStart(3, '0')}`), c = relabel[i]
      for (const r of c.requests) write(path.join(dir, r.file), r.body)
      write(path.join(dir, 'plan.json'), `${JSON.stringify(c.plan, null, 1)}\n`)
      write(path.join(dir, 'preregistration.json'), `${JSON.stringify(c.preregistration, null, 1)}\n`)
    }
    print(JSON.stringify({ relabel: { labelled: labelled.length, chunks: relabel.length, requests: relabel.reduce((n, c) => n + c.plan.requests.length, 0),
      estInputTokens: relabel.reduce((n, c) => n + c.plan.requests.reduce((m, r) => m + r.estInputTokens, 0), 0), maxCeiling: Math.max(...relabel.map(c => c.plan.tokenCeiling)) } }))
  }
  // The labelling plan, chunked; the first --chunks chunks are written (default 1).
  const chunks = buildLabelPlan(examples, { model: DECISION_MODEL, chunkTokens: Number(opt('--chunk-tokens') ?? 12000), sha: text => createHash('sha256').update(text).digest('hex') })
  const nChunks = Math.min(chunks.length, Number(opt('--chunks') ?? 1))
  for (let i = 0; i < nChunks; i++) {
    const dir = path.join('plans', `chunk-${String(i + 1).padStart(3, '0')}`), c = chunks[i]
    for (const r of c.requests) write(path.join(dir, r.file), r.body)
    write(path.join(dir, 'plan.json'), `${JSON.stringify({ ...c.plan, requests: c.plan.requests }, null, 1)}\n`)
    write(path.join(dir, 'preregistration.json'), `${JSON.stringify(c.preregistration, null, 1)}\n`)
  }
  print(JSON.stringify({ out, sources: perSource.length, sourcesByKind: count(perSource, s => s.kind), turnsRead: perSource.reduce((n, s) => n + s.turns, 0), examples: examples.length,
    perArea: count(examples, e => e.area), perSourceKind: count(examples, e => e.source.kind), candidates: examples.filter(e => e.tags.length).length,
    perType: Object.fromEntries(TYPE_NAMES.map(t => [t, examples.filter(e => e.tags.includes(t)).length])),
    dropped: perSource.reduce((m, s) => ({ no_area: m.no_area + s.dropped.no_area, empty: m.empty + s.dropped.empty }), { no_area: 0, empty: 0 }),
    scenarios: scenarios.length, perFeature: count(scenarios, s => s.feature), chunks: chunks.length, written: nChunks,
    firstChunk: chunks[0] ? { requests: chunks[0].plan.requests.length, estInputTokens: chunks[0].plan.requests.reduce((n, r) => n + r.estInputTokens, 0), tokenCeiling: chunks[0].plan.tokenCeiling } : null,
    controls: CONTROL_EXAMPLES.length, changes, excludedByOwner, ...(resourceReport ? { resourceUtilization: resourceReport.counts } : {}) }))
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main()
