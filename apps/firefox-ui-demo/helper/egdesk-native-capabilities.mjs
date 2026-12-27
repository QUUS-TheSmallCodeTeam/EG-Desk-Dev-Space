import { NATIVE_COMPACT_TOKENS } from './egdesk-host-compaction.mjs'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { cleanupActiveAsyncProbeDirsSync, fingerprintNativeExecutable, fingerprintNativeExecutableAsync, probeGeneratedNativeSchema, probeGeneratedNativeSchemaAsync, probeOptionalNativeSchemasAsync, probeThreadDeleteSchema, probeThreadDeleteSchemaAsync, probeTurnSteerSchema, probeTurnSteerSchemaAsync } from './codex-native-schema-probe.mjs'

// These exact versions were checked against their generated experimental
// schemas and the public App Server contract. Each selected binary must still
// pass the schema probe and executable fingerprint. Unknown versions stay shut.
export const NATIVE_SCHEMA_VERSION = '0.160.1'
// This exact Windows app build was checked against its generated experimental
// schema as well. Prerelease banners never authorize an unverified build.
// 0.171.0-alpha.13 (the ChatGPT.app Codex CLI, L4 a1 2026-11-26): its generated
// experimental schema passes the context and QA shape checks (fixture
// scripts/real-engine/fixtures/native-schema-0.171.0-alpha.13), its launcher and
// native binary are fingerprinted, the real engine ran EG-Desk's dynamic tools and
// additionalContext on it (11-25 real-engine checks), and effective isolation was
// measured on it (scripts/real-engine/codex-qa-isolation-check.mjs: the bounded
// thread proofs held; read-only + offline refused writes inside and outside the
// folder and the network, with working write and network controls).
// The alpha.13.2 probe fixture and upstream omission semantics are recorded in docs/decision-loop/reports/round-q/q-engine.md.
// 0.179.0-alpha.5.1 (the ChatGPT app's) and 0.180.0 (2026-12-24): their generated specs pass the same checks (fixtures native-schema-0.179.0-alpha.5.1
// and native-schema-0.180.0). Only the specs were compared: no message was sent to a real engine, and isolation was not measured, so they are not in the QA list.
const CONTEXT_CONTRACT_VERSIONS = new Set(['0.157.1', '0.160.1', '0.162.1', '0.163.0-alpha.10.2', '0.171.0-alpha.13', '0.171.0-alpha.13.2', '0.174.0-alpha.17', '0.179.0-alpha.5.1', '0.180.0'])
// Generated schema shape alone does not verify effective isolation for QA.
// 0.174.0-alpha.17 (2026-12-06): effective isolation measured on the installed
// binary in an isolated temp CODEX_HOME (scripts/real-engine/codex-qa-isolation-check.mjs:
// bounded thread attestation, MCP and computer-feature isolation held; read-only + offline
// refused writes inside/outside the folder and external/loopback network, with working controls).
const QA_POLICY_CONTRACT_VERSIONS = new Set(['0.160.1', '0.163.0-alpha.10.2', '0.171.0-alpha.13', '0.171.0-alpha.13.2', '0.174.0-alpha.17'])

// SUB-13: ordinary Chat follows a version range instead of the exact sets
// above, so an automatic CLI update keeps Chat running and the screen says
// 'verified' or 'not verified' (guidance, never a block). The experimental
// schema features (Context/Reader, bounded QA) keep their exact sets.
// Range policy pattern: t3code apps/server/src/provider/providerCompatibility.ts:57-101
// and packages/shared/src/semver.ts (MIT, Copyright (c) 2026 T3 Tools Inc.);
// the code here is our own.
//   supported   an exact version EG-Desk Chat was checked against
//   untested    at or above the minimum, not checked yet (Chat continues)
//   unsupported below the minimum (Chat may fail; the screen explains)
//   null        version unknown
export const ENGINE_VERSION_STATUSES = Object.freeze(['supported', 'untested', 'unsupported'])
// 0.162.1 is the schema the Chat usage, model list and account code was
// written against (codex-account-usage.mjs, codex-auth-state.mjs).
export const CODEX_CHAT_VERSION_POLICY = Object.freeze({
  verified: Object.freeze(['0.157.1', '0.160.1', '0.162.1', '0.163.0-alpha.10.2', '0.171.0-alpha.13', '0.171.0-alpha.13.2']),
  minimum: '0.157.0',
})

