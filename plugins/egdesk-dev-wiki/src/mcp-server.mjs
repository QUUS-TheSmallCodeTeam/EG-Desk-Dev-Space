// 표준 입출력으로 도는 MCP 서버(줄마다 JSON-RPC 2.0 하나). 표준 출력에는 규격에 맞는 답만 쓰고 진단 글은 쓰지 않는다.
// 도구를 부를 때마다 위키를 열고 닫는다. 앱이 그 사이 기억을 고치거나 잊어도 늘 지금 것을 읽고, 오래 떠 있어도 파일을 붙잡지 않는다.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEV_KINDS, EVIDENCE_KINDS, WRITABLE_KINDS, WikiError } from './schema.mjs'
import { clip, scrubPersonal } from './sanitizer.mjs'
import { openDevWikiStore } from './store.mjs'
import { DIRECTIVE_KEYS } from './corrections.mjs'
import { indexRepo, loadCatalog } from './indexer.mjs'
import { capabilityDeliveryScope, findRepo, locateFile, notesFor, readCodeMap, readOntology, searchNotes, searchOntology } from './readers.mjs'
import { ontologyStructure, wikiLookupContext } from './ontology-context.mjs'
import { questionGuidance, workingPrinciple } from './resource-guidance.mjs'
import { matchFiles, selectPages, withPending } from './selector.mjs'
import { fitExtras, fitJson, fitList, labelOf, renderContext, testCommands } from './formatter.mjs'
import { readBridge } from './bridge-client.mjs'
import { readConversation } from './conversation.mjs'
import { CAUSES } from './feedback-tracker.mjs'
import { createDecider, decisionSummary } from './selector-decision.mjs'

export const PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_LINE_BYTES = 4 * 1024 * 1024
const MAX_BATCH = 64
const MAX_RESPONSE = 12_000

// 이 배포본의 MCP 입구와 직접·간접 의존 모듈만 비교한다. 작업 폴더나 도구 입력으로 대상을 정하지 않는다.
const SERVER_MODULES = [
  'bin/egdesk-dev-wiki.mjs',
  ...[
    'mcp-server', 'schema', 'sanitizer', 'store', 'corrections', 'indexer', 'readers',
    'capability-evidence', 'ontology-context', 'resource-guidance', 'selector', 'formatter',
    'bridge-client', 'conversation', 'feedback-tracker', 'selector-decision', 'decision-ledger', 'speech-pieces',
  ].map(name => `src/${name}.mjs`),
].map(file => path.join(PLUGIN_ROOT, file))
const serverDirs = new Set(SERVER_MODULES.map(file => path.dirname(file)))
const moduleCache = new Map()
const stampOf = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')

function moduleDigests() {
  try {
    // 폴더째 옮기고 링크로 대체하면 파일 정보가 그대로여도 캐시를 쓰지 않는다.
    for (const dir of serverDirs) if (fs.realpathSync(dir) !== dir) return null
    const digests = []
    for (const file of SERVER_MODULES) {
      const stat = fs.lstatSync(file, { bigint: true })
      if (!stat.isFile() || stat.nlink !== 1n || stat.size > 256n * 1024n) return null
      const stamp = stampOf(stat)
      let entry = moduleCache.get(file)
      if (entry?.stamp !== stamp) {
        const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
        try {
          const sameFile = () => stampOf(fs.fstatSync(fd, { bigint: true })) === stamp
          if (!sameFile()) return null
          const bytes = Buffer.alloc(Number(stat.size))
          if (fs.readSync(fd, bytes) !== bytes.length || !sameFile()) return null
          entry = { stamp, digest: createHash('sha256').update(bytes).digest('hex') }
          moduleCache.set(file, entry)
        } finally { fs.closeSync(fd) }
      }
      digests.push(entry.digest)
    }
    return digests
  } catch { return null }
}

// 첫 도구 호출 전에 기준을 잡는다. 검사 실패나 재호출로 시작 때의 기준을 덮지 않는다.
const startupDigests = moduleDigests()
function serverCodeStatus() {
  const now = startupDigests && moduleDigests()
  if (!now) return { status: 'unknown', note: '서버 모듈 파일 변경 여부 확인 안 됨.' }
  if (now.some((digest, i) => digest !== startupDigests[i])) {
    return { status: 'changed', reconnectRequired: true, note: '시작 후 서버 모듈 파일이 바뀌었어요. 위키 MCP 재접속이 필요해요.' }
  }
  return { status: 'unchanged', note: '서버 모듈 파일 내용이 시작 때와 같아요.' }
}

