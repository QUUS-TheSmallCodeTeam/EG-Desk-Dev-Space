import { createHash } from 'node:crypto'
import { capabilityDeliveryScope, readOntologyCodeLinks, readOntologyTimeline, searchOntology } from './readers.mjs'
import { asksAboutHooks, capabilityContext, historyQuestion, hookProviders, hookQuestions, planInterest, questionProjection, runtimeQuestion, timelineProofs, turnQuestion, withoutCode } from './capability-evidence.mjs'
import { filterOntologyGraphByPov } from './pov-firewall.mjs'
import { asks, sentences } from './dev-space.mjs'

// Only terms in the question select subjects. An occurrence belongs to one
// snapshot. A concept can occur in different places, layers or time slices.
const normalize = s=>s.normalize('NFC').toLowerCase().replace(/\s+/gu,' ')
const order = {past:0,present:1,future:2}
const when = {past:'과거',present:'현재',future:'미래'}
const relation = {
  implemented_by:'구현 수단',refers_to:'참조',continues_as:'이어짐',reconfigured_as:'구성 변경',
  replaced_by:'교체',migrates_to:'이전',runs_on:'실행 환경',depends_on:'의존',connected_to:'연결',
}
function match(text,label) {
  const term=normalize(label)
  if (term.length<2 && term!=='훅') return false
  if (['훅','hooks'].includes(term) && /훅|후크|(?:^|[^a-z])hooks?\b/.test(text)) return true
  if (term==='dev-wiki' && /개발\s*위키/.test(text)) return true
  if (term==='computer' && /컴퓨터|물리\s*기기/.test(text)) return true
  if (term==='operating-system' && /운영\s*체제|macos|맥os/.test(text)) return true
  if (/^[a-z0-9]+$/.test(term)) return text.split(/[^a-z0-9]+/).includes(term)
  return text.includes(term)
}

// Keep the measurement on its own occurrence. A list and a setting are
// usually siblings under an OS. Neither is evidence that the other ran.
function hookPart(r,s) {
  const e=r.proof
  let name=r.label
  if (e?.kind==='observation') {
    if (e.feature==='computer' && e.aspect==='presence' && r.layer==='physical')
      name='기기 '+e.provider+' '+e.target
    if (e.feature==='operating-system' && e.aspect==='presence' && r.layer==='virtual')
      name='OS '+e.provider+' '+e.target+' '+e.version
    if (e.setting) name=e.provider+' 작업 폴더 설정 · 훅 등록 선언'
    if (e.aspect==='receipt') name=e.provider+' '+e.version+' 위키 근거 수신'
    if (e.aspect==='citation') name='답변의 위키 제목 인용'
    if (e.stage) {
      const state=e.aspect==='presence' ? e.provider+' '+e.version+' 세션 훅 목록에 표시' :
        e.aspect==='trust' ? '신뢰 승인' : '활성화'
      name=state+(e.count?' '+e.count:' (개수 미기록)')
    }
  }
  const time=!e ? '' : ['receipt','citation'].includes(e.aspect) ? ' ('+e.at+')' :
    e.at===s.evidenceAt ? '' : ' ('+(e.kind==='plan'?'근거 기록 시각 ':'측정 ')+e.at+')'
  return name+(r.layer==='physical'?'[물리]':'[가상]')+time
}

function hookBoundary(s,children) {
  const facts=s.refs.filter(r=>r.proof?.kind==='observation')
  if (facts.some(r=>r.hookAspect==='receipt')) {
    const cited=facts.some(r=>r.hookAspect==='citation')
    return ' · 과거 시험 세션 한 건. '+(cited?'다른 세션과 해석의 정확성은':'다른 세션과 인용 여부는')+' 별도 확인'
  }
  const lists=facts.filter(r=>r.proof.stage && r.hookAspect==='presence')
  if (lists.length) {
    const gaps=[]
    for(const [aspect,name] of [['trust','신뢰 승인'],['activation','활성화']]) {
      if (lists.some(r=>!children.get(r.refId)?.some(c=>c.proof.stage && c.hookAspect===aspect))) gaps.push(name)
    }
    return ' · '+[...gaps,'실행','수신'].join('·')+'은 별도 확인'
  }
  return facts.some(r=>r.proof.setting || r.hookAspect==='declaration') ? ' · 목록·승인·활성화·실행은 별도 확인' : ''
}

const layerLabel = r => r.label+(r.layer==='physical'?'[물리]':'[가상]')
function occurrenceName(r) {
  const name=layerLabel(r)
  const e=r.proof
  if (!e?.at) return name
  // The frame clock can coincide with this proof or belong to a sibling.
  if (e.kind==='observation') return name+' (관측 '+e.at+')'
  if (e.kind==='plan') return name+' (계획 근거 기록 시각 '+e.at+')'
  return name
}

function composition(s,focus,linked,budget,scoped) {
  const children = new Map()
  for (const ref of s.refs) {
    const a = children.get(ref.parentRef) ?? []
    a.push(ref)
    children.set(ref.parentRef,a)
  }
  const root=children.get(null)[0]
  const name=linked ? o=>hookPart(o,s) : occurrenceName
  const branch=o=>{
    const parts=children.get(o.refId)??[]
    if ((linked || (scoped && o!==focus)) && parts.length===1 && !o.proof?.stage) return name(o)+' > '+branch(parts[0])
    return name(o)+(parts.length?' ('+parts.map(branch).join(', ')+')':'')
  }
  const full=branch(root)
  // A short budget may omit the frame, but must never detach the limits
  // of the observation or assign a count to a different branch.
  if (linked) return {text:full+hookBoundary(s,children),complete:true}
  const bounded=scoped || s.refs.some(r=>r.proof)
  const limit=bounded ? budget : Math.min(Math.max(budget,0),480)
  if (full.length<=limit) return {text:full,complete:true}
  // Show only a registered path to the selected occurrence and its direct parts.
  const path=[]
  for (let o=focus??root;o;o=s.refs.find(r=>r.refId===o.parentRef)) path.unshift(name(o))
  const parts=(children.get((focus??root).refId)??[]).slice(0,5).map(name)
  const partial=()=>path.join(' > ')+(parts.length?' ('+parts.join(', ')+')':'')+' · 일부 구성'
  while (parts.length && partial().length>budget) parts.pop()
  return {text:partial(),complete:false}
}

function referenceName(s,ref) {
  if (!s.refs.some(r=>r!==ref && r.label===ref.label)) return ref.label
  const path=[]
  for(let part=ref;part;part=s.refs.find(r=>r.refId===part.parentRef)){
    const same=s.refs.filter(r=>r.parentRef===part.parentRef && r.label===part.label && r.layer===part.layer)
    const number=same.length>1?' #'+(same.indexOf(part)+1):''
    path.unshift(part.label+'['+(part.layer==='physical'?'물리':'가상')+']'+number)
  }
  return path.join(' > ')
}

