#!/usr/bin/env node
// PreToolUse command hook for Codex (prototype, c13). NOT installed anywhere: see scripts/codex-hooks/README.md.
// Reads one JSON object on stdin, writes nothing or the deny shape on stdout (helper/egdesk-gate-hook-core.mjs). No dependencies.
import { lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GATE_HOOK_ENV, gateHookMain } from '../helper/egdesk-gate-hook-core.mjs'
import { gateNote } from '../helper/egdesk-gate-hook-broker.mjs'

const MAX_STDIN_BYTES = 1024 * 1024
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const HOSTILE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
const PATH_CONTROL = /[\u0000-\u001f\u007f]/
const SHELL_NAMES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'fish'])
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/

function denyOutput(reasons = ['unresolved_target']) {
  const reason = gateNote({ status: 'gate_unavailable', reasons, next: 'tell_user_and_stop' })
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })
}

function validateHookEnv(env) {
  const rawUrl = env?.[GATE_HOOK_ENV.url]
  const rawToken = env?.[GATE_HOOK_ENV.token]
  const hasAny = (typeof rawUrl === 'string' && rawUrl.length > 0) || (typeof rawToken === 'string' && rawToken.length > 0)
  if (!hasAny) return { active: false, valid: false, url: null, token: null }
  if (typeof rawUrl !== 'string' || typeof rawToken !== 'string') return { active: true, valid: false, url: null, token: null }
  if (rawUrl !== rawUrl.trim() || PATH_CONTROL.test(rawUrl)) return { active: true, valid: false, url: null, token: null }
  if (rawToken.length < 16 || /[\s\u0000-\u001f\u007f]/.test(rawToken)) return { active: true, valid: false, url: null, token: null }
  let parsed
  try { parsed = new URL(rawUrl) } catch { return { active: true, valid: false, url: null, token: null } }
  if (parsed.protocol !== 'http:') return { active: true, valid: false, url: null, token: null }
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname)) return { active: true, valid: false, url: null, token: null }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return { active: true, valid: false, url: null, token: null }
  const port = Number(parsed.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { active: true, valid: false, url: null, token: null }
  if (!parsed.pathname.startsWith('/') || /%(?:2e|2f|5c|00)/i.test(rawUrl) || parsed.pathname.split('/').some(seg => seg === '..' || seg === '.')) {
    return { active: true, valid: false, url: null, token: null }
  }
  return { active: true, valid: true, url: parsed.href, token: rawToken }
}

function parseSafeJson(raw) {
  let forbidden = false
  const value = JSON.parse(raw, (key, val) => {
    if (FORBIDDEN_KEYS.has(key)) forbidden = true
    return val
  })
  if (forbidden || !value || typeof value !== 'object' || Array.isArray(value)) return null
  return value
}