const INSTRUCTIONS = [
  'EG-Desk 개발 저장소의 적용 기준, 비전, 프로토콜, 바로잡음을 담은 로컬 위키예요.',
  '이 저장소에서 일을 시작할 때 첫 호출은 wiki_bootstrap이에요. topic에 할 일을, files에 만질 파일을 넣으면 필요한 글이 한 번에 와요.',
  'wiki_bootstrap과 wiki_sync의 serverCode는 시작 때와 지금의 모듈 파일만 비교해요. 실제로 불러온 버전, 설정 활성화와 데이터 정확성은 별도로 확인해 주세요.',
  'actionGuide는 사용자에게 가장 도움이 될 다음 행동을 선택하는 기준이에요. 현재 근거와 제약에 맞게 적용하고 실제 결과로 판단해 주세요.',
  '파일을 고치기 전에는 wiki_for_files에 그 경로를 넣으면 동결 구간, 짝 시험, 대기 정정이 나와요. 훅이 자동으로 글을 붙여 주지 않는 엔진에서는 이 두 호출이 그 자리를 대신해요.',
  '글마다 이름표가 있어요. 대기 정정은 원래 글보다 새 결정, 적용 기준은 지켜야 할 규칙, 참고 자료는 저장소 문서의 요지, AI 작성 참고 자료는 확인이 필요한 메모예요. 요지와 원문이 다르면 원문이 맞아요.',
  '사람이 바로잡아 주었거나 문서와 실제가 다르면 wiki_record_correction으로 남기면 다음 작업자가 봐요. 사람의 말이 근거면 userMessage에 그 말 전체를 함께 넣어 주세요(대조만 하고 저장하지 않아요). 비밀값은 저장되지 않아요.',
  '사람이 직접 정한 지시는 제한 하나씩 directive와 saidAt을 담아 기록해요. 같은 범위의 지시를 명시적으로 바꾸거나 거두면 wiki_get으로 앞 지시를 확인하고 같은 식별자와 previousId로 replace 또는 withdraw를 기록해요. 질문, 제안, 인용, 예약, 위임은 지시로 기록하지 않아요.',
].join('\n')

// ---- 도구 표 ----

const text = (description, maxLength, extra = {}) => ({ type: 'string', description, minLength: 1, maxLength, ...extra })
const flag = description => ({ type: 'boolean', description })
const list = (description, items, maxItems, minItems = 1) => ({ type: 'array', description, items, minItems, maxItems })
const CWD = text('일하는 저장소나 worktree 안의 폴더. 비우면 서버가 뜬 폴더', 4096)
const REQUEST_NAME = text('같은 요청을 두 번 보내도 한 번만 남기는 이름', 120)
const CODE_MAP = flag('코드 지도 플러그인의 파일 메모도 함께 볼지 (기본 true, 지도가 없으면 무시)')
const DIRECTIVE_AS_OF = text('과거 시각(시간대 포함 ISO 8601). 그때 유효했던 구조화된 지시만 조회한다. 현재 적용 근거로 쓰지 않는다', 40)
const DIRECTIVE = {
  type: 'object', additionalProperties: false, required: ['source', 'action', ...DIRECTIVE_KEYS],
  description: '사람이 직접 내린 지시 한 가지. userMessage, evidence.kind=said, saidAt 필수. 식별자는 개인 정보가 없는 영문 소문자로 시작하고 영문 소문자, 숫자, ._:- 만 쓴다.',
  properties: {
    source: { type: 'string', enum: ['user'], description: '직접 발언으로 확인한 경우만' },
    action: { type: 'string', enum: ['set', 'replace', 'withdraw'], description: '새 지시, 명시적 교체, 명시적 철회' },
    issuer: text('지시권자 식별자', 64), authority: text('지시 권한 식별자', 64), subject: text('대상 식별자', 64),
    purpose: text('목적 식별자', 64), scope: text('적용 범위 식별자', 64), constraint: text('독립된 제한 식별자. 방향과 값이 바뀌어도 유지한다', 64),
    previousId: text('교체·철회할 지시의 쪽 id. targetId는 원래 대상 쪽을 유지한다', 120),
    until: text('효력이 끝나는 시각(시간대 포함 ISO 8601). 교체 시 생략하면 기존 기한을 유지한다', 40),
  },
}

