// 온톨로지 층(물리/가상)과 시간축(과거/현재/미래), 능력 관측 사슬을 T3 훅 행동 제어에 잇는다.
// 시키지 않은 제약을 만들지 않는다: 가상 층은 통과, 직접 허락한 물리 작업은 영향 부품·짝 시험 안내만 붙이고,
// 하위 작업자·자율 샌드박스의 미허락 물리 쓰기나 근거 없는 완료 단정만 짚는다.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { ownAnswerParts } from './answer-check.mjs'
import { readOntologyCodeLinks, readOntologyTimeline } from './readers.mjs'

const PHYSICAL_SHELL = [
  { surface: 'firefox_install', label: '개인 Firefox 설치', pattern: /(?:^|[;&|(\n])\s*(?:(?:ba|z|da)?sh\s+)?\S*(?:install|uninstall)\.sh\b|(?:cp|mv|rm|rsync|ln)\s+[^\n]*(?:\/Applications\/Firefox\.app|~\/Applications\/Firefox\.app)/i },
  { surface: 'git_remote_push', label: '원격 푸시·PR 병합', pattern: /(?:^|[;&|(\n])\s*(?:git\s+(?:-[Cc]\s+\S+\s+)*push\b|gh\s+pr\s+merge\b)/i },
  { surface: 'production_db', label: '운영 DB·배포', pattern: /(?:^|[;&|(\n])\s*(?:supabase\s+db\s+push\b|vercel\s+deploy\b[^\n]*--prod\b|prisma\s+migrate\s+deploy\b)/i },
  { surface: 'external_send', label: '외부 발송', pattern: /(?:^|[;&|(\n])\s*(?:gh\s+(?:issue|pr)\s+(?:create|comment)\b|curl\b[^\n]*(?:-X\s*(?:POST|PUT|DELETE|PATCH)|--data|--json)[^\n]*https?:\/\/(?!127\.0\.0\.1|localhost))/i },
]

const VIRTUAL_SHELL = /(?:^|[;&|(\n])\s*(?:node\s+[^\n]*--test\b|npm\s+test\b|cargo\s+test\b|git\s+(?:status|diff|log|show|rev-parse|branch)\b|rg\b|ls\b|cat\b|head\b|tail\b|sed\s+-n\b)/i

const PERSONAL_DESK_MCP = /^(?:mcp[_]+egdesk(?:[_]+|\.)egdesk|egdesk)$/i
const PROJECT_DESK_MCP = /^(?:mcp[_]+egdesk[-_]project(?:[_]+|\.)egdesk|egdesk-project)$/i
const DESK_WRITE_ACTIONS = new Set(['desk_arrange', 'desk_connect', 'desk_annotate', 'desk_choreograph', 'brief_create', 'brief_update', 'brief_delete', 'brief_present', 'card_create', 'card_update'])

// 완료·가동·수신 단정 문구 (계획·선언만으로 단정하면 안 되는 주장)
const PRESENT_CLAIM = /(?:구현\s*(?:완료|됐|되었|끝났)|반영\s*(?:완료|됐|되었)|가동\s*중|이미\s*(?:구현|동작|적용|연결)|정상\s*(?:동작|작동)|작동\s*(?:확인|완료|함)|적용\s*(?:완료|됐|되었)|already\s+(?:implemented|deployed|live|active))/iu
const OBSERVATION_CLAIM = /(?:훅\s*(?:동작|실행|수신|주입)\s*(?:확인|완료|검증|됐|되었)|실제\s*(?:실행|수신)\s*(?:확인|완료)|설치\s*(?:완료|확인|반영)|hook\s+(?:execution|receipt|delivery)\s+(?:verified|confirmed))/iu
const HEDGED_PLAN = /(?:계획|예정|목표|로드맵|아직\s*(?:미구현|안\s*됨|없음|대기)|별도\s*확인|미확인|planned|roadmap|not\s+yet|unverified)/iu
const LIVE_VERIFY_CMD = /(?:--test\b|egdesk-dev-wiki\s+(?:now|doctor|capability-sync|claude-trace|antigravity-trace|decision-session\s+trace)|curl\b[^\n]*127\.0\.0\.1|verify-firefox)/i

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)

export function ontologyGateMode(env = process.env) {
  const explicit = String(env.EGDESK_DEV_WIKI_ONTOLOGY_GATE ?? '').trim().toLowerCase()
  if (explicit === 'off') return 'off'
  if (explicit === 'enforce') return 'enforce'
  if (explicit === 'observe') return 'observe'
  if (explicit === 'on') return 'on'
  // 실제 T3 환경처럼 온톨로지 프로필이 연결돼 있을 때 자동 활성, 미연결 격리 시험에서는 조용히 비활성
  return env.EGDESK_DEV_WIKI_ONTOLOGY_DIR && env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE ? 'on' : 'off'
}

export function gitHeadShort(root) {
  if (!root) return null
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', '--short=9', 'HEAD'], { encoding: 'utf8', timeout: 800, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch { return null }
}

/**
 * 도구 호출이 건드리는 온톨로지 층(physical | virtual)과 영향 개념·짝 시험을 분류한다.
 */
export function classifyActionLayer({ tool = '', command = '', files = [], mcpTool = '', mcpArgs = null, env = process.env, root = null } = {}) {
  const links = root && files.length ? readOntologyCodeLinks(env, root, { filePaths: files, limit: 12 }) : []
  const testedBy = root && links.length
    ? readOntologyCodeLinks(env, root, { conceptIds: [...new Set(links.map(link => link.conceptId))], limit: 16 })
      .filter(link => link.relation === 'tested_by' || link.relation === 'verified_by')
      .map(link => link.filePath)
    : []
  const uniqueTests = [...new Set(testedBy)].slice(0, 4)
  const staleLinks = links.filter(link => link.status === 'stale')

  // 1. 책상 MCP 구분: 개인 책상(:39218) 쓰기 = physical, 전용 책상(:53586) 또는 읽기 = virtual
  if (mcpTool) {
    const action = typeof mcpArgs?.action === 'string' ? mcpArgs.action : ''
    if (PERSONAL_DESK_MCP.test(mcpTool) && DESK_WRITE_ACTIONS.has(action)) {
      return { layer: 'physical', surface: 'personal_desk', label: '개인 책상 화면 쓰기', reversible: true, links, staleLinks, testedBy: uniqueTests }
    }
    if (PROJECT_DESK_MCP.test(mcpTool) || !DESK_WRITE_ACTIONS.has(action)) {
      return { layer: 'virtual', surface: 'project_desk_or_read', label: '전용 책상·읽기', reversible: true, links, staleLinks, testedBy: uniqueTests }
    }
  }

  // 2. 셸 명령 분류
  if (command) {
    for (const rule of PHYSICAL_SHELL) {
      if (rule.pattern.test(command)) {
        return { layer: 'physical', surface: rule.surface, label: rule.label, reversible: false, links, staleLinks, testedBy: uniqueTests }
      }
    }
    if (VIRTUAL_SHELL.test(command)) {
      return { layer: 'virtual', surface: 'virtual_command', label: '조회·시험 명령', reversible: true, links, staleLinks, testedBy: uniqueTests }
    }
  }

  // 3. 파일 편집 시 온톨로지 코드 연결의 물리 층 여부 확인
  const isEdit = /^(?:Edit|Write|MultiEdit|NotebookEdit|apply_patch|edit_file|write_file)$/i.test(tool)
  const physicalLinks = links.filter(link => link.layer === 'physical')
  if (isEdit && physicalLinks.length) {
    return { layer: 'physical', surface: 'physical_code_target', label: '물리 층 연결 코드 수정', reversible: true, links, staleLinks, testedBy: uniqueTests }
  }

  return { layer: 'virtual', surface: 'virtual_worktree', label: '가상 층 작업 사본', reversible: true, links, staleLinks, testedBy: uniqueTests }
}

/**
 * H4 실측 우선(Live-Overrides-Memory) 점검:
 * 대상 코드 연결이 stale이거나, 현재 저장소 HEAD가 ontology.sqlite의 최신 present 스냅샷보다 앞섰으면 경고한다.
 */
export function assessActionEpoch({ env = process.env, root = null, files = [], command = '', head = undefined, timeline = undefined } = {}) {
  const links = root && files.length ? readOntologyCodeLinks(env, root, { filePaths: files, limit: 8 }) : []
  const staleLinks = links.filter(link => link.status === 'stale')
  const graph = timeline !== undefined ? timeline : (root ? readOntologyTimeline(env, root) : null)

  let epochDrift = null
  const isReleaseOrStateCmd = PHYSICAL_SHELL.some(rule => rule.pattern.test(command))
  if (graph && isReleaseOrStateCmd) {
    const present = (graph.snapshots ?? []).filter(s => s.timeSlice === 'present' && s.status === 'observed')
    const sourceRef = present.flatMap(s => s.refs ?? []).find(r => r.conceptId === 'egdesk.dev.source' || /본 저장소|source/i.test(r.label ?? ''))
    const recordedVersion = sourceRef?.version || sourceRef?.payload?.version || null
    const liveHead = head !== undefined ? head : gitHeadShort(root)
    if (recordedVersion && liveHead && !recordedVersion.includes(liveHead) && !liveHead.includes(recordedVersion)) {
      epochDrift = { recordedVersion, liveHead }
    }
  }

  const lines = []
  if (staleLinks.length) {
    const items = staleLinks.slice(0, 3).map(link => `${link.filePath} -> ${link.conceptLabel}[${link.layer === 'physical' ? '물리' : '가상'}]`)
    lines.push(`온톨로지 코드 연결이 오래됨(stale) 상태입니다. 실제 코드와 최신 커밋을 먼저 대조하세요: ${items.join(', ')}`)
  }
  if (epochDrift) {
    lines.push(`온톨로지 현재 스냅샷 판(${epochDrift.recordedVersion})과 작업 사본 HEAD(${epochDrift.liveHead})가 다릅니다. 실행·보고 전 최신 상태를 다시 재세요.`)
  }
  return { staleLinks, epochDrift, advisory: lines.join('\n') }
}

/**
 * PreToolUse 온톨로지 층 경계 게이트.
 * - virtual 층: 허용 (stale/epoch 주의만 있으면 advisory)
 * - physical 층 + 직접 요청(메인): 허용 + 영향 대상·짝 시험 안내(advisory)
 * - physical 층 + 하위 작업자/샌드박스(미허락) 또는 enforce 모드 미허락: 1회 제동(deny)
 */
export function evaluateLayerGate({ tool = '', command = '', files = [], mcpTool = '', mcpArgs = null, env = process.env, root = null, worker = false, approved = false, head = undefined, timeline = undefined } = {}) {
  const mode = ontologyGateMode(env)
  if (mode === 'off') return { decision: 'allow', layer: 'virtual', surface: 'disabled', advisory: '', reason: '', key: '' }

  const classified = classifyActionLayer({ tool, command, files, mcpTool, mcpArgs, env, root })
  const epoch = assessActionEpoch({ env, root, files, command, head, timeline })
  const notes = []

  if (epoch.advisory) notes.push(epoch.advisory)

  if (classified.layer === 'physical') {
    const testHint = classified.testedBy.length ? ` 짝 시험: ${classified.testedBy.join(', ')}` : ''
    const shouldDeny = (worker && !approved && !classified.reversible) ||
      (worker && !approved && classified.surface === 'personal_desk') ||
      (mode === 'enforce' && !approved && !classified.reversible)

    if (shouldDeny && mode !== 'observe') {
      const reason = [
        `[온톨로지 층 경계] 이 작업(${classified.label})은 가상 층(격리 작업 사본)이 아닌 물리·실환경 층에 영향을 줍니다.`,
        worker
          ? '위임된 하위 작업자는 가상 층 안에서 초안·시험까지만 마치고, 실환경 반영은 메인 대화와 사용자 확인으로 넘기세요.'
          : '사용자의 명시적 허락 없이 비가역 물리·실환경 변경을 실행할 수 없습니다. 바뀔 대상과 결과를 먼저 보여 주고 확인을 받으세요.',
        epoch.advisory,
      ].filter(Boolean).join('\n')
      return { decision: 'deny', ...classified, epoch, advisory: '', reason, key: digest(['deny', classified.surface, command.slice(0, 120), files]) }
    }

    notes.push(`[온톨로지 물리 층 안내] 대상: ${classified.label} (${classified.reversible ? '되돌림 가능' : '비가역 실환경'}). 실행 전 현재 실측 상태를 확인하고 변경 결과를 근거로 남기세요.${testHint}`)
    return { decision: 'advisory', ...classified, epoch, advisory: notes.join('\n'), reason: '', key: digest(['adv', classified.surface, files, Boolean(epoch.epochDrift)]) }
  }

  return {
    decision: notes.length ? 'advisory' : 'allow',
    ...classified,
    epoch,
    advisory: notes.join('\n'),
    reason: '',
    key: notes.length ? digest(['virt', files, epoch.staleLinks.map(l => l.id)]) : '',
  }
}

/**
 * Stop 시점 온톨로지 시점(planned != observed) 및 능력 관측 사슬(declaration/activation != execution/receipt) 검증.
 */
export function checkOntologyCompletion({ answer = '', env = process.env, root = null, timeline = undefined, verifiedTools = [], capabilityRows = null } = {}) {
  const mode = ontologyGateMode(env)
  if (mode === 'off' || !answer || typeof answer !== 'string') return { issues: [], note: '' }

  const ownText = ownAnswerParts(answer).join('\n')
  if (!ownText.trim()) return { issues: [], note: '' }

  const graph = timeline !== undefined ? timeline : (root ? readOntologyTimeline(env, root) : null)
  const issues = []

  // 1. 미래(planned) 스냅샷의 항목을 현재 구현·가동 완료처럼 단정했는지 검사
  if (graph?.snapshots?.length) {
    const observedLabels = new Set(
      graph.snapshots.filter(s => s.timeSlice === 'present' && s.status === 'observed')
        .flatMap(s => s.refs ?? []).map(r => (r.label ?? '').trim().toLowerCase()).filter(Boolean)
    )
    const plannedRefs = graph.snapshots.filter(s => s.timeSlice === 'future' && s.status === 'planned')
      .flatMap(s => s.refs ?? [])
      .filter(r => r.label && r.label.trim().length >= 6 && !observedLabels.has(r.label.trim().toLowerCase()))

    for (const sentence of ownText.split(/(?<=[.!?\n])\s+/)) {
      if (!PRESENT_CLAIM.test(sentence) || HEDGED_PLAN.test(sentence)) continue
      const hit = plannedRefs.find(r => sentence.toLowerCase().includes(r.label.trim().toLowerCase()))
      if (hit) {
        issues.push({
          kind: 'planned_as_present',
          label: hit.label,
          sentence: sentence.trim().slice(0, 180),
          message: `온톨로지에서 미래 계획(future/planned)으로 분리된 "${hit.label}"을 현재 완료·가동 상태로 적었습니다. 관측된 현재 사실과 향후 계획을 구분해 바로잡으세요.`,
        })
        break
      }
    }
  }

  // 2. 능력 관측 사슬 단락 검사 (declaration/activation만 있고 execution/receipt 실측이 없는데 실행·수신 완료 단정)
  const hasLiveVerify = verifiedTools.some(cmd => typeof cmd === 'string' && LIVE_VERIFY_CMD.test(cmd))
  if (!hasLiveVerify) {
    for (const sentence of ownText.split(/(?<=[.!?\n])\s+/)) {
      if (!OBSERVATION_CLAIM.test(sentence) || HEDGED_PLAN.test(sentence)) continue
      const rows = Array.isArray(capabilityRows) ? capabilityRows : []
      const hasExecutionProof = rows.some(row => ['execution', 'receipt'].includes(row.aspect) && row.state === 'yes')
      const onlyEarlyStage = rows.length > 0 && !hasExecutionProof
      if (onlyEarlyStage || (rows.length === 0 && /훅\s*(?:동작|실행|수신|주입)\s*(?:확인|완료|검증)|hook\s+(?:execution|receipt)/iu.test(sentence))) {
        issues.push({
          kind: 'observation_chain_gap',
          sentence: sentence.trim().slice(0, 180),
          message: '온톨로지 관측 사슬에서 등록·활성화(declaration/activation)와 실제 실행·수신(execution/receipt)은 별도 사실입니다. 이번 차례에 실측 확인 기록이 없으므로 확인한 단계와 미확인 단계를 구분해 적으세요.',
        })
        break
      }
    }
  }

  if (!issues.length || mode === 'observe') return { issues, note: '' }
  const note = [
    '온톨로지 시점·관측 사슬 점검에서 확인할 내용이 있습니다.',
    ...issues.map(item => `- ${item.message} (문장: "${item.sentence}")`),
  ].join('\n')
  return { issues, note }
}
