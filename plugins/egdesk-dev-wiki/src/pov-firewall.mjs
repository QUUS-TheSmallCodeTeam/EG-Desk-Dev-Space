// H1 인과 정보 지평(Horizon_k) & 온톨로지 POV 방화벽.
// fresh-eyes.mjs의 '처음 온 눈' 규칙을 일반화해, 역할·시점(POV)에 따라
// 미래 계획(planned), 구현자 코드 메모(code-map), AI 작성 메모, 권한 밖 주체(subject)를 조립 단계에서 격리한다.
import { asksFreshEyes } from './fresh-eyes.mjs'

export const POV_KEY = '#pov-firewall'

const BLIND_AUDITOR = /(?:블라인드\s*(?:시각|화면)?\s*(?:검수|감사|점검|평가|auditor)|blind(?:[_\s]+visual)?[_\s]+auditor|코드(?:와|랑|\s*및)?\s*diff(?:는|를|도)?\s*(?:보지\s*말|읽지\s*말|제외|차단)|구현자\s*(?:메모|주장)(?:는|를|을)?\s*(?:제외|차단|보지\s*말)|화면만\s*보고\s*(?:검수|평가|감사))/iu
const BOARD_SCOPE_TAG = /\[POV\s*:\s*subjects?\s*=\s*([a-z0-9._,-]+)\]/i

/**
 * 입력 지시문과 환경변수로 세션의 온톨로지 POV 프로파일을 판별한다.
 * - newcomer_sim: 위키·문서·코드 메모·계획 전면 차단 (기존 fresh-eyes 완전 호환)
 * - blind_auditor: 미래 계획(planned), 구현자 코드 메모/코드 연결, AI 작성 참고 메모 제외. 현재 관측(observed)과 평가 기준만 통과
 * - board_scoped: 지정된 subject_id 범위의 온톨로지 스냅샷·구성만 통과
 * - implementer: 기본 구현자 (전체 허용)
 */
export function detectPovProfile(text = '', { env = process.env, fresh = false } = {}) {
  const forced = String(env.EGDESK_DEV_WIKI_POV ?? '').trim().toLowerCase()
  const subjectsEnv = String(env.EGDESK_DEV_WIKI_POV_SUBJECTS ?? '').trim()
  const tagMatch = typeof text === 'string' ? BOARD_SCOPE_TAG.exec(text) : null
  const rawSubjects = tagMatch?.[1] || subjectsEnv
  const allowedSubjects = rawSubjects
    ? rawSubjects.split(',').map(s => s.trim()).filter(Boolean)
    : []

  if (forced === 'newcomer_sim' || fresh || (typeof text === 'string' && asksFreshEyes(text))) {
    return { profile: 'newcomer_sim', allowedSubjects }
  }
  if (forced === 'blind_auditor' || (typeof text === 'string' && BLIND_AUDITOR.test(text))) {
    return { profile: 'blind_auditor', allowedSubjects }
  }
  if (forced === 'board_scoped' || allowedSubjects.length > 0) {
    return { profile: 'board_scoped', allowedSubjects }
  }
  return { profile: 'implementer', allowedSubjects: [] }
}

/**
 * POV 프로파일에 대응하는 결정론적 필터 마스크.
 */
export function povPolicy(profile = 'implementer', { allowedSubjects = [] } = {}) {
  const subjects = allowedSubjects.length ? new Set(allowedSubjects) : null
  if (profile === 'newcomer_sim') {
    return {
      profile,
      allowWikiPages: false,
      allowPlanned: false,
      allowCodeMemos: false,
      allowCodeLinks: false,
      allowAuthorClaims: false,
      allowedTimeSlices: new Set(['present']),
      allowedSubjects: subjects,
    }
  }
  if (profile === 'blind_auditor') {
    return {
      profile,
      allowWikiPages: true,
      allowPlanned: false,
      allowCodeMemos: false,
      allowCodeLinks: false,
      allowAuthorClaims: false,
      allowedTimeSlices: new Set(['present']),
      allowedSubjects: subjects,
    }
  }
  if (profile === 'board_scoped') {
    return {
      profile,
      allowWikiPages: true,
      allowPlanned: true,
      allowCodeMemos: true,
      allowCodeLinks: true,
      allowAuthorClaims: true,
      allowedTimeSlices: new Set(['past', 'present', 'future']),
      allowedSubjects: subjects,
    }
  }
  return {
    profile: 'implementer',
    allowWikiPages: true,
    allowPlanned: true,
    allowCodeMemos: true,
    allowCodeLinks: true,
    allowAuthorClaims: true,
    allowedTimeSlices: new Set(['past', 'present', 'future']),
    allowedSubjects: null,
  }
}

/**
 * 위키 쪽 목록에 POV 마스크를 적용한다.
 * blind_auditor에서는 AI 작성 커밋/구현 메모와 계획 문서를 조립 단계에서 제외한다.
 */