export function normalizeHookCommand(raw) {
  if (typeof raw === 'string') {
    if (!raw.trim() || HOSTILE_CONTROL.test(raw)) return null
    return raw
  }
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(part => typeof part === 'string')) return null
  if (raw.some(part => HOSTILE_CONTROL.test(part))) return null
  let parts = [...raw]
  for (let depth = 0; depth < 4 && parts.length > 0; depth++) {
    let i = 0
    while (i < parts.length && ASSIGN.test(parts[i])) i++
    if (i > 0) parts = parts.slice(i)
    if (parts.length === 0) return null
    const base = path.posix.basename(parts[0]).toLowerCase()
    if (base === 'env') {
      let j = 1
      let hasChdir = false
      while (j < parts.length) {
        const tok = parts[j]
        if (tok === '--') { j++; break }
        if (tok === '-C' || tok === '--chdir' || tok.startsWith('--chdir=')) { hasChdir = true; break }
        if (tok === '-u' || tok === '--unset') { j += 2; continue }
        if (tok.startsWith('-') || ASSIGN.test(tok)) { j++; continue }
        break
      }
      if (hasChdir) break
      parts = parts.slice(j)
      continue
    }
    if (SHELL_NAMES.has(base)) {
      let j = 1
      let sawC = false
      while (j < parts.length) {
        const tok = parts[j]
        if (tok === '--') { j++; break }
        if (tok === '-o' || tok === '+o') { j += 2; continue }
        if (/^-[A-Za-z]+$/.test(tok)) {
          if (tok.includes('c')) { sawC = true; j++; break }
          j++
          continue
        }
        break
      }
      if (sawC) {
        if (parts[j] === '--') j++
        const inner = parts[j]
        if (typeof inner !== 'string' || !inner.trim() || HOSTILE_CONTROL.test(inner)) return null
        return inner
      }
    }
    break
  }
  if (parts.length === 0) return null
  const joined = parts.map(part => (/^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`)).join(' ')
  return joined.trim() ? joined : null
}

function normalizeAndVerifyCwd(rawCwd) {
  if (typeof rawCwd !== 'string' || !rawCwd.startsWith('/') || PATH_CONTROL.test(rawCwd)) return null
  const trimmed = rawCwd.length > 1 ? rawCwd.replace(/\/+$/, '') || '/' : rawCwd
  const segments = trimmed.split('/')
  if (segments.some(seg => seg === '..' || seg === '.')) return null
  let cur = trimmed
  for (;;) {
    let st = null
    try { st = lstatSync(cur) } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return null
    }
    if (st) {
      const darwinRootLink = process.platform === 'darwin' && (cur === '/tmp' || cur === '/var')
      if (st.isSymbolicLink() && !darwinRootLink) return null
      if (cur === trimmed && !st.isDirectory()) return null
    }
    const parent = path.posix.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return trimmed
}

async function delegateToCore(process, fetchImpl) {
  if (fetchImpl && fetchImpl !== globalThis.fetch) {
    return await gateHookMain(process, { fetchImpl })
  }
  await gateHookMain(process)
}

export async function runCodexGateHook(proc = process, { fetchImpl = globalThis.fetch } = {}) {
  const env = proc?.env && typeof proc.env === 'object' ? proc.env : {}
  const envCheck = validateHookEnv(env)
  if (!envCheck.active) {
    proc.exitCode = 0
    return
  }
  const failClosed = () => {
    proc.stdout.write(denyOutput(['unresolved_target']))
    proc.exitCode = 0
  }
  const chunks = []
  let size = 0
  try {
    for await (const chunk of proc.stdin) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > MAX_STDIN_BYTES) { failClosed(); return }
      chunks.push(buf)
    }
  } catch {
    failClosed()
    return
  }
  const rawStdin = Buffer.concat(chunks).toString('utf8')
  if (!rawStdin.trim()) { failClosed(); return }
  let input
  try { input = parseSafeJson(rawStdin) } catch { input = null }
  if (!input) { failClosed(); return }
  if (typeof input.hook_event_name !== 'string' || typeof input.tool_name !== 'string') { failClosed(); return }
  if (input.hook_event_name.toLowerCase() !== 'pretooluse' || input.tool_name.toLowerCase() !== 'bash') {
    proc.exitCode = 0
    return
  }
  if (!envCheck.valid) { failClosed(); return }
  const toolInput = input.tool_input
  if (!toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) { failClosed(); return }
  const command = normalizeHookCommand(toolInput.command)
  if (!command) { failClosed(); return }
  const cwd = normalizeAndVerifyCwd(input.cwd)
  if (!cwd) { failClosed(); return }
  const normalizedPayload = {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    cwd,
    session_id: typeof input.session_id === 'string' && !PATH_CONTROL.test(input.session_id) ? input.session_id : null,
    turn_id: typeof input.turn_id === 'string' && !PATH_CONTROL.test(input.turn_id) ? input.turn_id : null,
    tool_input: { command },
  }
  const sanitizedEnv = {
    [GATE_HOOK_ENV.url]: envCheck.url,
    [GATE_HOOK_ENV.token]: envCheck.token,
    ...(typeof env.HOME === 'string' && env.HOME && !PATH_CONTROL.test(env.HOME) ? { HOME: env.HOME } : {}),
  }
  const serialized = JSON.stringify(normalizedPayload)
  const sanitizedProc = {
    env: sanitizedEnv,
    stdin: (async function* () { yield Buffer.from(serialized, 'utf8') })(),
    stdout: { write: text => proc.stdout.write(text) },
    exitCode: 0,
  }
  try {
    await delegateToCore(sanitizedProc, fetchImpl)
    proc.exitCode = sanitizedProc.exitCode ?? 0
  } catch {
    failClosed()
  }
}

function isDirectEntry() {
  const arg = process.argv[1]
  if (!arg) return false
  try { return realpathSync.native(arg) === realpathSync.native(fileURLToPath(import.meta.url)) } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url))
  }
}

if (isDirectEntry()) {
  await runCodexGateHook(process)
}
