import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { bindHostObservation, capabilityWorkspace, projectWikiReaderGraph } from '../helper/egdesk-ontology-capabilities.mjs'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

// Each call has its own graph. A public model cannot identify a particular Mac.
export function projectLocalMac({ root = repoRoot, platform = process.platform, run = execFileSync } = {}) {
  try {
    if (platform !== 'darwin') throw new Error()
    const workspace = capabilityWorkspace(root)
    const read = (file, args, pattern) => {
      const out = run(file, args, {
        encoding: 'utf8', shell: false, env: { LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 1500, maxBuffer: 64,
      })
      if ((typeof out !== 'string' && !Buffer.isBuffer(out)) || out.length > 64) throw new Error()
      const value = out.toString().replace(/\r?\n$/, '')
      if (!pattern.test(value)) throw new Error()
      return value
    }
    const model = read('/usr/sbin/sysctl', ['-n', 'hw.model'], /^Mac[0-9]{1,3},[0-9]{1,3}$/)
    const product = read('/usr/bin/sw_vers', ['-productVersion'], /^\d{1,5}(?:\.\d{1,6}){1,2}$/)
    const at = new Date().toISOString()
    const observe = (feature, target, layer, version) => bindHostObservation({
      feature, target, layer, version, provider: 'apple', source: 'device', environment: 'device',
      kind: 'observation', aspect: 'presence', state: 'yes', timeSlice: 'present', at,
      sourceHash: createHash('sha256').update(JSON.stringify([feature, model, product])).digest('hex'),
    }, root)
    const store = openOntologyStore({ dbPath: ':memory:' })
    try {
      const { graphHash } = store.importGraph({
        schemaVersion: 1, wikiWorkspaces: [workspace], nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [],
      })
      const { snapshotId } = store.recordCapabilitySnapshot({
        subject: 'local-workspace', concept: 'development-workspace', layer: 'virtual', timeSlice: 'present',
        expectedGraphHash: graphHash,
        parts: [
          { key: 'host', observation: observe('computer', model.toLowerCase().replace(',', '-'), 'physical', 'unversioned') },
          { key: 'os', parentKey: 'host', observation: observe('operating-system', 'macos', 'virtual', product) },
        ],
      }, { root })
      const view = projectWikiReaderGraph(store.readGraph(), { root })
      if (view.snapshots.length !== 1 || view.snapshots[0].snapshotId !== snapshotId || view.readerEvidence.length !== 2) throw new Error()
      return view
    } finally {
      store.close()
    }
  } catch {
    throw new Error('HOST_OBSERVATION_UNAVAILABLE')
  }
}
