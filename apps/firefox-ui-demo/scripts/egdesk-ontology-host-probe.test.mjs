import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspect } from 'node:util'
import { projectLocalMac } from './egdesk-ontology-host-probe.mjs'

const modelQuery = ['/usr/sbin/sysctl', '-n', 'hw.model']
const versionQuery = ['/usr/bin/sw_vers', '-productVersion']

function emptyRoot(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'probe-canary-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function probe(root, { platform = 'darwin', model = 'Mac17,2\n', version = '26.6.2\n' } = {}) {
  const calls = []
  const run = (file, args, options) => {
    calls.push([file, ...args])
    const output = file === modelQuery[0] ? model : version
    if (output instanceof Error) throw output
    return options?.encoding && options.encoding !== 'buffer' ? output : Buffer.from(output)
  }
  return { calls, read: () => projectLocalMac({ root, platform, run }) }
}

function assertDevice(graph, target, version) {
  assert.equal(graph.readerOnly, true)
  assert.equal(graph.snapshots.length, 1)
  const [snapshot] = graph.snapshots
  assert.equal(snapshot.timeSlice, 'present')
  assert.equal(snapshot.status, 'observed')
  assert.equal(new Date(snapshot.evidenceAt).toISOString(), snapshot.evidenceAt)
  assert.equal(graph.readerEvidence.length, 2)
  assert.equal(graph.occurrences.length, 3)
  const part = (feature, name, layer) => {
    const proof = graph.readerEvidence.find(row => row.feature === feature)
    assert.ok(proof, feature)
    assert.equal(proof.snapshotId, snapshot.snapshotId)
    assert.equal(proof.at, snapshot.evidenceAt)
    assert.deepEqual([proof.kind, proof.source, proof.provider, proof.target, proof.state],
      ['observation', 'device', 'apple', name, 'yes'])
    const occurrence = graph.occurrences.find(row => row.refId === proof.refId)
    assert.equal(occurrence.layer, layer)
    return occurrence
  }
  const host = part('computer', target, 'physical')
  const os = part('operating-system', 'macos', 'virtual')
  assert.equal(host.parentRef, snapshot.rootRef)
  assert.equal(os.parentRef, host.refId)
  assert.equal(graph.readerEvidence.find(row => row.refId === os.refId).version, version)
  assert.doesNotMatch(JSON.stringify(graph),
    /probe-canary|sourceHash|wikiWorkspace|sourcePath|stdout|stderr|[a-f0-9]{64}|Mac\d+,\d+|sysctl|sw_vers|\\n/)
}

test('each local Mac projection uses just two queries and keeps one isolated in-memory observation', t => {
  const root = emptyRoot(t)
  const capture = (outputs, target, version) => {
    const { read, calls } = probe(root, outputs)
    const graph = read()
    assert.deepEqual(calls.toSorted(), [versionQuery, modelQuery])
    assertDevice(graph, target, version)
    assert.deepEqual(readdirSync(root), [])
    return graph
  }
  const first = capture({}, 'mac17-2', '26.6.2')
  const original = JSON.stringify(first)
  const second = capture({ model: 'Mac15,4\n', version: '14.3.1\n' }, 'mac15-4', '14.3.1')
  assert.doesNotMatch(JSON.stringify(second), /mac17-2|26\.6\.2/)
  assert.equal(JSON.stringify(first), original)
})

test('unsupported hosts, mixed output and command failures expose only a generic observation error', t => {
  const root = emptyRoot(t)
  const failure = Object.assign(new Error('private-canary ' + root), { stderr: 'private-canary' })
  for (const input of [
    { platform: 'linux' },
    { model: 'model: Mac17,2\n' }, { model: 'Mac17,2\nprivate-canary\n' },
    { version: 'macOS 26.6.2\n' }, { version: 'private-canary\n26.6.2\n' },
    { model: failure }, { version: failure },
  ]) {
    const { read, calls } = probe(root, input)
    assert.throws(read, error => {
      assert.equal(error.code ?? error.message, 'HOST_OBSERVATION_UNAVAILABLE')
      assert.doesNotMatch(inspect(error), /canary|Mac17,2|26\.6\.2|sysctl|sw_vers/)
      return true
    })
    if (input.platform) assert.deepEqual(calls, [])
    assert.deepEqual(readdirSync(root), [])
  }
})
