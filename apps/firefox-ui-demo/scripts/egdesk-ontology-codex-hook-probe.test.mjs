import assert from 'node:assert/strict'
import childProcess, { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { mainCheckoutForHooks, readOntologyTimeline, REPO_MARKERS } from '../../../plugins/egdesk-dev-wiki/src/readers.mjs'
import { capabilityContext, timelineProofs } from '../../../plugins/egdesk-dev-wiki/src/capability-evidence.mjs'
import { bindHostObservation, capabilityWorkspace, planCapabilityChange, projectWikiReaderGraph, validateCapability } from '../helper/egdesk-ontology-capabilities.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import { probeCodexWikiHooks, validateCodexHookList } from './egdesk-ontology-codex-hook-probe.mjs'

const scope = { cwd: '/fixture/tree/apps', root: '/fixture/tree', mainRoot: '/fixture/main', version: '0.180.0' }
const names = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'SubagentStart', 'PostToolUse', 'Stop']
const profile = 'c'.repeat(64)
const prefix = '/usr/bin/env EGDESK_DEV_WIKI_ONTOLOGY_DIR="/fixture/work space" EGDESK_DEV_WIKI_ONTOLOGY_PROFILE=' + profile + ' '
const wrapper = dir => '"' + dir + '/plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki"'
const config = dir => dir + '/.codex/hooks.json'
function hooksFor({ root, mainRoot } = scope) {
    return names.map((event, index) => ({
        handlerType: 'command', command: prefix + wrapper(root) + ' hook ' + event,
        eventName: event[0].toLowerCase() + event.slice(1), source: 'project', sourcePath: config(mainRoot),
        trustStatus: 'trusted', enabled: true, isManaged: false, environmentId: null, pluginId: null,
        currentHash: 'private-hash', key: 'private-key-' + index, displayOrder: index, timeoutSec: 10,
        statusMessage: 'private-status', matcher: null, async: false,
    }))
}
const listing = (hooks, cwd = scope.cwd) => ({ data: [{ cwd, hooks, errors: [], warnings: [] }] })
const inspect = hooks => validateCodexHookList(listing(hooks), scope)
const states = output => output.records.map(r => r.state)
function checkCounts(output, ...expected) {
    assert.equal(output.records.length, expected.length)
    for (const [index, r] of output.records.entries()) {
        const value = expected[index]
        assert.equal(Object.hasOwn(r, 'observedCount'), value !== null)
        assert.equal(Object.hasOwn(r, 'expectedCount'), value !== null)
        if (value !== null) assert.deepEqual([r.observedCount, r.expectedCount], [value, names.length])
    }
}
const assertPrivate = output => assert.doesNotMatch(JSON.stringify(output),
    /\/|private-|EGDESK_|egdesk-dev-wiki|c{64}|execution|delivery|userAgent|codexHome/)

test('main project file and linked wrapper yield only six public observations and three validated records', () => {
    const output = inspect(hooksFor())
    assert.equal(output.error, null)
    assert.equal(output.version, scope.version)
    assert.equal(new Date(output.at).toISOString(), output.at)
    assert.deepEqual(output.events.map(e => e.eventName), hooksFor().map(h => h.eventName))
    assert.ok(output.events.every(e => e.counts.main === 1 && e.counts.local === 0 && e.issue === null &&
        e.presence === 'yes' && e.trustStatus === 'trusted' && e.enabled && e.trust === 'yes' && e.activation === 'yes'))
    assert.deepEqual(output.records.map(r => [r.target, r.aspect, r.state]), [
        ['codex-hook-list', 'presence', 'yes'], ['codex-wiki-hooks', 'trust', 'yes'],
        ['codex-wiki-hooks', 'activation', 'yes'],
    ])
    checkCounts(output, names.length, names.length, names.length)
    for (const r of output.records) {
        assert.deepEqual(validateCapability(r, { allowObservation: true }), r)
        assert.throws(() => bindHostObservation(r, checkout), { code: 'CAPABILITY_PROBE_REQUIRED' })
        assert.throws(() => planCapabilityChange({}, r), { code: 'CAPABILITY_PROBE_REQUIRED' })
        assert.deepEqual([r.feature, r.provider, r.version, r.environment, r.layer, r.kind, r.source, r.timeSlice, r.at],
            ['hooks', 'codex', scope.version, 'session', 'virtual', 'observation', 'inspection', 'present', output.at])
        assert.equal(r.sourceHash, output.records[0].sourceHash)
    }
    assertPrivate(output)
})

