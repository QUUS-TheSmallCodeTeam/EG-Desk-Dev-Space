// The plugin can run outside the app checkout. Only the small public projection
// of the versioned SQLite record is shared. No graph bodies enter a hook.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { readCapabilityRows, readOntologyTimeline, capabilityDeliveryScope, codexHookStage, consistentCounts, isCapabilityName, mainCheckoutForHooks } from './readers.mjs'
import { asks, asksState, sentences } from './dev-space.mjs'
import { deadlineClock } from './formatter.mjs'
import { containsSecret } from './sanitizer.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const manifests = {
  claude: 'plugins/egdesk-dev-wiki/hooks/hooks.json',
  codex: 'plugins/egdesk-dev-wiki/hooks/codex-hooks.json',
  antigravity: 'plugins/egdesk-dev-wiki/hooks/antigravity-hooks.json',
}
const aspects = { support:'지원', declaration:'훅 등록 선언', implementation:'구현', installation:'설치', trust:'신뢰 승인',
  activation:'활성화', execution:'실행', presence:'존재', receipt:'위키 근거 수신', citation:'답변의 위키 제목 인용' }
const environments = { workspace:'작업 폴더', device:'기기', session:'세션', simulation:'모의 환경', platform:'플랫폼' }
const sources = { definition:'개념', readme:'README', manual:'설명서', release_notes:'판올림 기록', manifest:'등록 파일',
  inspection:'점검', device:'기기', runtime:'실행 기록', roadmap:'계획' }
const kinds = { definition:['definition'], document_claim:['readme','manual','release_notes'], observation:['manifest','inspection','device','runtime'], plan:['roadmap'] }
const values = { yes:'있음', no:'없음', unknown:'미확인' }
const listVisibility = { yes:'이 목록에 표시됨', no:'이 목록에서 보이지 않았음', unknown:'목록에 표시됐는지 미확인' }

function describeEvidenceState(e) {
  if (e.kind==='plan') return aspects[e.aspect]+' 계획 '+(e.status==='cancelled'?'취소됨':values[e.state])
  // A session listing has no authority over support, installation or execution.
  // Keep the boundary in the same line so the output budget cannot split it off.
  if (Object.hasOwn(e,'observedCount')) {
    const count = e.observedCount+'/'+e.expectedCount+'개'
    return e.aspect==='presence' ? '이 목록에 표시된 위키 훅 '+count+' · 설치·지원·실행은 별도 확인' :
      aspects[e.aspect]+' '+count+' · 실행·수신은 별도 확인'
  }
  if (e.provider==='codex' && e.feature==='hooks' && e.target==='codex-hook-list' &&
      e.kind==='observation' && e.aspect==='presence' && e.environment==='session' && e.layer==='virtual')
    return listVisibility[e.state]+' · 설치·지원·실행은 별도 확인'
  if (e.aspect==='receipt') return '과거 시험 세션에서 위키 근거 수신 '+values[e.state]+' · 다른 세션은 별도 확인'
  if (e.aspect==='citation') return '답변의 위키 제목 인용 '+values[e.state]+' · 해석의 정확성은 별도 확인'
  return aspects[e.aspect]+' '+values[e.state]
}

const labels = { definition:'개념', document_claim:'문서', observation:'관측', plan:'계획' }
const times = { past:'과거', present:'현재 기록', future:'예정' }
const match = (text, re) => typeof text === 'string' && re.test(text)
const hookQuery = /(?:훅|후크|(?:^|[^a-z])hooks?(?:[^a-z]|$)|preinvocation|sessionstart|pretooluse)/i
// 경로는 훅 등록이나 훅 코드를 가리킬 때만 훅 이야기로 본다. 플러그인 폴더나 엔진 이름이 경로에 든 것만으로는 아니다.
const pathToken = /[\w.@~-]*(?:\/[\w.@~-]+)+/g
const hookFile = /(?:^|[/._-])hooks?(?:[/._-]|$)|\.claude\/settings(?:\.local)?\.json$/i
const mentionsHooks = text => hookQuery.test(text.replace(pathToken,' ')) || (text.match(pathToken) ?? []).some(file=>hookFile.test(file))
const paths = ['feature','target','provider','version','environment','aspect','layer']
const fields = [...paths,'kind','source','state','at','sourceHash','timeSlice']
const countedFields = [...fields,'observedCount','expectedCount']

// The plugin can be installed independently of the host. Reconstruct the
// same schema-1 revision key and reject inconsistent or unrelated counts.
const validStageCounts = e => codexHookStage(e) && e.timeSlice === 'present' &&
  /^\d{1,5}\.\d{1,6}\.\d{1,6}$/.test(e.version) && consistentCounts(e)