const TOOLS = [
  {
    name: 'wiki_bootstrap', run: bootstrap, max: 8000, asksModel: true,
    description: '일을 시작할 때 한 번. 늘 지키는 적용 기준과, topic과 files에 맞는 글, 열려 있는 대기 정정을 함께 준다.',
    properties: { topic: text('할 일을 한두 문장으로', 4000), files: list('만질 파일 경로', text('파일 경로', 4096), 20, 0), includeBridge: flag('켜져 있는 EG-Desk 앱의 준비 상태와 카드 수도 볼지 (기본 false)') },
  },
  {
    name: 'wiki_catalog', run: catalog, max: MAX_RESPONSE,
    description: '위키 목차. 쪽마다 언제 읽는 글인지와 걸린 파일만 있고 본문은 없다. 본문은 wiki_get으로 읽는다. 길면 별칭과 파일 규칙을 줄이고 trimmed에 적으니, 다 보려면 area나 kind로 거른다.',
    properties: { area: text('분야 (css, design, canvas, bridge, memory 등)', 40), kind: { type: 'string', enum: DEV_KINDS }, pinnedOnly: flag('늘 붙는 적용 기준만') },
  },
  {
    name: 'wiki_search', run: search, max: 10_000,
    description: '낱말이나 문장으로 찾기. 관련 있는 차례로 요약만 준다. 온톨로지 개념과 파일 메모도 있으면 함께 준다.',
    properties: { query: text('찾을 말', 4000), limit: { type: 'integer', minimum: 1, maximum: 15, description: '쪽 수 (기본 8)' }, includeCodeMap: CODE_MAP, directiveAsOf: DIRECTIVE_AS_OF }, required: ['query'],
  },
  {
    name: 'wiki_get', run: get, max: MAX_RESPONSE,
    description: '쪽 본문 읽기. 대기 정정, 원문 파일과 줄 범위, 짝 시험, 근거를 함께 준다.',
    properties: { ids: list('쪽 id', text('쪽 id', 120), 10), maxBodyChars: { type: 'integer', minimum: 200, maximum: 11_000, description: '본문 길이 한도 (기본 9000)' }, directiveAsOf: DIRECTIVE_AS_OF }, required: ['ids'],
  },
  {
    name: 'wiki_for_files', run: forFiles, max: 8000,
    description: '파일을 고치기 전에. 그 파일에 걸린 규칙, 동결 구간, 짝 시험 명령, 대기 정정을 준다. 절대 경로와 worktree 경로도 된다.',
    properties: { paths: list('파일 경로', text('파일 경로', 4096), 20), includeCodeMap: CODE_MAP }, required: ['paths'],
  },
  {
    name: 'wiki_record_correction', run: record, max: MAX_RESPONSE, writes: true,
    description: '사람이 바로잡아 준 것이나 새 결정을 남긴다. 적용 기준과 저장소 문서의 요지는 바로 바뀌지 않고 대기 정정으로 붙어 바로 보인다. 사람이 한 말이 근거면 userMessage에 그 말 전체를 함께 보낸다. 인용이 맞는지 대조만 하고 저장하지 않는다. 비밀값이 있으면 거절한다.',
    properties: {
      targetId: text('바로잡는 쪽 id. 새 메모면 비운다', 120), baseRev: { type: 'integer', minimum: 1, description: '읽은 판 번호' }, area: text('분야', 40), kind: { type: 'string', enum: WRITABLE_KINDS },
      title: text('제목', 160), readWhen: text('언제 이 글을 읽어야 하는지', 300), note: text('무엇이 맞는지', 2000), body: text('더 자세한 내용', 8000), fileGlobs: list('걸리는 파일 (저장소 상대 경로, * 가능)', text('경로', 240), 20, 0),
      evidence: {
        type: 'object', description: 'said면 quote, repo_doc과 code면 path, merge면 commit이나 pr이 필요하다', required: ['kind'],
        properties: { kind: { type: 'string', enum: EVIDENCE_KINDS }, quote: text('사람이 새로 쓴 글에서 글자 그대로 고른 1~15낱말', 500), path: text('파일', 240), lines: text('줄 범위', 40), commit: text('커밋', 64), pr: text('PR', 200) },
      },
      why: text('왜 바뀌었는지', 1000), requestId: REQUEST_NAME,
      userMessage: text('근거가 된 사람의 말 한 번 전체, 고치지 않은 그대로', 200_000), previousAnswer: text('사람의 말이 "네" 같은 한 낱말일 때 그 앞의 답. 끝에 남길 한 줄을 적어 물었어야 한다', 200_000),
      saidAt: text('사람이 말한 시각(ISO 8601). 지시는 시간대를 포함해 반드시 지정한다. 그 밖에는 비우면 지금', 40), directive: DIRECTIVE,
    },
    required: ['area', 'kind', 'title', 'readWhen', 'note', 'evidence', 'why'],
  },
  {
    name: 'wiki_apply_correction', run: apply, max: MAX_RESPONSE, writes: true,
    description: '사람의 말로 확인된 대기 정정을 그 쪽의 새 판으로 옮기고 정정을 닫는다. 먼저 wiki_get으로 쪽과 열려 있는 정정을 모두 읽는다. 원문 문서는 바뀌지 않으므로 따로 고친다.',
    properties: {
      targetId: text('고칠 쪽 id', 120), baseRev: { type: 'integer', minimum: 1, description: '읽은 판 번호' }, applies: list('이번에 옮길 대기 정정 id', text('대기 정정 id', 120), 50), keep: list('열어 둘 대기 정정 id', text('대기 정정 id', 120), 50, 0),
      title: text('새 제목. 그대로면 비운다', 160), note: text('새 요지', 2000), body: text('새 본문 전체. 줄이거나 생략하지 않는다', 16_000), why: text('왜 바뀌었는지', 1000), requestId: REQUEST_NAME,
    },
    required: ['targetId', 'baseRev', 'applies', 'note', 'body', 'why'],
  },
  {
    name: 'wiki_record_feedback', run: feedback, max: MAX_RESPONSE, writes: true,
    description: '앞 답이 어긋난 까닭을 센다. 훅이 턴 이름표를 알려 주었을 때만 쓴다. 까닭과 쪽의 id만 남고 말은 받지 않으며, 위키나 훅은 바뀌지 않는다.',
    properties: {
      turn: text('훅이 알려 준 턴 이름표', 24), pageId: text('까닭이 된 쪽 id. unattached, outdated, unheeded면 필요하다', 120),
      cause: { type: 'string', enum: CAUSES, description: 'absent 위키에 없음, unattached 있는데 붙지 않음, outdated 붙었는데 낡음, unheeded 붙었는데 지키지 않음, machinery 도구의 고장, unrelated 위키와 상관없음' },
    },
    required: ['turn', 'cause'],
  },
  {
    name: 'wiki_sync', run: sync, max: MAX_RESPONSE,
    description: '원문의 변경, 저장소와 온톨로지, 코드 지도의 상태, 질문 훅이 준비한 근거와 누락 수, 결정 모델 사용량, 앞 답이 어긋난 까닭을 본다. 근거 준비만으로 수신이나 답변 반영을 판단할 수 없다.',
    properties: { force: flag('바뀌지 않은 원문도 모두 다시 읽을지'), checkBridge: flag('켜져 있는 EG-Desk 앱의 상태도 볼지 (기본 false)') },
  },
]

