// node egdesk-ontology-codex-hook-probe.mjs [--cwd <directory>] [--wiki-root <reviewed absolute checkout>]
// A fresh app-server listing only. Neither enabled nor trusted proves delivery.
import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { findRepo, mainCheckoutForHooks } from '../../../plugins/egdesk-dev-wiki/src/readers.mjs'
import { fileText, installHome, privateDir, releaseState, stat } from '../../../plugins/egdesk-dev-wiki/src/install/paths.mjs'
import { configuredPaths } from '../../../plugins/egdesk-dev-wiki/src/install/release.mjs'
import { validateCapability } from '../helper/egdesk-ontology-capabilities.mjs'
export { probeCodexWikiHooks } from '../helper/egdesk-ontology-capabilities.mjs'

const events = ['sessionStart', 'userPromptSubmit', 'preToolUse', 'subagentStart', 'postToolUse', 'stop']
const hookEvents = new Set([...events, 'preModelRequest', 'postModelRequest', 'permissionRequest',
    'preCompact', 'postCompact', 'sessionEnd', 'subagentStop', 'interrupt'])
const hookSources = new Set(['system', 'user', 'project', 'mdm', 'sessionFlags', 'plugin', 'cloudRequirements',
    'cloudManagedConfig', 'legacyManagedConfigFile', 'legacyManagedConfigMdm', 'unknown'])
const trustStates = ['managed', 'untrusted', 'trusted', 'modified']
const versionPattern = /^\d{1,5}\.\d{1,6}\.\d{1,6}$/
const unknown = { presence: 'unknown', trust: 'unknown', activation: 'unknown' }

function report(version, error, rows = events.map(eventName => ({ eventName, ...unknown }))) {
    const at = new Date().toISOString()
    // Fingerprint the public observation, never paths, profile bindings or opaque server hashes.
    const sourceHash = createHash('sha256').update(JSON.stringify({ version, error, events: rows })).digest('hex')
    // A failed handshake gives us no version to attach a capability to.
    const records = version === null ? [] : ['presence', 'trust', 'activation'].map(aspect => {
        // Count events, never commands. Mixed yes/no is measurable, but even
        // one unresolved event makes this aspect's exact total unknowable.
        const state = rows.every(row => row[aspect] === rows[0][aspect]) ? rows[0][aspect] : 'unknown'
        const complete = !error && rows.length === events.length &&
            rows.every(row => row[aspect] === 'yes' || row[aspect] === 'no')
        return validateCapability({
            feature: 'hooks', target: aspect === 'presence' ? 'codex-hook-list' : 'codex-wiki-hooks',
            provider: 'codex', version, environment: 'session', aspect, layer: 'virtual',
            kind: 'observation', source: 'inspection', state, at, sourceHash, timeSlice: 'present',
            ...(complete ? { observedCount: rows.filter(row => row[aspect] === 'yes').length, expectedCount: events.length } : {}),
        }, { allowObservation: true })
    })
    return { version, at, error, events: rows, records }
}