test('local file, main wrapper, unrelated files and conflicting duplicates stay distinct', () => {
    const [one] = hooksFor()
    const local = { ...one, sourcePath: config(scope.root), command: wrapper(scope.mainRoot) + ' hook SessionStart' }
    const foreign = [
        { ...one, sourcePath: config('/fixture/sibling') }, { ...one, source: 'user' },
        { ...one, pluginId: 'private-plugin' }, { ...one, environmentId: 'private-env' },
    ]
    const other = inspect(foreign).events[0]
    assert.equal(other.issue, 'other-source')
    assert.equal(other.counts.otherSource, 4)
    assert.equal(other.trust, 'unknown')
    const actual = inspect([...foreign, { ...local, trustStatus: 'untrusted' }]).events[0]
    assert.equal(actual.counts.local, 1)
    assert.equal(actual.trust, 'no')
    assert.equal(actual.activation, 'yes')
    for (const extra of [one, { ...local, enabled: false }]) {
        const duplicate = inspect([one, extra]).events[0]
        assert.equal(duplicate.issue, 'duplicate')
        assert.equal(duplicate.counts.main + duplicate.counts.local, 2)
        assert.equal(duplicate.trust, 'unknown')
        assert.equal(duplicate.activation, 'unknown')
    }
    assertPrivate(inspect([...foreign, local]))
})

test('only the generated literal wiki command for this event and checkout qualifies', () => {
    const [h] = hooksFor()
    for (const command of [
        'other', 'echo ' + h.command, h.command + ' && other', h.command + '\n', h.command + ' extra',
        h.command.replace('SessionStart', 'Stop'), h.command.replace('hook ', 'hook-agy '),
        h.command.replace(scope.root, '/fixture/$(other)'), h.command.replace(profile, 'not-a-profile'),
        h.command.replace(scope.root, 'relative'), h.command.replace(scope.root, '/fixture/" other "'),
        h.command.replace('work space', '$(other)'), h.command.replace('work space', 'dir/../dir'),
        h.command.replace('env ', 'env OTHER=1 '),
    ]) {
        const row = inspect([{ ...h, command }]).events[0]
        assert.equal(row.issue, 'wrong-command')
        assert.equal(row.presence, 'no')
        assert.equal(row.trust, 'unknown')
        assert.equal(row.activation, 'unknown')
    }
    for (const handlerType of ['agent', 'prompt', 'mcpTool']) {
        const row = inspect([{ ...h, handlerType, server: 'private-server', tool: 'private-tool' }]).events[0]
        assert.equal(row.issue, 'wrong-command')
    }
    const output = inspect([{ ...h, trustStatus: 'modified', enabled: false }, { ...h, command: 'other' }])
    assert.equal(output.events[0].trust, 'no')
    assert.equal(output.events[0].activation, 'no')
    assert.equal(output.events[0].counts.wrongCommand, 1)
    assertPrivate(output)
})

test('unreviewed wiki locations are inconclusive even alongside a trusted command', () => {
    const hooks = hooksFor({ ...scope, root: '/fixture/unreviewed' })
    for (const list of [hooks, hooks.map(h => ({ ...h, command: h.command.slice(prefix.length) })),
        [...hooksFor(), ...hooks]]) {
        const output = inspect(list)
        assert.deepEqual(states(output), ['unknown', 'unknown', 'unknown'])
        assert.ok(output.events.every(e => e.issue === 'unverified-wiki-root' && e.counts.unverifiedRoot === 1 &&
            e.presence === 'unknown' && !Object.hasOwn(e, 'trustStatus') && !Object.hasOwn(e, 'enabled')))
        assertPrivate(output)
    }
    const elsewhere = inspect(hooks.map(h => ({ ...h, sourcePath: config('/fixture/other') })))
    assert.ok(elsewhere.events.every(e => e.issue === 'other-source'))
    assert.deepEqual(states(elsewhere), ['no', 'unknown', 'unknown'])
})