// ---- 도구 하는 일 ----

/** 글 한 덩어리가 든 응답을 한도에 맞춘다. JSON으로 바꾸면 줄 바꿈이 두 글자가 되므로 재 보고 줄인다. */
function fitText(pages, max, build) {
  let budget = max
  for (;;) {
    const context = renderContext(pages, { max: budget })
    const value = build({ text: context.text, included: context.included.map(page => page.id), ...(context.omitted.length ? { omitted: context.omitted.map(page => page.id) } : {}) })
    const over = JSON.stringify(value).length - max
    if (over <= 0 || budget <= 300) return value
    budget = Math.max(300, budget - over - 20)
  }
}
const pendingOf = (pages, id) => pages.filter(page => page.corrects === id && page.correctionState === 'pending')
const without = (value, empty) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== empty && item !== undefined))

async function bootstrap({ topic, files = [], includeBridge }, { store, env, cwd, repo, max }) {
  const pages = store.listPages()
  const decider = createDecider({ env, store })
  const { pages: chosen, by } = topic
    ? await selectPages({ pages, query: topic, limit: 6, searchText: terms => store.searchText(terms), decide: decider && (({ pages, signal }) => decider.pick({ pages, talk: readConversation({ prompt: topic }), signal })) })
    : { pages: [], by: 'local' }
  const located = files.map(file => locateFile(file, cwd))
  const matched = matchFiles(pages, located).flatMap(match => match.pages)
  const query = [topic, ...located.filter(f=>f.known && f.root===repo.root).map(f=>f.path)].filter(Boolean).join(' ')
  const { evidence, timeline } = wikiLookupContext({ env, root:repo.root, store }, topic, {
    phase:topic || files.length ? 'search' : 'start', query,
  })
  // Preserve both sides of the comparison. Charge the pair by actual JSON size
  // and leave at least two thirds of the response for the wiki pages.
  const pair=evidence && timeline ? JSON.stringify({capabilityEvidence:evidence,ontologyTimeline:timeline}).length+80 : 0
  const room=Math.min(Math.floor(max/3),Math.max(max/4,pair))
  const extra = fitExtras(without({ ontology: topic ? searchOntology(env, topic, 3, repo.root) : null,
    bridge: includeBridge ? await readBridge(env) : undefined, capabilityEvidence: evidence || null,
    ontologyTimeline: timeline || null }, null), room)
  const actionGuide = [...new Set([workingPrinciple, questionGuidance(topic)])].filter(Boolean).join('\n')
  const selected = [...withPending(pages.filter(page => page.pinned), pages), ...withPending(matched, pages), ...chosen]
  const serverCode = serverCodeStatus()
  return fitText(store.currentSelection(selected), max, context => ({ ok: true, serverCode, ...context, actionGuide, ...(by === 'local' ? {} : { selectedBy: by }), ...extra }))
}