const wrapperFile = 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki'
const quoted = file => '"' + file.replace(/["\\$\x60]/g, '\\$&') + '"'

// An installed launcher is outside Git. Recognize only the local installation
// bound to this exact project config. Never follow a path supplied by hooks/list.
// Identifying a launcher does not grant trust or demonstrate hook execution.
function installedWrapper(repo) {
    try {
        const base = privateDir(installHome())
        if (configuredPaths(base, repo).codex !== path.join(repo, '.codex/hooks.json')) return null
        const { commit } = releaseState(base)
        const release = privateDir(path.join(base, 'releases', commit))
        const launcher = path.join(privateDir(path.join(base, 'bin')), 'egdesk-dev-wiki')
        const owned = (file, executable) => {
            const info = stat(file)
            return info?.isFile() && info.nlink === 1 && info.uid === process.getuid() &&
                !(info.mode & 0o022) && (!executable || (info.mode & 0o100))
        }
        if (!owned(launcher, true) || !owned(path.join(base, 'node'), true)) return null
        for (const name of ['src/install/launcher.sh', 'bin/managed-hook.mjs', 'bin/egdesk-dev-wiki.mjs']) {
            const file = path.join(release, 'plugins/egdesk-dev-wiki', name)
            const expected = readFileSync(new URL('../../../plugins/egdesk-dev-wiki/' + name, import.meta.url), 'utf8')
            if (!owned(file, false) || fileText(file) !== expected) return null
            if (name.endsWith('/launcher.sh') && fileText(launcher) !== expected) return null
        }
        return releaseState(base)?.commit === commit ? quoted(launcher) : null
    } catch { return null }
}

// Only an operator-supplied checkout is inspected here. A sibling must link back
// to the same main repository, and neither its root nor its wrapper may be an alias.
function validWikiRoot(root, wikiRoot) {
    try {
        if (typeof wikiRoot !== 'string' || !path.isAbsolute(wikiRoot) || realpathSync.native(wikiRoot) !== wikiRoot)
            return false
        const project = mainCheckoutForHooks(root) ?? root
        if (wikiRoot !== project && mainCheckoutForHooks(wikiRoot) !== project) return false
        const repo = findRepo(wikiRoot)
        const file = path.join(wikiRoot, wrapperFile)
        return repo?.known && repo.root === wikiRoot && realpathSync.native(file) === file && statSync(file).isFile()
    } catch { return false }
}

// Match exactly what codex-config generates, including its optional literal binding.
// Compare quoted strings directly. Never pass hook text to a shell or open a path from it.
const binding = /^\/usr\/bin\/env EGDESK_DEV_WIKI_ONTOLOGY_DIR="(\/[\p{L}\p{M}\p{N}_.() /-]*)" EGDESK_DEV_WIKI_ONTOLOGY_PROFILE=[a-f0-9]{64} /u
function commandKind(hook, wrappers) {
    if (hook.handlerType !== 'command') return 'wrongCommand'
    const prefix = binding.exec(hook.command)
    if (prefix && path.resolve(prefix[1]) !== prefix[1]) return 'wrongCommand'
    const plain = hook.command.slice(prefix?.[0].length ?? 0)
    const suffix = ' hook ' + hook.eventName[0].toUpperCase() + hook.eventName.slice(1)
    if (!plain.endsWith(suffix)) return 'wrongCommand'
    const wrapper = plain.slice(0, -suffix.length)
    if (wrappers.includes(wrapper)) return 'match'
    return /^"\/(?:[^"\\$\x60\r\n\0]|\\["\\$\x60])+\/bin\/egdesk-dev-wiki"$/.test(wrapper)
        ? 'unverifiedRoot' : 'wrongCommand'
}

// v0.180.0 HooksListResponse. Missing booleans and unknown trust values are not negatives.
function validHook(h) {
    return hookEvents.has(h?.eventName) && hookSources.has(h.source) &&
        typeof h.sourcePath === 'string' && path.isAbsolute(h.sourcePath) &&
        typeof h.key === 'string' && typeof h.currentHash === 'string' &&
        Number.isInteger(h.displayOrder) && Number.isInteger(h.timeoutSec) && h.timeoutSec >= 0 &&
        typeof h.isManaged === 'boolean' && typeof h.enabled === 'boolean' && trustStates.includes(h.trustStatus) &&
        (h.handlerType === 'command' ? typeof h.command === 'string' :
            h.handlerType === 'mcpTool' ? typeof h.server === 'string' && typeof h.tool === 'string' :
                h.handlerType === 'prompt' || h.handlerType === 'agent')
}

/** Validate one cwd's hooks/list result. Only fixed event names and public fields leave this function. */
export function validateCodexHookList(result, { cwd, root, mainRoot, wikiRoot, version }) {
    if (typeof version !== 'string' || !versionPattern.test(version)) return report(null, 'invalid-version')
    if (wikiRoot !== undefined && !validWikiRoot(root, wikiRoot)) return report(version, 'invalid-wiki-root')
    if (!Array.isArray(result?.data)) return report(version, 'invalid-response')
    if (result.data.length !== 1 || result.data[0]?.cwd !== cwd)
        return report(version, 'unexpected-cwd')
    const { hooks, errors, warnings } = result.data[0]
    // This protocol has one complete list per cwd. A summary or a page
    // cannot establish which events were absent from the complete list.
    if (Object.keys(result).some(key => key !== 'data') ||
        Object.keys(result.data[0]).some(key => !['cwd', 'hooks', 'errors', 'warnings'].includes(key)) ||
        !Array.isArray(hooks) || !Array.isArray(errors) || !Array.isArray(warnings))
        return report(version, 'invalid-response')
    if (errors.length) return report(version, 'list-errors')
    if (warnings.length) return report(version, 'list-warnings')
    if (!hooks.every(validHook)) return report(version, 'invalid-response')

    const configs = new Map([[path.join(root, '.codex/hooks.json'), 'local']])
    if (mainRoot && mainRoot !== root) configs.set(path.join(mainRoot, '.codex/hooks.json'), 'main')
    const wrappers = [root, mainRoot, wikiRoot].filter(Boolean).map(dir => quoted(path.join(dir, wrapperFile)))
    const byOrigin = new Map()

    const rows = events.map(eventName => {
        const counts = { local: 0, main: 0, otherSource: 0, wrongCommand: 0 }
        let match
        for (const h of hooks) {
            if (h.eventName !== eventName) continue
            const origin = configs.get(h.sourcePath)
            if (!origin || h.source !== 'project' || h.pluginId != null || h.environmentId != null) {
                counts.otherSource++
                continue
            }
            let kind = commandKind(h, wrappers)
            if (kind === 'unverifiedRoot' && h.command.includes('/.local/share/egdesk-dev-wiki/bin/egdesk-dev-wiki"')) {
                if (!byOrigin.has(origin)) byOrigin.set(origin, installedWrapper(origin === 'main' ? mainRoot : root))
                const managed = byOrigin.get(origin)
                if (managed) kind = commandKind(h, [managed])
            }
            if (kind === 'match') {
                counts[origin]++
                match = h
            } else counts[kind] = (counts[kind] ?? 0) + 1
        }
        if (counts.unverifiedRoot) return { eventName, counts, issue: 'unverified-wiki-root', ...unknown }
        if (!match) {
            const issue = counts.wrongCommand ? 'wrong-command' : counts.otherSource ? 'other-source' : 'missing'
            return { eventName, counts, issue, ...unknown, presence: 'no' }
        }
        if (counts.local + counts.main > 1) return { eventName, counts, issue: 'duplicate', ...unknown }
        const { trustStatus, enabled } = match
        // Managed policy is not user approval. Activation reports the independent enabled bit.
        return {
            eventName, counts, issue: null, presence: 'yes', trustStatus, enabled,
            trust: match.isManaged || trustStatus === 'managed' ? 'unknown' : trustStatus === 'trusted' ? 'yes' : 'no',
            activation: enabled ? 'yes' : 'no',
        }
    })
    return report(version, null, rows)
}

function listHooks(scope, timeoutMs, launch) {
    const { cwd } = scope
    return new Promise(resolve => {
        const child = launch('codex', ['app-server', '--listen', 'stdio://'], {
            cwd, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
        })
        let version = null
        let pending = ''
        let done = false
        const timer = setTimeout(() => finish('timeout'), timeoutMs)
        function finish(error, result, closed = false) {
            if (done) return
            const output = error ? report(version, error) : validateCodexHookList(result, { ...scope, version })
            done = true
            clearTimeout(timer)
            if (!closed) {
                // Let our own stdio server finish on EOF, with a bound for a hung server.
                const cleanup = setTimeout(() => child.kill('SIGKILL'), 500)
                cleanup.unref()
                child.once('close', () => clearTimeout(cleanup))
                child.stdin.end()
                child.stdout.destroy()
            }
            resolve(output)
        }
        const disconnected = () => finish('connection-error')
        child.once('error', disconnected)
        child.once('close', () => finish('connection-error', null, true))
        child.stdin.on('error', disconnected)
        child.stdout.on('error', disconnected)
        child.stdout.once('end', disconnected)

        const send = request => child.stdin.write(JSON.stringify(request) + '\n')
        function receive(message) {
            if (typeof message?.method === 'string') return // No notifications or server requests are acted on.
            if (message?.id !== (version ? 2 : 1)) return finish('invalid-response')
            if (message.error) return finish(version ? 'list-rpc-error' : 'initialize-error')
            if (version) return finish(null, message.result)
            const agent = message.result?.userAgent
            const observed = typeof agent === 'string' && /^[\w. -]{1,80}\/(\d{1,5}\.\d{1,6}\.\d{1,6})(?:\s|$)/.exec(agent)
            if (!observed) return finish('invalid-version')
            version = observed[1]
            send({ method: 'initialized' })
            send({ id: 2, method: 'hooks/list', params: { cwds: [cwd] } })
        }
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', chunk => {
            if (done) return
            pending += chunk
            if (pending.length > 2 * 1024 * 1024) return finish('invalid-response')
            let end
            while (!done && (end = pending.indexOf('\n')) >= 0) {
                const line = pending.slice(0, end)
                pending = pending.slice(end + 1)
                if (!line.trim()) continue
                try { receive(JSON.parse(line)) } catch { finish('invalid-response') }
            }
        })
        send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'egdesk_hook_probe', version: '1.0.0' } } })
    })
}