const rowsFor = (env, root, loaded) => {
  const workspace = hash(fs.realpathSync(root))
  return (loaded ?? readCapabilityRows(env, workspace)).flatMap(row => {
    const e = row.record
    if (!e || typeof e !== 'object' || Array.isArray(e) || row.workspace !== workspace) return []
    const counted = Object.hasOwn(e,'observedCount') || Object.hasOwn(e,'expectedCount')
    const keys = counted ? countedFields : fields
    const unversioned = e.version==='unversioned' && e.layer==='physical' && e.environment==='device' && e.aspect==='presence' &&
      (e.source==='device' || (e.feature==='computer' && e.kind==='plan' && e.source==='roadmap' && e.timeSlice==='future'))
    if (Object.keys(e).length !== keys.length ||
        !fields.every(k=>Object.hasOwn(e,k) && typeof e[k]==='string') || ![e.feature,e.provider,e.target].every(isCapabilityName) ||
        (!unversioned && !match(e.version,/^(?:checkout|[0-9]{1,5}(?:\.[0-9]{1,6}){0,3}(?:-[a-z0-9.-]{1,16})?|[a-f0-9]{7,40})$/)) ||
        !['virtual','physical'].includes(e.layer) || !Object.hasOwn(environments,e.environment) || !Object.hasOwn(aspects,e.aspect) ||
        !Object.hasOwn(kinds,e.kind) || !kinds[e.kind].includes(e.source) || !Object.hasOwn(values,e.state) ||
        !match(e.sourceHash,/^[a-f0-9]{64}$/) || containsSecret([e.feature,e.target,e.provider,e.version]) ||
        !match(e.at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) || !(Date.parse(e.at)<=Date.now()) ||
        new Date(e.at).toISOString() !== e.at || !Object.hasOwn(times,e.timeSlice) ||
        (e.kind==='plan')!==(e.timeSlice==='future') || (e.kind==='definition' && e.state!=='unknown') ||
        (counted && (!Object.hasOwn(e,'observedCount') || !Object.hasOwn(e,'expectedCount') || !validStageCounts(e)))) return []
    if (['receipt','citation'].includes(e.aspect) && !(e.feature==='hooks' && e.target==='wiki-hook-delivery' &&
        e.kind==='observation' && e.source==='runtime' && e.environment==='session' && e.layer==='virtual' &&
        e.timeSlice==='past')) return []
    if (e.source==='manifest' && !(e.feature==='hooks' && e.target==='egdesk-dev-wiki' && e.aspect==='declaration' &&
        e.version==='checkout' && e.environment==='workspace' && e.layer==='virtual' && e.state!=='no' && Object.hasOwn(manifests,e.provider))) return []
    const subjectId = 'cap-' + hash(JSON.stringify([workspace,...paths.map(k=>e[k])])).slice(0,32)
    const ordered = Object.fromEntries(keys.map(k=>[k,e[k]]))
    if (row.subjectId !== subjectId || row.conceptId !== 'capability.' + e.feature ||
        row.id !== 'capability-evidence.' + hash(JSON.stringify([subjectId,ordered])).slice(0,32)) return []
    const composite = e.kind === 'observation' || e.kind === 'plan'
    if ((row.type === 'composite_snapshot') !== composite || !Object.hasOwn(times,row.timeSlice) ||
        (['superseded','cancelled'].includes(row.status) ? e.timeSlice==='past' : row.timeSlice!==e.timeSlice)) return []
    const valid = row.timeSlice === 'past' ? ['historical','superseded'].includes(row.status) || (e.kind==='plan' && row.status==='cancelled') :
      row.timeSlice === 'future' ? e.kind==='plan' && row.status==='planned' :
      e.kind!=='plan' && row.status===(e.kind==='observation'?'observed':'documented')
    return valid ? [{ ...e,id:row.id,refId:row.refId,conceptId:row.conceptId,subjectId,timeSlice:row.timeSlice,status:row.status }] : []
  })
}

// A matching manifest proves the local declaration only. Never execute its command.
// Claude Code merges the hook entries of both project files. For any single
// value the later, local file wins. Keep these rules and the source hash equal
// to the app's inspection, or its current records would look stale here.
const settings = { codex: '.codex/hooks.json', antigravity: '.agents/hooks.json',
  claude: ['.claude/settings.json','.claude/settings.local.json'] }