function catalog({ area, kind, pinnedOnly }, { store, max }) {
  const pages = store.listPages()
  const chosen = pages.filter(page => (!area || page.area === area) && (!kind || page.kind === kind) && (!pinnedOnly || page.pinned))
  // 어떤 쪽이 있는지가 목차에서 가장 중요하다. 쪽을 빼기 전에 별칭, 파일 규칙 차례로 줄이고 줄인 칸을 trimmed에 적는다.
  const steps = [[Infinity, Infinity], [6, Infinity], [4, Infinity], [4, 2], [3, 1], [0, 0]]
  for (const [aliases, globs] of steps) {
    const trimmed = [...(chosen.some(page => page.aliases.length > aliases) ? ['aliases'] : []), ...(chosen.some(page => page.fileGlobs.length > globs) ? ['fileGlobs'] : [])]
    const value = {
      ok: true,
      pages: chosen.map(page => ({
        id: page.id, rev: page.rev, kind: page.kind, area: page.area, title: page.title, readWhen: page.readWhen, aliases: page.aliases.slice(0, aliases), fileGlobs: page.fileGlobs.slice(0, globs), pendingCount: pendingOf(pages, page.id).length,
      })),
      ...(trimmed.length ? { trimmed } : {}),
    }
    if (!aliases || JSON.stringify(value).length <= max) return fitJson(value, 'pages', max)
  }
}

const pageLabel = (page, asOf) => asOf ? '과거 시점의 지시 (현재 적용 여부는 별도 확인)' : labelOf(page)

async function search({ query, limit = 8, includeCodeMap = true, directiveAsOf }, { store, env, repo, max }) {
  const pages = store.listPages({ directiveAsOf })
  const { pages: found } = await selectPages({ pages, query, limit, explicit: true, searchText: terms => store.searchText(terms, { directiveAsOf }) })
  const selected = directiveAsOf ? found : store.currentSelection(found)
  const results = selected.slice(0, limit).map(page => without({
    id: page.id, rev: page.rev, label: pageLabel(page, directiveAsOf), kind: page.kind, area: page.area, title: page.title, readWhen: page.readWhen, summary: page.summary,
    ...(page.provenance.directive ? { saidAt: page.saidAt, directive: page.provenance.directive } : {}),
    pending: pendingOf(selected, page.id).map(item => item.id).join(', '), stale: page.stale || undefined,
  }, ''))
  // 넘치면 곁들이는 칸(코드 지도, 온톨로지 차례)부터 덜고, 그래도 넘치면 찾은 쪽을 뒤에서부터 뺀다.
  const value = { ok: true, results }
  if (directiveAsOf) return fitJson({ ...value, directiveAsOf }, 'results', max)
  const notes = includeCodeMap ? readCodeMap(env, repo) : null
  const { evidence, timeline } = wikiLookupContext({ env, root:repo.root, store }, query)
  const extra = fitExtras(without({ codeMap: notes && searchNotes(notes, query), ontology: searchOntology(env, query, 5, repo.root),
    capabilityEvidence: evidence || null, ontologyTimeline: timeline || null }, null), max - JSON.stringify(value).length)
  return fitJson({ ...value, ...extra }, 'results', max)
}