// EGDESK_CODEX_TOOLS_BY_SPEC=on (default off; whether to turn it on is the owner's to say): a Codex that updated itself keeps EG-Desk's tools without waiting for its
// version to be written into the list above. Its own generated spec then decides alone, so it must pass everything the spec check reads (context, the read-only
// shapes, and no field EG-Desk does not send). It says nothing about isolation: bounded execution (a web card on Codex) keeps its measured list.
export const CODEX_TOOLS_BY_SPEC_FLAG = 'EGDESK_CODEX_TOOLS_BY_SPEC'
const opensBySpec = (version, env) => env?.[CODEX_TOOLS_BY_SPEC_FLAG] === 'on' && !CONTEXT_CONTRACT_VERSIONS.has(version) && engineVersionStatus(version, CODEX_CHAT_VERSION_POLICY) === 'untested'
const readsSpec = (version, env) => CONTEXT_CONTRACT_VERSIONS.has(version) || opensBySpec(version, env)
// Whether the check came to an end. A version that was not read, or a spec that was to be read and was not, says nothing about this Codex.
const checkUnfinished = (version, env, proof, fingerprint) => !version || readsSpec(version, env) && (!proof || proof.contextContract === true && !/^[a-f0-9]{64}$/.test(fingerprint || ''))
const contextOpen = (version, env, proof) => proof?.contextContract === true && (CONTEXT_CONTRACT_VERSIONS.has(version) || opensBySpec(version, env) && proof.qaContract === true && proof.asksNothingNew === true)

const SEMVER = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/

function parseSemver(value) {
  const match = typeof value === 'string' && value.length <= 80 ? SEMVER.exec(value) : null
  return match ? { core: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4] ?? null } : null
}

function compareCore(left, right) {
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1
  return 0
}