function wikiCommand(command,agy,event) {
  if (typeof command!=='string') return false
  // Only the literal profile binding generated for the two wrappers is optional.
  const plain=command.replace(/^\/usr\/bin\/env EGDESK_DEV_WIKI_ONTOLOGY_DIR="\/[\p{L}\p{M}\p{N}_.() /-]*" EGDESK_DEV_WIKI_ONTOLOGY_PROFILE=[a-f0-9]{64} /u,'')
  return /^"[^"\r\n]+\/bin\/egdesk-dev-wiki" /.test(plain) &&
    plain.slice(plain.indexOf('" ')+2)===(agy?'hook-agy ':'hook ')+event
}

const object = value => value && typeof value==='object' && !Array.isArray(value)

// Null means that no such file exists. One that exists but cannot be read
// safely is an error, so a peer file cannot vouch for the merged settings.
function readHookFile(file) {
  const stat = fs.lstatSync(file,{throwIfNoEntry:false})
  if (!stat) return null
  if (!stat.isFile() || stat.size>65536 || fs.realpathSync(file)!==file) throw new Error('unavailable')
  const bytes = fs.readFileSync(file)
  return {hash:hash(bytes),content:JSON.parse(bytes)}
}

function declaresWikiHook(events, agy, honorSwitch = true) {
  const supported = agy ? ['SessionStart','PreInvocation','PreToolUse','PostToolUse','Stop'] :
    ['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','SubagentStart','Stop']
  const on = item => !honorSwitch || item?.enabled!==false
  return on(events) && supported.some(event => Array.isArray(events[event]) && events[event].some(group => {
    const commands = agy && group?.type==='command' ? [group] : group?.hooks
    return on(group) && Array.isArray(commands) && commands.some(h =>
      on(h) && h?.type==='command' && wikiCommand(h.command,agy,event))
  }))
}

// One reading serves both callers. A reason tells an absent entry from a file
// that settles nothing. Only a result the app would also record has a hash.
function inspectDeclaration(root, provider, names) {
  let files
  try { files = [names].flat().map(name=>readHookFile(path.join(root,name))).filter(Boolean) }
  catch (error) { return {state:'unknown',reason:error instanceof SyntaxError ? 'invalid_format' : 'unreadable'} }
  if (!files.length) return {state:'no',reason:'missing_file'}
  const contents = files.map(f=>f.content), merged = Array.isArray(names), agy = provider==='antigravity'
  // Files merged by Claude Code also hold unrelated preferences, so having no
  // hooks is a readable answer. Check every file before trusting any one of them.
  // A switch that is not a boolean does not say whether hooks are off.
  if (!contents.every(object) ||
      (merged && contents.some(c=>Object.hasOwn(c,'disableAllHooks') && typeof c.disableAllHooks!=='boolean')))
    return {state:'unknown',reason:'invalid_format'}
  const key = agy ? 'egdesk-dev-wiki' : 'hooks'
  const sections = contents.filter(c=>Object.hasOwn(c,key)).map(c=>c[key])
  if (!sections.every(object)) return {state:'unknown',reason:'invalid_format'}
  if (!merged && !sections.length) return {state:'no',reason:'not_declared'}
  const sourceHash = files.length===1 ? files[0].hash : hash(JSON.stringify(files.map(f=>f.hash)))
  const off = merged && contents.findLast(c=>Object.hasOwn(c,'disableAllHooks'))?.disableAllHooks === true
  if (!off && sections.some(s=>declaresWikiHook(s,agy))) return {state:'yes',reason:'declared',sourceHash}
  return {state:'no',reason:sections.some(s=>declaresWikiHook(s,agy,false)) ? 'disabled' : 'not_declared',sourceHash}
}

function declarations(root, paths = manifests) {
  const found = new Map()
  for (const [provider,names] of Object.entries(paths)) {
    // An unavailable source is not a negative observation, and a file without
    // the command cannot rule out a declaration somewhere else.
    const {state,sourceHash} = inspectDeclaration(root,provider,names)
    if (sourceHash) found.set(provider,{sourceHash,state:state==='yes' ? 'yes' : 'unknown'})
  }
  return found
}

/** What this checkout's own settings files declare. It says nothing about
 * plugins, user or managed settings, trust or execution. A linked checkout can
 * use the main checkout's Codex hooks, so report that file separately. */
export function workspaceHookDeclarations(root) {
  const read = (base,provider) => {
    const {state,reason} = inspectDeclaration(base,provider,settings[provider])
    return {state,reason}
  }
  const found = Object.fromEntries(['codex','claude','antigravity'].map(provider=>
    [provider,{files:[settings[provider]].flat(),...read(root,provider)}]))
  const main = mainCheckoutForHooks(root)
  if (main) found.codex.mainCheckout = read(main,'codex')
  return found
}