function get({ ids, maxBodyChars = 9000, directiveAsOf }, { store, max }) {
  const pages = store.listPages({ directiveAsOf })
  const wanted = [...new Set(ids)]
  const render = (page, limit) => ({
    id: page.id, rev: page.rev, label: pageLabel(page, directiveAsOf), kind: page.kind, area: page.area, title: page.title, ...(page.docStatus ? { docStatus: page.docStatus } : {}), readWhen: page.readWhen,
    ...(page.provenance.directive ? { saidAt: page.saidAt } : {}),
    ...(page.body.length <= limit ? { body: page.body } : { body: page.sources.length ? page.summary : clip(page.body, limit), bodyTruncated: true }),
    pending: pendingOf(pages, page.id).slice(0, 5).map(item => ({ id: item.id, rev: item.rev, label: labelOf(item), title: item.title, body: clip(item.body, 800) })),
    sources: page.sources.map(source => ({ sourcePath: source.path, sourceLines: source.lines ?? [], headings: source.headings, ...(source.stale ? { stale: true } : {}), ...(source.missing ? { missing: true } : {}) })),
    pairedTests: page.pairedTests, testCommands: testCommands(page.pairedTests), provenance: page.provenance, links: page.links, authoredBy: page.authoredBy, ...(page.corrects ? { corrects: page.corrects } : {}),
  })
  const found = wanted.map(id => pages.find(page => page.id === id)).filter(Boolean)
  const notFound = wanted.filter(id => !pages.some(page => page.id === id))
  // 첫 쪽은 반드시 싣는다. 그 한 쪽이 한도를 넘으면 본문을 줄인다.
  for (let limit = maxBodyChars; ; limit = Math.floor(limit * 0.8)) {
    const value = fitJson({ ok: true, ...(directiveAsOf ? { directiveAsOf } : {}), pages: found.map(page => render(page, limit)), ...(notFound.length ? { notFound } : {}) }, 'pages', max)
    if (value.pages.length || !found.length || limit < 200) return value
  }
}

function forFiles({ paths, includeCodeMap = true }, { store, env, repo, cwd, max }) {
  const pages = store.listPages()
  const notes = includeCodeMap ? readCodeMap(env, repo) : null
  const located = paths.map(file => locateFile(file, cwd))
  const matches = matchFiles(pages, located)
  const files = located.map(({ path: file, root }, i) => {
    const hit = matches.find(match => match.path === file)?.pages ?? []
    const nearby = notes && root ? notesFor(notes, file) : []
    return {
      path: clip(root ? file : paths[i], 300), ids: hit.toSorted((a, b) => (a.corrects ? 0 : 1) - (b.corrects ? 0 : 1)).map(page => page.id),
      ...(hit.some(page => page.pairedTests.length) ? { testCommands: testCommands(hit.flatMap(page => page.pairedTests)) } : {}), ...(nearby.length ? { codeMap: nearby } : {}),
    }
  })
  return fitText(withPending(matches.flatMap(match => match.pages), pages), max, context => {
    let value = { ok: true, files, ...context }
    // 파일이 아주 많으면 메모와 시험 명령부터 줄인다. 글 끝의 짝 시험 줄에 같은 내용이 있다.
    for (const key of ['codeMap', 'testCommands']) if (JSON.stringify({ ...value, text: '' }).length > max / 2) value = { ...value, files: value.files.map(({ [key]: _, ...file }) => file) }
    return value
  })
}

function record({ cwd: _, ...input }, { store }) {
  const saved = store.recordCorrection(input)
  if (input.directive) return { ok: true, ...saved }
  const next = input.userMessage === undefined ? '원문과 씨앗이 고쳐지면 사람이 닫아요' : '쪽의 새 판으로 옮기려면 wiki_apply_correction을 써요'
  return { ok: true, ...saved, ...(saved.status === 'pending' ? { note: `대기 정정으로 붙었어요. ${next}` } : {}) }
}

function apply({ cwd: _, ...input }, { store }) { return { ok: true, ...store.applyCorrections(input) } }