export function filterPagesByPov(pages, policy) {
  if (!Array.isArray(pages) || !policy) return pages ?? []
  if (!policy.allowWikiPages) return []
  return pages.filter(page => {
    if (!policy.allowAuthorClaims && (page.authoredBy === 'ai' || String(page.id ?? '').startsWith('commit/'))) {
      // 사용자가 직접 정한 결정(decidedBy === 'user')은 유지한다.
      if (page.decidedBy !== 'user') return false
    }
    if (!policy.allowPlanned && (page.status === 'plan' || page.timeSlice === 'future')) return false
    return true
  })
}

/**
 * 온톨로지 타임라인 그래프에 POV 마스크(허용 시점, 미래 계획 제외, 허용 subject_id)를 적용한다.
 */
export function filterOntologyGraphByPov(graph, policy) {
  if (!graph || !policy) return graph
  const snapshots = (graph.snapshots ?? []).filter(snapshot => {
    if (!policy.allowPlanned && (snapshot.timeSlice === 'future' || snapshot.status === 'planned')) return false
    if (policy.allowedTimeSlices && !policy.allowedTimeSlices.has(snapshot.timeSlice)) return false
    if (policy.allowedSubjects && !policy.allowedSubjects.has(snapshot.subjectId)) return false
    return true
  })
  const keptSnapshotIds = new Set(snapshots.map(s => s.snapshotId))
  const keptRefIds = new Set(snapshots.flatMap(s => (s.refs ?? []).map(r => r.refId)))
  const links = (graph.links ?? []).filter(edge => keptRefIds.has(edge.sourceRef) && keptRefIds.has(edge.targetRef))
  return { ...graph, snapshots, links, _povFiltered: keptSnapshotIds.size !== (graph.snapshots ?? []).length }
}

/**
 * 세션에 저장된 POV 프로파일을 읽거나 갱신한다.
 * - 메인 대화의 새 사용자 발화(prompt가 비어 있지 않음)에서는 이번 턴 지시문과 env 기준으로 즉시 갱신한다(이전 턴의 일회성 fresh-eyes/newcomer_sim이 다음 일반 턴을 오염시키지 않는다).
 * - 도구 호출처럼 prompt가 비어 있는 시점이나 하위 작업자(Subagent)에서는 저장된 POV를 유지한다.
 */
export function activePovPolicy(context, prompt = '') {
  const { store, delivery, env } = context
  const hasPrompt = typeof prompt === 'string' && prompt.trim().length > 0
  const detected = detectPovProfile(prompt, { env, fresh: Boolean(context.fresh) })
  const agentKey = POV_KEY + ':' + (delivery?.agentKey ?? 'main')
  const isMain = (delivery?.agentKey ?? 'main') === 'main'
  if (detected.profile !== 'implementer') {
    if (delivery?.recording && store && !(isMain && detected.profile === 'newcomer_sim')) {
      store.deliver({
        sessionId: delivery.sessionId,
        agentKey,
        items: [{ key: JSON.stringify(detected), rev: 1 }],
      })
    }
    return povPolicy(detected.profile, detected)
  }
  if (hasPrompt && isMain) {
    if (delivery?.recording && store) {
      const prev = store.deliveries(delivery.sessionId, agentKey).at(-1)?.key
      if (prev && prev !== '{"profile":"implementer","allowedSubjects":[]}') {
        store.deliver({
          sessionId: delivery.sessionId,
          agentKey,
          items: [{ key: '{"profile":"implementer","allowedSubjects":[]}', rev: 1 }],
        })
      }
    }
    return povPolicy('implementer')
  }
  if (delivery?.recording && store) {
    const saved = store.deliveries(delivery.sessionId, agentKey).at(-1)?.key
    if (saved) {
      try {
        const parsed = JSON.parse(saved)
        if (parsed?.profile && parsed.profile !== 'implementer') return povPolicy(parsed.profile, parsed)
      } catch { /* ignore malformed saved pov */ }
    }
  }
  return povPolicy('implementer')
}

export function povBoundaryNotice(policy) {
  if (!policy || policy.profile === 'implementer') return ''
  if (policy.profile === 'blind_auditor') {
    return '[온톨로지 POV 방화벽: blind_auditor] 미래 계획(planned), 코드 지도 메모, 구현자 작성 참고 자료는 조립 단계에서 제외됐습니다. 현재 관측된 사실과 화면 결과만으로 평가하세요.'
  }
  if (policy.profile === 'board_scoped' && policy.allowedSubjects?.size) {
    return `[온톨로지 POV 방화벽: board_scoped] 허용 주체(${[...policy.allowedSubjects].join(', ')}) 범위의 온톨로지 스냅샷만 전달됩니다.`
  }
  return ''
}
