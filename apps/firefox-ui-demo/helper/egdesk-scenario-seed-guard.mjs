// The real-measure runners' guard for requests built from scenario material (the conversation examples of
// helper/egdesk-conversation-examples.mjs; their manifest lists each example as a 'seed' with its privacy).
//
// Every request body a runner is about to send (or a plan it loads) is compared with the fingerprints of the seeds it can see:
//   - a body that carries material of a 'local-only' seed is REFUSED (dry run and send alike);
//   - a body that carries material of an 'owner-approved' seed must hold no secret maskSecrets() would mask (credentials, tokens, API keys,
//     emails, phone numbers, account ids, URLs with a query string), else it is refused;
//   - a plan or request that DECLARES seeds ("seeds": [{ id, privacy }]) is refused unless every declared seed is owner-approved and,
//     when the manifest is visible, known to it with that privacy.
// Fingerprints: every 24-character window of the seed's page titles and bodies, turns and facts after normalisation (NFKC, lower case,
// whitespace and punctuation removed); a unit shorter than 24 characters (but at least 10) is one fingerprint of its own length. Only the
// hashes are kept (fingerprints.json next to the manifest), never the text. Seen seed directories: EGDESK_SCENARIO_SEEDS (paths separated
// by ':') and the extractor's default output directory (defaultSeedDir()).
// Cycle 43 (owner: material of projects under a private folder is never used in simulation scenarios): a body that contains a term of the LOCAL exclusion file
// (helper/egdesk-scenario-exclusion.mjs, outside the repository) is refused too, whatever the seeds say, with a text that does not repeat the term.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { secretsIn } from './egdesk-secret-mask.mjs'
import { EXCLUDE_ENV, loadOwnerExclusions, noExclusions } from './egdesk-scenario-exclusion.mjs'