// A repeated inventory only saves space in the description. It never proves
// that the settings, evidence or individual occurrences stayed the same.
function sameInventory(a,b) {
  if (a.example || b.example || a.refs.length!==b.refs.length) return false
  const parent=(s,r)=>s.refs.findIndex(x=>x.refId===r.parentRef)
  return a.refs.every((r,i)=>{
    const t=b.refs[i]
    return !r.proof && !t.proof && (r.role || r.refId===a.rootRef) && r.role===t.role && r.label===t.label &&
      r.layer===t.layer && r.conceptId===t.conceptId && parent(a,r)===parent(b,t)
  })
}

function continuingParts(before,after,edges) {
  const from=new Map(before.refs.map(r=>[r.refId,r]))
  const to=new Map(after.refs.map(r=>[r.refId,r]))
  const pairs=[]
  for(const edge of edges) {
    if (edge.relation!=='continues_as') continue
    const a=from.get(edge.sourceRef)
    if (!a?.role) continue
    const b=to.get(edge.targetRef)
    if (!b || a.role!==b.role || a.layer!==b.layer || a.conceptId!==b.conceptId || a.label!==b.label) continue
    // Keep the full path-qualified edge for two identically named components.
    if (referenceName(before,a)!==a.label || referenceName(after,b)!==b.label) continue
    pairs.push({edge,label:a.label})
  }
  return pairs
}

// Work with the same checked projection as the prompt. Counting the raw
// tables would include private parts and unrelated workspaces.
function structureCounts(snapshots,edges) {
  const subjects=new Set(), concepts=new Map(), occurrences=new Set()
  const snapshotsById=new Map(snapshots.map(s=>[s.snapshotId,s]))
  const byTime={past:0,present:0,future:0}
  const layers={physical:0,virtual:0}
  let continuations=0
  for(const s of snapshots){
    subjects.add(s.subjectId)
    byTime[s.timeSlice]++
    if(snapshotsById.get(s.continuesFrom)?.subjectId===s.subjectId) continuations++
    for(const r of s.refs){
      concepts.set(r.conceptId,1+(concepts.get(r.conceptId)??0))
      layers[r.layer]++
      occurrences.add(r.refId)
    }
  }
  const links=edges.filter(e=>occurrences.has(e.sourceRef)&&occurrences.has(e.targetRef))
  return {subjects:subjects.size,snapshots:snapshots.length,byTime,continuations,
    concepts:concepts.size,reusedConcepts:[...concepts.values()].filter(n=>n>1).length,
    occurrences:occurrences.size,layers,referenceEdges:links.length}
}

// A predecessor pointer does not necessarily have a matching reference edge.
// Explain the total this way only when every counted link fits the partition.
function timeReferenceSummary(snapshots,edges,stats) {
  if (!stats.continuations || snapshots.some(isPlan)) return ''
  const frames=new Map(snapshots.flatMap(s=>s.refs.map(r=>[r.refId,s])))
  const linked=new Set()
  let parts=0
  for(const edge of edges) {
    const a=frames.get(edge.sourceRef), b=frames.get(edge.targetRef)
    if (!a || !b) continue
    if (a.subjectId!==b.subjectId || b.continuesFrom!==a.snapshotId) return ''
    if (edge.sourceRef===a.rootRef && edge.targetRef===b.rootRef && edge.relation==='continues_as') {
      linked.add(b.snapshotId)
    } else if (edge.sourceRef!==a.rootRef && edge.targetRef!==b.rootRef) parts++
    else return ''
  }
  if (!parts || linked.size!==stats.continuations || linked.size+parts!==stats.referenceEdges) return ''
  return ' (주체의 시간 연결 '+linked.size+'개 + 항목별 연결 '+parts+'개)'
}

function designSummary(store) {
  if (!store) return ''
  const page=store.getPage('concept/ontology')
  const source=page?.sources?.find(s=>s.path==='apps/firefox-ui-demo/docs/ONTOLOGY_CANVAS_RENDERING.md')
  if (page?.authoredBy==='repo_doc' && !page.appEdited && !page.stale && source?.stale===false &&
      source.missing===false && !store.pendingFor(page.id).length) return page.summary
  return ''
}

export function ontologyStructure({env,root,store}) {
  const graph=readOntologyTimeline(env,root,rows=>timelineProofs(rows,root))
  if (!graph) return null
  return {scope:'visible_snapshots',designAvailable:Boolean(designSummary(store)),
    records:structureCounts(graph.snapshots.filter(s=>!s.example),graph.edges),
    examples:structureCounts(graph.snapshots.filter(s=>s.example),graph.edges)}
}

const planQuestion = text => /미래|향후\s*계획|온톨로지(?:의|에 등록된)?\s*계획|\bfuture\b|\bontology plans?\b/.test(text) ||
  (asksAboutHooks(text) && planInterest(text))
const isPlan = s => s.status==='planned' || s.status==='cancelled'

const comparisonQuestion = text => planInterest(text) &&
  /관측|실측|측정|현재|지금|실제|\b(?:observations?|observed|present|current|actual)\b/.test(text) &&
  !/(?:계획|관측|현재|미래|항목|역할|관계|기기|구성|설정|목록|실행|설치|훅|os)만|\bonly\b/.test(text)

// Only projectTimeline can associate a graph with its checked occurrence pairs.
// A caller supplying the same labels, counts or a new WeakMap has no such binding.
const projectedMatches=new WeakMap()

function detailSubject(text) {
  const question=/^(?:온톨로지(?:에서|의)? )?([a-z][a-z0-9-]{0,39})(?:의|에서)? *(?:미래 *)?계획(?:과|·|,| 대비) *(?:현재 *)?(?:관측|실측)(?: *결과)?(?: *중|에서|[을를]? *(?:대조|비교)(?:해서|해|하고|하면))? *(.*)$/.exec(text.trim())
  if (!question) return ''
  const ask=question[2].replaceAll(' ','').replace(/[.?!。？！]+$/u,'')
  return /^(?:어떤|어느)(?:부품|구성요소|항목|역할)(?:과|와|및|·)관계(?:가|는)?일치(?:했어|했나요|했는지|해|하나요|하는지|하니)(?:알려줘|알려주세요)?$/.test(ask) ||
    /^일치(?:한|하는)(?:부품|구성요소|항목|역할)(?:과|와|및|·)관계(?:는|가|를)?(?:뭐야|뭔가요|알려줘|보여줘|알려주세요|보여주세요)?$/.test(ask)
    ? question[1] : ''
}

