#!/usr/bin/env node
// Real-repository seeding & reconciliation CLI between Rust `code-map` and `ontology_code_links`.
// Usage:
//   node egdesk-ontology-sync-codemap.mjs --repo <path> --data-dir <dir> --profile <64-hex> [--dry-run | --apply] [--reconcile-only]
//
// Safe by default: runs in `--dry-run` mode unless `--apply` is explicitly supplied.
// Never fabricates concepts, files, or symbols; verifies every anchor via the Rust `code-map` binary.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CODEMAP_RUST_FLAG,
  createCodeMapBridge,
  resolveCodeMapExecutable,
} from '../helper/egdesk-codemap-bridge.mjs'
import {
  deriveSeedMappingsFromGraph,
  enrichCodeLinks,
  reconcileCodeLinksForFiles,
  seedCodeLinksFromCodeMap,
} from '../helper/egdesk-ontology-codemap-sync.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'

const PROFILE_HEX_RE = /^[a-f0-9]{64}$/
const USAGE = [
  'Usage:',
  '  node egdesk-ontology-sync-codemap.mjs --repo <path> --data-dir <dir> --profile <64-hex> [--dry-run | --apply] [--reconcile-only] [--include-source-paths] [--code-map-bin <path>] [--json]',
  '',
  'Options:',
  '  --repo <path>             Target git repository root to scan with Rust code-map',
  '  --data-dir <dir>          EG-Desk data directory containing ontology/profiles/<profile>/ontology.sqlite',
  '  --profile <64-hex>        64-character lowercase hex Firefox profile hash',
  '  --dry-run                 Preview verified anchors without writing to SQLite (default)',
  '  --apply                   Apply verified proposed links and reconciliation to ontology.sqlite',
  '  --reconcile-only          Skip seeding new links; only verify/reconcile existing ontology_code_links',
  '  --include-source-paths    Also seed documented_in links for ontology concepts with source_path files',
  '  --code-map-bin <path>     Explicit path to the Rust code-map binary (defaults to CODE_MAP_BIN or local build)',
  '  --json                    Print structured JSON output only',
  '  -h, --help                Show this help message',
].join('\n')

export function parseSyncCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : []
  const opts = {
    repo: null,
    dataDir: null,
    profile: null,
    dryRun: false,
    apply: false,
    reconcileOnly: false,
    includeSourcePaths: false,
    codeMapBin: null,
    json: false,
    help: false,
  }

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    const next = () => {
      if (i + 1 >= args.length) throw new Error(`Missing value for ${arg}`)
      i += 1
      return args[i]
    }
    if (arg === '-h' || arg === '--help') {
      opts.help = true
    } else if (arg === '--repo') {
      opts.repo = next()
    } else if (arg === '--data-dir') {
      opts.dataDir = next()
    } else if (arg === '--profile') {
      opts.profile = next()
    } else if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--apply') {
      opts.apply = true
    } else if (arg === '--reconcile-only') {
      opts.reconcileOnly = true
    } else if (arg === '--include-source-paths') {
      opts.includeSourcePaths = true
    } else if (arg === '--code-map-bin') {
      opts.codeMapBin = next()
    } else if (arg === '--json') {
      opts.json = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (opts.help) return opts
  if (opts.dryRun && opts.apply) {
    throw new Error('Cannot combine --dry-run and --apply')
  }
  if (!opts.dryRun && !opts.apply) {
    opts.dryRun = true
  }
  if (!opts.repo || !opts.repo.trim()) {
    throw new Error('--repo is required')
  }
  if (!opts.dataDir || !opts.dataDir.trim()) {
    throw new Error('--data-dir is required')
  }
  if (!opts.profile || !PROFILE_HEX_RE.test(opts.profile)) {
    throw new Error('--profile must be a 64-character lowercase hex hash')
  }
  return opts
}

function assertExistingRegularFile(targetPath, label) {
  let stat
  try {
    stat = fs.lstatSync(targetPath)
  } catch {
    throw new Error(`${label} not found: ${targetPath}`)
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`${label} must be a regular non-symlink file: ${targetPath}`)
  }
}

function assertExistingDirectory(targetPath, label) {
  let stat
  try {
    stat = fs.statSync(targetPath)
  } catch {
    throw new Error(`${label} not found: ${targetPath}`)
  }
  if (!stat.isDirectory()) {
    throw new Error(`${label} must be a directory: ${targetPath}`)
  }
}