export function engineVersionStatus(version, policy) {
  const parsed = parseSemver(version)
  if (!parsed) return null
  if (Array.isArray(policy?.verified) && policy.verified.includes(version)) return 'supported'
  const minimum = parseSemver(policy?.minimum)
  if (!minimum) return 'untested'
  const compared = compareCore(parsed.core, minimum.core)
  // A prerelease of the minimum itself comes before it.
  return compared < 0 || (compared === 0 && parsed.prerelease !== null) ? 'unsupported' : 'untested'
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

// These process-local overrides are an exact allowlist. No shell or config
// file is changed. With all variables unset, argv is the old launch.
// SUB-11: codexHome (absolute, an EG-Desk-owned profile folder) is returned as
// envOverrides.CODEX_HOME for the spawn. The bridge passes none today: Codex
// runs one app-server on the shared ~/.codex login until per-profile
// app-servers (own port, own process) are added.
/**
 * c23: EG-Desk's own model and effort for an own-tools thread (the same EGDESK_CODEX_MODEL / EGDESK_CODEX_EFFORT the launch builder reads, same
 * validation). null when neither is set; { model?, effort? } otherwise. Throws the launch builder's coded errors on a bad value.
 */
export function egdeskCodexSelectionFromEnv(env = process.env) {
  const hasModel = Object.hasOwn(env, 'EGDESK_CODEX_MODEL'), hasEffort = Object.hasOwn(env, 'EGDESK_CODEX_EFFORT')
  if (!hasModel && !hasEffort) return null
  const model = hasModel ? env.EGDESK_CODEX_MODEL : null, effort = hasEffort ? env.EGDESK_CODEX_EFFORT : null
  if (hasModel && (typeof model !== 'string' || !MODEL_ID.test(model))) throw Object.assign(new Error('EGDESK_CODEX_MODEL must be a bounded model identifier'), { code: 'INVALID_CODEX_MODEL_OVERRIDE' })
  if (hasEffort && (typeof effort !== 'string' || !REASONING_EFFORTS.has(effort))) throw Object.assign(new Error('EGDESK_CODEX_EFFORT must be a supported reasoning effort'), { code: 'INVALID_CODEX_EFFORT_OVERRIDE' })
  return { ...(hasModel ? { model } : {}), ...(hasEffort ? { effort } : {}) }
}

export function buildCodexAppServerLaunch({ env = process.env, listen, codexHome = null } = {}) {
  if (typeof listen !== 'string' || !listen) throw new TypeError('An app-server listen URL is required')
  if (codexHome != null && (typeof codexHome !== 'string' || !path.isAbsolute(codexHome) || codexHome.includes('\0') || codexHome.length > 4096)) {
    throw Object.assign(new Error('codexHome must be an absolute path'), { code: 'INVALID_CODEX_HOME' })
  }
  const hasModel = Object.hasOwn(env, 'EGDESK_CODEX_MODEL')
  const hasEffort = Object.hasOwn(env, 'EGDESK_CODEX_EFFORT')
  const disableMemories = Object.hasOwn(env, 'EGDESK_CODEX_DISABLE_MEMORIES')
  const model = hasModel ? env.EGDESK_CODEX_MODEL : null
  const effort = hasEffort ? env.EGDESK_CODEX_EFFORT : null
  if (hasModel && (typeof model !== 'string' || !MODEL_ID.test(model))) {
    throw Object.assign(new Error('EGDESK_CODEX_MODEL must be a bounded model identifier'), { code: 'INVALID_CODEX_MODEL_OVERRIDE' })
  }
  if (hasEffort && (typeof effort !== 'string' || !REASONING_EFFORTS.has(effort))) {
    throw Object.assign(new Error('EGDESK_CODEX_EFFORT must be a supported reasoning effort'), { code: 'INVALID_CODEX_EFFORT_OVERRIDE' })
  }
  if (disableMemories && env.EGDESK_CODEX_DISABLE_MEMORIES !== '1') {
    throw Object.assign(new Error('EGDESK_CODEX_DISABLE_MEMORIES accepts only 1'), { code: 'INVALID_CODEX_MEMORY_OVERRIDE' })
  }
  const args = ['app-server']
  if (hasModel) args.push('-c', `model=${JSON.stringify(model)}`)
  if (hasEffort) args.push('-c', `model_reasoning_effort=${JSON.stringify(effort)}`)
  if (disableMemories) args.push('-c', 'features.memories=false')
  if (env.EGDESK_COMPACT_BY_EGDESK === 'on') args.push('-c', `model_auto_compact_token_limit=${NATIVE_COMPACT_TOKENS}`)
  args.push('--listen', listen)
  return { args, configuredModel: model, configuredEffort: effort, hasOverrides: hasModel || hasEffort, disableMemories, envOverrides: codexHome ? { CODEX_HOME: codexHome } : {} }
}

// The shared app-server listens on a port, so unlike one on stdio it does not notice that the bridge that started it is gone
// (kill -9, a crash): it kept the port and every engine of the next bridge ended with "Address already in use".
// /bin/sh starts one small watcher and then becomes the engine itself (exec), so its PID, signals, output and exit code are the
// engine's own. The watcher holds the reading end of a pipe only the bridge can write to. When it closes, the watcher ends the
// engine, and only while that is still its own parent. It is told the engine's PID: an engine that ended at once has already left
// it to PID 1, which must never be taken for the engine. Codex takes the first SIGTERM as "finish the running turns first" and
// the next one as "end now", so it is sent again until the engine is gone.
const ENGINE_WATCH = `PATH=/usr/bin:/bin
[ "$1" -gt 1 ] || exit 0
while read -r line; do :; done
n=0
while [ "$n" -lt 15 ]; do
  now="$(ps -o ppid= -p "$$")" || exit 0
  [ "$((now))" -eq "$1" ] || exit 0
  kill -TERM "$1" || exit 0
  n=$((n + 1)); sleep 1
done`
const ENGINE_EXEC = 'exec 3<&0 </dev/null; /bin/sh -c "$1" egdesk-engine-watch "$$" <&3 >/dev/null 2>&1 & shift; exec "$@" 3<&-'
/** How the bridge starts the shared app-server: { command, args, stdin }. stdin stays open and unused; its closing is the signal. */
export function engineEndingWithBridge(executable, args, { platform = process.platform } = {}) {
  if (platform === 'win32') return { command: executable, args, stdin: 'ignore' }
  return { command: '/bin/sh', args: ['-c', ENGINE_EXEC, 'egdesk-engine', ENGINE_WATCH, executable, ...args], stdin: 'pipe' }
}

export async function verifyCodexMemoryFeatureDisabled(request) {
  const seen = new Set()
  let cursor = null, found = false
  const unavailable = () => Object.assign(new Error('Owned App Server did not confirm Memories disabled'), { code: 'CODEX_MEMORY_ISOLATION_UNVERIFIED' })
  for (let page = 0; page < 8; page++) {
    let result
    try { result = await request('experimentalFeature/list', { limit: 100, ...(cursor ? { cursor } : {}) }) }
    catch { throw unavailable() }
    if (!Array.isArray(result?.data)) throw unavailable()
    for (const feature of result.data) if (feature?.name === 'memories') {
      if (found || feature.enabled !== false) throw unavailable()
      found = true
    }
    if (result.nextCursor == null) {
      if (!found) throw unavailable()
      return { status: 'verified-disabled', feature: 'memories' }
    }
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || seen.has(result.nextCursor)) throw unavailable()
    seen.add(result.nextCursor)
    cursor = result.nextCursor
  }
  throw unavailable()
}

