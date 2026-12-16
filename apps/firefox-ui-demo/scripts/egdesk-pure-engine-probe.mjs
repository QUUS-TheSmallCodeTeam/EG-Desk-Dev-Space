#!/usr/bin/env node
// Dry by default (prints the plan). --run starts one app-server per arm with --codex-bin (an absolute path; this repo never ships or starts one). See helper/egdesk-pure-engine-probe.mjs.
//   node scripts/egdesk-pure-engine-probe.mjs --codex-bin <abs> --person-home --out <abs dir> [--arms baseline,current,names,candidates] [--ask] [--names] [--model m] [--effort e] [--run]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROBE_ARMS, parseProbeArgs, planProbe, runProbe } from '../helper/egdesk-pure-engine-probe.mjs'

const BOOL_FLAGS = new Set(['--run', '--person-home', '--ask', '--names'])
const VALUE_FLAGS = new Set(['--codex-bin', '--codex-home', '--out', '--arms', '--model', '--effort'])
const SECRET_ENV_RE = /^(?:OPENAI_|ANTHROPIC_|CLAUDE_|CODEX_|GEMINI_|AWS_|AZURE_|GCP_|GOOGLE_API_KEY$|GOOGLE_APPLICATION_CREDENTIALS$|GITHUB_TOKEN$|GH_TOKEN$|EGDESK_QA_TOKEN$)|(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|_AUTH$|^AUTH_)/i
const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+\S{12,})\b/g

function collectSecrets(env) {
  const secrets = new Set()
  if (!env || typeof env !== 'object') return []
  for (const [k, v] of Object.entries(env)) {
    if (SECRET_ENV_RE.test(k) && typeof v === 'string' && v.trim().length >= 8) secrets.add(v.trim())
  }
  return [...secrets]
}

function scrubSecrets(text, secrets = []) {
  let out = String(text ?? '')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 8 && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out.replace(SECRET_TOKEN_RE, '[REDACTED]')
}

function normalizeForPlatform(p) {
  return (process.platform === 'win32' || process.platform === 'darwin') ? p.toLowerCase() : p
}

function isAncestor(candidate, target) {
  const c = normalizeForPlatform(candidate)
  const t = normalizeForPlatform(target)
  return c === t || t.startsWith(`${c}${path.sep}`)
}

function canonicalWithMissingSuffix(absPath) {
  let cur = absPath
  const suffix = []
  while (true) {
    try {
      fs.lstatSync(cur)
      const base = fs.realpathSync.native(cur)
      return suffix.length ? path.join(base, ...suffix.reverse()) : base
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      const parent = path.dirname(cur)
      if (parent === cur) return absPath
      suffix.push(path.basename(cur))
      cur = parent
    }
  }
}

function isLiveUserAppDataPath(absPath) {
  const canonical = canonicalWithMissingSuffix(absPath)
  const homes = new Set()
  for (const fn of [() => process.env.HOME, () => os.homedir(), () => os.userInfo().homedir]) {
    try {
      const h = fn()
      if (typeof h === 'string' && path.isAbsolute(h)) {
        homes.add(path.resolve(h))
        try { homes.add(fs.realpathSync.native(h)) } catch {}
      }
    } catch {}
  }
  const rels = [
    ['Library', 'Application Support', 'eg-desk'],
    ['Library', 'Application Support', 'Firefox'],
    ['.mozilla', 'firefox'],
    ['AppData', 'Roaming', 'Mozilla', 'Firefox'],
    ['AppData', 'Roaming', 'eg-desk'],
    ['AppData', 'Local', 'eg-desk'],
  ]
  for (const home of homes) {
    for (const rel of rels) {
      const dir = path.join(home, ...rel)
      let realDir = path.resolve(dir)
      try { realDir = fs.realpathSync.native(dir) } catch {}
      if (isAncestor(path.resolve(dir), canonical) || isAncestor(realDir, canonical)) return true
    }
  }
  return false
}

function isMacOsSystemRootSymlink(prefix) {
  if (process.platform !== 'darwin') return false
  if (prefix === '/tmp') {
    try { return fs.lstatSync('/tmp').isSymbolicLink() && fs.realpathSync.native('/tmp') === '/private/tmp' } catch { return false }
  }
  if (prefix === '/var') {
    try { return fs.lstatSync('/var').isSymbolicLink() && fs.realpathSync.native('/var') === '/private/var' } catch { return false }
  }
  return false
}

function assertSafeAbsPath(rawPath, label) {
  if (typeof rawPath !== 'string' || !rawPath || !path.isAbsolute(rawPath) || /[\r\n\0]/.test(rawPath)) {
    throw new Error(`${label} must be a valid absolute path`)
  }
  if (rawPath.length > 1 && /[\\/]$/.test(rawPath)) {
    throw new Error(`${label} must not have a trailing separator: ${rawPath}`)
  }
  if (rawPath.replace(/\\/g, '/').split('/').includes('..')) {
    let cur = path.parse(rawPath).root
    for (const seg of rawPath.replace(/\\/g, '/').split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') { cur = path.dirname(cur); continue }
      cur = path.join(cur, seg)
      if (isMacOsSystemRootSymlink(cur)) continue
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) throw new Error(`${label} refuses symlink ancestor: ${rawPath}`)
      } catch (error) { if (error?.code === 'ENOENT') break; throw error }
    }
  }
  const resolved = path.resolve(rawPath)
  const root = path.parse(resolved).root
  let cur = root
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part)
    if (isMacOsSystemRootSymlink(cur)) continue
    let st
    try { st = fs.lstatSync(cur) } catch (error) { if (error?.code === 'ENOENT') break; throw error }
    if (st.isSymbolicLink()) throw new Error(`${label} refuses symlink or symlink ancestor: ${rawPath}`)
  }
  if (isLiveUserAppDataPath(resolved)) {
    throw new Error(`${label} refuses live user Firefox or EG-Desk directory: ${rawPath}`)
  }
  return resolved
}