// The CLI needs only the redacted report. The opt-in host entry point also
// binds each fresh record in process, never a parsed report supplied by a caller.
export async function readCodexWikiHooks({ cwd = process.cwd(), wikiRoot, timeoutMs = 10000, launch = childProcess.spawn } = {}, bind) {
    let scope
    try {
        cwd = realpathSync.native(cwd)
        if (!statSync(cwd).isDirectory()) return report(null, 'invalid-workspace')
        const repo = findRepo(cwd)
        if (!repo?.known) return report(null, 'invalid-workspace')
        if (wikiRoot !== undefined && !validWikiRoot(repo.root, wikiRoot)) return report(null, 'invalid-wiki-root')
        scope = { cwd, root: repo.root, mainRoot: mainCheckoutForHooks(repo.root), wikiRoot }
    } catch { return report(null, 'invalid-workspace') }
    try {
        // An injected transport can exercise the protocol, but its replies
        // must not acquire the authority of an actual local inspection.
        const local = launch === childProcess.spawn
        const result = await listHooks(scope, timeoutMs, launch)
        return local && bind ? { ...result, records: result.records.map(r => bind(r, scope.root)) } : result
    }
    catch { return report(null, 'connection-error') }
}

function parseOptions(args) {
    const options = {}
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i] === '--cwd' ? 'cwd' : args[i] === '--wiki-root' ? 'wikiRoot' : null
        const value = args[i + 1]
        if (!key || Object.hasOwn(options, key) || !value || value.startsWith('--')) return null
        options[key] = value
    }
    return options
}

if (import.meta.main) {
    const options = parseOptions(process.argv.slice(2))
    const output = options ? await readCodexWikiHooks(options) : report(null, 'invalid-arguments')
    process.stdout.write(JSON.stringify(output) + '\n')
    if (output.error) process.exitCode = 1
}