function comparisonDetail(plan,observed,edges,planMatches) {
  const {matched,relationsMatched}=plan.planComparison
  if (!matched) return ''
  // Even an unmatched sibling can make a matched public label ambiguous.
  for (const s of [plan,observed]) {
    if (new Set(s.refs.map(r=>normalize(r.label))).size!==s.refs.length) return ''
  }
  const pairs=new Map()
  for (const part of plan.refs) {
    const actual=planMatches.get(part)
    if (!actual) continue
    if (!observed.refs.includes(actual) || part.label!==actual.label || part.layer!==actual.layer) return ''
    pairs.set(part.refId,actual)
  }
  if (pairs.size!==matched) return ''
  // Show an endpoint once when the directed relation already names it.
  const links=[], remaining=new Set(pairs.values())
  for (const edge of edges) {
    if (edge.relation!=='runs_on' && edge.relation!=='implemented_by') continue
    const from=pairs.get(edge.sourceRef), to=pairs.get(edge.targetRef)
    if (!from || !to || !edges.some(e=>e.sourceRef===from.refId && e.targetRef===to.refId && e.relation===edge.relation)) continue
    links.push(layerLabel(from)+' → '+relation[edge.relation]+' → '+layerLabel(to))
    remaining.delete(from)
    remaining.delete(to)
  }
  if (links.length!==relationsMatched) return ''
  return '개별 대조 · '+[...links,...Array.from(remaining,layerLabel)].join(', ')
}

// The reader compares complete, checked frames. A provider, a selected path
// or an individual part cannot stand in for the whole subject in a reply.
function comparisonLine(plan,current,text) {
  if (!plan?.planComparison || plan.example || current.length!==1 || current[0].example ||
      current[0].status!=='observed') return ''
  const {observedAt,matched,total,relationsMatched,relationsTotal}=plan.planComparison
  const clock=t=>typeof t==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(t) &&
    Number.isFinite(Date.parse(t)) && new Date(t).toISOString()===t
  const count=n=>Number.isSafeInteger(n) && !Object.is(n,-0) && n>=0 && n<=24
  if (!clock(plan.evidenceAt) || !clock(observedAt) || observedAt<=plan.evidenceAt || observedAt!==current[0].evidenceAt ||
      ![matched,total,relationsMatched,relationsTotal].every(count) || !total || total!==plan.refs.length-1 ||
      matched>total || relationsMatched>relationsTotal || (relationsMatched && matched<2)) return ''
  for (const s of [plan,current[0]]) for (const r of s.refs) {
    if (r.refId===s.rootRef) continue
    const target=r.label.split(' · ')[1]
    if ((r.concept!=='hooks' && match(text,r.concept)) || (r.concept==='operating-system' && /\bos\b/.test(text)) ||
        match(text,r.label) || (target && match(text,target))) return ''
  }
  const name=plan.refs.find(r=>r.refId===plan.rootRef).label
  return name+' · 계획·관측 대조 (계획 기록 '+plan.evidenceAt+', 관측 구성 '+observedAt+') · 일치한 역할 '+matched+'/'+total+
    '개, 명시 관계 '+relationsMatched+'/'+relationsTotal+'개 · 완료·실행·인과관계는 별도 확인'
}

function structureQuestion(text) {
  return /(?:온톨로지|ontology)/.test(text) &&
    (planQuestion(text) || /구조|설계|구성|계층|시간축|시간선|타임라인|과거|현재|물리|가상|주체|개념|실존|스냅샷|참조|snapshot|timeline|structure|concept|physical|virtual|\b(?:past|present)\b/.test(text))
}

const DEV_SPACE_SUBJECT = 'egdesk-dev-space'
const OPAQUE_SUBJECT_ID = /^(?:cap|system)-[a-f0-9]{32}$/
const MEETING_ONLY = /회의\s*일정|다음\s*회의|지난\s*회의/
const DEV_SPACE_TOPIC = /egdesk-dev-space|\beg-?desk\b|이지데스크|개발\s*공간|기억\s*지도|파일\s*카드|캔버스\s*카드|책상\s*카드|오버레이|파이어폭스\s*(?:셸|화면)|헬퍼\s*브리지|브리지|개발\s*위키|위키\s*플러그인|결정\s*모델|decision[\s_-]?engine|gemini-decision|통합\s*mcp|egdesk\s*mcp|firefox[\s_-]?overlay|helper[\s_-]?bridge|membrain/
const DEV_SPACE_LAYER_STATE = /(?:물리|가상)\s*(?:층|레이어)|레이어\s*(?:구조|상태|구분|투영|연결)|(?:현재|지금)\s*(?:구성|상태)|미래\s*계획/
const DEV_SPACE_CONTEXT_CUE = /위키|화면|서버|카드|보드|책상|앱|플러그인|스냅샷|개념|노드|코드\s*연결/

function devSpaceExplicit(text) {
  if (!text || MEETING_ONLY.test(text)) return false
  return DEV_SPACE_TOPIC.test(text) || /(?:온톨로지|ontology)/.test(text)
}

function devSpaceTopic(text) {
  if (!text || MEETING_ONLY.test(text)) return false
  if (devSpaceExplicit(text)) return true
  return DEV_SPACE_LAYER_STATE.test(text) && DEV_SPACE_CONTEXT_CUE.test(text)
}