function readmeHash(root) {
  try {
    const file = path.join(fs.realpathSync(root),'plugins/egdesk-dev-wiki/README.md')
    const stat = fs.lstatSync(file)
    if (stat.isFile() && stat.size<=256*1024 && fs.realpathSync(file)===file) return hash(fs.readFileSync(file))
  } catch { /* Keep the historical record, omit the current claim. */ }
  return null
}

const localSetting = e=>e.source==='inspection' && e.aspect==='declaration' && e.feature==='hooks' &&
  e.target==='workspace-settings' && e.version==='checkout' && e.environment==='workspace'

// Verify the supporting records from the same read transaction as the composition.
export function timelineProofs(rows,root) {
  return proofMap(rowsFor(null,root,rows),root,{})
}

function proofMap(records,root,sources) {
  const proofs=new Map()
  for(const e of records){
    if(!e.refId) continue
    let stale=false
    if(e.source==='manifest' || localSetting(e)){
      const docs=e.source==='manifest' ? (sources.declared??=declarations(root)) : (sources.local??=declarations(root,settings))
      const probe=docs.get(e.provider)
      stale=probe?.state!==e.state || probe?.sourceHash!==e.sourceHash
    }
    const label=[e.provider,e.target,...(e.version==='unversioned'?[]:[e.version]),e.aspect==='trust'?'신뢰':aspects[e.aspect]].join(' · ')
    proofs.set(e.id,{...e,stale,label})
  }
  return proofs
}

// Both general and hook questions receive the same validated revisions and
// relations. Only a hook branch needs the extra public proof fields.
function bindHookFrames(graph,byRef,turnMembers) {
  for (const s of graph.snapshots) {
    if (!s.refs.some(r=>r.hookProvider)) continue
    for (const r of s.refs) {
      const e=byRef.get(r)
      if (!e) continue
      // The short names of a device, an OS and a setting state that it exists.
      // Any other result keeps the reader's label, which carries that result.
      const confirmed=e.state==='yes'
      r.proof={at:e.at,kind:e.kind,...(confirmed?{feature:e.feature}:{}),target:e.target,aspect:e.aspect,
        provider:e.provider,version:e.version,stage:codexHookStage(e),setting:confirmed && localSetting(e) && e.layer==='virtual'}
      if (Object.hasOwn(e,'observedCount')) r.proof.count=e.observedCount+'/'+e.expectedCount+'개'
      else if (r.proof.stage && !confirmed) r.proof.count=values[e.state]+' (개수 미기록)'
      // A verified turn stays together even if the budget omits the whole turn.
      if (r.hookAspect==='receipt' || r.hookAspect==='citation') turnMembers.add(e.id)
    }
  }
}

const displayKey=(e,slice=e.timeSlice)=>slice+':'+e.id

// One question, one public read and one freshness check per source. Keep
// this view local to the call, never reuse it across agents or profiles.
export function questionProjection(context, hooks) {
  const {env,root}=context
  const view={shown:new Set(),turnMembers:new Set()}
  const byRef=hooks ? new WeakMap() : null
  const planMatches=new WeakMap()
  let proofs
  const graph=readOntologyTimeline(env,root,raw=>{
    view.records=rowsFor(null,root,raw)
    proofs=proofMap(view.records,root,view)
    return proofs
  },(ref,id,observedRef)=>{
    // The reader calls back only for visible occurrences with a checked
    // evidence link. A generic question needs no private identifiers.
    const proof=proofs.get(id)
    if (observedRef) planMatches.set(ref,observedRef)
    if (byRef) byRef.set(ref,proof)
    else ref.proof={at:proof.at,kind:proof.kind}
  })
  if (!graph) delete view.records
  else if (hooks && proofs) bindHookFrames(graph,byRef,view.turnMembers)
  // A current observation reused by a past frame still needs its current
  // standalone entry if no present frame actually showed that observation.
  const markShown=s=>{
    if (!byRef) return
    for (const r of s.refs) if (r.proof) view.shown.add(displayKey(byRef.get(r),s.timeSlice))
  }
  return {graph,planMatches,markShown,get linked(){return view.shown.size>0},capability:options=>renderCapability(context,options,view)}
}

const positive = map => [...map].filter(([,value])=>value.state==='yes').map(([name])=>name)

