// 이 플러그인 밖에 있는 것 읽기: 저장소 자리, 본체 온톨로지, 코드 지도 메모. 여기서는 아무것도 쓰지 않는다.
// 저장소 자리는 git을 부르지 않고 `.git`만 따라가 찾는다. 훅에서 기다림이 없고, GIT_DIR 같은 환경변수에 속지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { assertPlainAncestors, openReadOnlyDatabase, storagePaths } from './schema.mjs'
import { clip, containsSecret, scrubPersonal } from './sanitizer.mjs'
import { searchItems } from './selector.mjs'

/** 이 파일이 모두 있으면 EG-Desk 개발 저장소(또는 그 worktree)로 본다. 폴더 이름이나 원격 주소는 보지 않는다. */
export const REPO_MARKERS = Object.freeze(['apps/firefox-ui-demo/docs/README.md', 'docs/codex/project-context.md'])

/** 아직 없는 파일이나 폴더라도 실제로 있는 가장 가까운 윗자리부터 진짜 경로로 바꾼다. */
function realish(target) {
  const rest = []
  let at = path.isAbsolute(target) ? target : process.cwd() + path.sep + target
  for (;;) {
    try { return path.join(fs.realpathSync.native(at), ...rest) } catch { /* 아직 없음 */ }
    const up = path.dirname(at)
    if (up === at) return path.resolve(target)
    rest.unshift(path.basename(at))
    at = up
  }
}

/**
 * EGDESK_DEV_WIKI_ROOT로 지정한 폴더의 진짜 경로. 지정하지 않았거나 비웠으면 null이다.
 * findRepo는 없는 경로를 만나면 윗자리로 올라간다. 지정이 틀렸을 때 우연히 현재 저장소를 고르지 않게 여기서 멈춘다.
 */
export function pinnedFolder(env, cwd) {
  const named = env.EGDESK_DEV_WIKI_ROOT
  if (!named) return null
  try {
    // 링크 뒤의 ..은 링크가 가리키는 폴더에서 풀어야 하므로 path.resolve로 먼저 접지 않는다.
    const dir = named.trim() && fs.realpathSync.native(path.isAbsolute(named) ? named : cwd + path.sep + named)
    if (dir && fs.statSync(dir).isDirectory()) return dir
  } catch { /* 없거나 읽을 수 없는 자리 */ }
  throw new Error('EGDESK_DEV_WIKI_ROOT에 적은 폴더를 찾을 수 없어요. 실제로 있는 저장소나 worktree 폴더로 고치거나 이 변수를 지워 주세요')
}

/** 이 자리를 품은 저장소. 없으면 null. known은 EG-Desk 개발 저장소인지. */
export function findRepo(target) {
  let dir = realish(target)
  for (;;) {
    const dotGit = path.join(dir, '.git')
    const stat = fs.statSync(dotGit, { throwIfNoEntry: false })
    if (stat) return { root: dir, commonDir: commonDirOf(dotGit, stat), known: REPO_MARKERS.every(file => fs.existsSync(path.join(dir, file))) }
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

function commonDirOf(dotGit, stat) {
  if (stat.isDirectory()) return dotGit
  try {
    const gitDir = path.resolve(path.dirname(dotGit), fs.readFileSync(dotGit, 'utf8').match(/^gitdir: (.+?)\s*$/m)[1])
    try { return realish(path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim())) } catch { return gitDir }
  } catch { return null }
}

// A linked checkout can use the main checkout's Codex project hooks. Only follow
// the standard two-way Git link. A submodule, bare repo or stale pointer is not one.
export function mainCheckoutForHooks(root) {
  try {
    const metadata = file => {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size > 8192 || fs.realpathSync(file) !== file) return ''
      return fs.readFileSync(file, 'utf8').trimEnd()
    }
    const git = path.join(root, '.git')
    const target = /^gitdir: ([^\r\n]+)$/.exec(metadata(git))?.[1]
    if (!target) return null
    // Do not collapse ".." before resolving a possible symlink component.
    const follow = (base, value) => fs.realpathSync.native(path.isAbsolute(value) ? value : base + path.sep + value)
    const admin = follow(root, target)
    const common = path.dirname(path.dirname(admin))
    if (path.basename(common) !== '.git' || path.basename(path.dirname(admin)) !== 'worktrees' ||
        path.resolve(root, target) !== admin) return null
    const back = metadata(path.join(admin, 'gitdir'))
    const dir = metadata(path.join(admin, 'commondir'))
    if (!back || !dir || follow(admin, back) !== git || follow(admin, dir) !== common) return null
    const main = path.dirname(common)
    return main !== root && REPO_MARKERS.every(file => fs.existsSync(path.join(main, file))) ? main : null
  } catch { return null }
}

const toPosix = file => (path.sep === '\\' ? file.replaceAll('\\', '/') : file).normalize('NFC')

/** 파일이 어느 저장소의 어느 상대 경로인지. 저장소를 모르면 절대 경로를 그대로 준다. */
export function locateFile(file, cwd) {
  const absolute = realish(path.isAbsolute(file) ? file : cwd + path.sep + file)
  const repo = findRepo(path.dirname(absolute))
  return repo
    ? { path: toPosix(path.relative(repo.root, absolute)), root: repo.root, known: repo.known }
    : { path: toPosix(absolute), root: null, known: false }
}

/** 남의 데이터베이스는 없거나 못 읽으면 없는 것으로 친다. 위키는 그것 없이도 온전하다. */
function readOther(file, read) {
  if (!file || !fs.existsSync(file)) return null
  let db
  try {
    db = openReadOnlyDatabase(file)
    return read(db)
  } catch { return null } finally { db?.close() }
}

// ---- 본체 온톨로지 ----

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const listOf = value => (Array.isArray(value) ? value : [])
// 본체가 기억 금지로 보는 표시(egdesk-ontology-agent-scope.mjs, egdesk-ontology-store.mjs)를 모두 품는다. 덜 막는 쪽보다 더 막는 쪽이 안전하다.
const FORBIDDEN = /^(?:prohibit(?:ed|ion)?|forbid(?:den)?|memory[ _-]?forbid|do[ _-]?not[ _-]?remember|tombstone[ds]?|never|deleted|private|secret)$/i
const forbids = value => typeof value === 'string' && FORBIDDEN.test(value.normalize('NFKC').trim())
/** 기억 금지 표시가 있는지. 이름(prohibited: true)과 값(status: 'forbidden') 둘 다 보고, 출처(provenance) 안의 표시도 본다. */
const isForbidden = item => isObject(item) && (isForbidden(item.provenance)
  || Object.entries(item).some(([key, value]) => forbids(value) || (forbids(key) && Boolean(value) && !(Array.isArray(value) && !value.length))))
const unscoped = item => isObject(item) && item.scope == null && !item.ownerAgentId && !item.agentProfileId && !item.redacted &&
  (!isObject(item.provenance) || unscoped(item.provenance))
const publicItem = item => unscoped(item) && !isForbidden(item)
/** 사람과 일에 대한 기록이지 제품 개념이 아닌 갈래. */
const NOT_CONCEPT = new Set(['fact', 'agent_note', 'place'])
/** 제품 개념만 고른다. 특정 Agent에게만 보이는 기록(scope)과 기억 금지 표시가 있는 것은 내용도 개수도 옮기지 않는다. */
const isProductConcept = ({ type, source_path: file, payload }) => typeof file === 'string' && file.startsWith('ontology/') && publicItem(payload)
  && ![type, payload.type].some(name => NOT_CONCEPT.has(name) || forbids(name))