function tightenFilePrivate(file) {
  const info = fs.lstatSync(file)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`refusing non-regular probe record: ${file}`)
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error(`probe record changed before chmod: ${file}`)
    }
    fs.fchmodSync(fd, 0o600)
  } finally {
    fs.closeSync(fd)
  }
}

export function validateProbeCli(argv, env = process.env) {
  const problems = []
  const seen = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (BOOL_FLAGS.has(arg)) {
      if (seen.has(arg)) problems.push(`duplicate flag ${arg}`)
      seen.add(arg)
      continue
    }
    if (VALUE_FLAGS.has(arg)) {
      if (seen.has(arg)) problems.push(`duplicate option ${arg}`)
      seen.add(arg)
      const val = argv[++i]
      if (typeof val !== 'string' || !val || val.startsWith('-') || /[\r\n\0]/.test(val)) {
        problems.push(`${arg} requires a non-flag value`)
      }
      continue
    }
    problems.push(`unknown option ${arg}`)
  }
  if (seen.has('--person-home') && seen.has('--codex-home')) {
    problems.push('--person-home and --codex-home cannot both be set')
  }
  if (problems.length) return { options: null, problems }

  const parsed = parseProbeArgs(argv, env)
  const allProblems = [...parsed.problems]
  const options = parsed.options

  if (new Set(options.arms).size !== options.arms.length) {
    allProblems.push('--arms must not contain duplicates')
  }
  if (options.codexBin) {
    try {
      const bin = assertSafeAbsPath(options.codexBin, '--codex-bin')
      try {
        const st = fs.lstatSync(bin)
        if (st.isSymbolicLink() || !st.isFile()) allProblems.push(`--codex-bin must be a regular non-symlink file: ${options.codexBin}`)
        else if (options.mode === 'run') fs.accessSync(bin, fs.constants.X_OK)
      } catch (error) {
        if (options.mode === 'run') allProblems.push(`--codex-bin must be an existing executable file: ${options.codexBin}`)
        else if (error?.code !== 'ENOENT') allProblems.push(error.message)
      }
    } catch (error) {
      allProblems.push(error.message)
    }
  }
  if (options.out) {
    try {
      const outDir = assertSafeAbsPath(options.out, '--out')
      try {
        const st = fs.lstatSync(outDir)
        if (st.isSymbolicLink() || !st.isDirectory()) allProblems.push(`--out must be a real non-symlink directory: ${options.out}`)
      } catch (error) {
        if (error?.code !== 'ENOENT') allProblems.push(error.message)
      }
      const recordFile = path.join(outDir, 'pure-engine-probe.json')
      try {
        const rst = fs.lstatSync(recordFile)
        if (rst.isSymbolicLink() || !rst.isFile()) allProblems.push(`refusing symlink or non-regular existing record: ${recordFile}`)
      } catch (error) {
        if (error?.code !== 'ENOENT') allProblems.push(error.message)
      }
    } catch (error) {
      allProblems.push(error.message)
    }
  }
  if (options.home?.kind === 'dir' && options.home.dir) {
    try {
      const homeDir = assertSafeAbsPath(options.home.dir, '--codex-home')
      try {
        const st = fs.lstatSync(homeDir)
        if (st.isSymbolicLink() || !st.isDirectory()) allProblems.push(`--codex-home must be a real non-symlink directory: ${options.home.dir}`)
      } catch (error) {
        if (error?.code !== 'ENOENT') allProblems.push(error.message)
      }
    } catch (error) {
      allProblems.push(error.message)
    }
  }

  return { options, problems: allProblems }
}

export async function main(argv = process.argv.slice(2), { env = process.env, run = runProbe, print = line => console.log(line), printError = line => console.error(line) } = {}) {
  const secrets = collectSecrets(env)
  const { options, problems } = validateProbeCli(argv, env)
  if (problems.length) {
    printError(scrubSecrets(problems.join('\n'), secrets))
    printError(`arms: ${PROBE_ARMS.join(', ')}`)
    return 2
  }
  const plan = planProbe(options)
  print(scrubSecrets(JSON.stringify(plan, null, 2), secrets))
  if (options.mode !== 'run') {
    print('dry run: add --run to start the app-servers')
    return 0
  }
  try {
    const out = await run(options)
    const recordFile = path.join(options.out, 'pure-engine-probe.json')
    let recordExists = false
    try { fs.lstatSync(recordFile); recordExists = true } catch (err) { if (err?.code !== 'ENOENT') throw err }
    if (recordExists) tightenFilePrivate(recordFile)
    const summary = Array.isArray(out?.summary) ? out.summary : []
    for (const row of summary) print(scrubSecrets(JSON.stringify(row), secrets))
    print(`records: ${recordFile}`)
    return summary.length > 0 && summary.every(r => r?.ok === true) ? 0 : 1
  } catch (error) {
    printError(scrubSecrets(error?.message ?? String(error), secrets))
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