test('the fixed installation is checked per project, without inferring trust from activation', t => {
    const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'hook-home-')))
    const original = process.env.HOME
    t.after(() => {
        if (original === undefined) delete process.env.HOME
        else process.env.HOME = original
        rmSync(home, { recursive: true, force: true })
    })
    process.env.HOME = home
    const base = path.join(home, '.local/share/egdesk-dev-wiki')
    const commit = 'a'.repeat(40), id = 'b'.repeat(36)
    const activation = path.join(base, 'activations', id)
    const release = path.join(base, 'releases', commit, 'plugins/egdesk-dev-wiki')
    const launcher = path.join(base, 'bin/egdesk-dev-wiki')
    for (const dir of [path.dirname(launcher), activation, path.join(release, 'src/install'),
        path.join(release, 'bin'), path.join(base, 'configured')]) mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(path.join(base, 'node'), '', { mode: 0o700 })
    writeFileSync(path.join(activation, 'state.json'), JSON.stringify({ commit, previous: null }))
    symlinkSync('../../releases/' + commit, path.join(activation, 'release'))
    symlinkSync('activations/' + id, path.join(base, 'current'))
    for (const file of ['src/install/launcher.sh', 'bin/managed-hook.mjs', 'bin/egdesk-dev-wiki.mjs']) {
        copyFileSync(new URL('../../../plugins/egdesk-dev-wiki/' + file, import.meta.url), path.join(release, file))
    }
    const template = path.join(release, 'src/install/launcher.sh')
    copyFileSync(template, launcher)
    chmodSync(launcher, 0o700)
    const hooks = hooksFor().map(h => ({ ...h, trustStatus: 'modified', command: h.command.replace(wrapper(scope.root), '"' + launcher + '"') }))
    const unverified = list => {
        const result = inspect(list)
        assert.ok(result.events.every(row => row.issue === 'unverified-wiki-root'))
        checkCounts(result, null, null, null)
        assertPrivate(result)
    }
    unverified(hooks)
    const key = createHash('sha256').update(scope.mainRoot).digest('hex')
    writeFileSync(path.join(base, 'configured', key + '.json'), JSON.stringify({ codex: config(scope.mainRoot) }))
    const result = inspect(hooks)
    assert.ok(result.events.every(row => row.counts.main === 1 && row.trustStatus === 'modified'))
    checkCounts(result, 6, 0, 6)
    assertPrivate(result)
    unverified(hooks.map(h => ({ ...h, sourcePath: config(scope.root) })))
    unverified(hooks.map(h => ({ ...h, command: h.command.replace(home, home + '/other') })))
    writeFileSync(launcher, 'changed')
    unverified(hooks)
    rmSync(launcher)
    symlinkSync(template, launcher)
    unverified(hooks)
    rmSync(launcher)
    copyFileSync(template, launcher)
    chmodSync(launcher, 0o700)
    writeFileSync(path.join(release, 'bin/managed-hook.mjs'), 'changed')
    unverified(hooks)
})

test('mixed, missing, modified, managed and disabled results cannot imply unanimous approval', () => {
    assert.deepEqual(states(inspect([])), ['no', 'unknown', 'unknown'])
    const partial = inspect(hooksFor().slice(1))
    assert.equal(partial.events[0].issue, 'missing')
    assert.deepEqual(states(partial), ['unknown', 'unknown', 'unknown'])
    for (const trustStatus of ['untrusted', 'modified', 'managed']) {
        const output = inspect(hooksFor().map(h => ({ ...h, trustStatus })))
        assert.deepEqual(states(output), ['yes', trustStatus === 'managed' ? 'unknown' : 'no', 'yes'])
        assert.equal(output.events[0].trustStatus, trustStatus)
    }
    assert.deepEqual(states(inspect(hooksFor().map(h => ({ ...h, enabled: false })))), ['yes', 'yes', 'no'])
    const mixed = hooksFor()
    mixed[0].enabled = false
    assert.deepEqual(states(inspect(mixed)), ['yes', 'yes', 'unknown'])
})