/** 저장소 전체 기록(ontology_meta)에 적힌 금지 대상. 금지 규칙, 묘비, 기억 고침 기록의 금지 줄에 나온 id를 모두 모은다. */
function blockedIds(envelope) {
  const ids = new Set()
  const add = (item, names) => { for (const name of names) if (typeof item?.[name] === 'string' && item[name].trim()) ids.add(item[name].trim()) }
  for (const rule of ['prohibitions', 'tombstones', 'doNotRemember', 'forbidRules'].flatMap(name => listOf(envelope[name]))) {
    add(typeof rule === 'string' ? { id: rule } : rule, identifiers)
  }
  for (const row of listOf(envelope.membrainLog)) {
    if (!isForbidden(row)) continue
    add(row, identifiers)
    for (const item of [row.added, row.removed, row.changes].flatMap(listOf)) {
      add(item, ['key'])
      for (const value of [item?.record, item?.before, item?.after]) add(value, identifiers)
    }
  }
  return ids
}

const identifiers = ['id','factId','nodeId','targetId','snapshotId','refId','conceptId','subjectId']
function ontologyAccess(db,workspace) {
  const envelope=JSON.parse(db.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get().envelope_json)
  if (!isObject(envelope) || (envelope.wikiWorkspaces!=null &&
      (!workspace || !Array.isArray(envelope.wikiWorkspaces) || !envelope.wikiWorkspaces.includes(workspace)))) return null
  const blocked=blockedIds(envelope)
  const within=item=>item.wikiWorkspace==null || item.wikiWorkspace===workspace
  const publicRow=item=>publicItem(item) && within(item) && (!isObject(item.provenance) || within(item.provenance))
  const addresses=[...identifiers,'about','aboutConceptId','partId','snapshotDocId','rootRef','parentRef','sourceRef',
    'targetRef','evidenceId','declaredBy']
  const accessible=item=>publicRow(item) && !addresses.some(k=>item[k]!=null && blocked.has(item[k]))
  // Check the same dependency chain for ordinary concepts, scoped proofs and
  // occurrences. Resolve only reached nodes, and stop at a closed cycle.
  const get=db.prepare('SELECT payload_json FROM ontology_concepts WHERE id=?')
  const snapshot=db.prepare('SELECT document_id,status,payload_json FROM ontology_snapshots WHERE snapshot_id=?')
  const memo=new Map()
  function visible(item){
    const pending=[item],visited=new Set()
    while(pending.length){
      const value=pending.pop()
      if (!accessible(value)) return false
      for (const k of ['about','aboutConceptId','partId','targetId','subjectId','snapshotId','snapshotDocId']){
        const id=value[k]
        if (id==null || visited.has(id)) continue
        if (typeof id!=='string' || visited.size>=128) return false
        visited.add(id)
        if(!memo.has(id)){
          const row=get.get(id), s=snapshot.get(id)
          const refs=row?[JSON.parse(row.payload_json)]:[]
          if(s) refs.push({snapshotDocId:s.document_id,status:s.status},JSON.parse(s.payload_json))
          memo.set(id,refs)
        }
        pending.push(...memo.get(id))
      }
    }
    return true
  }
  return {envelope,blocked,visible}
}

/** 개발용 경로를 지정하면 그 안에서 명시한 프로필만 쓴다. 실패해도 다른 프로필로 넘어가지 않는다. */
function ontologyFile(env, { evidence = false } = {}) {
  const separate = env.EGDESK_DEV_WIKI_ONTOLOGY_DIR
  const pinned = env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE
  if (separate !== undefined && (typeof separate !== 'string' || !path.isAbsolute(separate) ||
    path.resolve(separate)!==separate || pinned === undefined)) return null
  if (pinned !== undefined && (typeof pinned !== 'string' || !/^[a-f0-9]{64}$/.test(pinned))) return null
  const ontologyDir = separate ?? storagePaths(env).ontologyDir
  try { assertPlainAncestors(ontologyDir) } catch { return null }
  if (pinned !== undefined) {
    const dir = path.join(ontologyDir, pinned)
    try { assertPlainAncestors(dir) } catch { return null }
    return path.join(dir, 'ontology.sqlite')
  }
  let profiles
  try { profiles = fs.readdirSync(ontologyDir, { withFileTypes: true }).filter(entry => entry.isDirectory()) }
  catch { return null }
  if (evidence) {
    // 앱은 온톨로지가 없는 프로필 폴더도 남긴다. 실제 파일이 하나뿐일 때만 어느 것인지 정할 수 있다.
    const choices = profiles.filter(p => /^[a-f0-9]{64}$/.test(p.name)).map(p => path.join(ontologyDir, p.name, 'ontology.sqlite'))
      .filter(file => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile())
    return choices.length === 1 ? choices[0] : null
  }
  const files = profiles.map(({ name }) => { const file = path.join(ontologyDir, name, 'ontology.sqlite'); return { file, info: fs.lstatSync(file, { throwIfNoEntry: false }) } })
  return files.filter(({ info }) => info?.isFile()).sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)[0]?.file
}

// A queued file hint can be consumed in a later working directory or profile.
// Keep only a binding digest, never a file name or profile id, in the queue.
export function capabilityDeliveryScope(env, root, { pinnedOnly = false } = {}) {
  if (pinnedOnly && !env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE) return null
  const source = ontologyFile(env, { evidence:true })
  if (pinnedOnly && !source) return null
  return createHash('sha256').update(JSON.stringify([fs.realpathSync(root), source])).digest('hex')
}

/** 지정한 프로필이 없을 때만 개념 검색에 최근 프로필을 쓴다. */
export function readOntology(env,root) {
  return readOther(ontologyFile(env), db => {
    // 금지 목록을 읽지 못하면 아무 개념도 주지 않는다(여기서 던진 오류는 readOther가 '없음'으로 바꾼다).
    const access=ontologyAccess(db,root && createHash('sha256').update(fs.realpathSync(root)).digest('hex'))
    if (!access) return null
    const {blocked,visible}=access
    const rows = db.prepare('SELECT id, type, layer, source_path, body, payload_json FROM ontology_concepts ORDER BY id').all().map(row => ({ ...row, payload: JSON.parse(row.payload_json) ?? {} }))
    // 금지된 것에 딸린 것도 금지다. 더 늘지 않을 때까지 따라간다.
    const tied = ({ payload }) => [payload.about, payload.subjectId, payload.aboutConceptId, payload.partId, payload.targetId, payload.snapshotId]
    for (const { id, payload } of rows) if (!visible(payload)) blocked.add(id)
    for (const row of db.prepare('SELECT snapshot_id, document_id, status, payload_json FROM ontology_snapshots').all()) {
      if (forbids(row.status) || !visible(JSON.parse(row.payload_json))) blocked.add(row.snapshot_id).add(row.document_id)
    }
    for (let before = -1; before !== blocked.size;) {
      before = blocked.size
      for (const row of rows) if (tied(row).some(id => blocked.has(id))) blocked.add(row.id)
    }
    // A snapshot's prose may still name a hidden part or describe an old state.
    // Its only route to a caller is the verified, time-labelled view below.
    const concepts = rows.filter(row => isProductConcept(row) && !row.payload.capability &&
      !row.payload.snapshotId && !['composite_snapshot','source_statement'].includes(row.type) && !row.id.startsWith('capability-evidence.') &&
      !row.id.startsWith('capability.') && !blocked.has(row.id) && !containsSecret([row.id, row.source_path, row.body ?? '', row.payload.label, row.payload.summary, row.payload.aliases]))
    const known = new Set(concepts.map(row => row.id))
    // Older seed tables do not have declared_by. In either shape, check the edge itself
    // and its declaring concept independently of its two public endpoints.
    const edges = db.prepare('SELECT * FROM ontology_edges ORDER BY id').all().flatMap(row => {
      const { id, source, target, relation } = row
      const detail = JSON.parse(row.payload_json)
      if (!visible(detail) || !known.has(source) || !known.has(target) || blocked.has(id) || containsSecret(relation) ||
          [row.declared_by, detail.declaredBy].some(owner=>owner != null && !known.has(owner))) return []
      return [{id, source, target, relation}]
    })
    return { concepts, edges }
  })
}

