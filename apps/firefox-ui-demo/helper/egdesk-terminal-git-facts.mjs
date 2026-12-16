import { execFile as nodeExecFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { lstat as nodeLstat, open as nodeOpen, realpath as nodeRealpath } from 'node:fs/promises'
import path from 'node:path'

// Read-only facts about a command's targets for the command gate (egdesk-terminal-command-gate.mjs): does the target
// exist, how many tracked files are under it, is it ignored, is the worktree dirty. Nothing is written: `git` is run
// without a shell, with optional locks off and no prompt, bounded in time and output; a failure only means "unknown".
// Targets outside the working directory are not looked at (the gate's rules already require approval for those).
export const GIT_FACTS_LIMITS = Object.freeze({ paths: 8, timeoutMs: 1500, maxBuffer: 1024 * 1024 })
const ENV = Object.freeze({ GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
const MAX_GIT_CONFIG_BYTES = 128 * 1024

const boundInt = (value, fallback, min = 1, max = 16 * 1024 * 1024) =>
  (Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback)

function isDisabledGitBool(value) {
  const v = value.trim().replace(/^["']|["']$/g, '').toLowerCase()
  return v === '' || v === 'false' || v === '0' || v === 'no' || v === 'off'
}

function hasDangerousGitConfigText(text) {
  let section = ''
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const sec = /^\[([a-z0-9-]+)(?:\s+"[^"]*")?\]/i.exec(line)
    if (sec) {
      section = sec[1].toLowerCase()
      if (section === 'include' || section === 'includeif') return true
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim().toLowerCase()
    const val = line.slice(eq + 1).trim()
    if (section === 'core' && ['fsmonitor', 'sshcommand', 'hookspath', 'askpass', 'gitproxy', 'alternaterefscommand'].includes(key) && !isDisabledGitBool(val)) return true
    if (section === 'filter' && ['clean', 'smudge', 'process'].includes(key) && !isDisabledGitBool(val)) return true
    if (section === 'diff' && ['external', 'textconv', 'driver'].includes(key) && !isDisabledGitBool(val)) return true
    if (section === 'credential' && key === 'helper' && val.replace(/^["']/, '').startsWith('!')) return true
  }
  return false
}

async function readBoundedRegularFile(filePath, maxBytes) {
  let st
  try { st = await nodeLstat(filePath) } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, text: null, unsafe: false }
    return { exists: true, text: null, unsafe: true }
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) return { exists: true, text: null, unsafe: true }
  let fh
  try {
    fh = await nodeOpen(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    const buf = Buffer.allocUnsafe(Math.min(st.size, maxBytes))
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await fh.read(buf, offset, buf.length - offset, offset)
      if (bytesRead <= 0) break
      offset += bytesRead
    }
    return { exists: true, text: buf.subarray(0, offset).toString('utf8'), unsafe: false }
  } catch {
    return { exists: true, text: null, unsafe: true }
  } finally {
    await fh?.close?.().catch(() => {})
  }
}

async function hasHostileLocalGitConfig(startDir) {
  let cur = startDir
  for (let depth = 0; depth < 64; depth++) {
    const dotGit = path.join(cur, '.git')
    let st = null
    try { st = await nodeLstat(dotGit) } catch (err) { if (err?.code !== 'ENOENT') return true }
    if (st) {
      if (st.isSymbolicLink()) return true
      let gitDir = null
      if (st.isDirectory()) {
        gitDir = dotGit
      } else if (st.isFile()) {
        const ptr = await readBoundedRegularFile(dotGit, 4096)
        if (ptr.unsafe || !ptr.text) return true
        const m = /^gitdir:\s*(.+)$/m.exec(ptr.text)
        if (!m) return true
        gitDir = path.resolve(cur, m[1].trim())
        try {
          const gst = await nodeLstat(gitDir)
          if (gst.isSymbolicLink() || !gst.isDirectory()) return true
        } catch { return true }
      } else {
        return true
      }
      const configFiles = [path.join(gitDir, 'config')]
      const common = await readBoundedRegularFile(path.join(gitDir, 'commondir'), 4096)
      if (common.unsafe) return true
      if (common.exists && common.text?.trim()) {
        const commonDir = path.resolve(gitDir, common.text.trim())
        configFiles.push(path.join(commonDir, 'config'))
      }
      for (const cfgPath of configFiles) {
        const cfg = await readBoundedRegularFile(cfgPath, MAX_GIT_CONFIG_BYTES)
        if (cfg.unsafe) return true
        if (cfg.exists && cfg.text && hasDangerousGitConfigText(cfg.text)) return true
      }
      return false
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return false
}

/**
 * createGitTargetInspector({ execFile?, lstat?, env?, limits? }) → async ({ cwd, paths }) → { targets: { [absPath]: info }, git: { dirty } | null }
 *   info: { exists, kind: 'dir'|'file'|'other'|null, trackedFiles, ignored } or { ..., unknown: true } when git could not answer
 */
export function createGitTargetInspector({ execFile = nodeExecFile, lstat = nodeLstat, realpath = nodeRealpath, env = process.env, limits = {} } = {}) {
  const rawLimits = limits && typeof limits === 'object' ? limits : {}
  const max = {
    paths: boundInt(rawLimits.paths, GIT_FACTS_LIMITS.paths, 1, 256),
    timeoutMs: boundInt(rawLimits.timeoutMs, GIT_FACTS_LIMITS.timeoutMs, 50, 60_000),
    maxBuffer: boundInt(rawLimits.maxBuffer, GIT_FACTS_LIMITS.maxBuffer, 1024, 16 * 1024 * 1024),
  }
  const safeEnv = env && typeof env === 'object' ? env : {}
  const git = (cwd, args) => new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, ...args], { timeout: max.timeoutMs, maxBuffer: max.maxBuffer, windowsHide: true, env: { PATH: safeEnv.PATH ?? '', HOME: safeEnv.HOME ?? '', ...ENV } },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout ?? ''))))
  })
  const escapesRealCwd = async (target, normCwd, realCwd, realPrefix) => {
    if (realCwd === null) return false
    let probe = path.resolve(target)
    for (;;) {
      try {
        const realProbe = await realpath(probe)
        return realProbe !== realCwd && !realProbe.startsWith(realPrefix)
      } catch (err) {
        if (err?.code !== 'ENOENT') return true
        try {
          const st = await lstat(probe)
          if (typeof st?.isSymbolicLink === 'function' && st.isSymbolicLink()) return true
        } catch { /* non-existent segment, walk up */ }
        if (probe === normCwd) return false
        const parent = path.dirname(probe)
        if (parent === probe) return false
        probe = parent
      }
    }
  }
  return async function inspect({ cwd, paths } = {}) {
    const targets = {}
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.includes('\0')) return { targets, git: null }
    const normCwd = path.resolve(cwd)
    const cwdPrefix = normCwd === path.sep ? path.sep : normCwd + path.sep
    let realCwd = null
    try { realCwd = await realpath(normCwd) } catch { realCwd = null }
    const realPrefix = realCwd === null ? '' : (realCwd === path.sep ? path.sep : realCwd + path.sep)
    const list = (Array.isArray(paths) ? paths : []).filter(p => {
      if (typeof p !== 'string' || !p || p.includes('\0')) return false
      const resolved = path.resolve(p)
      return resolved === normCwd || resolved.startsWith(cwdPrefix)
    }).slice(0, max.paths)
    let repo = true
    if (execFile === nodeExecFile && realCwd !== null && await hasHostileLocalGitConfig(realCwd)) repo = false
    if (repo) {
      try { await git(cwd, ['rev-parse', '--is-inside-work-tree']) } catch { repo = false }
    }
    for (const target of list) {
      let exists = false, kind = null
      const statTarget = path.resolve(target)
      try { const stat = await lstat(statTarget); exists = true; kind = stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other' } catch { exists = false }
      const outsideCwd = await escapesRealCwd(target, normCwd, realCwd, realPrefix)
      const extra = outsideCwd ? { outsideCwd: true } : {}
      if (!repo) { targets[target] = { exists, kind, trackedFiles: 0, ignored: false, unknown: true, ...extra }; continue }
      try {
        let trackedFiles
        try { trackedFiles = (await git(cwd, ['ls-files', '-z', '--', target])).split('\0').filter(Boolean).length }
        catch (error) { if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') trackedFiles = 9999; else throw error }
        let ignored = false
        try { await git(cwd, ['check-ignore', '-q', '--', target]); ignored = true } catch (error) { if (error?.code !== 1) throw error }
        targets[target] = { exists, kind, trackedFiles, ignored, ...extra }
      } catch { targets[target] = { exists, kind, trackedFiles: 0, ignored: false, unknown: true, ...extra } }
    }
    let dirty = null
    if (repo) { try { dirty = (await git(cwd, ['status', '--porcelain', '--untracked-files=no', '-z'])).length > 0 } catch { dirty = null } }
    return { targets, git: dirty === null ? null : { dirty } }
  }
}