// Keep ordinary subject searches and provider-specific hook questions intact.
// A reference is opaque and case-sensitive. Only display names are normalized.
function locationRequest(query,refId) {
  const ids=new Set()
  const text=normalize(query.slice(0,16000).replace(/(?:^|[\s,{])["']?ref_?id["']?\s*[:=]\s*["']?([^\s"',;{}!?]*)["']?/gi,
    (_,id)=>{ ids.add(id); return ' ' })).trim()
  // A carried selection must not redirect an ordinary hook question. An
  // explicit device path or reference in this question still scopes it.
  const devicePath=/(?:기기\s+\S+|device-\S+)\s*(?:아래|밑|하위|>)/.test(text)
  if (!ids.size && !devicePath && asksAboutHooks(text)) return null
  if (refId!==undefined) ids.add(refId)
  const direct=/(?:직계|직속|직접\s*하위|바로\s*(?:아래|밑))\s*(?:구성|항목|요소|자식|하위|부품)/.exec(text)
  if (!ids.size && !direct && !devicePath && !/(?:아래|밑|하위|>)\s*(?:의|에 있는)?\s*(?:os\b|운영\s*체제)/.test(text)) return null
  const slices=new Set()
  if (/과거|이전|예전|\bpast\b/.test(text)) slices.add('past')
  if (/현재|지금|\b(?:current|present)\b/.test(text)) slices.add('present')
  if (planInterest(text)) slices.add('future')
  if (/시간별|시점별|시간축|타임라인|\btimeline\b/.test(text)) for (const key of Object.keys(when)) slices.add(key)
  // A location lookup stays on the requested path. A question about a
  // change can instead follow an explicit edge to a different path or name.
  const changes=/(?:^|[\s,·])(?:구성\s*변경|위치\s*이동|교체|변화|이동|변경|바뀌|바뀐|바뀔|바꿨|옮겨|옮겼|달라졌|달라진|change\b|migrat(?:e|ion)\b|replacement\b)/u.exec(text)
  const transitions=!!changes && !/(?:변경|교체|이동|변화)(?:은|는|을|를)?\s*(?:제외|빼|말고|생략)/.test(text)
  if (transitions && !slices.size) { slices.add('past'); slices.add('present') }
  if (ids.size) return {ids,slices,transitions}
  const end=Math.min(direct?.index ?? text.length, changes?.index ?? text.length)
  const phrase=text.slice(0,end).trim()
    .replace(/(?:이|가|는|은|의|을|를)?\s+(?:언제\s+)?어떻게$/, '')
    .replace(/^온톨로지(?:에서|의)?\s*/, '')
    .replace(/^(?:(?:과거|현재|지금|미래|계획|시점별|시간별)(?:(?:의|와|과|에서|부터|까지|[·,/])\s*|\s+))+/, '')
    .replace(/(?:의|는|은|가|이)\s+(?:과거|예전|지금|현재|미래|계획|시점별|시간별)(?=[·,/\s]|와|과|부터|까지|$).*$/, '')
    .replace(/(?:와|과|의|만|을|를)?\s*(?:보여\s*줘|펼쳐\s*줘|알려\s*줘)?[.?!]*$/, '')
    .replace(/(?:아래|밑|하위)(?:의)?$/, '').trim()
  const names=phrase.split(/\s*(?:아래|밑|하위)(?:의|에 있는)?\s*|\s*>\s*|의\s+(?=os\b|운영\s*체제)/)
    .map(name=>name.trim().replace(/^["'“‘]|["'”’]$/g,''))
  if (!slices.size) slices.add('present')
  return {names,slices,transitions}
}

function namedLocation(r,name) {
  const label=normalize(r.label), concept=normalize(r.concept)
  if (label===name || concept===name) return true
  if (/^(?:os|운영\s*체제)$/.test(name) && /^(?:os|운영\s*체제|operating-system)$/.test(concept)) return true
  // Measured labels contain the public provider, target, version and aspect.
  const target=r.proof && label.split(' · ')[1]
  if (target===name) return true
  return concept==='computer' && name==='기기 '+(target??label).replace(/^device-/,'')
}

function matchesPath(ref,refs,names) {
  if (!namedLocation(ref,names.at(-1))) return false
  let i=names.length-2
  for (let parent=refs.get(ref.parentRef),n=0;parent && i>=0 && n<refs.size;parent=refs.get(parent.parentRef),n++) {
    if (namedLocation(parent,names[i])) i--
  }
  return i<0
}

const ambiguousLocation='같은 이름의 위치가 여러 곳입니다. 상위 항목의 이름과 시점을 확인해 주세요.'
const missingLocation='요청한 위치를 공개 기록에서 확인할 수 없습니다. 상위 항목과 시점을 확인해 주세요.'

// Resolve a single occurrence before selecting subjects, counting items or
// discussing edges. A repeated label or subject alone cannot carry a choice
// across revisions. Only an explicit change question may leave the path.
function locationView(graph,{ids,names,slices,transitions=false}) {
  if (ids?.size>1) return {message:ambiguousLocation}
  const span=transitions && slices.has('past') && slices.has('future') && !slices.has('present')
  const places=new Map(), candidates=[]
  for (const s of graph.snapshots) {
    const refs=new Map(s.refs.map(r=>[r.refId,r]))
    for (const r of s.refs) {
      const named=ids ? ids.has(r.refId) : matchesPath(r,refs,names)
      if (!ids && !named && !transitions) continue
      if (places.has(r.refId)) return {message:ambiguousLocation}
      const place={s,r,refs}
      places.set(r.refId,place)
      if (named && (ids || slices.has(s.timeSlice) || (span && s.timeSlice==='present'))) candidates.push(place)
    }
  }
  const current=candidates.filter(p=>p.s.timeSlice==='present')
  const anchors=current.length && !ids?current:candidates
  if (anchors.length!==1) return {message:anchors.length?ambiguousLocation:missingLocation}
  const [anchor]=anchors
  const selected=new Map([[anchor.s.snapshotId,anchor]]), via=new Set(), moved=new Set()
  if (slices.size>1 || (ids && slices.size)) {
    const links=new Map(), continued=new Map()
    for (const edge of graph.edges) {
      if (edge.relation!=='continues_as' &&
          !(transitions && ['reconfigured_as','migrates_to','replaced_by'].includes(edge.relation))) continue
      const a=places.get(edge.sourceRef), b=places.get(edge.targetRef)
      if (!a || !b || a.s.subjectId!==anchor.s.subjectId || b.s.subjectId!==anchor.s.subjectId ||
          b.s.continuesFrom!==a.s.snapshotId || a.s.example!==b.s.example ||
          a.s===b.s || isPlan(a.s) || b.s.status==='cancelled' ||
          (a.r.refId===a.s.rootRef)!==(b.r.refId===b.s.rootRef)) continue
      // Navigation is bidirectional. A move needs the actual forward edge
      // for the child and both parents across the same pair of frames.
      if (transitions && edge.relation==='continues_as' && a.r.conceptId && a.r.conceptId===b.r.conceptId &&
          a.r.layer===b.r.layer && a.s.continuesFrom!==b.s.snapshotId && order[a.s.timeSlice]<=order[b.s.timeSlice]) {
        if (!continued.has(a)) continued.set(a,new Map())
        continued.get(a).set(b,edge)
      }
      for (const [from,to] of [[a,b],[b,a]]) {
        if (!links.has(from)) links.set(from,new Map())
        // A plan may branch off the same predecessor as a later observation.
        // More than one match *in a single frame* cannot resolve a location.
        const group=links.get(from), key=to.s.snapshotId
        group.set(key,group.has(key)?null:to)
      }
    }
    for (const place of selected.values()) for (const next of links.get(place)?.values()??[]) {
      if (!next) return {message:ambiguousLocation}
      const previous=selected.get(next.s.snapshotId)
      if (previous && previous!==next) return {message:ambiguousLocation}
      if (!previous) selected.set(next.s.snapshotId,next)
    }
    // A parent must still be identifiable on both sides. Its label can
    // change without moving the child, or match a different parent.
    const forward=(from,to)=>{
      if (links.get(from)?.get(to.s.snapshotId)===to && links.get(to)?.get(from.s.snapshotId)===from)
        return continued.get(from)?.get(to)
    }
    if (transitions) for (const after of selected.values()) {
      const before=selected.get(after.s.continuesFrom)
      const step=before && forward(before,after)
      if (!step) continue
      const left=places.get(before.r.parentRef), right=places.get(after.r.parentRef)
      if (left?.s!==before.s || right?.s!==after.s) continue
      const leftAfter=links.get(left)?.get(after.s.snapshotId), rightBefore=links.get(right)?.get(before.s.snapshotId)
      if (leftAfter?.s!==after.s || rightBefore?.s!==before.s || leftAfter===right) continue
      if (forward(left,leftAfter) && forward(rightBefore,right)) moved.add(step)
    }
    // Bring back a middle observation only when both adjacent occurrence
    // links exist. The latest observation may be on a different branch.
    if (span) for (const plan of selected.values()) {
      if (plan.s.status!=='planned') continue
      const middle=selected.get(plan.s.continuesFrom)
      if (middle?.s.timeSlice!=='present') continue
      const past=selected.get(middle.s.continuesFrom)
      if (past?.s.timeSlice==='past' && links.get(past)?.get(middle.s.snapshotId)===middle &&
          links.get(middle)?.get(plan.s.snapshotId)===plan) via.add(middle.s.snapshotId)
    }
  }
  const snapshots=[], visible=new Set(), focus=new Set()
  for (const {s,r,refs} of selected.values()) {
    if (slices.size && !slices.has(s.timeSlice) && !via.has(s.snapshotId)) continue
    const path=[]
    for (let p=r;p && path.length<=refs.size;p=refs.get(p.parentRef)) path.unshift(p)
    if (path[0]?.refId!==s.rootRef) continue
    const parts=[...path,...s.refs.filter(child=>child.parentRef===r.refId)]
    for (const part of parts) visible.add(part.refId)
    focus.add(r.refId)
    snapshots.push({...s,refs:parts})
  }
  if (!snapshots.length) return {message:missingLocation}
  const edges=graph.edges.filter(e=>visible.has(e.sourceRef)&&visible.has(e.targetRef))
  const missing=[...slices].filter(slice=>!snapshots.some(s=>s.timeSlice===slice)).map(slice=>when[slice])
  return {graph:{snapshots,edges},focus,missing,transitions,moved}
}

export function describeTimeline(graph, query, max=1200, contract='', coverage, markShown, request, planMatches, options={}) {
  if (typeof query!=='string' || !query.trim()) return ''
  const text=normalize(query.slice(0,16000))
  const architecture=structureQuestion(text)
  if (coverage && architecture) coverage.structure = true
  if (!graph) return ''
  if (request===undefined) request=locationRequest(query)
  const location=request && locationView(graph,request)
  if (location?.message) {
    const notice='EG-Desk 온톨로지 구성\n- '+location.message
    return notice.length<=max?notice:''
  }
  if (location) graph=location.graph
  const allowHooks=options?.allowHooks!==false
  const hooks=!location && allowHooks && asksAboutHooks(text)
  const providers=hookProviders(text)
  const requested=hooks?providers:[]
  const linked=hooks && graph.snapshots.some(s=>s.refs.some(r=>r.hookProvider && r.proof))
  const compare=!location && !providers.length && comparisonQuestion(text)
  const detailName=compare && query.length<=16000 && planMatches && projectedMatches.get(graph)===planMatches && detailSubject(text)
  const narrowed=new Set()
  const plansFirst=planQuestion(text)
  const turnsFirst=linked && turnQuestion(text)
  const concise=linked && !architecture && !historyQuestion(text) && !plansFirst
  // A shared concept like "hooks" is insufficient evidence about a named
  // product. Keep the container path but omit sibling products and their links.
  if (requested.length || linked) {
    const snapshots=[]
    const visible=new Set()
    for(const s of graph.snapshots) {
      const refs=new Map(s.refs.map(r=>[r.refId,r]))
      const keep=new Set()
      for (const r of s.refs) {
        if (!r.hookProvider || (requested.length && !requested.includes(r.hookProvider))) continue
        const path=[]
        for(let p=r;p && path.length<=refs.size;p=refs.get(p.parentRef)) path.push(p)
        if (path.at(-1)?.refId!==s.rootRef || path.some(p=>p.hookProvider && p.hookProvider!==r.hookProvider)) continue
        for(const p of path) keep.add(p.refId)
      }
      if (compare && keep.size!==s.refs.length && s.timeSlice!=='past') narrowed.add(s.subjectId)
      if (!keep.size) continue
      for (const key of keep) visible.add(key)
      // Filtering children cannot move a snapshot back in time. A retained
      // part's earlier measurement remains attached to that part alone.
      snapshots.push({...s,refs:s.refs.filter(r=>keep.has(r.refId))})
    }
    graph={snapshots,edges:graph.edges.filter(e=>visible.has(e.sourceRef)&&visible.has(e.targetRef))}
  }
  const exampleOnly=new Map()
  for (const s of graph.snapshots) {
    exampleOnly.set(s.subjectId, (exampleOnly.get(s.subjectId) ?? true) && Boolean(s.example))
  }
  const devExplicit=!location && !requested.length && !linked && devSpaceExplicit(text)
  const devFallback=!location && !requested.length && !linked && !devExplicit && devSpaceTopic(text)
  const subjects=new Map(), hits=new Set()
  for (const s of graph.snapshots) {
    if (location) {
      subjects.set(s.subjectId,1)
      for (const ref of s.refs) if (location.focus.has(ref.refId)) hits.add(ref.refId)
      continue
    }
    if (!OPAQUE_SUBJECT_ID.test(s.subjectId) && match(text, s.subjectId)) {
      subjects.set(s.subjectId, Math.max(subjects.get(s.subjectId)??0, s.subjectId.length + 10))
    }
    if (devExplicit && !s.example && s.subjectId===DEV_SPACE_SUBJECT) {
      subjects.set(s.subjectId, Math.max(subjects.get(s.subjectId)??0, 12))
    }
    for (const ref of s.refs) {
      const terms=[ref.label,ref.concept].filter(k=>match(text,k))
      if (linked && ref.hookProvider) terms.push('hooks')
      if (!terms.length) continue
      hits.add(ref.refId)
      const direct=runtimeQuestion(text) && ['receipt','citation','execution'].includes(ref.hookAspect)
      const priority=linked && plansFirst && s.status==='planned' ? 60 :
        turnsFirst && ref.hookAspect==='receipt' ? 50 :
        linked && s.timeSlice==='present' && (ref.proof?.stage || ref.proof?.setting) ? 40 :
        linked && ref.hookAspect==='receipt' ? 30 : direct ? 20 : 0
      const score=Math.max(...terms.map(k=>k.length))+(s.rootRef===ref.refId?2:0)+priority
      subjects.set(s.subjectId,Math.max(subjects.get(s.subjectId)??0,score))
    }
  }
  if (!subjects.size && devFallback) {
    for (const s of graph.snapshots) {
      if (!s.example && s.subjectId===DEV_SPACE_SUBJECT) subjects.set(s.subjectId, 12)
    }
  }
  // Only an unqualified request can select comparison pairs by default.
  if (!subjects.size && compare &&
      /^(?:미래\s*)?계획(?:과|·|,|\s+대비)\s*(?:현재\s*)?관측[을의]?\s*(?:(?:비교|대조)(?:해\s*(?:줘|주세요))?)?[.?!]*$/.test(text.trim())) {
    for (const s of graph.snapshots) if (s.planComparison) subjects.set(s.subjectId,1)
  }
  // A question about the ontology itself needs the shape of the visible
  // records, even if no individual server, module or part was named.
  if (!subjects.size && architecture) {
    for (const s of graph.snapshots) {
      const realBonus=s.example ? 0 : (s.subjectId===DEV_SPACE_SUBJECT ? 12 : 10)
      const sliceScore=plansFirst && s.status==='planned'?(s.example?4:5):s.timeSlice==='present'?3:s.timeSlice==='future'?2:1
      subjects.set(s.subjectId, Math.max(subjects.get(s.subjectId)??0, realBonus + sliceScore))
    }
  }
  if (!subjects.size) return ''
  // Always rank observed subjects ahead of design examples, and prefer
  // egdesk-dev-space when scores tie among observed subjects.
  const chosen=[...subjects].sort((a,b)=>
    Number(exampleOnly.get(a[0])) - Number(exampleOnly.get(b[0])) ||
    b[1] - a[1] ||
    Number(b[0]===DEV_SPACE_SUBJECT) - Number(a[0]===DEV_SPACE_SUBJECT)
  ).slice(0,3)
  const lines=['EG-Desk 온톨로지 구성']
  let used=lines[0].length
  const add=line=>{
    if (used+line.length+3>max) return false
    lines.push(line)
    used+=line.length+3
    return true
  }
  if (requested.length) add('질문한 실행기의 훅과 상위 구성만 표시합니다.')
  if (location) {
    if (!add('선택한 위치와 직계 항목만 표시합니다. 포함 관계만으로 실행이나 기능 지원을 확인할 수 없습니다.')) return ''
    if (location.missing.length) add(location.missing.join('·')+' 시점까지 이 위치를 잇는 공개 기록을 확인할 수 없습니다.')
  }
  const refs=new Map(), included=new Map(), concepts=new Map()
  const isChange=e=>['replaced_by','migrates_to','reconfigured_as'].includes(e.relation)
  const rank=e=>Number(hits.has(e.sourceRef)||hits.has(e.targetRef))*2+Number(isChange(e))
  const edges=[...graph.edges].sort((a,b)=>rank(b)-rank(a))
  const shownEdges=new Set(), timeTags=new Map(), timeLines=[]
  const plannedTargets=new Map()
  const showEdge=e=>{
    const planned=isChange(e) && plannedTargets.get(e.targetRef)
    const shift=location?.moved.has(e)
    return add(refs.get(e.sourceRef)+' → '+relation[e.relation]+(shift?' · 위치 이동':'')+(planned?' 계획':'')+' → '+
      (planned||refs.get(e.targetRef)))
  }
  const showTime=(before,after)=>{
    if (isPlan(before) || isPlan(after)) return
    // Time tags identify the exact frames even when the root name repeats.
    const a=timeTags.get(before.snapshotId), b=timeTags.get(after.snapshotId)
    const pair=a.root===b.root ? a.label+' → '+b.label : refs.get(before.rootRef)+' → '+refs.get(after.rootRef)
    if (add((location?.transitions?'같은 주체의 구성 · ':'같은 대상의 시간 연결 · ')+pair)) timeLines.push({before,after,index:lines.length-1})
  }
  if (architecture) {
    if (contract) {
      const added = add('설계 기준 (concept/ontology) · '+contract)
      if (coverage) coverage.design = added
    }
    const selected=graph.snapshots.filter(s=>chosen.some(([id])=>id===s.subjectId))
    const stats=structureCounts(selected,graph.edges)
    const origin=selected.every(s=>s.example)?'설계 예시':selected.some(s=>s.example)?'설계 예시 포함':'공개 기록'
    const totals='조회된 구성 ('+origin+') · 주체 '+stats.subjects+'개, 스냅샷 '+stats.snapshots+'개, 개념 '+stats.concepts+'개, 등장 '+stats.occurrences+
      '개 (물리 '+stats.layers.physical+'개, 가상 '+stats.layers.virtual+'개), 참조 관계 '+stats.referenceEdges+'개'
    if (!add(totals+timeReferenceSummary(selected,graph.edges,stats))) add(totals)
    add('기록이 없는 시점과 층은 지원 여부를 알 수 없습니다.')
  }
  const frames=[]
  let compared=false, detail
  for (const [subject] of chosen) {
    const series=graph.snapshots.filter(s=>s.subjectId===subject)
    // One open plan per subject. Its registered basis can predate the current
    // observation, or be absent from the public projection.
    const plan=series.find(s=>s.timeSlice==='future' && s.status==='planned')
    const basis=plan && series.find(s=>s.snapshotId===plan.continuesFrom && !isPlan(s))
    const snapshots=series.filter(s=>s===basis || architecture || s.timeSlice!=='past' || s.refs.some(r=>hits.has(r.refId)) ||
      series.some(x=>x.timeSlice==='present' && x.continuesFrom===s.snapshotId))
    const prior=new Set(series.filter(s=>s.timeSlice==='present').map(s=>s.continuesFrom))
    snapshots.sort((a,b)=>Number(b===basis)-Number(a===basis) ||
      Number(prior.has(b.snapshotId))-Number(prior.has(a.snapshotId)) ||
      order[a.timeSlice]-order[b.timeSlice] || (b.evidenceAt??'').localeCompare(a.evidenceAt??''))
    const heading=chosen.length===1?'':'대상 '+(chosen.findIndex(([id])=>id===subject)+1)+' · '
    const current=snapshots.filter(x=>x.timeSlice==='present')
    if (compare && !narrowed.has(subject)) {
      const line=comparisonLine(plan,current,text)
      if (line && add(heading+line)) {
        compared=true
        if (detailName && subjects.size===1 && plan.refs[0].label===detailName && current[0].refs[0].label===detailName)
          detail={plan,observed:current[0]}
      }
    }
    const turns=turnsFirst && snapshots.some(s=>s.refs.some(r=>r.hookAspect==='receipt'))
    const devConcise=!location && !linked && !architecture && !historyQuestion(text) && !plansFirst && !compare &&
      subject===DEV_SPACE_SUBJECT && !exampleOnly.get(subject)
    const historyLimit=(concise && !plan && !turns) || devConcise ? (current.length?0:1) : 2
    const history=snapshots.filter(x=>x.timeSlice==='past').slice(0,historyLimit)
    const selected=[...current,...history]
    if (plan && !plansFirst && (linked || (!planInterest(text) && devConcise))) selected.splice(Math.min(1,current.length),0,plan)
    else if (plan) selected.unshift(plan)
    const tagFor=s=>{
      const sameSlice=selected.filter(x=>x.timeSlice===s.timeSlice)
      return sameSlice.length>1?' #'+(sameSlice.indexOf(s)+1):''
    }
    for (const [index,s] of selected.entries()) frames.push({s,index,selected,heading,tagFor,plan,basis})
  }
  // Show the current composition and the separate historical turn before
  // spending the hook's budget on older versions of the same inventory.
  if (linked) frames.sort((a,b)=>a.index-b.index)
  for (const {s,selected,heading,tagFor,plan,basis} of frames) {
    const slice=when[s.timeSlice]
    const status=s.status==='cancelled'?'취소된 계획':s.status==='planned'?'계획':s.timeSlice==='past'?'기록':'관측'
    const focus=s.refs.find(r=>hits.has(r.refId))
    const at=!s.evidenceAt?'':isPlan(s)?' (근거 기록 시각 '+s.evidenceAt+' · 실행 예정일 아님)':
      ' (구성 기록 시각 '+s.evidenceAt+')'
    const tag=tagFor(s)
    const base=s===plan && basis?' · 계획 기준 시점 '+when[basis.timeSlice]+tagFor(basis)+(basis.evidenceAt?' ('+basis.evidenceAt+')':''):''
    const now=!isPlan(s) && selected.find(x=>x.timeSlice==='present' && x.continuesFrom===s.snapshotId)
    // Commit-only changes are folded into a daily snapshot. The independent
    // live reading may already have moved on to a different build.
    const versionNote=!s.example && s.subjectId===DEV_SPACE_SUBJECT && s.timeSlice==='present'
      ? ' · 판 번호는 기록 당시 기준, 더 최근 실측이 있으면 그 값을 우선' : ''
    const prefix=heading+(s.example?'설계 예시 · ':'')+slice+' '+status+tag+at+base+versionNote+' · '
    const inventory=composition(s,focus,linked,max-used-prefix.length-3,Boolean(location))
    if (detail && (s===detail.plan || s===detail.observed) && !inventory.complete) detail=null
    const repeated=!location && !linked && now && included.has(now.snapshotId) && s.timeSlice==='past' &&
      inventory.complete && inventory.text.length>100 && sameInventory(s,now)
    const body=repeated?'이름과 계층은 현재와 같음 (별도 관측)':inventory.text
    const root=s.refs.find(r=>r.refId===s.rootRef).label
    if (!add(prefix+body)) {
      if (linked || location) continue
      if (s!==plan && s!==basis) continue
      if (!add(prefix+root+' (구성 생략)')) continue
    } else if (linked) markShown?.(s)
    included.set(s.snapshotId,s)
    // A cancellation is a record of intent, never a change to an observed configuration.
    if (s.status==='cancelled') continue
    timeTags.set(s.snapshotId,{label:heading+slice+tag,root})
    for(const r of s.refs){
      const part=tag+' '+referenceName(s,r)
      if (s===plan) plannedTargets.set(r.refId,heading+slice+part)
      const name=heading+slice+(s===plan?' 계획':'')+part
      refs.set(r.refId,name)
      const c=concepts.get(r.conceptId)??{name:r.concept,places:[]}
      c.places.push(name)
      concepts.set(r.conceptId,c)
    }
    // Reserve space for the observed transition before older inventory.
    // Only link occurrences with a registered edge on this exact pair.
    if (!location?.transitions && now && included.has(now.snapshotId)) {
      const from=new Set(s.refs.map(r=>r.refId)), to=new Set(now.refs.map(r=>r.refId))
      for(const e of edges) {
        if (isChange(e) && from.has(e.sourceRef) && to.has(e.targetRef) && showEdge(e)) shownEdges.add(e)
      }
      showTime(s,now)
    }
  }
  if (!included.size && !compared) return ''
  if (concise && ![...included.values()].some(isPlan)) return lines.join('\n- ')
  if (location?.transitions) {
    // The store does not promise edge order. Follow the selected occurrence
    // before spending the remaining budget on siblings and container edges.
    const pairs=new Map()
    for (const s of included.values()) {
      const part=s.refs.find(r=>location.focus.has(r.refId))
      if (part) pairs.set(part.refId,s)
    }
    const steps=edges.filter(e=>{
      const a=pairs.get(e.sourceRef), b=pairs.get(e.targetRef)
      return (e.relation==='continues_as'||isChange(e)) && a && b && b.continuesFrom===a.snapshotId
    })
    // Oldest first, including more than one archived observation.
    const depth=new Map()
    for (const s of included.values()) {
      const seen=new Set()
      for (let prior=s; prior && !seen.has(prior); prior=included.get(prior.continuesFrom)) seen.add(prior)
      depth.set(s,seen.size)
    }
    const stepOrder=e=>depth.get(pairs.get(e.targetRef))
    for (const e of steps.sort((x,y)=>stepOrder(x)-stepOrder(y))) {
      if (showEdge(e)) shownEdges.add(e)
    }
  }
  for (const s of included.values()) {
    const before=included.get(s.continuesFrom)
    if (!location?.transitions && before && s.timeSlice!=='present') showTime(before,s)
  }
  // Keep explicit changes to earlier or planned configurations ahead of
  // the optional list of parts carried over from the preceding frame.
  for (const e of edges) {
    if (isChange(e) && !shownEdges.has(e) && refs.has(e.sourceRef) && refs.has(e.targetRef) && showEdge(e)) shownEdges.add(e)
  }
  for(const {before,after,index} of timeLines) {
    const kept=continuingParts(before,after,edges)
    if (!kept.length) continue
    const note=' · 이어짐('+kept.map(p=>p.label).join(', ')+')'
    if (used+note.length>max) continue
    lines[index]+=note
    used+=note.length
    for(const {edge} of kept) shownEdges.add(edge)
  }
  for (const s of included.values()) {
    const before=included.get(s.continuesFrom)
    if (!before || isPlan(s) || isPlan(before)) continue
    for(const [current,other] of [[s,before],[before,s]]) {
      const side=current.timeSlice===other.timeSlice ? timeTags.get(current.snapshotId).label : when[current.timeSlice]
      for(const part of current.refs) if(part.role && !other.refs.some(o=>o.role===part.role))
        add('두 구성 중 '+side+'에만 기록된 항목 · '+refs.get(part.refId))
    }
  }
  // Only spend space left after the summary, both full frames and their history.
  if (detail && included.has(detail.plan.snapshotId) && included.has(detail.observed.snapshotId)) {
    const line=comparisonDetail(detail.plan,detail.observed,edges,planMatches)
    if (line) add(line)
  }
  for (const e of edges){
    if (shownEdges.has(e)||!refs.has(e.sourceRef)||!refs.has(e.targetRef)||!Object.hasOwn(relation,e.relation)) continue
    if (e.relation==='continues_as' && [...included.values()].some(s=>s.rootRef===e.targetRef &&
        included.get(s.continuesFrom)?.rootRef===e.sourceRef)) continue
    showEdge(e)
  }
  for(const c of concepts.values()) if(c.places.length>1)
    add('동일 개념 '+c.name+' · 별도 등장 '+c.places.slice(0,4).join(' / '))
  return lines.join('\n- ')
}

function projectTimeline(context,query,max,coverage,request,options={}) {
  const {env,root,store}=context
  if (!query || !root || !env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE) return null
  try {
    const contract=/온톨로지|ontology/i.test(query) ? designSummary(store) : ''
    if (request===undefined) request=locationRequest(query,context.refId)
    const allowHooks=options?.allowHooks!==false
    const projection=questionProjection(context,!request && allowHooks && asksAboutHooks(normalize(query.slice(0,16000))))
    const graph=context?.povPolicy && context.povPolicy.profile!=='implementer' ? filterOntologyGraphByPov(projection.graph,context.povPolicy) : projection.graph
    if (graph && projection.planMatches instanceof WeakMap) projectedMatches.set(graph,projection.planMatches)
    const timeline=describeTimeline(graph,query,max,contract,coverage,projection.markShown,request,projection.planMatches,{allowHooks})
    return {timeline,capability:projection.capability,linked:projection.linked}
  } catch { return null }
}

export function ontologyContext(context,query,max=1200,coverage){
  return projectTimeline(context,query,max,coverage)?.timeline??''
}

// Both MCP lookups use the topic to select a location. File hints only
// augment ordinary evidence searches. Even an empty or omitted timeline
// cannot authorize a fallback to observations from another branch.
export function wikiLookupContext(context,topic='',query=topic) {
  const request=locationRequest(topic,context.refId)
  const evidence=request?'':capabilityContext(context,{phase:'search',query,max:1100})
  const timeline=projectTimeline(context,topic,1400,undefined,request)?.timeline??''
  return {evidence,timeline}
}

/** 배정문에는 훅이나 온톨로지라는 말이 흔히 섞인다. 그것이 지금 어떤지 묻는 문장과 자리를 짚은 문장만 남긴다. */
export const stateQuestions = text => sentences(text).filter(line => hookQuestions(line).length || (asks(line) && (structureQuestion(withoutCode(line)) || locationRequest(line) || devSpaceTopic(normalize(withoutCode(line)))))).join('\n')

const SHORT_ACK = /^(?:네|응|알겠(?:어|습니다)|고마워(?:요)?|감사합니다|계속(?:해| 진행해)?|ok(?:ay)?|thanks?)[.! ]*$/i

export function questionContext(context,query='',max=1200) {
  const coverage={}
  // Advance the question cursor even when a short acknowledgement needs
  // neither a composition nor a second standalone evidence read.
  if (SHORT_ACK.test(query.trim())) query=''
  const request=locationRequest(query,context.refId)
  // 훅을 말하기만 하고 어떤지 묻지 않으면 구성도 답을 바꾸지 않는다. 파일 경로에 든 이름도 그 대상을 묻는 말이 아니다.
  const text=normalize(query.slice(0,16000)), hooks=asksAboutHooks(text)
  const hookAsked=hooks && hookQuestions(text).length>0
  const about=request || structureQuestion(text) || hookAsked
  const clean=withoutCode(query)
  const topicQuery=about ? query : !hooks ? clean : devSpaceTopic(normalize(clean)) ? clean : ''
  const projection=projectTimeline(context,topicQuery,max,coverage,request,{allowHooks:!hooks || hookAsked})
  // Advance the cursor, but do not mix standalone facts about identically
  // named targets into an answer scoped to one verified location.
  const options={phase:'question',query:request?'':query,max,coverage}
  const evidence=projection ? projection.capability(options) : capabilityContext(context,options)
  return {timeline:projection?.timeline??'',linked:Boolean(projection?.linked),evidence,coverage}
}

const CODE_LINK_RELATIONS = Object.freeze({
  implemented_in: '구현',
  documented_in: '문서',
  tested_by: '시험',
  configured_in: '설정',
  affects: '영향',
  verified_by: '검증',
  refers_to: '참조',
})

export function extractPromptCodeFiles(query) {
  if (typeof query !== 'string' || !query.trim()) return []
  const text = query.slice(0, 16000).normalize('NFC')
  const found = new Set()
  const add = raw => {
    const clean = raw.replace(/^['"`(]+|['"`),:;!?]+$/g, '').replace(/^\.\//, '')
    if (!clean || clean.includes('://') || clean.startsWith('/') || clean.includes('..')) return
    found.add(clean)
  }
  for (const match of text.matchAll(/(?:^|[\s"'`(,=])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]{1,12})(?=$|[\s"'`),:;!?])/g)) add(match[1])
  for (const match of text.matchAll(/(?:^|[\s"'`(,=])([A-Za-z0-9][A-Za-z0-9_.-]{1,100}\.(?:[cm]?js|ts|tsx|jsx|css|html|json|md|rs|py|sh|swift|mm|sql|toml|yaml|yml))(?=$|[\s"'`),:;!?])/g)) add(match[1])
  return [...found].slice(0, 12)
}

function formatCodeLinkLine(link) {
  const target = link.symbolName ? `${link.filePath}#${link.symbolName}` : link.filePath
  const layerTag = link.layer === 'physical' ? '물리' : '가상'
  const relTag = CODE_LINK_RELATIONS[link.relation] ?? link.relation
  const statusTag = link.status === 'stale' ? '오래됨(stale)' : '활성'
  const note = link.note ? ` · ${link.note}` : ''
  return `${target}: ${link.conceptLabel}[${layerTag}] · ${relTag} · ${statusTag}${note}`
}

/**
 * 파일 작업(PreToolUse) 또는 질문(UserPromptSubmit/PreInvocation)에 걸린
 * 온톨로지 코드 연결을 1~3줄로 간결하게 투영한다. 예산과 중복 전달을 지킨다.
 */
export function ontologyCodeLinksContext(context, { files = [], query = '', max = 500, limit = 3 } = {}) {
  try {
    const { env, root, delivery, povPolicy } = context ?? {}
    if (!env || !root || max < 80 || (povPolicy && povPolicy.allowCodeLinks === false)) return ''
    const filePaths = [...new Set((Array.isArray(files) ? files : []).filter(f => typeof f === 'string' && f.trim()))]
    let conceptIds
    if (!filePaths.length) {
      if (typeof query !== 'string' || !query.trim() || SHORT_ACK.test(query.trim())) return ''
      for (const extracted of extractPromptCodeFiles(query)) filePaths.push(extracted)
      const cleaned = withoutCode(query).trim()
      if (cleaned) {
        const hits = searchOntology(env, cleaned, 4, root)
        if (hits?.length) conceptIds = hits.map(item => item.id)
      }
      if (!filePaths.length && !conceptIds?.length) return ''
    }
    const links = readOntologyCodeLinks(env, root, {
      ...(filePaths.length ? { filePaths } : {}),
      ...(conceptIds?.length ? { conceptIds } : {}),
      limit: 12,
    })
    if (!links.length) return ''
    const cap = Math.max(1, Math.min(limit, 3))
    const scope = capabilityDeliveryScope(env, root) ?? ''
    const recording = Boolean(delivery?.recording)
    const header = 'EG-Desk 온톨로지 코드 연결'
    const lines = [header]
    let used = header.length
    const told = recording ? new Set(context.store.deliveries(delivery.sessionId, delivery.agentKey).map(row => row.key)) : null
    for (const link of links) {
      if (lines.length - 1 >= cap) break
      const line = formatCodeLinkLine(link)
      const key = 'code-link:' + createHash('sha256').update(JSON.stringify([scope, link.id, link.status, link.filePath, link.symbolName ?? '', link.relation, link.layer, link.conceptLabel])).digest('hex')
      if (told?.has(key)) continue
      if (used + line.length + 3 > max) continue
      if (recording && !delivery.once(key)) continue
      lines.push(line)
      used += line.length + 3
      told?.add(key)
    }
    return lines.length > 1 ? lines.join('\n- ') : ''
  } catch { return '' }
}