// Capability observations belong to one profile. Modification time is not a binding.
// Read only records written by the ontology store, with all access checks made
// in one SQLite snapshot. The caller validates the versioned data contract.
export function readCapabilityRows(env, workspace = null) {
  return readOther(ontologyFile(env, { evidence: true }), db => {
    db.exec('BEGIN')
    try {
      const access=ontologyAccess(db,workspace)
      return access ? capabilityRowsIn(db,workspace,access.visible) : []
    } finally { db.exec('ROLLBACK') }
  }) ?? []
}

export const codexHookStage = e => e.provider === 'codex' && e.feature === 'hooks' && e.kind === 'observation' &&
  e.source === 'inspection' && e.environment === 'session' && e.layer === 'virtual' &&
  ((e.target === 'codex-hook-list' && e.aspect === 'presence') ||
    (e.target === 'codex-wiki-hooks' && ['trust', 'activation'].includes(e.aspect)))

export const isCapabilityName = text => typeof text === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(text)

// A count and its stated result must agree, including a measured zero.
export function consistentCounts({state,observedCount:observed,expectedCount:expected}) {
  return Number.isSafeInteger(expected) && expected>0 && Number.isSafeInteger(observed) &&
    !Object.is(observed,-0) && observed>=0 && observed<=expected &&
    state===(observed===expected ? 'yes' : observed===0 ? 'no' : 'unknown')
}

const hasCounts=e=>e.observedCount!=null || e.expectedCount!=null

// Only checked stages of this composition enter the map. A matching list
// elsewhere in the tree cannot stand in for a stage's immediate parent.
function validHookStages(stages,refs) {
  const matches=(a,b)=>a.version===b.version && a.at===b.at && a.sourceHash===b.sourceHash
  const probe=[...stages.values()].find(hasCounts)
  for (const [id,stage] of stages) {
    // An empty listing leaves approval and activation unresolved. Only such
    // an unknown stage may lack the total that its probe recorded.
    const unresolved=!hasCounts(stage) && stage.aspect!=='presence' && stage.state==='unknown'
    if (hasCounts(stage) && !consistentCounts(stage)) return false
    if (probe && (!matches(probe,stage) || (!unresolved && stage.expectedCount!==probe.expectedCount))) return false
    if (stage.aspect==='presence') continue
    const list=stages.get(refs.get(id).parentRef)
    if (list?.aspect!=='presence' || !matches(list,stage)) return false
  }
  return true
}

// A saved label names only what was checked. Add any result other than a
// confirmation, so that listing a part never reads as finding it.
function checkedLabel(title,e) {
  if (e.state==='yes') return title
  const listing=codexHookStage(e) && e.aspect==='presence'
  const result=hasCounts(e) ? (listing ? '이 목록에 ' : '')+e.observedCount+'/'+e.expectedCount+'개' :
    listing ? (e.state==='no' ? '이 목록에서 보이지 않았음' : '목록에 표시됐는지 미확인') :
    e.state==='no' ? '없음' : '미확인'
  return title+': '+result
}

function capabilityRowsIn(db,workspace,visible) {
  // A long history in another checkout must not crowd out the current one.
  const rows = db.prepare(`SELECT id, type, payload_json FROM ontology_concepts
    WHERE id GLOB 'capability-evidence.*' AND json_valid(payload_json)
      AND (? IS NULL OR json_extract(payload_json,'$.capability.workspace') = ?)
    ORDER BY CASE json_extract(payload_json,'$.timeSlice') WHEN 'present' THEN 0 WHEN 'future' THEN 1 ELSE 2 END,
      position DESC LIMIT 1024`).all(workspace, workspace)
  if (!rows.length) return []
  const concept = db.prepare('SELECT type, source_path, payload_json FROM ontology_concepts WHERE id = ?')
  const link = db.prepare("SELECT payload_json FROM ontology_edges WHERE id = ? AND source = ? AND target = ? AND relation = 'about'")
  const snapshot = db.prepare('SELECT payload_json FROM ontology_snapshots WHERE snapshot_id = ? AND document_id = ? AND subject_id = ? AND time_slice = ? AND status = ? AND root_ref = ?')
  const occurrence = db.prepare('SELECT payload_json FROM ontology_occurrences WHERE ref_id = ? AND snapshot_id = ? AND concept_id = ? AND parent_ref IS NULL AND layer = ?')
  const found = []
  for (const { id, type, payload_json } of rows) {
    const doc = JSON.parse(payload_json)
    if (!visible(doc) || doc.id !== id || doc.type !== type || doc.capability?.schema !== 1 ||
        !visible(doc.capability) || !visible(doc.capability.record) ||
        typeof doc.about !== 'string' || typeof doc.path !== 'string' || !doc.path.startsWith('ontology/')) continue
    const base = concept.get(doc.about)
    const payload = base && JSON.parse(base.payload_json)
    if (!visible(payload) || payload.id !== doc.about || payload.type !== base.type ||
        base.type !== 'canonical_concept' || !isProductConcept({ ...base, payload })) continue
    const about = link.get(id + '.about', id, doc.about)
    const edge = about && JSON.parse(about.payload_json)
    if (!visible(edge) || edge.id !== id + '.about' || edge.source !== id || edge.target !== doc.about || edge.relation !== 'about') continue
    if (doc.type === 'composite_snapshot') {
      const key = id.slice('capability-evidence.'.length)
      if (doc.snapshotId !== doc.subjectId + '@' + key || doc.rootRef !== 'occ.' + key ||
          typeof doc.capability.record?.layer !== 'string' || typeof doc.timeSlice !== 'string' ||
          typeof doc.snapshotStatus !== 'string' || typeof doc.subjectId !== 'string') continue
      const snap = snapshot.get(doc.snapshotId, id, doc.subjectId, doc.timeSlice, doc.snapshotStatus, doc.rootRef)
      const occ = occurrence.get(doc.rootRef, doc.snapshotId, doc.about, doc.capability.record?.layer)
      if (!snap || !occ) continue
      const s = JSON.parse(snap.payload_json), o = JSON.parse(occ.payload_json)
      if (!visible(s) || !visible(o) || ![doc,s].every(d => d.occurrences?.length === 1 && visible(d.occurrences[0]) &&
          d.occurrences[0].refId === o.refId && d.occurrences[0].conceptId === doc.about && d.occurrences[0].layer === o.layer) ||
          s.snapshotId !== doc.snapshotId || s.id !== id || s.timeSlice !== doc.timeSlice || s.status !== doc.snapshotStatus ||
          s.subjectId !== doc.subjectId || s.rootRef !== doc.rootRef || o.snapshotId !== doc.snapshotId ||
          o.parentRef !== null || o.subjectId !== doc.subjectId || o.snapshotDocId !== id ||
          o.refId !== doc.rootRef || o.conceptId !== doc.about || o.status !== s.status || o.timeSlice !== s.timeSlice ||
          o.layer !== doc.capability.record?.layer) continue
    } else if (doc.type !== 'source_statement' || doc.layer !== 'virtual' || doc.snapshotStatus || doc.snapshotId || doc.rootRef) continue
    found.push({ id, conceptId: doc.about, subjectId: doc.subjectId, timeSlice: doc.timeSlice, status: doc.snapshotStatus ?? doc.status,
      type: doc.type, refId:doc.rootRef, workspace: doc.capability.workspace, record: doc.capability.record })
  }
  return found
}