function feedback({ turn, cause, pageId }, { store }) {
  if (pageId !== undefined && !store.getPage(pageId)) throw new WikiError('NOT_FOUND', '그런 쪽이 없어요. wiki_catalog에서 id를 확인해 주세요')
  return { ok: true, ...store.feedback.recordCause({ turn, cause, pageId }) }
}

async function sync({ checkBridge }, { store, env, repo, index, max, catalogVersion }) {
  const ontology = readOntology(env,repo.root)
  const notes = readCodeMap(env, repo)
  const { stale, missing, ...counts } = index.sources
  const { proposals, ...feedback } = store.feedback.summary()
  const scope = capabilityDeliveryScope(env, repo.root, { pinnedOnly:true })
  const state = {
    decision: decisionSummary(env, store), feedback, proposals,
    hookCoverage: store.hookCoverage(scope),
    localDecision: store.localDecisionSummary(scope),
    decisionRoute: store.decisionRouteSummary?.(scope) ?? null,
    preToolEntry: store.preToolEntrySummary?.(scope) ?? null,
    ontologyStructure: ontologyStructure({env,root:repo.root,store}),
    health: store.health(),
    ontology: ontology ? { available: true, concepts: ontology.concepts.length, edges: ontology.edges.length } : { available: false },
    codeMap: notes ? { available: true, notes: notes.length } : { available: false }, ...(checkBridge ? { bridge: await readBridge(env) } : {}),
  }
  // 넘치면 원문 목록을 뒤에서부터 뺀다. 원문이나 절이 아예 없는 것을 먼저 싣는다.
  const gone = new Set(missing)
  const serverCode = serverCodeStatus()
  return fitList([...missing, ...stale], max, (kept, omitted) => ({
    ok: true, serverCode, readOnly: store.readOnly, catalogVersion, pages: index.pages,
    sources: { ...counts, stale: kept.filter(item => !gone.has(item)), missing: kept.filter(item => gone.has(item)), ...(omitted ? { truncated: true, omitted } : {}) }, ...state,
  }))
}

// ---- 입력 검사 ----

function check(schema, value, name) {
  const bad = message => { throw new WikiError('INVALID_INPUT', `${name}: ${message}`) }
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) bad('객체여야 해요')
    for (const key of schema.required ?? []) if (value[key] === undefined) bad(`${key}가 필요해요`)
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) bad(`모르는 칸 ${clip(key, 40)}`)
      if (item !== undefined) check(schema.properties[key], item, name === '입력' ? key : `${name}.${key}`)
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < schema.minItems || value.length > schema.maxItems) bad(`${schema.minItems}개에서 ${schema.maxItems}개까지의 목록이어야 해요`)
    value.forEach((item, i) => check(schema.items, item, `${name}[${i}]`))
  } else if (schema.type === 'integer') {
    if (!Number.isInteger(value) || value < schema.minimum || value > (schema.maximum ?? Infinity)) bad(`${schema.minimum} 이상${schema.maximum ? ` ${schema.maximum} 이하` : ''}의 정수여야 해요`)
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') bad('true나 false여야 해요')
  } else if (typeof value !== 'string') bad('글자여야 해요')
  else if (schema.enum && !schema.enum.includes(value)) bad(`${schema.enum.join(', ')} 가운데 하나여야 해요`)
  else if (schema.maxLength && (!value.trim() || value.length > schema.maxLength)) bad(`1자에서 ${schema.maxLength}자까지여야 해요`)
}

// ---- 서버 ----