test('count only resolved stages of a full listing, including explicit zero and mixed yes/no', () => {
    const all = names.length
    const hooks = hooksFor()
    checkCounts(inspect([]), 0, null, null)
    checkCounts(inspect(hooks.slice(1)), all - 1, null, null)
    checkCounts(inspect([...hooks, hooks[0]]), null, null, null)
    checkCounts(inspect([...hooks, { ...hooks[0], source: 'user' }]), all, all, all)
    checkCounts(inspect(hooks.map(h => ({ ...h, enabled: false, trustStatus: 'modified' }))), all, 0, 0)
    hooks[0].trustStatus = 'untrusted'
    hooks[0].enabled = false
    hooks[1].enabled = false
    const mixed = inspect(hooks)
    checkCounts(mixed, all, all - 1, all - 2)
    assert.deepEqual(states(mixed), ['yes', 'unknown', 'unknown'])
    hooks[2].isManaged = true
    checkCounts(inspect(hooks), all, null, all - 2)
    hooks[2].command = wrapper('/fixture/unverified') + ' hook PreToolUse'
    checkCounts(inspect(hooks), null, null, null)
    assertPrivate(mixed)
})

test('only the public findings affect the fingerprint, independent of location, order and identifiers', () => {
    const moved = { ...scope, cwd: '/elsewhere', root: '/elsewhere', mainRoot: '/base' }
    const hooks = hooksFor(moved).reverse().map(h => ({ ...h, currentHash: 'private-changed',
        key: 'private-other', command: h.command.replace(profile, 'd'.repeat(64)).replace('/fixture', '/moved') }))
    const { version, error, events, records } = inspect(hooksFor())
    const first = records[0].sourceHash
    assert.equal(first, createHash('sha256').update(JSON.stringify({ version, error, events })).digest('hex'))
    const reread = () => validateCodexHookList(listing(hooks, moved.cwd), moved).records[0].sourceHash
    assert.equal(first, reread())
    hooks[0].trustStatus = 'modified'
    assert.notEqual(first, reread())
})

test('wrong cwd, list errors, warnings and malformed rows are inconclusive and redact diagnostics', () => {
    const result = listing(hooksFor())
    const [entry] = result.data
    for (const [data, error] of [
        [[], 'unexpected-cwd'], [[entry, entry], 'unexpected-cwd'], [[{ ...entry, cwd: scope.mainRoot }], 'unexpected-cwd'],
        [[{ ...entry, errors: [{ message: 'private-error', path: '/fixture/path' }] }], 'list-errors'],
        [[{ ...entry, warnings: ['private-warning'] }], 'list-warnings'],
        [[{ ...entry, errors: undefined }], 'invalid-response'],
        [[{ ...entry, hooks: [], summary: { observedCount: 83 } }], 'invalid-response'],
        [[{ ...entry, partial: true }], 'invalid-response'],
        ...[{ enabled: 'true' }, { eventName: 'SessionStart' }, { trustStatus: 'private-value' },
            { command: null }, { sourcePath: 'relative' }, { handlerType: 'other' }].map(change =>
            [[{ ...entry, hooks: [{ ...entry.hooks[0], ...change }] }], 'invalid-response']),
    ]) {
        const output = validateCodexHookList({ data }, scope)
        checkCounts(output, null, null, null)
        assert.equal(output.error, error)
        assert.deepEqual(states(output), ['unknown', 'unknown', 'unknown'])
        assert.ok(output.events.every(e => e.presence === 'unknown'))
        assertPrivate(output)
    }
    checkCounts(validateCodexHookList({ ...result, nextCursor: 'private-cursor' }, scope), null, null, null)
})

// In-memory stdio only. Do not start Codex or touch host configuration in tests.
const cwd = realpathSync.native(fileURLToPath(new URL('.', import.meta.url)))
const checkout = path.resolve(cwd, '../../..')