const same = (a,b,keys) => keys.every(k=>a[k]===b[k])
const linkKeys = ['sourceRef','relation','targetRef']
const revision = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0,32)
// A superseded plan proof and its cancelled composition both retain their
// original future identity. Neither becomes an observation on retirement.
const capturedSlice = entry => entry.kind==='plan' || entry.status==='cancelled' ? 'future' :
  entry.status==='superseded' ? 'present' : entry.timeSlice

function publicReference(row,id,visible) {
  const e=JSON.parse(row.payload_json)
  if (!visible(e) || e.id!==row.id || e.declaredBy!==id || e.sourceRef!==row.source_ref ||
      e.targetRef!==row.target_ref || e.relation!==row.relation) return null
  return e
}

// Verify the stored occurrence bindings before any provider or question
// filtering. Identical labels and even identical proofs can have several roles.
function systemLinks(s,doc,refs,bindings,rows,visible) {
  const [root,...parts]=refs.values()
  if (root.refId!==s.rootRef || root.role!=null || !isCapabilityName(s.capabilitySubject) ||
      root.label!==s.capabilitySubject || !root.conceptId.startsWith('system.') || !isCapabilityName(root.conceptId.slice(7)) ||
      s.subjectId!=='system-'+revision([s.wikiWorkspace,root.label]) || !parts.length || parts.length>24 ||
      !Array.isArray(s.referenceEdges) || !Array.isArray(doc.referenceEdges) ||
      s.referenceEdges.length!==doc.referenceEdges.length || s.referenceEdges.length>1+2*parts.length+24) return null
  const slice=capturedSlice(s)
  const roles=new Map([[s.rootRef,null]]), members=[]
  for (const part of parts) {
    const proof=bindings.get(part.refId)
    if (!proof || capturedSlice(proof)!==slice || !isCapabilityName(part.role) ||
        part.refId!==s.rootRef+'.'+part.role || !roles.has(part.parentRef)) return null
    members.push([part.role,roles.get(part.parentRef),proof.id])
    roles.set(part.refId,part.role)
  }

  // The writer interleaves proof and predecessor links, then appends the
  // canonical local relations. A missing predecessor cannot stand in for a
  // required link, nor does it invalidate an independent public observation.
  const history=[], local=[], tuples=[]
  let cursor=0, proved=0, previous=''
  for (const [index,edge] of s.referenceEdges.entries()) {
    const copy=doc.referenceEdges[index], id=s.id+'.reference.'+index
    const row=rows[cursor]?.id===id ? rows[cursor++] : null
    const e=row && publicReference(row,s.id,visible)
    const checked=e && Object.keys(e).length===5 && [edge,copy].every(n=>
      visible(n) && Object.keys(n).length===3 && same(n,e,linkKeys))
    if (s.continuesFrom!=null && ['continues_as','reconfigured_as','replaced_by'].includes(edge?.relation)) {
      if (local.length || refs.has(edge.sourceRef) || !refs.has(edge.targetRef) ||
          !isObject(copy) || !same(copy,edge,linkKeys) || (row && row.relation!==edge.relation)) return null
      history.push(checked ? {sourceRef:e.sourceRef,targetRef:e.targetRef,relation:e.relation} : null)
      continue
    }
    if (!checked) return null
    const {sourceRef,relation,targetRef}=edge
    if (relation==='refers_to') {
      if (local.length || parts[proved++]?.refId!==sourceRef || bindings.get(sourceRef)?.refId!==targetRef) return null
      continue
    }
    const source=refs.get(sourceRef), target=refs.get(targetRef)
    if (local.length>=24 || sourceRef===targetRef || !['runs_on','implemented_by'].includes(relation) ||
        !source?.role || !target?.role || source.layer!=='virtual' || target.layer!=='physical') return null
    const tuple=[source.role,relation,target.role], serialized=JSON.stringify(tuple)
    // Strict UTF-16 order also rules out duplicate tuples.
    if (serialized===previous || serialized<previous) return null
    previous=serialized
    tuples.push(tuple)
    local.push({sourceRef,relation,targetRef})
  }
  if (cursor!==rows.length || proved!==parts.length) return null
  const fields=[s.subjectId,root.conceptId,root.layer,slice,members]
  if (tuples.length) fields.push(tuples)
  const key=revision(fields)
  if (s.id!=='capability-system.'+key || s.rootRef!=='system.'+key || s.snapshotId!==s.subjectId+'@'+key) return null
  return {bindings,history,local}
}

// Time links are optional as a group. They only join matching roles in the
// declared predecessor, never two parts inside the same snapshot.
function systemHistory(s,prior,frame,before) {
  if (!before || prior===s || prior.subjectId!==s.subjectId || prior.refs[0].conceptId!==s.refs[0].conceptId ||
      s.status==='historical' || !['historical','observed','superseded'].includes(prior.status) ||
      (capturedSlice(s)!=='future' && (prior.timeSlice!=='past' || prior.evidenceAt>=s.evidenceAt))) return null
  const old=new Map(prior.refs.map(r=>[r.role??null,r]))
  const shared=s.refs.filter(r=>old.has(r.role??null))
  if (shared.length!==frame.history.length) return null
  for (const [i,part] of shared.entries()) {
    const prev=old.get(part.role??null), edge=frame.history[i]
    if (!edge || edge.sourceRef!==prev.refId || edge.targetRef!==part.refId) return null
    const a=before.bindings.get(prev.refId), b=frame.bindings.get(part.refId)
    const unchanged=!part.role || same(a,b,['feature','target','provider','environment','aspect','layer','sourceHash'])
    const expected=prev.conceptId!==part.conceptId ? 'replaced_by' : unchanged ? 'continues_as' : 'reconfigured_as'
    if (edge.relation!==expected) return null
  }
  return frame.history
}

const comparisonFields=['feature','target','provider','version','environment','aspect','layer']