export const FINGERPRINT_WINDOW = 24
export const FINGERPRINT_MIN = 10
export const defaultSeedDir = (home = os.homedir()) => path.join(home, '.cache', 'egdesk', 'scenario-seeds')
const h = text => createHash('sha256').update(text).digest('hex').slice(0, 16)
export const normalize = text => String(text).normalize('NFKC').toLowerCase().replace(/[\s"'`“”‘’.,:;!?()[\]{}<>|*_#~\-–—/\\=+…·→]+/g, '')

function windowsOf(norm, size) { if (!Number.isSafeInteger(size) || size <= 0) return []; const out = []; for (let i = 0; i + size <= norm.length; i++) out.push(norm.slice(i, i + size)); return out }
/** seedFingerprints(seed) → { long: [hash], short: { [length]: [hash] } } */
export function seedFingerprints(seed) {
  const pages = Array.isArray(seed?.pages) ? seed.pages : []
  const turns = Array.isArray(seed?.turns) ? seed.turns : []
  const facts = Array.isArray(seed?.facts) ? seed.facts : []
  const units = [seed?.title, ...pages.flatMap(p => [p?.title, p?.body]), ...turns.map(t => t?.text), ...facts.map(f => f?.text)].filter(Boolean)
  const long = new Set(), short = {}
  for (const unit of units) {
    const norm = normalize(unit)
    if (norm.length >= FINGERPRINT_WINDOW) for (const w of windowsOf(norm, FINGERPRINT_WINDOW)) long.add(h(w))
    else if (norm.length >= FINGERPRINT_MIN) (short[norm.length] ??= new Set()).add(h(norm))
  }
  return { long: [...long].sort(), short: Object.fromEntries(Object.entries(short).map(([k, v]) => [k, [...v].sort()])) }
}

/** loadSeedGuard({ env, home, dirs }) → guard | null when no seed directory with a manifest is visible. */
export function loadSeedGuard({ env = process.env, home = os.homedir(), dirs = null, exclusions = null } = {}) {
  const owner = exclusions ?? loadOwnerExclusions({ env, home })
  const list = dirs ?? [...String(env.EGDESK_SCENARIO_SEEDS ?? '').split(':').filter(Boolean), defaultSeedDir(home)]
  const seeds = []
  for (const dir of [...new Set(list)]) {
    const m = path.join(dir, 'manifest.json'), f = path.join(dir, 'fingerprints.json')
    if (!existsSync(m)) continue
    let manifest, prints
    try { manifest = JSON.parse(readFileSync(m, 'utf8')); prints = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {} } catch { throw new Error(`scenario seed manifest unreadable: ${m}`) }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || (manifest.seeds !== undefined && !Array.isArray(manifest.seeds)) || !prints || typeof prints !== 'object' || Array.isArray(prints)) {
      throw new Error(`scenario seed manifest unreadable: ${m}`)
    }
    for (const row of manifest.seeds ?? []) {
      const key = `${row.id}|${row.variant}`
      seeds.push({ ...row, dir, prints: Object.hasOwn(prints, key) ? prints[key] : null })
    }
  }
  return seeds.length || owner.active ? createSeedGuard(seeds, { exclusions: owner }) : null
}

/** createSeedGuard(seeds: [{ id, variant, privacy, prints }]) → { check(body, declared?) → null | refusal text, seeds } */
export function createSeedGuard(seeds, { exclusions = noExclusions } = {}) {
  const indexed = (Array.isArray(seeds) ? seeds : []).map(s => ({
    ...s,
    long: new Set(Array.isArray(s.prints?.long) ? s.prints.long : []),
    short: Object.entries(s.prints?.short ?? {}).map(([n, list]) => [Number(n), new Set(Array.isArray(list) ? list : [])]).filter(([n]) => Number.isSafeInteger(n) && n >= 1),
  }))
  const lengths = [...new Set(indexed.flatMap(s => s.short.map(([n]) => n)))]
  const strings = value => {
    const out = []
    const walk = v => {
      if (typeof v === 'string') out.push(v)
      else if (Array.isArray(v)) v.forEach(walk)
      else if (v && typeof v === 'object') {
        for (const [k, val] of Object.entries(v)) { out.push(k); walk(val) }
      }
    }
    walk(value)
    return out
  }
  function extractStrings(raw) {
    let parsed
    try { parsed = JSON.parse(raw) } catch { parsed = raw }
    return strings(parsed)
  }
  function matches(extracted) {
    if (!indexed.length) return []
    const norms = extracted.map(normalize).filter(Boolean)
    const long = new Set(norms.flatMap(n => windowsOf(n, FINGERPRINT_WINDOW).map(h)))
    const short = new Map(lengths.map(n => [n, new Set(norms.flatMap(x => windowsOf(x, n).map(h)))]))
    return indexed.filter(s => [...s.long].some(x => long.has(x)) || s.short.some(([n, set]) => [...set].some(x => short.get(n).has(x))))
  }
  return {
    seeds: indexed.map(({ id, variant, privacy }) => ({ id, variant, privacy })),
    check(body, declared = []) {
      const raw = String(body ?? '')
      const extracted = extractStrings(raw)
      if (exclusions.active && (exclusions.textExcluded(raw) || extracted.some(s => exclusions.textExcluded(s)))) return 'carries material the owner excluded from simulation scenarios'
      if (declared != null && !Array.isArray(declared)) return 'declares malformed scenario seeds'
      for (const d of declared ?? []) {
        if (d?.privacy !== 'owner-approved') return `declares seed ${d?.id ?? '?'} with privacy ${d?.privacy ?? 'none'} (only owner-approved seeds may be sent)`
        const known = indexed.find(s => s.id === d.id && (!d.variant || s.variant === d.variant) && s.privacy !== 'owner-approved')
        if (known) return `declares seed ${d.id} as owner-approved, the manifest says ${known.privacy}`
      }
      const hit = matches(extracted)
      const local = hit.find(s => s.privacy !== 'owner-approved')
      if (local) return `built from the ${local.privacy} scenario seed ${local.id} (${local.variant})`
      if (hit.length) {
        const left = [...new Set([...secretsIn(raw), ...extracted.flatMap(s => secretsIn(s))])]
        if (left.length) return `built from the scenario seed ${hit[0].id} and still holds ${left.join(', ')}`
      }
      return null
    },
  }
}

/**
 * seedRefusal(body, { declared, guard }) → null | refusal text. The one call each real-measure runner makes before a body leaves
 * (and at plan load where the bodies are known). guard: loadSeedGuard() (undefined: loaded here, once per process); declared: the seeds
 * a plan or request says it was built from. Without any visible manifest only the declaration is checked.
 */
let loaded = null
export function seedRefusal(body, { declared = [], guard } = {}) {
  const at = `${process.env.EGDESK_SCENARIO_SEEDS ?? ''}\0${process.env[EXCLUDE_ENV] ?? ''}\0${os.homedir()}`
  if (guard === undefined && loaded?.at !== at) loaded = { at, guard: loadSeedGuard() }
  const g = guard !== undefined ? guard : loaded.guard
  return (g ?? createSeedGuard([])).check(body, declared)
}