test('reviewed source must be a canonical checkout of the same project, independent of script location', async () => {
    const project = mainCheckoutForHooks(checkout) ?? checkout
    const target = { cwd: project, root: project, version: scope.version }
    const data = listing(hooksFor({ root: checkout, mainRoot: project }), project)
    const explicit = validateCodexHookList(data, { ...target, wikiRoot: checkout })
    assert.deepEqual(states(explicit), ['yes', 'yes', 'yes'])
    assertPrivate(explicit)
    if (project !== checkout) {
        assert.deepEqual(states(validateCodexHookList(data, target)), ['unknown', 'unknown', 'unknown'])
    }
    const foreign = validateCodexHookList(listing(hooksFor()), { ...scope, wikiRoot: checkout })
    assert.equal(foreign.error, 'invalid-wiki-root')
    assert.deepEqual(states(foreign), ['unknown', 'unknown', 'unknown'])
    let launches = 0
    for (const wikiRoot of [null, '', '.', cwd, checkout + '/.', checkout + '/missing', checkout + '/apps/..']) {
        const result = await probeCodexWikiHooks({ cwd, wikiRoot, launch: () => { launches++ } })
        assert.equal(result.error, 'invalid-wiki-root')
        assertPrivate(result)
    }
    assert.equal(launches, 0)
})

const handshake = { id: 1, result: { userAgent: 'Host App/0.180.0 (private-os 1.2.3)', codexHome: '/fixture/home',
    platformFamily: 'unix', platformOs: 'private-os' } }
function host(reply, directory = cwd) {
    const requests = []
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
    child.stdin.on('finish', () => child.emit('close'))
    child.stdin.on('data', chunk => {
        const request = JSON.parse(chunk)
        requests.push(request)
        queueMicrotask(() => reply(request, child))
    })
    const launch = (...args) => {
        assert.deepEqual(args, ['codex', ['app-server', '--listen', 'stdio://'],
            { cwd: directory, shell: false, stdio: ['pipe', 'pipe', 'ignore'] }])
        return child
    }
    return { launch, requests, child }
}