export function verifyCodexLaunchConfiguration(launch, result) {
  const config = result?.config
  const effectiveModel = typeof config?.model === 'string' && config.model ? config.model : null
  const effectiveEffort = typeof config?.model_reasoning_effort === 'string' && config.model_reasoning_effort ? config.model_reasoning_effort : null
  for (const [expected, actual] of [[launch.configuredModel, effectiveModel], [launch.configuredEffort, effectiveEffort]]) {
    if (expected !== null && actual === null) throw Object.assign(new Error('Codex did not report the configured model or reasoning effort'), { code: 'CODEX_LAUNCH_CONFIG_UNVERIFIED' })
    if (expected !== null && actual !== expected) throw Object.assign(new Error('Codex reported a different effective model or reasoning effort'), { code: 'CODEX_LAUNCH_CONFIG_MISMATCH' })
  }
  return { status: 'verified', configuredModel: launch.configuredModel, configuredEffort: launch.configuredEffort, effectiveModel, effectiveEffort }
}

// Run the same ordered metadata preflight used by the bridge before making
// Chat ready. If Memories isolation was requested, *any* failed preflight
// stops only the App Server child owned by that bridge, including a model or
// effort mismatch that happens before the Memories feature check.
export async function preflightOwnedAppServer({ launch, request, cwd, isCurrent = () => true, stopOwnedChild = () => {} }) {
  let modelProof = null, memoryProof = null, stage = 'model'
  try {
    if (launch.hasOverrides) {
      const config = await request('config/read', { includeLayers: false, cwd })
      if (!isCurrent()) return { stale: true }
      modelProof = verifyCodexLaunchConfiguration(launch, config)
    }
    stage = 'memories'
    if (launch.disableMemories) {
      memoryProof = await verifyCodexMemoryFeatureDisabled(request)
      if (!isCurrent()) return { stale: true }
    }
    return { stale: false, ready: true, reconnectBlocked: false, modelProof, memoryProof }
  } catch (error) {
    if (!isCurrent()) return { stale: true }
    if (launch.disableMemories) {
      try { stopOwnedChild() } catch {}
    }
    return { stale: false, ready: false, reconnectBlocked: true, failedStage: stage, error, modelProof, memoryProof }
  }
}

export function resolveCodexExecutable(env = process.env, { platform = process.platform } = {}) {
  const selected = env.EGDESK_CODEX_BIN || 'codex'
  const name = platform === 'win32' && !path.extname(selected) ? `${selected}.exe` : selected
  const searchPath = env.PATH || env.Path || env.path || ''
  const candidates = path.isAbsolute(selected) ? [selected] : /[\\/]/.test(selected) ? []
    : searchPath.split(platform === 'win32' ? ';' : path.delimiter).filter(Boolean).map(dir => path.join(dir, name))
  for (const candidate of candidates) {
    try { accessSync(candidate, constants.X_OK); if (statSync(candidate).isFile()) return realpathSync(candidate) } catch {}
  }
  throw new Error('Configured Codex executable is unavailable; set EGDESK_CODEX_BIN to an existing absolute executable path')
}