export function createServer({ env = process.env, cwd = process.cwd(), catalog: seed = loadCatalog() } = {}) {
  const readOnly = env.EGDESK_DEV_WIKI_READONLY === 'on'
  const fallback = env.EGDESK_DEV_WIKI_ROOT || env.CLAUDE_PROJECT_DIR || cwd
  // 플러그인 폴더에서 떴으면(Codex) 그 폴더는 사용자가 일하는 곳이 아니다. 어느 worktree인지 짐작하지 않고 묻는다.
  const inside = path.relative(PLUGIN_ROOT, path.resolve(fallback))
  const needsCwd = inside === '' || (!inside.startsWith('..') && !path.isAbsolute(inside)) || !findRepo(fallback)?.known
  const tools = TOOLS.filter(tool => !readOnly || !tool.writes)
  const schemaOf = tool => ({ type: 'object', properties: { ...tool.properties, cwd: CWD }, required: [...(tool.required ?? []), ...(needsCwd ? ['cwd'] : [])], additionalProperties: false })

  async function call(tool, args) {
    if (tool.writes && readOnly) throw new WikiError('READ_ONLY', '읽기 전용으로 켜져 있어 기록할 수 없어요')
    if (needsCwd && args?.cwd === undefined) throw new WikiError('CWD_REQUIRED', 'cwd에 지금 일하는 저장소나 worktree 폴더의 절대 경로를 넣어 주세요')
    check(schemaOf(tool), args, '입력')
    const base = args.cwd === undefined ? path.resolve(fallback) : path.resolve(fallback, args.cwd)
    const repo = findRepo(base)
    if (!repo?.known) throw new WikiError('NOT_EGDESK_REPO', 'cwd가 EG-Desk 개발 저장소나 그 worktree가 아니에요')
    const store = openDevWikiStore({ env, readOnly })
    try {
      const index = indexRepo(store, repo.root, { catalog: seed, force: tool.name === 'wiki_sync' && args.force === true })
      return await tool.run(args, { store, env, repo, cwd: base, index, max: tool.max, catalogVersion: seed.version })
    } finally { store.close() }
  }

  async function handle(message) {
    if (message === null || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return failure(null, -32600, 'invalid request')
    if (message.id === undefined) return null
    const { id, method, params = {} } = message
    if (params === null || typeof params !== 'object' || Array.isArray(params)) return failure(id, -32602, 'invalid params')
    const reply = result => ({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') {
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'egdesk-dev-wiki', version: '0.1.0' }, instructions: INSTRUCTIONS,
      })
    }
    if (method === 'ping') return reply({})
    if (method === 'tools/list') {
      return reply({ tools: tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: schemaOf(tool), annotations: { readOnlyHint: !tool.writes, destructiveHint: false, openWorldHint: Boolean(tool.asksModel && !readOnly && env.EGDESK_DEV_WIKI_DECISION === 'on') } })) })
    }
    if (method !== 'tools/call') return failure(id, -32601, 'method not found')
    const tool = TOOLS.find(item => item.name === params.name)
    if (!tool) return failure(id, -32602, 'unknown tool')
    try {
      return reply({ content: [{ type: 'text', text: JSON.stringify(await call(tool, params.arguments ?? {})) }], isError: false })
    } catch (error) {
      const known = error instanceof WikiError
      const value = { ok: false, code: known ? error.code : 'INTERNAL', message: known ? error.message : '도구가 일을 마치지 못했어요. wiki_sync로 상태를 확인해 주세요', ...(known && error.details ? { details: error.details } : {}) }
      return reply({ content: [{ type: 'text', text: scrubPersonal(JSON.stringify(value)) }], isError: true })
    }
  }
  return { handle }
}

const failure = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

/** 바이트로 받아 줄로 나눈다. 한 줄이 한도를 넘으면 그 줄만 버리고 null을 준다. */
async function* readLines(input) {
  let chunks = []
  let size = 0
  let skipping = false
  for await (const chunk of input) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const piece = chunk.subarray(start, end < 0 ? chunk.length : end)
      start = end < 0 ? chunk.length : end + 1
      size += piece.length
      if (size > MAX_LINE_BYTES) { skipping = true; chunks = [] } else chunks.push(piece)
      if (end < 0) continue
      yield skipping ? null : Buffer.concat(chunks)
      chunks = []
      size = 0
      skipping = false
    }
  }
  if (size) yield skipping ? null : Buffer.concat(chunks)
}

async function answer(server, line) {
  if (line === null) return failure(null, -32600, 'request exceeds maximum line size')
  let message
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(line).trim()
    if (!decoded) return null
    message = JSON.parse(decoded)
  } catch { return failure(null, -32700, 'parse error') }
  if (!Array.isArray(message)) return server.handle(message)
  if (!message.length || message.length > MAX_BATCH) return failure(null, -32600, message.length ? 'batch exceeds maximum size' : 'invalid request')
  const replies = []
  for (const item of message) { const reply = await server.handle(item); if (reply) replies.push(reply) }
  return replies.length ? replies : null
}

/** 온 차례대로 하나씩 처리한다. 입력이 끝나면 돌아온다. */
export async function serve({ input = process.stdin, output = process.stdout, ...options } = {}) {
  const server = createServer(options)
  for await (const line of readLines(input)) {
    const reply = await answer(server, line)
    if (reply && !output.write(`${JSON.stringify(reply)}\n`)) await new Promise(resolve => output.once('drain', resolve))
  }
}