test('fresh stage counts survive SQLite, a legacy predecessor and both public readers only in their own checkout', async t => {
    const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'hook-counts-')))
    const root = path.join(dir, 'tree')
    mkdirSync(path.join(root, '.git'), { recursive: true })
    for (const marker of REPO_MARKERS) {
        mkdirSync(path.dirname(path.join(root, marker)), { recursive: true })
        writeFileSync(path.join(root, marker), '')
    }
    const env = { EGDESK_DEV_WIKI_ONTOLOGY_DIR: dir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile }
    mkdirSync(path.join(dir, profile), { mode: 0o700 })
    const store = openOntologyStore({ dbPath: path.join(dir, profile, 'ontology.sqlite') })
    t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
    const workspace = capabilityWorkspace(root)
    store.importGraph({ schemaVersion: 1, wikiWorkspaces: [workspace], nodes: [], edges: [], snapshots: [],
        occurrences: [], referenceEdges: [] })
    const probe = async hooks => {
        const { launch } = host((request, server) => {
            if (request.id === 1) server.stdout.write(JSON.stringify(handshake) + '\n')
            if (request.id === 2) server.stdout.write(JSON.stringify({ id: 2, result: listing(hooks, root) }) + '\n')
        }, root)
        // Keep the real validation and workspace binding behind an in-memory process stub.
        const stub = t.mock.method(childProcess, 'spawn', launch)
        try {
            const result = await probeCodexWikiHooks({ cwd: root, launch: stub })
            assert.equal(result.error, null)
            return result.records
        } finally { stub.mock.restore() }
    }
    const take = records => store.recordCapabilitySnapshot({
        subject: 'workspace-wiki-settings', concept: 'dev-wiki', layer: 'virtual', timeSlice: 'present',
        parts: records.map(observation => ({ key: observation.aspect, observation,
            parentKey: observation.aspect === 'presence' ? null : 'presence' })),
        expectedGraphHash: store.status().graphHash,
    }, { root })
    const hooks = hooksFor({ root, mainRoot: root })
    const records = await probe(hooks)
    const before = take(records.map(({ observedCount, expectedCount, ...old }) =>
        bindHostObservation({ ...old, at: '2024-01-01T00:00:00.000Z' }, root)))
    const hash = store.status().graphHash
    for (const record of records) {
        assert.ok(Object.isFrozen(record))
        assert.throws(() => bindHostObservation(record, dir), { code: 'CAPABILITY_UNAVAILABLE' })
        assert.throws(() => planCapabilityChange({}, record, capabilityWorkspace(dir)), { code: 'CAPABILITY_UNAVAILABLE' })
        const copy = JSON.parse(JSON.stringify(record))
        assert.throws(() => bindHostObservation(copy, root), { code: 'CAPABILITY_PROBE_REQUIRED' })
        assert.throws(() => take([copy]), { code: 'CAPABILITY_PROBE_REQUIRED' })
    }
    const other = await probe([...hooks, { ...hooks[0], source: 'user' }])
    assert.throws(() => take([records[0], other[1], records[2]]), { code: 'CAPABILITY_INVALID' })
    assert.equal(store.status().graphHash, hash)
    const after = take(records)
    assert.equal(take(records).unchanged, true)
    const graph = store.readGraph()
    const view = projectWikiReaderGraph(graph, { root })
    const present = view.snapshots.find(s => s.snapshotId === after.snapshotId)
    assert.equal(present.continuesFrom, before.snapshotId)
    assert.equal(present.referenceEdges.filter(e => e.relation === 'continues_as').length, records.length + 1)
    checkCounts({ records: view.readerEvidence.filter(e => e.snapshotId === before.snapshotId) }, null, null, null)
    checkCounts({ records: view.readerEvidence.filter(e => e.snapshotId === after.snapshotId) }, ...records.map(() => names.length))
    assert.deepEqual(projectWikiReaderGraph(graph, { root: dir }).readerEvidence, [])
    assert.doesNotMatch(JSON.stringify(view), /sourceHash|wikiWorkspace|private-|\.codex|EGDESK_|[a-f0-9]{64}/)
    const timeline = readOntologyTimeline(env, root, rows => timelineProofs(rows, root))
    assert.equal(timeline.snapshots.find(s => s.snapshotId === after.snapshotId).continuesFrom, before.snapshotId)
    const text = capabilityContext({ env, root }, { phase: 'question', query: 'Codex 훅 목록과 승인', max: 3000 })
    assert.equal(text.split(names.length + '/' + names.length + '개').length - 1, records.length)
    assert.match(text, /실행·수신은 별도 확인/)
    assert.doesNotMatch(text, /private-|EGDESK_|\.codex|[a-f0-9]{32}|위키 근거 수신 있음/)
    assert.equal(store.integrity().ok, true)
    const latest = graph.nodes.find(n => n.capability?.record?.aspect === 'trust' && n.timeSlice === 'present')
    latest.capability.scope = 'private'
    assert.ok(!projectWikiReaderGraph(graph, { root }).readerEvidence.some(e => e.aspect === 'trust' && e.expectedCount))

    // A mixed result can stand alone. Its predecessor must retain its own
    // count even when the complete composition no longer describes now.
    hooks[0].enabled = false
    const [, , activation] = await probe(hooks)
    const saved = store.recordCapability({ record: activation, expectedGraphHash: store.status().graphHash }, { root })
    const updated = projectWikiReaderGraph(store.readGraph(), { root })
    const current = updated.readerEvidence.find(e => e.snapshotId === saved.snapshotId)
    assert.equal(current.state, 'unknown')
    checkCounts({ records: [current] }, names.length - 1)
    assert.ok(updated.readerEvidence.some(e => e.aspect === 'activation' && e.timeSlice === 'past' &&
        e.observedCount === names.length && e.expectedCount === names.length))
    const mixed = capabilityContext({ env, root }, { phase: 'question', query: 'Codex 훅 활성화', max: 3000 })
    assert.ok(mixed.includes('활성화 ' + (names.length - 1) + '/' + names.length + '개'))
    assert.equal(store.integrity().ok, true)
})