export function inspectNativeCapabilities({ executable, env = process.env, cwd = process.cwd(), run = spawnSync, probe = probeGeneratedNativeSchema, fingerprint = fingerprintNativeExecutable, deleteProbe = probeThreadDeleteSchema, steerProbe = probeTurnSteerSchema }) {
  const result = run(executable, ['--version'], { env, cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'] })
  const version = result.status === 0 ? String(result.stdout || '').trim().match(/^codex-cli (\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/)?.[1] || null : null
  let proof = null, binaryFingerprint = null
  if (readsSpec(version, env)) {
    try {
      proof = probe({ executable, env, cwd, run })
      if (proof?.contextContract && /^[a-f0-9]{64}$/.test(proof.schemaFingerprint || '')) binaryFingerprint = fingerprint(executable)
    } catch { proof = null; binaryFingerprint = null }
  }
  // Reuse the optional results from a complete probe. If the context schema could not be read,
  // check each optional contract separately, just as for a version outside the context list.
  let deleteFingerprint = null, deleteBinary = binaryFingerprint
  try {
    deleteFingerprint = proof ? proof.threadDeleteSchemaFingerprint ?? null : version ? deleteProbe({ executable, env, cwd, run }) : null
    if (/^[a-f0-9]{64}$/.test(deleteFingerprint || '') && !deleteBinary) deleteBinary = fingerprint(executable)
  } catch { deleteFingerprint = null }
  const threadDelete = /^[a-f0-9]{64}$/.test(deleteFingerprint || '') && /^[a-f0-9]{64}$/.test(deleteBinary || '')
  // turn/steer (c23): a capability of this binary's own generated schema, for any identified version (no version pin); it covers a plain message
  // steered into a working turn only, never additional context (that stays the board peer contract).
  let steerFingerprint = null, steerBinary = deleteBinary || binaryFingerprint
  try {
    steerFingerprint = proof ? proof.turnSteerSchemaFingerprint ?? null : version ? steerProbe({ executable, env, cwd, run }) : null
    if (/^[a-f0-9]{64}$/.test(steerFingerprint || '') && !steerBinary) steerBinary = fingerprint(executable)
  } catch { steerFingerprint = null }
  const steerContract = /^[a-f0-9]{64}$/.test(steerFingerprint || '') && /^[a-f0-9]{64}$/.test(steerBinary || '')
    ? createHash('sha256').update(`steer\0${version}\0${steerBinary}\0${steerFingerprint}`).digest('hex') : null
  const contextContract = contextOpen(version, env, proof) && /^[a-f0-9]{64}$/.test(binaryFingerprint || '')
  const qaContract = contextContract && QA_POLICY_CONTRACT_VERSIONS.has(version) && proof.qaContract === true
  const contractFingerprint = contextContract ? createHash('sha256').update(`${version}\0${binaryFingerprint}\0${proof.schemaFingerprint}`).digest('hex') : null
  return {
    executable, version, schemaVersion: NATIVE_SCHEMA_VERSION,
    // Ordinary Chat (range policy); schemaMatch stays the exact experimental contract.
    versionStatus: engineVersionStatus(version, CODEX_CHAT_VERSION_POLICY),
    schemaMatch: contextContract, experimentalApi: true,
    dynamicTools: contextContract, readerReadOnly: contextContract,
    qaReadOnly: qaContract,
    // This source version's handler validates expectedTurnId and enqueues the
    // untrusted additional context. Never infer either fact from ordinary chat.
    boardPeerContract: contextContract && version === '0.162.1' && /^[a-f0-9]{64}$/.test(proof?.boardPeerSchemaFingerprint || '')
      ? createHash('sha256').update(contractFingerprint + '\0' + proof.boardPeerSchemaFingerprint).digest('hex') : null,
    // The generated schema of this binary lists thread/delete with { threadId }: deleting a conversation also deletes its native thread.
    threadDelete,
    // A plain message may be steered into a working turn: the schema of this binary has turn/steer in the shape verifyTurnSteerSchema reads.
    steerContract,
    binaryFingerprint: contextContract ? binaryFingerprint : null,
    schemaFingerprint: contextContract ? proof.schemaFingerprint : null,
    contractFingerprint,
    ...(checkUnfinished(version, env, proof, binaryFingerprint) ? { unfinished: true } : {}),
  }
}

/**
 * What one Codex binary can do, as the generated schema of THAT binary says (L1 c22): dynamicTools (the Context contract), ephemeral (thread/start's
 * `ephemeral`, part of the same contract), turnSteer (the verified peer-input contract of turn/steer) and threadDelete. Each binary is probed on its
 * own (a profile's app-server may run another build than the shared one) and remembered by path, size and modification time, so a replaced binary is
 * probed again. A probe that fails or did not finish (`unfinished`) is not remembered. Nothing here is inherited from another binary.
 */
export function capabilitiesOf(native) {
  if (!native || typeof native !== 'object') return null
  return Object.freeze({
    version: typeof native.version === 'string' ? native.version : null,
    dynamicTools: native.dynamicTools === true, qaReadOnly: native.qaReadOnly === true, ephemeral: native.schemaMatch === true,
    turnSteer: typeof native.boardPeerContract === 'string' && native.boardPeerContract.length > 0, threadDelete: native.threadDelete === true,
    boardPeerContract: typeof native.boardPeerContract === 'string' ? native.boardPeerContract : null,
    steer: typeof native.steerContract === 'string' && native.steerContract.length > 0, steerContract: typeof native.steerContract === 'string' ? native.steerContract : null,
    executable: native.executable ?? null,
    ...(native.unfinished === true ? { unfinished: true } : {}),
  })
}
/** Which file a path is now: a replaced Codex is another file at the same path. null when it cannot be read. */
export function executableStamp(executable, stat = statSync) {
  try { const s = stat(executable); return `${executable}\0${s.size}\0${Math.round(s.mtimeMs)}` } catch { return null }
}
export function createNativeCapabilityCache({ inspect = inspectNativeCapabilities, stat = statSync, env = process.env, cwd = process.cwd() } = {}) {
  const seen = new Map()
  return function forExecutable(executable) {
    if (typeof executable !== 'string' || !executable) return null
    const key = executableStamp(executable, stat)
    if (!key) return null
    if (seen.has(key)) return seen.get(key)
    let caps = null
    try { caps = capabilitiesOf(inspect({ executable, env, cwd })) } catch { caps = null }
    if (caps && !caps.unfinished) { seen.set(key, caps); while (seen.size > 16) seen.delete(seen.keys().next().value) }
    return caps
  }
}

// EGDESK_PERF_ASYNC_STARTUP_PROBE-BEGIN
const activeAsyncProbeChildren = new Set()

function terminateAsyncProbeChild(child, sig = 'SIGKILL') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  try { child.kill(sig) } catch {}
  if (Number.isInteger(child.pid) && child.pid > 0) {
    try { process.kill(child.pid, sig) } catch {}
  }
}

export function cleanupActiveAsyncProbesSync() {
  for (const child of [...activeAsyncProbeChildren]) {
    activeAsyncProbeChildren.delete(child)
    terminateAsyncProbeChild(child, 'SIGKILL')
  }
  cleanupActiveAsyncProbeDirsSync()
}

function failClosedCapabilities(executable) {
  return {
    executable, version: null, schemaVersion: NATIVE_SCHEMA_VERSION,
    versionStatus: null,
    schemaMatch: false, experimentalApi: true,
    dynamicTools: false, readerReadOnly: false, qaReadOnly: false,
    boardPeerContract: null,
    threadDelete: false,
    steerContract: null,
    binaryFingerprint: null,
    schemaFingerprint: null,
    contractFingerprint: null,
  }
}

function runCommandAsync(executable, args, { env, cwd, encoding = 'utf8', timeout = 5000, maxBuffer = 4096, signal } = {}) {
  if (signal?.aborted) {
    return Promise.resolve({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('Native probe aborted'), { code: 'ABORT_ERR' }), aborted: true })
  }
  return new Promise((resolve, reject) => {
    let child
    let onAbort = null
    const cleanupChild = () => {
      if (child) activeAsyncProbeChildren.delete(child)
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort)
        onAbort = null
      }
    }
    try {
      child = execFile(executable, args, {
        env, cwd, encoding, timeout, maxBuffer, shell: false, windowsHide: true,
        ...(signal ? { signal, killSignal: 'SIGKILL' } : {}),
      }, (error, stdout, stderr) => {
        cleanupChild()
        if (error) {
          if (error?.code === 'EGUARD' || String(error?.message || '').includes('EGUARD')) {
            reject(error)
            return
          }
          resolve({ status: typeof error.code === 'number' ? error.code : null, stdout: stdout ?? '', stderr: stderr ?? '', error })
          return
        }
        resolve({ status: 0, stdout: stdout ?? '', stderr: stderr ?? '', error: null })
      })
    } catch (error) {
      cleanupChild()
      if (error?.code === 'EGUARD' || String(error?.message || '').includes('EGUARD')) {
        reject(error)
        return
      }
      resolve({ status: null, stdout: '', stderr: '', error })
      return
    }
    if (child) {
      activeAsyncProbeChildren.add(child)
      child.once('exit', () => activeAsyncProbeChildren.delete(child))
      child.once('close', () => activeAsyncProbeChildren.delete(child))
      if (signal) {
        onAbort = () => terminateAsyncProbeChild(child, 'SIGKILL')
        if (signal.aborted) {
          onAbort()
        } else {
          signal.addEventListener('abort', onAbort, { once: true })
        }
      }
      child.stdin?.on?.('error', () => {})
      try { child.stdin?.end() } catch {}
    }
  })
}