// 질문의 원문이나 임의 단어를 전달 키로 남기지 않는다. 확인할 근거가 달라지는 경우만 구분한다.
const readmeQuestion = text => /readme|리드미/.test(text) && /당시|시점|지금|현재|현\s*상황|미래|과거|예정|계획|실제|구현|지원|current|when|present|future/.test(text)
export const turnQuestion = text => /주입|수신|받았|받고|받는|들어오|인용|recei(?:ve|pt)|deliver|\bcit(?:e|ed|ing|ation)/.test(text)
export const runtimeQuestion = text => turnQuestion(text) || /작동|동작|실행|반영|평가|검증|분석|효과|running|working|evaluat/.test(text)
const products = [
  ['Antigravity', /antigravity|안티그래비티/],
  ['Gemini', /gemini|제미나이/], ['Codex', /codex|코덱스/], ['Claude', /claude|클로드/],
]
export const hookProviders = text => products.filter(([,pattern])=>pattern.test(text)).map(([name])=>name.toLowerCase())
export const asksAboutHooks = mentionsHooks
// 훅을 두고 물을 만한 사실. 걸렸는지, 승인됐는지, 도는지, 글을 받는지와 그 때와 자리.
const HOOK_FACTS = '작동|동작|실행|설치|등록|선언|승인|신뢰|지원|적용|연결|연계|활성화?|주입|수신|인용|목록|단계|시점|시간별|시간축|과거|현재|미래|당시|계획|예정|이력|구성|구조|계층|상태|버전|관측'
const hookFact = new RegExp(HOOK_FACTS+String.raw`|받[고는았]|바뀌|바뀐|다른가|마지막|\b(?:work|run|install|support|trust|approv|activ|enabl|receiv|deliver|regist|declar|list|status|version|history|plan)`)
// 묻는 꼴 없이 알고 싶은 것만 적은 말(훅 설치 확인, 훅의 계획과 관측 비교해 줘).
const hookTopic = new RegExp('(?:'+HOOK_FACTS+'|변경|확인|점검|검증|비교|대조)(?:해 ?(?:줘|주세요))?[.!~]*$')
/** 파일 이름과 코드에 든 hooks나 ontology는 그것을 묻는 말이 아니다. */
export const withoutCode = text => text.replace(/`[^`]*`/g,' ').replace(pathToken,' ').replace(/[\w.@~-]+\.(?:[cm]?js|json|md|sh)\b/g,' ')
const hookQuestion = line => hookQuery.test(withoutCode(line)) && (asksState(line) || (hookFact.test(line) && asks(line)) || hookTopic.test(line))
/** 훅이 걸려 있고, 승인됐고, 돌고, 글을 받는지를 묻는 문장만 고른다. 훅을 만들거나 고치라는 말과 훅이 적힌 배정문은 이 근거로 답이 바뀌지 않는다. */
export const hookQuestions = text => sentences(text).filter(hookQuestion)
export const planInterest = text => /계획|미래|예정|로드맵|\b(?:future|plans?|planned|roadmap)\b/.test(text)
export const historyQuestion = text => /과거|당시|이전|예전|아까|지난|변경|바뀌|시간별|시간축|타임라인|previous|history|timeline|\bpast\b/.test(text)
// Compare one current record per source, as the app does. An unresolved result
// and a simulation contradict nothing. Each side lists the whole conflict, with
// the peers it differs from first.
function currentConflicts(rows) {
  const subjects = new Map()
  for (const e of rows) {
    if (e.timeSlice!=='present' || e.environment==='simulation' || !['document_claim','observation'].includes(e.kind)) continue
    const latest = subjects.get(e.subjectId) ?? new Map()
    if (!latest.has(e.source) || latest.get(e.source).at<e.at) latest.set(e.source,e)
    subjects.set(e.subjectId,latest)
  }
  const conflicts = new Map()
  for (const latest of subjects.values()) {
    const known = [...latest.values()].filter(e=>e.state!=='unknown')
    for (const e of known) {
      const peers = known.filter(p=>p.state!==e.state)
      if (!peers.length) continue
      const mixed = peers.some(p=>p.kind!==e.kind), alike = peers.some(p=>p.kind===e.kind)
      conflicts.set(e.id,{group:[...peers,...known.filter(p=>p.state===e.state)],label:(mixed?'문서와 관측 불일치 · ':'')+
        (alike?(e.kind==='observation'?'관측끼리':'문서끼리')+' 불일치 · ':'')})
    }
  }
  return conflicts
}
// Match the question before spending the bounded hook context on newer but
// unrelated records. Keep both sides of a conflict and one revision of each
// relevant state before additional repeated measurements.
function orderEvidence(rows, text, disagrees, providers) {
  const readme = /readme|리드미/.test(text)
  const list = /목록|표시|보이|안 보|hooks?\/list|list(ed)?\b/.test(text)
  const trust = /승인|신뢰|활성|trust|enabl/.test(text)
  const runtime = runtimeQuestion(text)
  const plan = planInterest(text) || /취소/.test(text)
  const asksForHistory = historyQuestion(text)
  const interest = e => {
    if (readme && e.source==='readme') return 0
    if (list && e.target==='codex-hook-list') return 0
    if (trust && ['trust','activation'].includes(e.aspect)) return 0
    if (runtime && ['receipt','citation','execution'].includes(e.aspect)) return 0
    if (plan && e.kind==='plan') return 0
    if (disagrees(e)) return 1
    if (asksForHistory && e.timeSlice==='past') return 2
    return e.timeSlice==='present' ? 3 : e.timeSlice==='future' ? 4 : 5
  }
  const seen = new Set()
  const ranked = [...rows].sort((a,b)=>b.at.localeCompare(a.at)).map(e=>{
    const key = JSON.stringify([e.provider,e.feature,e.target,e.aspect,e.kind,e.source,e.timeSlice,e.state,e.status])
    const repeated = seen.has(key) && !disagrees(e)
    seen.add(key)
    const other = providers.length && !providers.includes(e.provider)
    return { e, rank: (other ? 20 : 0) + (repeated ? 10 : 0) + interest(e) }
  })
  // Among equally relevant records, a disagreement matters more than a newer date.
  return ranked.sort((a,b)=>a.rank-b.rank || disagrees(b.e)-disagrees(a.e)).map(r=>r.e)
}
function refersBack(text) {
  const compact = text.trim().replace(/\s+/g,' ')
  if (/^(?:is it|does it) (?:already |really )?(?:install|running|work\b)/.test(compact)) return true
  const pointer = /^(?:그럼|그러면|그건|그게|이건|그 ?(?:기능|설정)(?:도|은|이)?|그래서|근데)[, ]*/.exec(compact)
  if (!pointer) return false
  const rest = compact.slice(pointer[0].length)
  const named = products.find(([,pattern])=>pattern.exec(rest)?.index===0)
  const predicate = named ? rest.replace(named[1],'').replace(/^(?:도|는|은|에서|가|이)? */,'') : rest
  return /^(?:(?:지금|아직|벌써|이미|실제로|여기[서에]?도?|잘) ?){0,3}(?:설치|승인|신뢰|지원|적용|실행|작동|등록|동작|주입|수신)/.test(predicate)
}
function hookChecks(text) {
  const checks = []
  const named = products.filter(([,pattern])=>pattern.test(text)).map(([name])=>name).join(', ')
  if (named) checks.push('질문에서 지목한 대상은 '+named+'입니다. 각 대상에 해당하는 근거만 사용하세요.')
  if (readmeQuestion(text))
    checks.push('README가 설명하는 대상과 작성 시점을 확인하세요. 플러그인의 당시 상태로 플랫폼 전체의 지원 여부를 판단할 수 없습니다.')
  if (/지원|(?:훅|후크)(?:이|은|도|가)?\s*(?:없|있)|플랫폼|support|available/.test(text))
    checks.push('플랫폼의 기능은 해당 버전의 공식 문서에서, 작업 폴더 적용 여부는 그 환경에서 확인하세요.')
  if (/승인|신뢰|설치|등록|trust|install/.test(text))
    checks.push('사용자의 승인 의사와 실행기가 읽은 목록·신뢰 상태를 구분하세요.')
  if (/적용/.test(text))
    checks.push('실제로 적용됐는지 해당 작업 폴더와 세션의 실행 기록을 확인하세요.')
  if (/구현|붙이|연결|예정|계획|로드맵|implement|plan/.test(text))
    checks.push('계획과 이미 구현한 부분, 실제로 실행된 부분을 나누어 답하세요.')
  if (runtimeQuestion(text))
    checks.push('훅 호출, 근거 전달, 답변 반영을 따로 확인하세요. 수동 조회나 모의 재생만으로 자동 수신을 입증할 수 없습니다.')
  return checks
}

export function capabilityContext(context,options) {
  return renderCapability(context,options,{})
}

function renderCapability({ env,root,delivery,store,channel='codex' }, { phase, query, max, coverage }, view) {
  try {
    if (!root || max < 120) return ''
    const text = String(query || '').slice(0,16000).normalize('NFC').toLowerCase()
    const scope = capabilityDeliveryScope(env,root)
    const asking = phase === 'question'
    // A hook brings this evidence only to a question it can answer. A direct lookup only has to name hooks.
    const explicit = asking ? hookQuestions(text).length > 0 : mentionsHooks(text)
    const hookKey = hash(JSON.stringify([scope,'hooks']))
    const recording = asking && Boolean(delivery?.recording)
    const previous = recording ? store.exchangeQuestionTopic(delivery.sessionId,delivery.agentKey,explicit ? hookKey : null) : null
    const followUp = previous === hookKey && text.length <= 300 && (readmeQuestion(text) || refersBack(text))
    const hooks = explicit || followUp
    if (asking && hooks && coverage) coverage.hookEvidence = true
    // Feature and target identifiers are ASCII. Without an explicit hook
    // topic or one such token no standalone row can possibly match.
    if (asking && !hooks && !/[a-z]/.test(text)) return ''
    const requested = hooks ? hookProviders(text) : []
    const inScope = provider => !requested.length || requested.includes(provider)
    const rows = (view.records??rowsFor(env,root)).filter(e=>{
      if (e.feature==='hooks') return hooks && (inScope(e.provider) || (requested.includes('gemini') && e.provider==='antigravity'))
      return text.includes(e.feature) || text.includes(e.target)
    })
    const declared = hooks || rows.some(r=>r.source==='manifest') ? view.declared??declarations(root) : new Map()
    const local = hooks || rows.some(localSetting) ? view.local??declarations(root,settings) : new Map()
    const named = positive(declared).filter(inScope), configured = hooks ? positive(local).filter(inScope) : []
    // Project config may be inherited. Never inherit observations, manifests, or any
    // other provider's local settings. Discovery and trust belong to the running CLI.
    const main = hooks && inScope('codex') && mainCheckoutForHooks(root)
    const mainSetting = main && declarations(main,{codex:settings.codex}).get('codex')?.state === 'yes'
    if (!rows.length && !named.length && !configured.length && !mainSetting && !requested.length) return ''
    const lines = []
    // 줄이 전하는 사실. 물음에 따라 꼬리표나 함께 적는 엔진이 달라져도 이미 준 사실인지 알아본다.
    const facts = new Map()
    const tell = (line, known=[line]) => { lines.push(line); facts.set(line, known) }
    if (hooks && named.length) tell('이 저장소의 개발 위키 플러그인에 '+named.join(', ')+'에 거는 훅이 적혀 있습니다.', named.map(name=>'manifest '+name))
    if (hooks && configured.length) tell('이 작업 폴더의 '+configured.join(', ')+' 설정에 위키 훅 명령이 있습니다. 실행 파일은 다른 폴더에 있을 수 있습니다.', configured.map(name=>'settings '+name))
    if (main && (mainSetting || configured.includes('codex'))) {
      const location = mainSetting ? '본 저장소의 Codex 설정에 위키 훅 명령이 있습니다.' : '본 저장소의 Codex 설정에서 위키 훅 명령을 확인하지 못했습니다.'
      lines.push(location+' 연결된 작업 폴더에서는 본 저장소 설정을 읽을 수 있습니다. /hooks에서 실제 목록과 신뢰 상태를 확인하세요.')
    }
    // Only the checked declarations and included records count as evidence.
    // Warnings and instructions may still be useful when all proofs expire.
    const hookFacts = new Set(lines)
    if (hooks) lines.push('훅이 적혀 있다고 승인됐거나 지금 돌고 있는 것은 아닙니다. 하나씩 따로 확인하세요.')
    let readme
    const fresh = rows.filter(e=>{
      if (e.timeSlice!=='present') return true
      if (e.source==='readme' && e.target==='egdesk-dev-wiki' && e.version==='checkout') {
        if (readme===undefined) readme=readmeHash(root)
        return readme===e.sourceHash
      }
      const probe = (localSetting(e)?local:declared).get(e.provider)
      return (e.source!=='manifest' && !localSetting(e)) || (probe?.sourceHash===e.sourceHash && probe.state===e.state)
    })
    if (fresh.length!==rows.length) lines.push('원본이 바뀌었거나 읽히지 않아 이전 기록은 현재 근거에서 뺐습니다.')
    const conflicts = currentConflicts(fresh)
    const disagrees = e => conflicts.has(e.id)
    const lastChecks = hooks && store?.engineReceipts ? store.engineReceipts() : new Map()
    if (!lastChecks) lines.push('이 기기의 훅 상태 확인 기록을 읽지 못했습니다.')
    for (const provider of requested) {
      if (lastChecks?.get(provider) === null) {
        lines.push(provider+' 훅의 최근 상태 확인 시각을 읽지 못했습니다.')
      } else if (lastChecks?.has(provider)) {
        const line = provider+' 훅의 최근 상태 확인(이 기기의 모든 대화) · '+deadlineClock(lastChecks.get(provider))+'. 이 대화의 자동 수신은 미확인입니다.'
        // 지금 실행 중인 엔진의 시각은 자주 바뀐다. 다른 엔진의 시각만 새 사실로 본다.
        tell(line, provider===channel ? ['receipt '+provider] : undefined)
        hookFacts.add(line)
      } else if (!fresh.some(e=>e.provider===provider && e.feature==='hooks') && !named.includes(provider) &&
          !configured.includes(provider) && !(provider==='codex' && mainSetting))
        lines.push(provider+'의 훅을 판단할 공개 근거가 이 범위에 없습니다. 다른 실행기의 기록으로 대신 판단하지 마세요.')
    }
    // A short budget must not keep one side of a conflict and drop the other.
    const ordered = new Set()
    for (const e of orderEvidence(fresh, text, disagrees, requested)) {
      if (ordered.has(e)) continue
      ordered.add(e)
      for (const peer of conflicts.get(e.id)?.group ?? []) ordered.add(peer)
    }
    // Sources keep separate timelines, so one present cannot retire another's past.
    const series = e => e.source+':'+e.subjectId
    const current = new Set()
    if (view.shown?.size && !historyQuestion(text)) {
      for(const e of fresh) if (e.timeSlice==='present' && view.shown.has(displayKey(e))) current.add(series(e))
    }
    const checks = hooks && asking ? hookChecks(text) : []
    const recordsStart = lines.length
    // For each record line, the subject whose conflict it belongs to.
    const disputes = []
    const plans=[]
    for (const record of ordered) {
      // A plan's timestamp dates the evidence, never a scheduled execution.
      const e=record.kind==='plan' ? {...record,at:'근거 기록 시각 '+record.at} : record
      if (view.turnMembers?.has(e.id) || (view.shown?.has(displayKey(e)) && !disagrees(e))) continue
      if (e.kind==='observation' && e.timeSlice==='past' && current.has(series(e))) continue
      // Keep the relevant distinction in a Gemini/Antigravity question while
      // explicitly marking the application record as a different subject.
      const other = e.feature==='hooks' && !inScope(e.provider)
      const mismatch = disagrees(e)
      const separate = view.shown?.size && !other && !mismatch ? '개별 기록 · ' : ''
      const target = separate+[e.provider,e.target,e.feature,...(e.version==='unversioned'?[]:[e.version]),environments[e.environment]].join(' / ')
      const axis = [...new Set([e.layer==='virtual'?'가상':'물리',e.status==='cancelled'?'과거 · 취소됨':times[e.timeSlice],labels[e.kind],sources[e.source]])].join(' · ')
      const line=(other?'별도 실행기 · ':'')+(mismatch?conflicts.get(e.id).label:'')+target+' \u2014 '+describeEvidenceState(e)+' ('+axis+', '+e.at+')'
      facts.set(line, [line.replace('별도 실행기 · ','').replace('개별 기록 · ','')])
      if (e.kind==='plan' && !other && planInterest(text)) plans.push(line)
      else {
        lines.push(line)
        disputes.push(mismatch ? e.subjectId : null)
      }
      if (e.feature==='hooks' && !other) hookFacts.add(line)
    }
    // Keep the first two records ahead of optional hints, and all of a
    // conflict that reaches past them, whatever its number of sources.
    let lead = 2
    while (disputes[lead] && disputes[lead]===disputes[lead-1]) lead++
    const leading = lines.slice(recordsStart,recordsStart+lead)
    lines.splice(recordsStart+lead,0,...checks)
    // 한 대화에는 같은 사실을 한 번만 붙인다. 달라졌거나 아직 주지 않은 줄만 남긴다.
    const told = new Set(recording ? store.deliveries(delivery.sessionId,delivery.agentKey).map(row=>row.key) : [])
    const keysOf = line => (facts.get(line)??[line]).map(fact=>'capability:line:'+hash(scope+fact))
    const unheard = line => keysOf(line).some(key=>!told.has(key))
    if (coverage && [...hookFacts].some(line=>!unheard(line))) coverage.toldHookProof = true
    let out = 'EG-Desk 온톨로지 근거'
    const fits = extra => out.length+extra<=max
    const add = line => {
      out += '\n- '+line
      if (coverage && hookFacts.has(line)) coverage.hasHookProof = true
      if (recording) for (const key of keysOf(line)) delivery.once(key)
    }
    for (const line of plans.filter(unheard)) if (fits(line.length+3)) add(line)
    // The general notes above the records must leave room for a leading conflict.
    const held = new Set()
    let reserved = 0
    if (disputes.slice(0,lead).some(Boolean)) for (const line of leading.filter(unheard)) {
      if (!fits(reserved+line.length+3)) break
      held.add(line)
      reserved += line.length+3
    }
    for (const line of lines.filter(unheard)) {
      if (held.delete(line)) reserved -= line.length+3
      if (fits(reserved+line.length+3)) add(line)
    }
    return out.includes('\n') ? out : ''
  } catch { return '' }
}