test('stdio client sends just the ordered handshake and one absolute-cwd query, ignoring notifications', async () => {
    const { launch, requests, child } = host((request, server) => {
        if (request.id === 1) {
            server.stdout.write('{"method":"private-notice"}\n' + JSON.stringify(handshake).slice(0, 10))
            server.stdout.write(JSON.stringify(handshake).slice(10) + '\n')
        }
        if (request.id === 2) {
            const hooks = hooksFor({ root: checkout, mainRoot: checkout })
            server.stdout.write(JSON.stringify({ id: 2, result: listing(hooks, cwd) }) + '\n')
        }
    })
    const result = await probeCodexWikiHooks({ cwd, wikiRoot: checkout, launch })
    assert.equal(result.error, null)
    assert.equal(result.version, scope.version)
    assert.ok(result.events.every(e => e.counts.local === 1))
    checkCounts(result, names.length, names.length, names.length)
    for (const record of result.records) {
        assert.throws(() => planCapabilityChange({}, record), { code: 'CAPABILITY_PROBE_REQUIRED' })
    }
    assert.deepEqual(states(result), ['yes', 'yes', 'yes'])
    assert.deepEqual(requests.map(r => r.method), ['initialize', 'initialized', 'hooks/list'])
    assert.deepEqual(requests[2].params, { cwds: [cwd] })
    assert.equal(child.stdin.writableEnded, true)
    assertPrivate(result)
})

test('timeout, pipe failure, invalid protocol and RPC errors do not become missing hooks', async () => {
    for (const [error, answer] of [
        ['timeout', () => {}], ['connection-error', s => s.stdin.emit('error', new Error('private-error'))],
        ['connection-error', s => s.stdout.end()], ['connection-error', s => s.emit('close')],
        ['invalid-response', s => s.stdout.write('private-output\n')],
        ['invalid-response', s => s.stdout.write('{"id":3,"result":{}}\n')],
        ['list-rpc-error', s => s.stdout.write('{"id":2,"error":{"message":"private-error"}}\n')],
    ]) {
        const { launch, child } = host((request, server) => {
            if (request.id === 1) server.stdout.write(JSON.stringify(handshake) + '\n')
            if (request.id === 2) answer(server)
        })
        const result = await probeCodexWikiHooks({ cwd, launch, timeoutMs: 50 })
        assert.equal(result.error, error)
        checkCounts(result, null, null, null)
        assert.deepEqual(states(result), ['unknown', 'unknown', 'unknown'])
        assert.ok(child.stdin.writableEnded || child.listenerCount('close') === 0)
        assertPrivate(result)
    }
})

test('no fabricated version or capability on failed initialization, and no follow-up call', async () => {
    for (const [error, answer] of [
        ['connection-error', s => s.emit('error', new Error('private-spawn'))],
        ['initialize-error', s => s.stdout.write('{"id":1,"error":{"message":"private-error"}}\n')],
        ['invalid-version', s => s.stdout.write('{"id":1,"result":{"userAgent":"private-os 1.2.3"}}\n')],
    ]) {
        const { launch, requests } = host((_, server) => answer(server))
        const output = await probeCodexWikiHooks({ cwd, launch })
        assert.equal(output.error, error)
        assert.equal(output.version, null)
        assert.deepEqual(output.records, [])
        assert.deepEqual(requests.map(r => r.method), ['initialize'])
        assertPrivate(output)
    }
})

test('CLI argument failure produces a single redacted JSON line', () => {
    const file = path.join(cwd, 'egdesk-ontology-codex-hook-probe.mjs')
    for (const args of [['--private-flag'], ['--wiki-root'], ['--wiki-root', checkout, '--wiki-root', checkout]]) {
        const child = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' })
        assert.equal(child.status, 1)
        assert.equal(child.stdout.split('\n').length, 2)
        assert.equal(JSON.parse(child.stdout).error, 'invalid-arguments')
        assertPrivate(child.stdout)
    }
})