// Only verified systems from this workspace participate. Each open frame
// already has non-simulated proofs of the right kind and slice. An observed
// part can be absent or unresolved, which never fulfils a planned one.
// A later observation can be compared without becoming the plan's basis.
function compareOpenPlans(snapshots,systems,planMatches) {
  const subjects=new Map()
  for (const id of systems.keys()) {
    const s=snapshots.get(id)
    if (s.timeSlice==='past') continue
    const pair=subjects.get(s.subjectId)??{future:[],present:[]}
    pair[s.timeSlice].push(s)
    subjects.set(s.subjectId,pair)
  }
  for (const {future,present} of subjects.values()) {
    if (future.length!==1 || present.length!==1) continue
    const [plan]=future, [observed]=present
    if (observed.evidenceAt<=plan.evidenceAt || !same(plan.refs[0],observed.refs[0],['conceptId','layer'])) continue
    const expected=systems.get(plan.snapshotId), actual=systems.get(observed.snapshotId)
    const byRole=new Map(observed.refs.map(r=>[r.role,r]))
    // Parents precede children in both checked trees. A matched parent
    // therefore accounts for every role and measurement up to the root.
    const matched=new Map([[plan.rootRef,observed.rootRef]])
    for (const part of plan.refs.slice(1)) {
      const current=byRole.get(part.role)
      if (!current || matched.get(part.parentRef)!==current.parentRef) continue
      const goal=expected.bindings.get(part.refId), proof=actual.bindings.get(current.refId)
      if (proof.state==='yes' && proof.at>plan.evidenceAt && same(goal,proof,comparisonFields) &&
          (proof.aspect!=='execution' || proof.source==='runtime')) {
        matched.set(part.refId,current.refId)
        planMatches?.set(part,current)
      }
    }
    const relationsMatched=expected.local.filter(edge=>actual.local.some(e=>
      e.sourceRef===matched.get(edge.sourceRef) && e.relation===edge.relation && e.targetRef===matched.get(edge.targetRef))).length
    plan.planComparison={observedAt:observed.evidenceAt,matched:matched.size-1,total:plan.refs.length-1,
      relationsMatched,relationsTotal:expected.local.length}
  }
}

const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const isIsoTimestamp = value => typeof value === 'string' && ISO_UTC.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value

// Allow paired single inline backticks around short code/path tokens (such as
// `EG-Desk Firefox Overlay (\`apps/firefox-ui-demo/overlay/\`)`) while blocking
// control characters, `<>{}`, multi-backtick code fences, unbalanced/prose
// backticks, secrets, and personal traces.
function safeOntologyLabel(value) {
  if (typeof value !== 'string' || value.length > 160 || !value.trim()) return null
  if (/[\p{C}<>{}]|\x60{2,}/u.test(value)) return null
  const cleaned = value.replace(/\x60([A-Za-z0-9_./:@+-]{1,80})\x60/g, '$1')
  if (/\x60/.test(cleaned)) return null
  if (containsSecret(value) || containsSecret(cleaned)) return null
  if (scrubPersonal(value) !== value || scrubPersonal(cleaned) !== cleaned) return null
  return cleaned.trim()
}