export async function inspectNativeCapabilitiesAsync({ executable, env = process.env, cwd = process.cwd(), run = runCommandAsync, probe = probeGeneratedNativeSchemaAsync, fingerprint = fingerprintNativeExecutableAsync, deleteProbe, steerProbe, optionalProbe = probeOptionalNativeSchemasAsync, signal }) {
  if (signal?.aborted) return failClosedCapabilities(executable)
  const result = await run(executable, ['--version'], { env, cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'], ...(signal ? { signal } : {}) })
  if (signal?.aborted) return failClosedCapabilities(executable)
  const version = result?.status === 0 ? String(result.stdout || '').trim().match(/^codex-cli (\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/)?.[1] || null : null
  const runFingerprint = () => (signal ? fingerprint(executable, { signal }) : fingerprint(executable))
  let proof = null, binaryFingerprint = null
  if (readsSpec(version, env)) {
    try {
      proof = await probe({ executable, env, cwd, run, ...(signal ? { signal } : {}) })
      if (signal?.aborted) return failClosedCapabilities(executable)
      if (proof?.contextContract && /^[a-f0-9]{64}$/.test(proof.schemaFingerprint || '')) binaryFingerprint = await runFingerprint()
    } catch { proof = null; binaryFingerprint = null }
  }
  if (signal?.aborted) return failClosedCapabilities(executable)
  let sharedOptional = null
  const customOptionalProbes = deleteProbe !== undefined || steerProbe !== undefined
  if (!proof && version && !customOptionalProbes) {
    try { sharedOptional = await optionalProbe({ executable, env, cwd, run, ...(signal ? { signal } : {}) }) } catch { sharedOptional = null }
  }
  if (signal?.aborted) return failClosedCapabilities(executable)
  let deleteFingerprint = null, deleteBinary = binaryFingerprint
  try {
    deleteFingerprint = proof
      ? proof.threadDeleteSchemaFingerprint ?? null
      : version
        ? (customOptionalProbes ? await (deleteProbe ?? probeThreadDeleteSchemaAsync)({ executable, env, cwd, run, ...(signal ? { signal } : {}) }) : sharedOptional?.threadDeleteSchemaFingerprint ?? null)
        : null
    if (signal?.aborted) return failClosedCapabilities(executable)
    if (/^[a-f0-9]{64}$/.test(deleteFingerprint || '') && !deleteBinary) deleteBinary = await runFingerprint()
  } catch { deleteFingerprint = null }
  if (signal?.aborted) return failClosedCapabilities(executable)
  const threadDelete = /^[a-f0-9]{64}$/.test(deleteFingerprint || '') && /^[a-f0-9]{64}$/.test(deleteBinary || '')
  let steerFingerprint = null, steerBinary = deleteBinary || binaryFingerprint
  try {
    steerFingerprint = proof
      ? proof.turnSteerSchemaFingerprint ?? null
      : version
        ? (customOptionalProbes ? await (steerProbe ?? probeTurnSteerSchemaAsync)({ executable, env, cwd, run, ...(signal ? { signal } : {}) }) : sharedOptional?.turnSteerSchemaFingerprint ?? null)
        : null
    if (signal?.aborted) return failClosedCapabilities(executable)
    if (/^[a-f0-9]{64}$/.test(steerFingerprint || '') && !steerBinary) steerBinary = await runFingerprint()
  } catch { steerFingerprint = null }
  if (signal?.aborted) return failClosedCapabilities(executable)
  const steerContract = /^[a-f0-9]{64}$/.test(steerFingerprint || '') && /^[a-f0-9]{64}$/.test(steerBinary || '')
    ? createHash('sha256').update(`steer\0${version}\0${steerBinary}\0${steerFingerprint}`).digest('hex') : null
  const contextContract = contextOpen(version, env, proof) && /^[a-f0-9]{64}$/.test(binaryFingerprint || '')
  const qaContract = contextContract && QA_POLICY_CONTRACT_VERSIONS.has(version) && proof.qaContract === true
  const contractFingerprint = contextContract ? createHash('sha256').update(`${version}\0${binaryFingerprint}\0${proof.schemaFingerprint}`).digest('hex') : null
  return {
    executable, version, schemaVersion: NATIVE_SCHEMA_VERSION,
    versionStatus: engineVersionStatus(version, CODEX_CHAT_VERSION_POLICY),
    schemaMatch: contextContract, experimentalApi: true,
    dynamicTools: contextContract, readerReadOnly: contextContract,
    qaReadOnly: qaContract,
    boardPeerContract: contextContract && version === '0.162.1' && /^[a-f0-9]{64}$/.test(proof?.boardPeerSchemaFingerprint || '')
      ? createHash('sha256').update(contractFingerprint + '\0' + proof.boardPeerSchemaFingerprint).digest('hex') : null,
    threadDelete,
    steerContract,
    binaryFingerprint: contextContract ? binaryFingerprint : null,
    schemaFingerprint: contextContract ? proof.schemaFingerprint : null,
    contractFingerprint,
    ...(checkUnfinished(version, env, proof, binaryFingerprint) ? { unfinished: true } : {}),
  }
}
// EGDESK_PERF_ASYNC_STARTUP_PROBE-END

const RECHECK_MS = Object.freeze([5000, 30000, 300000])
let endsAtExit = false
/**
 * Asks again, beside the work, about a Codex whose check did not finish (a busy Mac), for as long as the same process of the same file runs: a file
 * replaced meanwhile is another Codex than the running one. `found` gets the finished answer; `still` is called each time it did not finish again.
 */
export function recheckUnfinishedCapabilities(capabilities, { inspect = inspectNativeCapabilitiesAsync, stamp = executableStamp, current = () => true, found, still = () => {},
  delays = RECHECK_MS, setTimer = setTimeout } = {}) {
  const executable = capabilities?.executable, file = capabilities?.unfinished === true ? stamp(executable) : null
  if (!file) return
  // A question still open when EG-Desk ends goes with it (its process and its folder). Where every check finished, the way out is as it was.
  if (!endsAtExit) { endsAtExit = true; process.once('exit', () => { try { cleanupActiveAsyncProbesSync() } catch {} }) }
  const same = () => current() && stamp(executable) === file
  const ask = turn => {
    const timer = setTimer(async () => {
      if (!same()) return
      let next = null
      try { next = await inspect({ executable }) } catch { /* asked again below */ }
      if (!same()) return
      if (next && next.unfinished !== true) { found(next); return }
      still()
      ask(turn + 1)
    }, delays[Math.min(turn, delays.length - 1)])
    timer?.unref?.()
  }
  ask(0)
}