export async function runOntologySyncCli(argv, {
  env = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let opts
  try {
    opts = parseSyncCliArgs(argv)
  } catch (error) {
    stderr.write(`[egdesk-ontology-sync-codemap] ${error.message}\n${USAGE}\n`)
    return { exitCode: 2, error: error.message }
  }

  if (opts.help) {
    stdout.write(`${USAGE}\n`)
    return { exitCode: 0, help: true }
  }

  const repoRoot = fs.realpathSync(path.resolve(opts.repo))
  assertExistingDirectory(repoRoot, 'Repository')

  const dataDir = path.resolve(opts.dataDir)
  assertExistingDirectory(dataDir, 'Data directory')

  const dbPath = path.join(dataDir, 'ontology', 'profiles', opts.profile, 'ontology.sqlite')
  assertExistingRegularFile(dbPath, 'Ontology SQLite database')

  const binPath = resolveCodeMapExecutable({
    executable: opts.codeMapBin ? path.resolve(opts.codeMapBin) : null,
    env,
  })

  const store = openOntologyStore({ dbPath, readOnly: opts.dryRun })
  const codeMap = createCodeMapBridge({
    env: { ...env, [CODEMAP_RUST_FLAG]: 'on' },
    executable: binPath,
    defaultCwd: repoRoot,
    allowedRoots: [repoRoot],
    requestTimeoutMs: 30_000,
  })

  try {
    const graph = store.readGraph()
    if (!graph || !Array.isArray(graph.nodes)) {
      throw new Error('Ontology database is not initialized')
    }

    const summary = {
      ok: true,
      mode: opts.dryRun ? 'dry-run' : 'apply',
      reconcileOnly: opts.reconcileOnly,
      profile: opts.profile,
      conceptCount: graph.nodes.length,
      seed: null,
      reconcile: null,
    }

    if (opts.reconcileOnly) {
      if (opts.dryRun) {
        const enriched = await enrichCodeLinks({
          store,
          codeMap,
          repoRoot,
          includeStale: true,
        })
        const counts = { current: 0, stale: 0, missing: 0, unverified: 0 }
        for (const link of enriched) {
          const state = link.anchorState ?? 'unverified'
          if (Object.hasOwn(counts, state)) counts[state] += 1
        }
        summary.reconcile = {
          ok: true,
          dryRun: true,
          total: enriched.length,
          counts,
          links: enriched.map(link => ({
            id: link.id,
            conceptId: link.conceptId,
            nodeId: link.nodeId,
            status: link.status,
            anchorState: link.anchorState ?? 'unverified',
            line: link.line ?? null,
            endLine: link.endLine ?? null,
          })),
        }
      } else {
        summary.reconcile = await reconcileCodeLinksForFiles({
          store,
          codeMap,
          repoRoot,
        })
        summary.ok = summary.reconcile.ok
      }
    } else {
      const mappings = deriveSeedMappingsFromGraph(graph, {
        includeCoreMappings: true,
        includeSourcePaths: opts.includeSourcePaths,
      })
      const seedResult = await seedCodeLinksFromCodeMap({
        store,
        codeMap,
        repoRoot,
        mappings,
        declaredBy: 'egdesk-ontology-sync-codemap',
        confirmation: 'proposed',
        dryRun: opts.dryRun,
      })
      summary.seed = seedResult
      summary.ok = seedResult.ok

      if (!opts.dryRun) {
        const reconcileResult = await reconcileCodeLinksForFiles({
          store,
          codeMap,
          repoRoot,
        })
        summary.reconcile = reconcileResult
        summary.ok = summary.ok && reconcileResult.ok
      }
    }

    if (opts.json) {
      stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
    } else {
      const lines = [
        `[egdesk-ontology-sync-codemap] mode=${summary.mode} reconcileOnly=${summary.reconcileOnly} concepts=${summary.conceptCount}`,
      ]
      if (summary.seed) {
        lines.push(
          `  seed: repoId=${summary.seed.repoId ?? 'none'} commit=${summary.seed.commitSha ? summary.seed.commitSha.slice(0, 12) : 'none'} created=${summary.seed.counts.created} updated=${summary.seed.counts.updated} skipped=${summary.seed.counts.skipped} errors=${summary.seed.counts.errors}`,
        )
        for (const item of [...summary.seed.created, ...summary.seed.updated]) {
          const span = Number.isInteger(item.line) ? ` L${item.line}-${item.endLine ?? item.line}` : ''
          lines.push(`    + ${item.conceptId} -> ${item.nodeId} (${item.relation}${span}, fp=${String(item.fingerprint ?? '').slice(0, 10)})`)
        }
        for (const item of summary.seed.skipped) {
          lines.push(`    - skip ${item.conceptId} -> ${item.filePath}${item.symbolName ? `#${item.symbolName}` : ''} (${item.reason})`)
        }
      }
      if (summary.reconcile) {
        if (summary.reconcile.dryRun) {
          const c = summary.reconcile.counts
          lines.push(`  reconcile (dry-run): total=${summary.reconcile.total} current=${c.current} stale=${c.stale} missing=${c.missing} unverified=${c.unverified}`)
        } else {
          lines.push(
            `  reconcile: files=${summary.reconcile.evaluatedFiles.length} evaluated=${summary.reconcile.evaluatedCount} markedStale=${summary.reconcile.markedStaleCount} recovered=${summary.reconcile.recoveredCount} errors=${summary.reconcile.errors.length}`,
          )
        }
      }
      stdout.write(`${lines.join('\n')}\n`)
    }

    return { exitCode: summary.ok ? 0 : 1, summary }
  } finally {
    try { await codeMap.close() } catch {}
    try { store.close() } catch {}
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runOntologySyncCli(process.argv.slice(2))
    .then(result => {
      process.exitCode = result.exitCode
    })
    .catch(error => {
      process.stderr.write(`[egdesk-ontology-sync-codemap] ${error?.message || 'Unexpected error'}\n`)
      process.exitCode = 1
    })
}