// A development hook reads a composition only from the explicitly selected
// ontology. It never follows an occurrence to the most recently used app profile.
// Keep identifiers inside the reader/formatter. No document bodies enter a hook.
export function readOntologyTimeline(env, root, verify, onProof) {
  if (!env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE || !root) return null
  const workspace = createHash('sha256').update(fs.realpathSync(root)).digest('hex')
  return readOther(ontologyFile(env,{evidence:true}), db => {
    db.exec('BEGIN')
    try {
      const access=ontologyAccess(db,workspace)
      if (!access) return null
      const {visible,envelope}=access
      const loggedSubjects = new Set()
      const loggedSnapshots = new Set()
      for (const entry of listOf(envelope.membrainLog)) {
        if (!isObject(entry) || entry.revertedAt || isForbidden(entry)) continue
        if (typeof entry.subjectId === 'string' && entry.subjectId) loggedSubjects.add(entry.subjectId)
        if (typeof entry.snapshotId === 'string' && entry.snapshotId) loggedSnapshots.add(entry.snapshotId)
        for (const list of [entry.added, entry.changes]) {
          for (const item of listOf(list)) {
            if ((item?.collection === 'snapshots' || item?.collection === 'nodes') && typeof item.key === 'string') {
              loggedSnapshots.add(item.key)
            }
          }
        }
      }
      let proofs
      const label = safeOntologyLabel
      const concepts = new Map()
      const get = db.prepare('SELECT type,source_path,payload_json FROM ontology_concepts WHERE id=?')
      const concept = id => {
        if (concepts.has(id)) return concepts.get(id)
        const row=get.get(id), payload=row && JSON.parse(row.payload_json)
        const ok=row && isProductConcept({...row,payload}) && visible(payload) && payload.id===id &&
          payload.type===row.type && !payload.capability && !id.startsWith('capability-evidence.') &&
          !containsSecret([id,row.source_path,payload.label,payload.aliases])
        concepts.set(id,ok ? payload : null)
        return concepts.get(id)
      }
      const members=db.prepare('SELECT ref_id,concept_id,parent_ref,layer,relation,payload_json FROM ontology_occurrences WHERE snapshot_id=? ORDER BY position LIMIT 129')
      const relations=db.prepare('SELECT * FROM ontology_reference_edges WHERE declared_by=? ORDER BY position LIMIT 257')
      const snapshots=new Map(), systems=new Map(), ordinaryRefs=new Set(), candidates=[]
      const snapKeys=['id','subjectId','snapshotId','rootRef','timeSlice','continuesFrom','wikiWorkspace','capabilitySubject']
      const keys=['refId','parentRef','conceptId','layer','relation','label','order','evidenceId','role']
      const frameKeys=['snapshotDocId','subjectId','snapshotId','timeSlice','status']
      // Select visible workspaces before applying the limit. A backfilled direct
      // predecessor may be much older than the latest 256 snapshot records.
      const sources=db.prepare(`WITH recent AS (
        SELECT s.snapshot_id,s.continues_from FROM ontology_snapshots s JOIN ontology_concepts n ON n.id=s.document_id
        WHERE n.type='composite_snapshot' AND n.id NOT GLOB 'capability-evidence.*'
          AND coalesce(json_extract(s.payload_json,'$.wikiWorkspace'),?)=?
          AND coalesce(json_extract(n.payload_json,'$.wikiWorkspace'),?)=?
        ORDER BY CASE s.time_slice WHEN 'present' THEN 0 WHEN 'future' THEN 1 ELSE 2 END,s.position DESC LIMIT 256
      ) SELECT * FROM ontology_snapshots WHERE snapshot_id IN (
        SELECT snapshot_id FROM recent UNION SELECT continues_from FROM recent WHERE continues_from IS NOT NULL
      ) ORDER BY position DESC`)
      for (const row of sources.iterate(workspace,workspace,workspace,workspace)) {
        const s=JSON.parse(row.payload_json), doc=concept(row.document_id)
        const measured=typeof s?.id==='string' && s.id.startsWith('capability-system.')
        // Measured capability frames must mirror evidenceAt on both snapshot and
        // document copies. Earlier dev-space snapshots wrote evidenceAt on the
        // snapshot row alone, so accept an omitted doc copy only for ordinary snapshots.
        const evidenceMatch=measured
          ? s.evidenceAt===doc?.evidenceAt
          : (doc?.evidenceAt!==undefined ? s.evidenceAt===doc.evidenceAt : (s.evidenceAt==null || isIsoTimestamp(s.evidenceAt)))
        if (!doc || !visible(s) || !same(s,doc,snapKeys) || !evidenceMatch || s.id!==row.document_id || s.subjectId!==row.subject_id ||
            s.snapshotId!==row.snapshot_id || s.rootRef!==row.root_ref || (s.continuesFrom??null)!==row.continues_from ||
            s.timeSlice!==row.time_slice || s.status!==row.status || s.status!==doc.snapshotStatus ||
            !({past:['historical','superseded','cancelled'],present:['observed'],future:['planned']}[s.timeSlice]?.includes(s.status))) continue
        const parts=members.all(s.snapshotId)
        if (!parts.length || parts.length>128 || ![doc,s].every(x=>Array.isArray(x.occurrences) && x.occurrences.length===parts.length)) continue
        const refs=new Map()
        if (measured!==Boolean(s.capabilitySubject) || (measured && (s.wikiWorkspace!==workspace || parts.length>25 || !verify))) continue
        if (measured && !proofs) proofs=verify(capabilityRowsIn(db,workspace,visible))
        const bindings=new Map()
        const turn=s.capabilitySubject==='wiki-turn-evidence'
        let firstTurnProof
        const stages=new Map()
        let lastAt=''
        for (const [index,part] of parts.entries()) {
          const o=JSON.parse(part.payload_json), c=concept(part.concept_id)
          const name=c && label(c.label), title=label(o.label??name)
          if (!name || !title || c.snapshotId || c.type==='source_statement' || !visible(o) ||
              o.snapshotDocId!==s.id || !same(o,s,['subjectId','snapshotId','timeSlice','status']) ||
              o.refId!==part.ref_id || o.parentRef!==part.parent_ref || o.conceptId!==part.concept_id ||
              o.layer!==part.layer || o.relation!==part.relation || !['physical','virtual'].includes(o.layer)) break
          const matches=n=>visible(n) && same(n,o,keys)
          if (measured) {
            if (c.type!=='canonical_concept' || c.about!=null || o.relation!=='contains' || o.order!==(index+1)*10 || o.label!==title ||
                ![s.occurrences[index],doc.occurrences[index]].every(n=>matches(n) &&
                  frameKeys.every(k=>!Object.hasOwn(n,k) || n[k]===o[k]))) break
          } else if (![s,doc].every(x=>x.occurrences.some(matches))) break
          let hookProvider, hookAspect, shownLabel=title
          if (measured && o.parentRef!==null) {
            const proof=proofs.get(o.evidenceId)
            // A plan only states what it intends. An observation can also
            // record that a part was absent or could not be confirmed.
            const plan=s.timeSlice==='future' || s.status==='cancelled'
            if (!proof || proof.id!==o.evidenceId || proof.layer!==o.layer || proof.conceptId!==o.conceptId ||
                !(proof.state==='yes' || (!plan && (proof.state==='no' || proof.state==='unknown'))) ||
                proof.environment==='simulation' || proof.kind!==(plan?'plan':'observation') ||
                (s.timeSlice!=='past' && (proof.timeSlice!==s.timeSlice || proof.stale)) ||
                (s.timeSlice==='past' && proof.timeSlice==='future' && s.status!=='cancelled') ||
                proof.label!==title || !proof.refId) break
            if (turn !== ['receipt','citation'].includes(proof.aspect)) break
            if (turn) {
              firstTurnProof ??= proof
              if (proof.state!=='yes' || s.timeSlice!=='past' || s.status!=='historical' || o.parentRef!==s.rootRef ||
                  o.role!==proof.aspect || proof.aspect!==['receipt','citation'][bindings.size] ||
                  firstTurnProof.sourceHash!==proof.sourceHash || firstTurnProof.provider!==proof.provider ||
                  firstTurnProof.version!==proof.version || firstTurnProof.at>proof.at) break
            }
            if (codexHookStage(proof)) stages.set(o.refId,proof)
            if (proof.feature==='hooks') {
              hookProvider=proof.provider
              hookAspect=proof.aspect
            }
            shownLabel=checkedLabel(title,proof)
            bindings.set(o.refId,proof)
            if(proof.at>lastAt) lastAt=proof.at
          } else if(o.evidenceId!=null) break
          refs.set(o.refId,{refId:o.refId,conceptId:o.conceptId,parentRef:o.parentRef,layer:o.layer,
            ...(hookProvider ? {hookProvider,hookAspect}:{}),
            label:shownLabel,concept:name,order:o.order,snapshotId:s.snapshotId,role:measured?o.role:null})
        }
        // A missing parent or hidden child would turn a partial composition into
        // a claim about the whole. Omit that snapshot and its edges instead.
        if (measured && (!bindings.size || lastAt!==s.evidenceAt)) continue
        if (refs.size!==parts.length || refs.get(s.rootRef)?.parentRef!==null) continue
        if (stages.size && !validHookStages(stages,refs)) continue
        if (turn && (!measured || refs.get(s.rootRef).conceptId!=='system.dev-wiki' ||
            refs.get(s.rootRef).layer!=='virtual' || refs.get(s.rootRef).label!==s.capabilitySubject)) continue
        const rooted=ref=>{
          for(let i=0;i<refs.size && ref;i++){
            if(ref.refId===s.rootRef) return true
            ref=refs.get(ref.parentRef)
          }
          return false
        }
        if (![...refs.values()].every(rooted)) continue
        const observedAt=measured ? lastAt : (isIsoTimestamp(s.evidenceAt) ? s.evidenceAt : null)
        const recorded=measured || s.example===false || Boolean(observedAt) ||
          loggedSnapshots.has(s.snapshotId) || loggedSnapshots.has(s.id) || loggedSubjects.has(s.subjectId)
        const snapshot={evidenceAt:observedAt,subjectId:s.subjectId,snapshotId:s.snapshotId,timeSlice:s.timeSlice,status:s.status,
          rootRef:s.rootRef,continuesFrom:s.continuesFrom,example:s.example===true || (!recorded && envelope.sourceRoot==='ontology'),
          refs:[...refs.values()].sort((a,b)=>(a.order??Infinity)-(b.order??Infinity))}
        const rows=relations.all(s.id)
        if (measured) {
          const frame=systemLinks(s,doc,refs,bindings,rows,visible)
          if (!frame) continue
          systems.set(s.snapshotId,frame)
        } else {
          // Ordinary graph relations keep their own vocabulary and can cross
          // examples. They cannot add a relation to a verified composition.
          for (const ref of refs.keys()) ordinaryRefs.add(ref)
          if (rows.length<=256) for (const link of rows) {
            const e=publicReference(link,s.id,visible)
            if (e && [doc,s].every(d=>listOf(d.referenceEdges).some(n=>visible(n) && same(n,e,linkKeys))))
              candidates.push({sourceRef:e.sourceRef,targetRef:e.targetRef,relation:e.relation})
          }
        }
        snapshots.set(s.snapshotId,snapshot)
      }
      const edges=candidates.filter(e=>ordinaryRefs.has(e.sourceRef) && ordinaryRefs.has(e.targetRef))
      for (const s of snapshots.values()) {
        const prior=snapshots.get(s.continuesFrom)
        const frame=systems.get(s.snapshotId)
        if (!frame) {
          if (!prior || prior.subjectId!==s.subjectId || prior===s) s.continuesFrom=null
          continue
        }
        const history=systemHistory(s,prior,frame,systems.get(s.continuesFrom))
        if (!history) s.continuesFrom=null
        edges.push(...(history??[]),...frame.local)
      }
      // Keep matched occurrences off the graph. A label or proof can be shared by several roles.
      const planMatches=typeof onProof==='function' ? new WeakMap() : null
      compareOpenPlans(snapshots,systems,planMatches)
      // Only complete public frames may suppress standalone evidence.
      if (planMatches) for (const [id,frame] of systems) {
        for (const ref of snapshots.get(id).refs) {
          const proof=frame.bindings.get(ref.refId)
          if (!proof) continue
          const observedRef=planMatches.get(ref)
          if (observedRef) onProof(ref,proof.id,observedRef)
          else onProof(ref,proof.id)
        }
      }
      return {snapshots:[...snapshots.values()],edges}
    } finally { db.exec('ROLLBACK') }
  })
}

const CODE_LINK_RELATIONS = new Set(['implemented_in', 'documented_in', 'tested_by', 'configured_in', 'affects', 'verified_by', 'refers_to'])
const CODE_LINK_STATUSES = new Set(['active', 'stale'])

function normalizeCodeLinkFile(raw, realRoot) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 500 || /[\p{C}<>{}\x60]/u.test(raw) || containsSecret(raw)) return null
  let value = raw.trim().normalize('NFC')
  if (path.isAbsolute(value)) {
    if (!realRoot) return null
    const located = locateFile(value, realRoot)
    if (!located.known || located.root !== realRoot) return null
    value = located.path
  }
  value = value.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+/g, '/')
  if (!value || value.startsWith('/') || value.split('/').some(part => !part || part === '.' || part === '..')) return null
  if (scrubPersonal(value) !== value) return null
  return value
}

function escapeLike(text) {
  return text.replace(/[\\%_]/g, ch => '\\' + ch)
}

function cleanLinkText(value, max) {
  if (typeof value !== 'string') return null
  const text = scrubPersonal(value.normalize('NFC').replace(/[\p{C}<>{}\x60]/gu, ' ').replace(/\s+/g, ' ').trim())
  if (!text || containsSecret(text)) return null
  return clip(text, max)
}

/**
 * 온톨로지 코드 연결(ontology_code_links)을 읽기 전용으로 조회한다.
 * 표가 없는 이전 DB나 지정되지 않은 프로필에서도 던지지 않고 빈 배열을 돌려준다.
 */
export function readOntologyCodeLinks(env, root, { filePaths, conceptIds, repoId, limit = 16 } = {}) {
  const file = ontologyFile(env, { evidence: true })
  if (!file) return []
  const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 64) : 16
  let realRoot = null
  if (root) {
    try { realRoot = fs.realpathSync(root) } catch { return [] }
  }
  const hasFileFilter = Array.isArray(filePaths)
  const hasConceptFilter = Array.isArray(conceptIds)
  const exactFiles = []
  const baseFiles = []
  if (hasFileFilter) {
    for (const entry of filePaths) {
      const clean = normalizeCodeLinkFile(entry, realRoot)
      if (!clean) continue
      if (clean.includes('/')) exactFiles.push(clean)
      else if (/^[A-Za-z0-9._-]{1,120}$/.test(clean)) baseFiles.push(clean)
    }
  }
  const cleanConcepts = hasConceptFilter
    ? [...new Set(conceptIds.filter(id => typeof id === 'string' && id.trim() && id.length <= 160 && !/[\p{C}<>{}\x60]/u.test(id) && !containsSecret(id)).map(id => id.trim()))]
    : []
  if ((hasFileFilter || hasConceptFilter) && !exactFiles.length && !baseFiles.length && !cleanConcepts.length) return []
  const cleanRepo = typeof repoId === 'string' && repoId.trim() && repoId.length <= 128 && !/[\p{C}]/u.test(repoId) && !containsSecret(repoId) ? repoId.trim() : null
  const workspace = realRoot ? createHash('sha256').update(realRoot).digest('hex') : null

  return readOther(file, db => {
    db.exec('BEGIN')
    try {
      const table = db.prepare("SELECT type FROM sqlite_master WHERE name='ontology_code_links'").get()
      if (table?.type !== 'table') return []
      const access = ontologyAccess(db, workspace)
      if (!access) return []
      const { blocked, visible } = access

      const matchClauses = []
      const params = []
      if (exactFiles.length) {
        matchClauses.push(`file_path IN (${exactFiles.map(() => '?').join(',')})`)
        params.push(...exactFiles)
      }
      for (const base of baseFiles) {
        matchClauses.push("(file_path = ? OR file_path LIKE ? ESCAPE '\\')")
        params.push(base, '%/' + escapeLike(base))
      }
      if (cleanConcepts.length) {
        matchClauses.push(`concept_id IN (${cleanConcepts.map(() => '?').join(',')})`)
        params.push(...cleanConcepts)
      }
      const where = ["status IN ('active','stale')"]
      if (cleanRepo) {
        where.push('repo_id = ?')
        params.push(cleanRepo)
      }
      if (matchClauses.length) where.push(`(${matchClauses.join(' OR ')})`)

      const rows = db.prepare(
        `SELECT id, concept_id, repo_id, node_id, file_path, symbol_name, relation, note, status, confirmation, declared_by, stale_reason, updated_at
         FROM ontology_code_links WHERE ${where.join(' AND ')}
         ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,
           CASE confirmation WHEN 'confirmed' THEN 0 ELSE 1 END,
           file_path COLLATE BINARY ASC, concept_id COLLATE BINARY ASC, id COLLATE BINARY ASC
         LIMIT 128`
      ).all(...params)
      if (!rows.length) return []

      const getConcept = db.prepare('SELECT id, type, layer, source_path, payload_json FROM ontology_concepts WHERE id = ?')
      const getOccLayers = db.prepare(`SELECT o.layer, o.payload_json, s.time_slice, s.payload_json AS snap_json
        FROM ontology_occurrences o JOIN ontology_snapshots s ON s.snapshot_id = o.snapshot_id
        WHERE o.concept_id = ?
        ORDER BY CASE s.time_slice WHEN 'present' THEN 0 WHEN 'future' THEN 1 ELSE 2 END, o.position DESC LIMIT 16`)
      const conceptCache = new Map()
      const resolveConcept = id => {
        if (conceptCache.has(id)) return conceptCache.get(id)
        const row = getConcept.get(id)
        if (!row) { conceptCache.set(id, null); return null }
        const payload = JSON.parse(row.payload_json)
        if (!isProductConcept({ ...row, payload }) || !visible(payload) || blocked.has(id) ||
            payload.capability || id.startsWith('capability-evidence.') ||
            containsSecret([id, row.source_path, payload.label, payload.aliases])) {
          conceptCache.set(id, null)
          return null
        }
        const label = safeOntologyLabel(payload.label ?? id)
        if (!label) { conceptCache.set(id, null); return null }
        let layer = null
        for (const occ of getOccLayers.all(id)) {
          if (!['physical', 'virtual'].includes(occ.layer)) continue
          const o = JSON.parse(occ.payload_json), s = JSON.parse(occ.snap_json)
          if (visible(o) && visible(s)) { layer = occ.layer; break }
        }
        if (!layer) {
          if (payload.layer === 'physical' || payload.layer === 'virtual') layer = payload.layer
          else if (row.layer === 'physical' || row.layer === 'virtual') layer = row.layer
          else layer = row.type === 'hardware_resource' ? 'physical' : 'virtual'
        }
        const resolved = { id, label, layer, type: row.type }
        conceptCache.set(id, resolved)
        return resolved
      }

      const exactSet = new Set(exactFiles)
      const baseSet = new Set(baseFiles)
      const out = []
      for (const row of rows) {
        if (!CODE_LINK_RELATIONS.has(row.relation) || !CODE_LINK_STATUSES.has(row.status)) continue
        if (blocked.has(row.id) || blocked.has(row.concept_id) || (row.declared_by && blocked.has(row.declared_by))) continue
        const cleanFile = normalizeCodeLinkFile(row.file_path, null)
        if (!cleanFile) continue
        if (containsSecret([row.id, row.concept_id, row.node_id, row.file_path, row.symbol_name, row.relation, row.note, row.stale_reason])) continue
        const symbol = row.symbol_name == null ? null : (
          typeof row.symbol_name === 'string' && row.symbol_name.length <= 120 &&
          !/[\p{C}<>{}\x60]/u.test(row.symbol_name) && scrubPersonal(row.symbol_name) === row.symbol_name
            ? row.symbol_name.trim() || null : undefined
        )
        if (symbol === undefined) continue
        const concept = resolveConcept(row.concept_id)
        if (!concept) continue
        const fileMatched = exactSet.has(cleanFile) || baseSet.has(path.posix.basename(cleanFile))
        out.push({
          id: row.id,
          conceptId: concept.id,
          conceptLabel: concept.label,
          layer: concept.layer,
          repoId: row.repo_id,
          nodeId: row.node_id,
          filePath: cleanFile,
          symbolName: symbol,
          relation: row.relation,
          status: row.status,
          confirmation: row.confirmation === 'confirmed' ? 'confirmed' : 'proposed',
          note: cleanLinkText(row.note, 120),
          staleReason: row.status === 'stale' ? cleanLinkText(row.stale_reason, 80) : null,
          updatedAt: row.updated_at,
          _fileMatched: fileMatched,
        })
      }
      out.sort((a, b) =>
        Number(b._fileMatched) - Number(a._fileMatched) ||
        Number(a.status !== 'active') - Number(b.status !== 'active') ||
        Number(a.confirmation !== 'confirmed') - Number(b.confirmation !== 'confirmed') ||
        a.filePath.localeCompare(b.filePath) ||
        a.conceptId.localeCompare(b.conceptId) ||
        a.id.localeCompare(b.id)
      )
      return out.slice(0, cap).map(({ _fileMatched, ...item }) => item)
    } finally { db.exec('ROLLBACK') }
  }) ?? []
}

// 기존 프로필의 영어 표제어도 한국어로 찾는다. 별칭으로 개념을 만들거나
// 접근 범위를 넓히지 않는다. DB에서 허용된 제품 개념에만 붙인다.
const productTerms = new Map([
  ['egdesk.card', ['카드', '캔버스 카드', '실물 카드', '파일 카드']],
  ['egdesk.desk', ['책상', '데스크']],
  ['egdesk.agenda', ['보드', '아젠다', '어젠다']],
  ['egdesk.dev.firefox_overlay', ['오버레이', '파이어폭스 화면', '이지데스크 화면']],
  ['egdesk.dev.helper_bridge', ['브리지', '헬퍼 브리지', '이지데스크 서버']],
  ['egdesk.dev.membrain_wiki', ['기억 지도', '개발 위키', '온톨로지 위키']],
  ['egdesk.dev.decision_engine_v2', ['결정 모델', '판단 모델']],
  ['egdesk.dev.unified_mcp', ['통합 MCP', '이지데스크 MCP']],
  ['egdesk.dev.rust_native', ['네이티브 런타임', '러스트 헬퍼']],
  ['source.ref', ['원본 참조', '원문 참조', '출처 참조', '소스 참조']],
  ['egdesk.ontology.index', ['온톨로지']],
  ['egdesk.ontology.schema', ['온톨로지 스키마']],
  ['egdesk.ontology.canvas_rendering_plan', ['온톨로지 캔버스 렌더링 계획']],
  ['egdesk.run_bubble', ['실행 말풍선']], ['egdesk.run_playback', ['실행 재생']],
  ['ontology.canonical_concept', ['표준 개념', '대표 개념']],
  ['ontology.binding_type', ['결합 유형', '바인딩 유형']],
  ['ontology.facet', ['패싯']], ['ontology.projection', ['투영']],
  ['entity.chat_memory', ['대화 기억']], ['entity.llm_chat_session', ['대화 세션']],
  ['axis.time', ['시간축']], ['axis.space', ['공간축']], ['axis.virtual', ['가상축']],
  ['time.future', ['미래 시점']], ['time.present', ['현재 시점']], ['time.past', ['과거 시점']],
])

function nearby(edges, id, endpoint, picked) {
  const other = endpoint === 'source' ? 'target' : 'source'
  const rank = edge => (picked.has(edge[other]) ? 0 : 2) + Number(edge.relation === 'wiki_link')
  const seen = new Set()
  const result = []
  for (const edge of edges.filter(edge => edge[endpoint] === id).sort((a, b) => rank(a) - rank(b))) {
    const key = edge[other]
    if (seen.has(key) && edge.relation === 'wiki_link') continue
    if (result.some(item => item[other] === key && item.relation === edge.relation)) continue
    seen.add(key)
    result.push(edge)
    if (result.length === 5) break
  }
  return result
}

export function searchOntology(env, query, limit = 5, root) {
  const ontology = readOntology(env,root)
  if (!ontology) return null
  const items = ontology.concepts.map(row => ({
    id: row.id, row, title: `${row.payload.label ?? ''} ${row.id.replaceAll('.', ' ')}`,
    aliases: [...new Set([...(Array.isArray(row.payload.aliases) ? row.payload.aliases.filter(alias => typeof alias === 'string') : []),
      ...(productTerms.get(row.id) ?? [])])],
    readWhen: String(row.payload.summary ?? ''), summary: '', body: row.body ?? '', rankTier: 4,
  }))
  const hits = searchItems(items, query, limit)
  const picked = new Set(hits.map(item => item.id))
  return hits.map(({ id, row, readWhen }) => ({
    id, type: row.type, layer: row.layer, path: row.source_path, summary: clip(scrubPersonal(readWhen), 240),
    edges: nearby(ontology.edges, id, 'source', picked).map(edge => scrubPersonal(`${edge.relation} -> ${edge.target}`)),
    incomingEdges: nearby(ontology.edges, id, 'target', picked).map(edge => ({
      source: scrubPersonal(edge.source), relation: scrubPersonal(edge.relation),
    })),
  }))
}

// ---- 코드 지도 메모 ----

export const codeMapFile = (env, repo) => env.EGDESK_DEV_WIKI_CODE_MAP_DB || env.CODE_MAP_DB || (repo.commonDir ? path.join(repo.commonDir, 'code-map', 'map.sqlite') : null)

/** 바뀌지 않은 파일 메모 전부. 코드 지도가 없으면 null. */
export function readCodeMap(env, repo) {
  return readOther(codeMapFile(env, repo), db => db.prepare('SELECT path, kind, text, stale FROM notes WHERE replaced_by IS NULL ORDER BY updated_at DESC, id').all()
    .filter(note => !containsSecret(note.text)).map(note => ({ path: note.path, kind: note.kind, text: clip(scrubPersonal(note.text), 300), stale: note.stale === 1 })))
}

/** 이 파일이나 그 윗폴더에 걸린 메모. 파일에 가까운 것부터. */
export const notesFor = (notes, file, limit = 5) => notes.filter(note => note.path === file || note.path === '.' || file.startsWith(`${note.path}/`)).sort((a, b) => b.path.length - a.path.length).slice(0, limit)
