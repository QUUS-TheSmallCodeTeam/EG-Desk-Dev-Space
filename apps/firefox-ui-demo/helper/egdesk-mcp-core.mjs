// Unified single-tool MCP (Model Context Protocol, JSON-RPC 2.0) server core for EG-Desk.
//
// Exposes exactly ONE MCP tool (`egdesk`) in `tools/list`.
// - First call without `action` acts as a prompt/guidance hook: reads live sanitized
//   context from the local EG-Desk bridge (board, visible cards, selected cards,
//   ongoing work — explicitly reporting anything unavailable), loads EG-Desk working
//   rules directly from existing repository docs/SKILL.md, returns the catalog of
//   available actions with their `argsSchema`, and issues a per-session `sessionToken`.
// - Server-side ordering enforcement: any `action` call before the initial action-less
//   guidance call is rejected (`GUIDANCE_REQUIRED`). Unknown actions, mismatched
//   session tokens, and schema-invalid `args` are rejected with the expected schema.
// - Action execution delegates directly to existing MCP cores without duplicating
//   handler logic:
//     * `egdesk-desk-mcp-core.mjs` (6 `desk_*` tools)
//     * `antigravity-card-mcp-server.mjs` (2 `egdesk_*_card(s)` read-only tools)
//     * `egdesk-brief-mcp-core.mjs` (8 `egdesk_*_brief` / context / utilization tools)
//
// Security boundaries:
//   - Loopback HTTP only (`127.0.0.1` / `localhost` / `[::1]`).
//   - Never reads/prints secrets, never writes global configs, bounded HTTP timeouts.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractErrorCode, extractErrorText } from './egdesk-error-text.mjs'

import { CLAUDE_MCP_OUTPUT_LIMIT_TOKENS, claudeToolResultBound } from './egdesk-claude-limits.mjs'
import {
  ANTIGRAVITY_CARD_MCP_TOOLS,
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
  activeDeskBoardIdentifiers,
  expandBoardIdentifiers,
  isBlockedLiveCardUrl,
  isOpaqueCardUrl,
  isPrivateFlag,
  resolveAuthoritativeConversationBoardId,
  resolveCardBoardIdentifiers,
} from './antigravity-card-mcp-server.mjs'
import {
  createHttpMcpForwarder,
  isLoopbackMcpUrl,
} from './antigravity-card-mcp-stdio.mjs'
import {
  BRIEF_MCP_TOOLS,
  createBriefMcpServer,
  resolveBriefBridgeOrigin,
} from './egdesk-brief-mcp-core.mjs'
import {
  DESK_MCP_TOOLS,
  createDeskMcpServer,
} from './egdesk-desk-mcp-core.mjs'
import {
  SENSITIVE_EMAIL_RE,
  redactLocalPathsInSnippet,
  redactSensitiveText,
} from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'
import {
  collectRefAliases,
  isAuthOpaqueOrInvalidHost,
  isAuthOpaqueOrInvalidUrl,
  isNonBrowserCardKind,
  isSafeNonBrowserUri,
  normalizeRefIdCanonical,
  normalizeTokenText,
} from './egdesk-auth-opaque.mjs'
import { isPrivateOrOpaqueCanvasEntry, collectTransitiveDroppedCanvasIds } from './egdesk-screen-snapshot.mjs'
import { createDeskLookFiles, describeDeskLook, DESK_LOOK_CARD_ID, DESK_LOOK_REPLY_LIMIT,
  DESK_LOOK_TOOL, DESK_LOOK_UNAVAILABLE, readDeskLookImage, withInspectObstruction } from './egdesk-project-look.mjs'

// 임시 이름: 단일 진입점 MCP 서버 상수 및 식별자
export const EGDESK_SINGLE_TOOL_MCP_FLAG = 'EGDESK_SINGLE_TOOL_MCP' // 임시 이름
export function isSingleToolMcpEnabled(env = process.env) { // 임시 이름
  return !['off', '0', 'false', 'no', 'disabled'].includes(
    String(env?.[EGDESK_SINGLE_TOOL_MCP_FLAG] ?? '').trim().toLowerCase(),
  )
}

// 임시 이름: 기존 도구 응답 가림 플래그(기본 꺼짐, 대표님 승인 전). 켜면 기존 도구(egdesk_canvas_context·desk_inspect·카드 목록/읽기)의 응답에도
// 지침과 같은 규칙(로그인·사설 카드 제목·host 비움, 비밀·개인정보 형식 가림, 다른 방 카드 제외)을 적용한다. 꺼짐이면 응답은 지금과 바이트 단위로 같다.
export const EGDESK_LEGACY_TOOL_REDACT_FLAG = 'EGDESK_LEGACY_TOOL_REDACT' // 임시 이름
export function isLegacyToolRedactEnabled(env = process.env) { // 임시 이름
  return ['on', '1', 'true', 'yes', 'enabled'].includes(
    String(env?.[EGDESK_LEGACY_TOOL_REDACT_FLAG] ?? '').trim().toLowerCase(),
  )
}

export const EGDESK_UNIFIED_MCP_SERVER_NAME = 'egdesk' // 임시 이름
export const EGDESK_UNIFIED_MCP_SERVER_VERSION = '1.0.0' // 임시 이름
export const EGDESK_UNIFIED_MCP_TOOL_NAME = 'egdesk' // 임시 이름
export const EGDESK_UNIFIED_MCP_PROTOCOL_VERSIONS = Object.freeze([ // 임시 이름
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
])

export const EGDESK_UNIFIED_MCP_INSTRUCTIONS = // 임시 이름
  '먼저 egdesk 도구를 action 없이 호출({})하여 현재 EG-Desk 상황(보드·보이는 카드·선택 카드·진행 중 작업), EG-Desk 작업 규칙, 사용 가능한 action 목록과 args 스키마, 세션 토큰을 받으세요. 지침을 받기 전에 다른 action을 호출하면 서버가 거절합니다.'

// T3 같은 바깥 AI에는 책상 둘이 같은 도구로 나온다. 어느 책상인지 첫 줄에 밝힌다.
export const EGDESK_USER_DESK_NOTE = '사용자가 평소 쓰는 EG-Desk 앱의 책상이에요. 여기서 바꾼 것은 사용자의 화면에 바로 보여요. '
export const EGDESK_PROJECT_DESK_NOTE = 'T3 같은 바깥 AI가 직접 써 보는 전용 책상이에요. 사용자가 평소 쓰는 책상과 카드, 프로필을 나누지 않아요. 화면은 desk_look으로 봐요. '

export const EGDESK_UNIFIED_MCP_TOOL = Object.freeze({ // 임시 이름
  name: EGDESK_UNIFIED_MCP_TOOL_NAME,
  description:
    'EG-Desk 단일 진입점 도구. 첫 호출에서는 action 없이 호출({})해 현재 EG-Desk 상황 요약, 작업 규칙, 사용 가능한 action 목록·args 스키마, 세션 토큰을 받으세요. 이후 호출에서 { action, args, sessionToken } 형태로 Desk/Card/Brief 작업을 실행합니다.',
  inputSchema: Object.freeze({
    type: 'object',
    additionalProperties: false,
    properties: Object.freeze({
      action: Object.freeze({
        type: 'string',
        description:
          '첫 호출에서는 생략하세요(지침·현재 상황·action 스키마·세션 토큰 반환). 이후 호출에서는 지침에 안내된 action 이름을 지정합니다.',
      }),
      args: Object.freeze({
        type: 'object',
        description: '선택한 action의 argsSchema에 맞는 인자 객체.',
      }),
      sessionToken: Object.freeze({
        type: 'string',
        description: '첫 action 없는 호출에서 받은 세션 토큰(action 실행 시 필수).',
      }),
    }),
  }),
})

export const EGDESK_UNIFIED_MCP_TOOLS = Object.freeze([EGDESK_UNIFIED_MCP_TOOL]) // 임시 이름

const JSONRPC = '2.0'
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INVALID_REQUEST = -32600
const DEFAULT_TIMEOUT_MS = 4000
// 임시 이름: 브리지 JSON 응답 본문 상한(egdesk-decision-client.mjs / egdesk-desk-store.mjs 와 동일한 4 MiB)
export const EGDESK_MCP_MAX_RESPONSE_BYTES = 4 * 1024 * 1024 // 임시 이름
const MAX_TRACKED_SESSIONS = 512
// 임시 이름: 첫 호출 지침(`{}`)의 규칙 절 크기 예산. 규칙은 지어내지 않고 문서 원문의 앞부분만 싣는다.
// 1) 정적 상한(BUDGET_BYTES): 문서가 얼마나 늘어도 규칙 절 원문 합계가 이 값을 넘지 않는다(모든 경로 공통).
//    현재 문서의 규칙 절 합계는 약 6.9KB 이고, 8000 은 그 위로 약 15% 여유다(문서가 조금 늘어도 전과 같이 원문 전체가 실린다).
// 2) 한도 맞춤(guidanceOutputLimitTokens): Claude 경로는 도구 출력 한도(CLAUDE_MCP_OUTPUT_LIMIT_TOKENS=10000)를
//    EG-Desk 가 claudeToolResultBound(UTF-8 바이트 상한, JSON 이스케이프 포함)로 직접 강제한다. 그래서 지침 응답 전체를
//    한도의 MARGIN 비율 안으로 "실제 응답을 재서" 맞추고, 그 안에서 규칙 원문을 가장 많이 싣는다. 재는 값과 강제하는 값이 같은
//    함수·같은 객체라 오차가 없고(그 함수는 바이트를 토큰으로 세는 보수적 상한이라 실제 토큰은 더 적다), 남기는 2% 는
//    래퍼가 응답에 필드를 조금 더 얹는 경우만 대비한다. 여유를 더 크게 잡으면 규칙 원문이 줄어든다(실험: 5%→약 -750바이트).
// 3) 카드 수와 무관하게 전달되도록, 한도가 있는 경로는 컨텍스트의 카드 목록도 CARDS_BUDGET_BYTES(한 줄 JSON 약 1KB, 카드 약 12장)
//    안으로 맞추고(선택·포커스 카드 우선, 잘렸다고 note 에 밝힘), 응답을 들여쓰기 없는 한 줄 JSON 으로 직렬화한다(같은 내용이 약 18% 작다).
//    규칙을 카드보다 우선하는 까닭: 앱 안 Claude 에는 파일 읽기 도구가 없어 잘린 규칙의 뒷부분을 다시 읽을 길이 없지만,
//    카드 목록은 action 으로 언제든 다시 읽을 수 있다. 실제 문서 기준(카드 제목 평균 길이): 카드 0~10장은 규칙 원문 6.9KB→5.7KB,
//    카드 20장 이상은 12장만 싣고 규칙 약 5.3KB(Figma 절 3.9KB 중 2.3KB, 그 앞쪽에 D1 의 아트보드 색·id·크기 줄이 든다).
export const EGDESK_GUIDANCE_RULES_BUDGET_BYTES = 8000 // 임시 이름: 규칙 절 원문 합계 상한(바이트)
export const EGDESK_GUIDANCE_RULES_SECTION_FLOOR_BYTES = 360 // 임시 이름: 절마다 보장하는 최소 바이트
export const EGDESK_GUIDANCE_OUTPUT_MARGIN = 0.98 // 임시 이름: 한도 대비 목표 비율(2% 여유)
export const EGDESK_GUIDANCE_CARDS_BUDGET_BYTES = 1000 // 임시 이름: 도구 출력 한도가 있는 경로에서 지침 컨텍스트의 카드 목록(보이는 카드+선택 카드)이 쓸 수 있는 최대 바이트(한 줄 JSON 기준, 카드 약 12장)
export const EGDESK_GUIDANCE_RUNS_MAX = 8 // 임시 이름: 같은 경로에서 지침에 싣는 진행 중 작업 목록의 최대 개수
// The Antigravity CLI replaces tool results over 10 KiB with a file URL.
// Keep the token and next action in the same response, even for Korean text.
const ANTIGRAVITY_INLINE_BYTES = 10 * 1024
// 임시 이름: 4) action 목록 줄이기. 규칙·카드를 줄여도 action 목록 자체(도구가 많은 Claude 스레드: 브라우저 도구 16개만으로 약 17.6KB)가
//    한도를 넘으면 지침이 오류로 대체돼 에이전트가 세션 토큰을 못 받는다. 그래서 한도 경로에서만, 전체 목록으로는 규칙이 COMFORT 몫을
//    못 실을 때 action 설명과 argsSchema 의 설명 문구를 줄인다(trim), 그래도 안 되면 argsSchema 를 type·required·enum 뼈대만 남긴다(skeleton).
//    그래도 안 되면 argsSchema 를 빼고 인자 이름만 남긴다(names). 도구 16개(브라우저 도구 전부)는 full 17.6KB, trim 12.4KB, skeleton 9.6KB, names 약 3KB 다.
//    action 을 실행할 때의 검증과 INVALID_ARGS 오류는 항상 전체 argsSchema 를 쓰므로(오류 응답이 그 action 의 전체 argsSchema 를 돌려준다)
//    줄인 목록으로 호출이 막히지 않고, 틀리면 바로 전체 스키마를 받는다. 한도가 없는 경로(stdio 등)는 desk_* 와 카드 action 을 전체로 싣고,
//    걷어 내는 중인 옛 브리프만 이름과 인자 이름으로 줄인다(guidanceActionList).
export const EGDESK_GUIDANCE_ACTIONS_LEVELS = Object.freeze(['full', 'trim', 'skeleton', 'names']) // 임시 이름
export const EGDESK_GUIDANCE_ACTION_DESCRIPTION_MAX_CHARS = Object.freeze({ trim: 200, skeleton: 100, names: 80, required: 0 }) // 임시 이름
export const EGDESK_GUIDANCE_RULES_COMFORT_BYTES = 5000 // 임시 이름: 이 아래로 규칙을 깎아야 하면 먼저 action 목록을 줄인다(규칙 뒷부분은 다시 읽을 길이 없고 action 스키마는 오류로 다시 받는다)

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(HERE, '..')

const DOC_RULE_SOURCES = Object.freeze([ // 임시 이름
  Object.freeze({
    id: 'desk-briefing-skill',
    relPath: 'docs/skills/egdesk-desk-briefing/SKILL.md',
    absPath: path.resolve(APP_ROOT, 'docs', 'skills', 'egdesk-desk-briefing', 'SKILL.md'),
  }),
  Object.freeze({
    id: 'briefing-principle-design',
    relPath: 'docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md',
    absPath: path.resolve(APP_ROOT, 'docs', 'design', 'EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md'),
  }),
  Object.freeze({
    id: 'visual-brief-skill',
    relPath: 'docs/skills/egdesk-visual-brief/SKILL.md',
    absPath: path.resolve(APP_ROOT, 'docs', 'skills', 'egdesk-visual-brief', 'SKILL.md'),
  }),
])

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const jsonRpcId = value =>
  (typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value) ? value : undefined

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

const KO_GUIDANCE_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키']
const KO_GUIDANCE_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|')
const KO_GUIDANCE_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_GUIDANCE_COUNT_UNIT})?)(?:${[...new Set(KO_GUIDANCE_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:redacted|REDACTED|token|key|url|email|phone|account)\\])\\S+`,
  'gi',
)
const EXTRA_GUIDANCE_SECRET_PATTERNS = [
  /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi,
  /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi,
  KO_GUIDANCE_SECRET_RE,
]

export function sanitizeGuidanceText(raw, maxLen = 200) { // 임시 이름
  if (typeof raw !== 'string') return ''
  let s = raw.toWellFormed()
  try {
    s = redactLocalPathsInSnippet(s)
    const redacted = redactSensitiveText(s, {
      placeholder: '[redacted]',
      includePrivateKeys: true,
      includeKeyValues: true,
      includePii: true,
      preserveBearerPrefix: false,
    })
    s = typeof redacted === 'string' ? redacted : (typeof redacted?.text === 'string' ? redacted.text : s)
  } catch {}
  for (const re of EXTRA_GUIDANCE_SECRET_PATTERNS) {
    s = s.replace(re, '[redacted]')
  }
  const cleaned = s
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(SENSITIVE_EMAIL_RE, '[email]')
    .replace(/\s+/g, ' ')
    .trim()
    .toWellFormed()
  const clipped = cleaned.slice(0, maxLen)
  return clipped.isWellFormed() ? clipped : clipped.slice(0, -1)
}
const sanitizeText = sanitizeGuidanceText

// 임시 이름: 절 원문이 문서의 몇 번째 줄(1부터)인지 기억해 두는 내부 표. JSON 출력에는 나오지 않는다.
const RULE_SECTION_RANGES = new WeakMap()

function extractMarkdownSectionWithRange(markdown, headingPrefix) {
  if (typeof markdown !== 'string' || !markdown) return null
  const lines = markdown.split(/\r?\n/)
  const levelMatch = /^(#{1,6})\s/.exec(headingPrefix)
  const level = levelMatch ? levelMatch[1].length : 2
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith(headingPrefix)) {
      start = i
      break
    }
  }
  if (start === -1) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#{1,6})\s/.exec(lines[i].trim())
    if (m && m[1].length <= level) {
      end = i
      break
    }
  }
  const text = lines.slice(start, end).join('\n').trim()
  let last = end - 1
  while (last > start && !lines[last].trim()) last--
  return { text, startLine: start + 1, endLine: last + 1 }
}

function extractFirstBlockquoteWithRange(markdown) {
  if (typeof markdown !== 'string' || !markdown) return null
  const lines = markdown.split(/\r?\n/)
  const out = []
  let first = -1
  let last = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith('>')) {
      if (first === -1) first = i
      last = i
      out.push(lines[i].trim().replace(/^>\s?/, ''))
    } else if (first !== -1) {
      break
    }
  }
  return first === -1 ? null : { text: out.join(' ').trim(), startLine: first + 1, endLine: last + 1 }
}

/**
 * Load EG-Desk working rules directly from existing repository SKILL.md and design docs.
 * Never invents rules; reports any unreadable source explicitly.
 */
export function loadEgdeskWorkingRules({ readFile = readFileSync } = {}) { // 임시 이름
  const docs = {}
  const unreadableSources = []
  const sources = []

  for (const src of DOC_RULE_SOURCES) {
    try {
      docs[src.id] = readFile(src.absPath, 'utf8')
      sources.push(src.relPath)
    } catch {
      docs[src.id] = ''
      unreadableSources.push(src.relPath)
    }
  }

  const sections = []
  const deskSkill = docs['desk-briefing-skill']
  const designDoc = docs['briefing-principle-design']
  const visualBriefSkill = docs['visual-brief-skill']

  const pushSection = (source, title, found) => {
    if (!found?.text) return
    const section = { source, title, text: found.text }
    RULE_SECTION_RANGES.set(section, { startLine: found.startLine, endLine: found.endLine })
    sections.push(section)
  }

  pushSection(
    'docs/skills/egdesk-desk-briefing/SKILL.md',
    '3-Question Self-Gate',
    extractMarkdownSectionWithRange(deskSkill, '## 3-Question Self-Gate'),
  )
  pushSection(
    'docs/skills/egdesk-desk-briefing/SKILL.md',
    'Figma-Style Spatial Design Principles',
    extractMarkdownSectionWithRange(deskSkill, '## Figma-Style Spatial Design Principles'),
  )
  pushSection(
    'docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md',
    '브리핑 원리 5계명',
    extractMarkdownSectionWithRange(designDoc, '### 브리핑 원리 5계명'),
  )
  pushSection(
    'docs/skills/egdesk-visual-brief/SKILL.md',
    'Visual Brief Sunset Notice',
    extractFirstBlockquoteWithRange(visualBriefSkill),
  )

  sections.push({
    source: 'helper/antigravity-card-mcp-server.mjs',
    title: 'Read-Only Card Tools Boundary',
    text: 'egdesk_list_cards and egdesk_read_card are strictly read-only: they never click, type, navigate, or modify any card.',
  })

  return {
    sources,
    ...(unreadableSources.length > 0 ? { unreadableSources } : {}),
    sections,
  }
}

const utf8Bytes = text => Buffer.byteLength(text, 'utf8')

// 임시 이름: 원문 앞부분을 바이트 예산 안에서 줄 단위로 싣는다. 한 줄도 못 들어가면 첫 줄을 코드포인트 단위로 자른다.
// 반환 text 는 원문 앞부분 + 잘림 표시 한 줄이며 전체가 budgetBytes 이하다(표시 줄만으로 넘치는 극단적 예산은 예외).
function truncateRuleText(text, budgetBytes, describe) {
  const lines = text.split('\n')
  const totalBytes = utf8Bytes(text)
  const build = (shownText, shownLines, partialFirstLine = false) => {
    const shownBytes = utf8Bytes(shownText)
    const marker = describe({ shownLines, totalLines: lines.length, shownBytes, totalBytes, partialFirstLine })
    return { shownBytes, shownLines, text: shownText ? `${shownText}\n${marker}` : marker }
  }
  // 줄 수 n 이 클수록 커지므로 이진 탐색(문서가 아주 길어도 빠르게). 잘림 표시 줄의 자릿수 변화는 build 가 매번 다시 잰다.
  let loLines = 1
  let hiLines = lines.length - 1
  let bestLines = null
  while (loLines <= hiLines) {
    const mid = (loLines + hiLines) >> 1
    const candidate = build(lines.slice(0, mid).join('\n'), mid)
    if (utf8Bytes(candidate.text) <= budgetBytes) {
      bestLines = candidate
      loLines = mid + 1
    } else {
      hiLines = mid - 1
    }
  }
  if (bestLines) return bestLines
  // 첫 줄조차 못 담으면 첫 줄의 앞부분을 코드포인트 단위로 이진 탐색한다(UTF-8 한 글자를 반으로 자르지 않는다).
  const codePoints = Array.from(lines[0])
  let lo = 0
  let hi = codePoints.length
  let best = build('', 0, true)
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const candidate = build(codePoints.slice(0, mid).join(''), 0, true)
    if (utf8Bytes(candidate.text) <= budgetBytes) {
      best = candidate
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

// 임시 이름: 잘린 절의 나머지를 읽는 방법 안내(절 목록 위쪽 rules.readFullHow 에 한 번만 실린다).
// - 나머지 원문은 저장소 문서에 있으므로 파일 읽기 도구가 있으면 readFull 행 범위를 읽으면 된다.
// - egdesk_read_source 는 "이 대화에 연결된 소스(snapshotId)"만 읽는다(helper/egdesk-context-runtime.mjs 의 도구 설명).
//   저장소 문서는 기본으로 연결된 소스가 아니므로, 그 도구가 실제로 이 도구의 action 일 때만, 문서가 연결돼 있을 때 쓸 수 있다고
//   사실대로 적는다(기본으로 읽힌다고 안내하지 않는다).
export function buildGuidanceReadFullHow({ readSourceAction = null } = {}) { // 임시 이름
  const name = typeof readSourceAction?.action === 'string' ? readSourceAction.action : null
  const hasRange = Boolean(name) && plainObject(readSourceAction?.argsSchema?.properties) && Object.hasOwn(readSourceAction.argsSchema.properties, 'range')
  const viaSource = name
    ? ` ${name}(args 는 actions 의 argsSchema)은 이 대화에 연결된 소스만 읽으므로, 이 문서가 연결된 소스일 때만 같은 행 범위${hasRange ? '(range)' : ''}를 읽을 수 있습니다.`
    : ''
  return `잘린 절(truncated: true)의 전체 원문: readFull.file(apps/firefox-ui-demo 기준)의 startLine-endLine 행. 파일 읽기 도구가 있으면 그 행을 읽으세요.${viaSource} 읽을 방법이 없으면 잘린 뒷부분은 이 응답에 없습니다.`
}

/**
 * 임시 이름: 첫 호출 지침에 싣기 위해 규칙 절을 예산 안으로 맞춘다.
 * - 합계가 예산 이하면 입력 그대로(원문 전체, 추가 필드 없음)를 돌려준다.
 * - 넘으면 작은 절은 온전히 두고 큰 절부터 같은 몫으로 줄이며(물 채우기), 줄인 절은 원문 앞부분 +
 *   잘림 표시 줄을 담고 `truncated`/`readFull`(원문 파일과 행 범위)을 붙인다. 규칙을 새로 쓰지 않는다.
 */
export function fitEgdeskWorkingRulesToBudget(rules, {
  budgetBytes = EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
  floorBytes = EGDESK_GUIDANCE_RULES_SECTION_FLOOR_BYTES,
  readFullHow = buildGuidanceReadFullHow(),
} = {}) { // 임시 이름
  const sections = Array.isArray(rules?.sections) ? rules.sections : []
  const sizes = sections.map(section => utf8Bytes(section.text))
  const total = sizes.reduce((sum, size) => sum + size, 0)
  if (total <= budgetBytes) return rules

  // 물 채우기: 작은 절부터 온전히 배정하고 남은 예산을 큰 절들이 똑같이 나눠 갖는다.
  const order = sizes.map((size, index) => index).sort((a, b) => sizes[a] - sizes[b])
  const allowed = new Array(sections.length).fill(0)
  let remaining = Math.max(0, Math.floor(budgetBytes))
  order.forEach((index, rank) => {
    const share = Math.floor(remaining / (order.length - rank))
    allowed[index] = Math.min(sizes[index], Math.max(share, floorBytes))
    remaining = Math.max(0, remaining - allowed[index])
  })

  let anyTruncated = false
  const fitted = sections.map((section, index) => {
    if (sizes[index] <= allowed[index]) return section
    anyTruncated = true
    const range = RULE_SECTION_RANGES.get(section)
    const file = section.source
    const where = `${file}${range ? ` ${range.startLine}-${range.endLine}행` : ''}`
    const cut = truncateRuleText(section.text, allowed[index], ({ shownLines, totalLines, totalBytes, partialFirstLine }) =>
      `[잘림: 원문 ${totalLines}줄(${totalBytes}바이트) 중 ${partialFirstLine ? '첫 줄 앞부분' : `앞 ${shownLines}줄`}만 실음. 전체: ${where}]`)
    return {
      ...section,
      text: cut.text,
      truncated: true,
      readFull: { file, ...(range ? { startLine: range.startLine, endLine: range.endLine } : {}) },
    }
  })
  if (!anyTruncated) return rules
  return { ...rules, truncated: true, readFullHow, sections: fitted }
}

// 규칙 원문을 한 줄도 못 실을 때: 절마다 제목과 원문이 있는 자리만 남긴다.
function guidanceRulesAsTitles(rules, readFullHow) {
  const sections = Array.isArray(rules?.sections) ? rules.sections : []
  return { truncated: true, readFullHow, sections: sections.map(section => {
    const range = RULE_SECTION_RANGES.get(section)
    return { title: section.title, truncated: true, readFull: { file: section.source, ...(range ? { startLine: range.startLine, endLine: range.endLine } : {}) } }
  }) }
}

/**
 * 임시 이름: 응답 전체의 크기(measure)가 targetBytes 이하가 되는 가장 큰 규칙 예산을 찾는다(순수 함수).
 * 예산을 올리면 응답은 대체로 커지므로 이진 탐색한다. 돌려주는 budget 은 항상 measure 로 직접 확인한 값이다.
 * - maxBudget 에서 이미 들어가면 그 값(규칙 줄이기 없음).
 * - 예산 0(절마다 최소 몫만)에서도 못 들면 fits: false (원인이 규칙이 아니므로 호출 쪽이 규칙을 깎지 않는다).
 */
export function findLargestFeasibleBudget({ measure, maxBudget, targetBytes }) { // 임시 이름
  if (measure(maxBudget) <= targetBytes) return { budget: maxBudget, fits: true }
  if (measure(0) > targetBytes) return { budget: null, fits: false }
  let lo = 0 // 확인된 들어가는 예산
  let hi = maxBudget // 확인된 안 들어가는 예산
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (measure(mid) <= targetBytes) lo = mid
    else hi = mid
  }
  return { budget: lo, fits: true }
}

// 임시 이름: 스키마의 설명 문구 키(속성 이름 맵 `properties` 안의 이름은 키워드가 아니라 건드리지 않는다)
const GUIDANCE_SCHEMA_PROSE_KEYS = new Set(['description', 'title', 'examples', 'example', 'default', '$comment'])
const clipChars = (text, max) => {
  const chars = Array.from(typeof text === 'string' ? text : '')
  return chars.length <= max ? chars.join('') : `${chars.slice(0, Math.max(0, max - 1)).join('').trimEnd()}…`
}

/** 임시 이름: argsSchema 에서 설명 문구(description/title/examples/default)만 뺀다. type·required·enum·범위 같은 검증 키워드는 그대로 둔다. */
export function trimSchemaProse(schema) {
  if (Array.isArray(schema)) return schema.map(trimSchemaProse)
  if (!plainObject(schema)) return schema
  const out = {}
  for (const [key, value] of Object.entries(schema)) {
    if (GUIDANCE_SCHEMA_PROSE_KEYS.has(key)) continue
    out[key] = key === 'properties' && plainObject(value)
      ? Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, trimSchemaProse(sub)]))
      : trimSchemaProse(value)
  }
  return out
}

/** 임시 이름: argsSchema 를 type·enum·required·properties(이름과 type)·items 뼈대로 줄인다(깊이 2 아래는 이름만). */
export function skeletonSchema(schema, depth = 0) {
  if (!plainObject(schema)) return schema
  const out = {}
  if (Object.hasOwn(schema, 'type')) out.type = schema.type
  if (Array.isArray(schema.enum)) out.enum = schema.enum
  if (Array.isArray(schema.required)) out.required = schema.required
  if (plainObject(schema.properties)) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([name, sub]) => [name, depth >= 2 ? {} : skeletonSchema(sub, depth + 1)]))
  }
  if (plainObject(schema.items)) out.items = depth >= 2 ? {} : skeletonSchema(schema.items, depth + 1)
  return out
}

/**
 * 임시 이름: 지침 응답에 실을 action 목록의 줄인 표현. level 'full' 은 목록 그대로(같은 객체).
 * 실행 때의 검증과 INVALID_ARGS 오류는 이 목록이 아니라 원래 항목(전체 argsSchema)을 쓴다.
 */
export function compactActionsForGuidance(list, level) {
  if (level === 'full' || !Array.isArray(list)) return list
  const maxChars = EGDESK_GUIDANCE_ACTION_DESCRIPTION_MAX_CHARS[level]
  if (!Number.isSafeInteger(maxChars)) return list
  if (level === 'names' || level === 'required') {
    return list.map(entry => {
      const required = Array.isArray(entry.argsSchema?.required) ? entry.argsSchema.required.filter(name => typeof name === 'string') : []
      if (level === 'required') return { action: entry.action, required }
      const optional = plainObject(entry.argsSchema?.properties) ? Object.keys(entry.argsSchema.properties).filter(name => !required.includes(name)) : []
      return {
        action: entry.action,
        group: entry.group,
        ...(entry.legacy ? { legacy: true } : {}),
        description: clipChars(entry.description, maxChars),
        required,
        optional,
      }
    })
  }
  return list.map(entry => ({
    action: entry.action,
    group: entry.group,
    ...(entry.legacy ? { legacy: true } : {}),
    description: clipChars(entry.description, maxChars),
    argsSchema: level === 'trim' ? trimSchemaProse(entry.argsSchema) : skeletonSchema(entry.argsSchema),
    ...(entry.annotations ? { annotations: entry.annotations } : {}),
  }))
}

/**
 * 도구 출력 한도가 없는 경로의 첫 안내 목록. 걷어 내는 중인 옛 브리프는 이름과 인자 이름만 싣는다.
 * 새 일에는 쓰지 않는데도 목록의 절반을 차지해, 책상을 보려는 AI가 첫 답을 파일로 받아 나눠 읽어야 했다.
 */
export function guidanceActionList(list) {
  const actions = list.map(entry => (entry.legacy ? compactActionsForGuidance([entry], 'names')[0] : entry))
  return actions.some(entry => entry.legacy) ? { actionsView: actions,
    actionsNote: 'legacy: true인 action은 걷어 내는 중인 옛 브리프라 짧은 설명과 인자 이름만(required: 필수, optional: 선택) 실었습니다. 새 일에는 desk_* action을 쓰세요. 필수 인자를 빼고 부르면 실행되지 않고 INVALID_ARGS 오류가 그 action의 전체 argsSchema를 돌려줍니다.' } : {}
}

/** 임시 이름: 줄인 action 목록이라는 사실과 전체 argsSchema 를 받는 방법을 알리는 안내 문장(full 이면 null). */
export function buildGuidanceActionsNote(level) {
  if (level === 'full' || !Number.isSafeInteger(EGDESK_GUIDANCE_ACTION_DESCRIPTION_MAX_CHARS[level])) return null
  const max = EGDESK_GUIDANCE_ACTION_DESCRIPTION_MAX_CHARS[level]
  if (level === 'required') {
    return '도구 목록이 길어 action 이름과 필수 인자 이름만(required) 실었습니다. 필수 인자가 있는 action 은 args 를 {} 로 호출하면 실행되지 않고 INVALID_ARGS 오류가 그 action 의 전체 argsSchema 를 돌려줍니다.'
  }
  if (level === 'names') {
    return `도구 목록이 길어 action 설명은 ${max}자까지, argsSchema 대신 인자 이름만(required: 필수, optional: 선택) 실었습니다. 필수 인자가 있는 action 은 args 를 {} 로 호출하면 실행되지 않고 INVALID_ARGS 오류가 그 action 의 전체 argsSchema 를 돌려줍니다.`
  }
  const what = level === 'trim'
    ? `action 설명은 ${max}자까지, argsSchema 는 설명 문구를 뺀 형태로`
    : `action 설명은 ${max}자까지, argsSchema 는 type·required·enum·속성 이름만 남긴 뼈대로`
  return `도구 목록이 길어 ${what} 실었습니다. args 가 맞지 않으면 INVALID_ARGS 오류가 그 action 의 전체 argsSchema 를 돌려줍니다.`
}

/**
 * 임시 이름: 도구 출력 한도가 있는 경로에서 지침 컨텍스트의 길어질 수 있는 목록(카드·진행 중 작업)을 예산 안으로 맞춘다.
 * - 카드 목록(visibleCards + selectedCards)이 cardsBudgetBytes 이하면 입력 그대로(같은 객체)를 돌려준다.
 * - 넘으면 선택·포커스된 카드를 먼저 두고 나머지는 앞에서부터 예산이 찰 때까지 싣는다(실은 카드의 원래 순서는 유지).
 *   visibleCardsCount 는 읽은 전체 개수 그대로 두고, visibleCardsTruncated/visibleCardsOmitted 와 note 의 안내 문장으로 잘렸음을 밝힌다.
 * - 진행 중 작업 목록은 runsMax 개까지만 싣는다(activeRunsOmitted).
 * 카드 제목은 이미 살균·가림이 끝난 값만 다루므로 여기서 새 내용을 만들지 않는다(자르기만 한다).
 */
export function fitGuidanceContextToBudget(context, {
  cardsBudgetBytes = EGDESK_GUIDANCE_CARDS_BUDGET_BYTES,
  runsMax = EGDESK_GUIDANCE_RUNS_MAX,
  listActionName = null,
} = {}) { // 임시 이름
  if (!plainObject(context)) return context
  const bytesOf = value => utf8Bytes(JSON.stringify(value))
  let next = context

  const visible = Array.isArray(context.visibleCards) ? context.visibleCards : null
  const selected = Array.isArray(context.selectedCards) ? context.selectedCards : []
  if (visible && bytesOf([visible, selected]) > cardsBudgetBytes) {
    const total = Number.isSafeInteger(context.visibleCardsCount) ? Math.max(visible.length, context.visibleCardsCount) : visible.length
    const selectedById = new Map(selected.map(card => [card?.cardId, card]))
    const urgent = card => selectedById.has(card?.cardId) || card?.selected === true || card?.focused === true
    const ordered = [...visible.filter(urgent), ...visible.filter(card => !urgent(card))]
    const kept = new Set()
    let used = 4 // 두 목록의 '[]' 몫
    // A person can select a card and then pan away from it.
    const keptIds = new Set()
    const visibleIds = new Set(visible.map(card => card?.cardId))
    for (const card of selected) {
      if (visibleIds.has(card?.cardId)) continue
      const cost = bytesOf(card) + 1
      if (used + cost > cardsBudgetBytes) break
      used += cost
      keptIds.add(card?.cardId)
    }
    for (const card of ordered) {
      const twin = selectedById.get(card?.cardId)
      const cost = bytesOf(card) + 1 + (twin ? bytesOf(twin) + 1 : 0)
      if (used + cost > cardsBudgetBytes) break
      used += cost
      kept.add(card)
      keptIds.add(card?.cardId)
    }
    const visibleKept = visible.filter(card => kept.has(card))
    const selectedKept = selected.filter(card => keptIds.has(card?.cardId))
    const omitted = total - visibleKept.length
    const shortened = omitted > 0
      ? `카드 목록이 길어 ${total}개 중 ${visibleKept.length}개만 실었습니다(선택·포커스 카드 우선).`
      : `선택한 카드 ${selected.length}개 중 ${selectedKept.length}개만 실었습니다.`
    next = {
      ...next,
      visibleCards: visibleKept,
      selectedCards: selectedKept,
      ...(omitted > 0 ? { visibleCardsTruncated: true, visibleCardsOmitted: omitted } : {}),
      ...(selectedKept.length < selected.length ? { selectedCardsOmitted: selected.length - selectedKept.length } : {}),
      note: `${next.note || ''} ${shortened}${listActionName ? ` 전체 목록은 ${listActionName} action 으로 읽으세요.` : ''}`.trim(),
    }
  }

  const runs = next.ongoingWork?.activeRuns
  if (Array.isArray(runs) && Number.isSafeInteger(runsMax) && runsMax >= 0 && runs.length > runsMax) {
    next = { ...next, ongoingWork: { ...next.ongoingWork, activeRuns: runs.slice(0, runsMax), activeRunsOmitted: runs.length - runsMax } }
  }
  return next
}

/**
 * Build the unified action catalog directly from existing MCP tool definitions
 * without duplicating schemas or handler code.
 */
export function buildUnifiedActionCatalog({ projectDesk = false } = {}) { // 임시 이름
  const entries = []
  const byName = new Map()

  const registerGroup = (tools, group, extra = {}) => {
    for (const tool of tools) {
      if (!tool?.name || byName.has(tool.name)) continue
      const entry = Object.freeze({
        action: tool.name,
        group,
        ...extra,
        description: tool.description || '',
        argsSchema: tool.inputSchema || { type: 'object', properties: {} },
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      })
      entries.push(entry)
      byName.set(tool.name, entry)
    }
  }

  // Primary native Desk canvas tools first, then read-only Card tools, then legacy Brief tools.
  registerGroup(DESK_MCP_TOOLS, 'desk')
  if (projectDesk) {
    entries.push(DESK_LOOK_TOOL)
    byName.set(DESK_LOOK_TOOL.action, DESK_LOOK_TOOL)
  }
  registerGroup(ANTIGRAVITY_CARD_MCP_TOOLS, 'card')
  registerGroup(BRIEF_MCP_TOOLS, 'brief', { legacy: true })

  return {
    list: Object.freeze(entries),
    byName,
  }
}

/**
 * Validate `args` against a JSON Schema subset used by the existing MCP tools.
 * Returns `{ ok: true }` or `{ ok: false, errors: string[] }`.
 */
export function validateArgsAgainstSchema(value, schema, pathLabel = 'args', { skipTopKeys = null } = {}) { // 임시 이름
  const errors = []
  const MAX_SCHEMA_DEPTH = 32
  const UNSAFE_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

  const checkSafeTree = (val, p, depth = 0) => {
    if (depth > MAX_SCHEMA_DEPTH) {
      errors.push(`${p} exceeds maximum nesting depth (${MAX_SCHEMA_DEPTH})`)
      return
    }
    if (!val || typeof val !== 'object') return
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) {
        checkSafeTree(val[i], `${p}[${i}]`, depth + 1)
      }
      return
    }
    for (const key of Object.keys(val)) {
      if (UNSAFE_PROP_KEYS.has(key)) {
        errors.push(`${p}.${key} is not an allowed property`)
        continue
      }
      if (depth === 0 && skipTopKeys && skipTopKeys.has(key)) continue
      checkSafeTree(val[key], `${p}.${key}`, depth + 1)
    }
  }

  checkSafeTree(value, pathLabel, 0)

  const check = (val, sch, p) => {
    if (!plainObject(sch)) return

    if (sch.type === 'object') {
      if (!plainObject(val)) {
        errors.push(`${p} must be a plain object`)
        return
      }
      if (Array.isArray(sch.required)) {
        for (const reqKey of sch.required) {
          if (!Object.hasOwn(val, reqKey) || val[reqKey] === undefined) {
            errors.push(`${p}.${reqKey} is required`)
          }
        }
      }
      const props = plainObject(sch.properties) ? sch.properties : null
      if (sch.additionalProperties === false) {
        for (const key of Object.keys(val)) {
          if (UNSAFE_PROP_KEYS.has(key)) continue
          if (!props || !Object.hasOwn(props, key)) {
            errors.push(`${p}.${key} is not an allowed property`)
          }
        }
      }
      if (props) {
        for (const [key, propSchema] of Object.entries(props)) {
          if (!Object.hasOwn(val, key) || val[key] === undefined) continue
          check(val[key], propSchema, `${p}.${key}`)
        }
      }
      return
    }

    if (sch.type === 'array') {
      if (!Array.isArray(val)) {
        errors.push(`${p} must be an array`)
        return
      }
      if (typeof sch.minItems === 'number' && val.length < sch.minItems) {
        errors.push(`${p} must contain at least ${sch.minItems} item(s)`)
      }
      if (typeof sch.maxItems === 'number' && val.length > sch.maxItems) {
        errors.push(`${p} must contain at most ${sch.maxItems} item(s)`)
      }
      if (plainObject(sch.items)) {
        for (let i = 0; i < val.length; i++) {
          check(val[i], sch.items, `${p}[${i}]`)
        }
      }
      return
    }

    if (sch.type === 'string') {
      if (typeof val !== 'string') {
        errors.push(`${p} must be a string`)
        return
      }
      if (Array.isArray(sch.enum) && !sch.enum.includes(val)) {
        errors.push(`${p} must be one of: ${sch.enum.join(', ')}`)
      }
      return
    }

    if (sch.type === 'integer') {
      if (!Number.isSafeInteger(val)) {
        errors.push(`${p} must be an integer`)
        return
      }
      if (typeof sch.minimum === 'number' && val < sch.minimum) {
        errors.push(`${p} must be >= ${sch.minimum}`)
      }
      if (typeof sch.maximum === 'number' && val > sch.maximum) {
        errors.push(`${p} must be <= ${sch.maximum}`)
      }
      return
    }

    if (sch.type === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        errors.push(`${p} must be a finite number`)
        return
      }
      if (typeof sch.minimum === 'number' && val < sch.minimum) {
        errors.push(`${p} must be >= ${sch.minimum}`)
      }
      if (typeof sch.maximum === 'number' && val > sch.maximum) {
        errors.push(`${p} must be <= ${sch.maximum}`)
      }
      return
    }

    if (sch.type === 'boolean') {
      if (typeof val !== 'boolean') {
        errors.push(`${p} must be a boolean`)
      }
      return
    }

    if (Array.isArray(sch.enum) && !sch.enum.includes(val)) {
      errors.push(`${p} must be one of: ${sch.enum.join(', ')}`)
    }
  }

  check(value, schema, pathLabel)
  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors }
}

// compact: 들여쓰기·줄바꿈 없는 한 줄 JSON. 도구 출력 한도(바이트 상한)가 있는 지침 응답만 쓴다(같은 내용이 약 18% 작다).
function toolOk(payload, { compact = false, format = compact ? JSON.stringify : value => JSON.stringify(value, null, 2) } = {}) {
  return {
    content: [{ type: 'text', text: format(payload) }],
  }
}

/** 긴 값만 항목마다 줄을 바꾼 JSON. 들여쓴 것보다 훨씬 짧으면서, 답을 파일로 받아 줄 단위로 읽는 AI도 나눠 읽을 수 있다. */
export function linedJson(value, depth = 3) {
  const whole = JSON.stringify(value)
  if (depth <= 0 || value === null || typeof value !== 'object' || whole.length <= 300) return whole
  const list = Array.isArray(value)
  const rows = list ? value.map(item => linedJson(item ?? null, depth - 1))
    : Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => `${JSON.stringify(key)}:${linedJson(item, depth - 1)}`)
  return `${list ? '[' : '{'}\n${rows.join(',\n')}\n${list ? ']' : '}'}`
}

function toolError(code, message, extra = {}) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            ok: false,
            error: {
              code,
              message,
              ...extra,
            },
          },
          null,
          2,
        ),
      },
    ],
  }
}

// Refusals the arguments have nothing to do with, or that already say how to write it: the whole schema again would only bury the reason.
const STATE_CODE = /^(?:DESK|ONTOLOGY|PROJECT|BOARD|EGDESK_BRIDGE)_/
const SAID_REASONS = new Set(['invalid-widget', 'invalid-widget-type', 'unsafe-browser-url', 'invalid-file-card', 'invalid-open-card', 'earlier-card-unknown', 'anti-text-dump'])

// A card whose words the Desk does not hand out: say so, and what can be done instead.
const NO_TEXT_NEXT = Object.freeze({
  browser: '책상은 이 페이지의 글을 넘겨주지 않아요. 같은 주소(url)를 당신의 웹 읽기 도구로 여세요. 로그인해야 보이는 페이지면 필요한 부분을 사용자에게 물어보세요.',
  file: '책상은 파일의 내용을 넘겨주지 않아요. 폴더에 있는 파일 이름은 desk_inspect의 files에 있고, 내용은 당신이 그 폴더를 읽을 수 있을 때 직접 읽으세요. 아니면 사용자에게 물어보세요.',
  other: '이 카드에는 책상이 글로 넘겨줄 것이 없어요. 이름과 자리, 누가 왜 놓았는지는 desk_inspect에 있어요.',
})
function sayWhyNoText(result) {
  try {
    const body = JSON.parse(result.content[0].text)
    if (result.isError === true || body.status !== 'metadata_only') return result
    const next = NO_TEXT_NEXT[body.type === 'browser' && !body.url ? 'other' : body.type] || NO_TEXT_NEXT.other
    return { ...result, content: [{ type: 'text', text: JSON.stringify({ ...body, next }, null, 2) }, ...result.content.slice(1)] }
  } catch { return result }
}

function enrichErrorWithSchema(result, actionEntry) {
  if (!result || result.isError !== true || !Array.isArray(result.content) || result.content.length === 0) {
    return result
  }
  const first = result.content[0]
  if (first?.type !== 'text' || typeof first.text !== 'string') return result
  try {
    const parsed = JSON.parse(first.text)
    if (plainObject(parsed) && !Object.hasOwn(parsed, 'argsSchema') && !STATE_CODE.test(parsed.code || '') && !SAID_REASONS.has(parsed.reason)) {
      const enriched = {
        ...parsed,
        action: actionEntry.action,
        argsSchema: actionEntry.argsSchema,
      }
      return {
        ...result,
        content: [{ type: 'text', text: JSON.stringify(enriched, null, 2) }, ...result.content.slice(1)],
      }
    }
  } catch {}
  return result
}

function extractCardSecurityPolicy(raw) {
  const rt = plainObject(raw?.runtimeState) ? raw.runtimeState : null
  const src = plainObject(raw?.sourceRef) ? raw.sourceRef : null
  const ident = plainObject(raw?.browserToolIdentity) ? raw.browserToolIdentity : null
  const cardBrowserIdent = plainObject(raw?.browserIdentity) ? raw.browserIdentity : null
  const rtBrowserIdent = plainObject(rt?.browserIdentity) ? rt.browserIdentity : null
  const privateBrowsing = [
    raw, rt, src, ident, cardBrowserIdent, rtBrowserIdent,
  ].some(isPrivateFlag)
  const userExcluded = raw?.userExcluded === true
    || rt?.userExcluded === true
    || src?.userExcluded === true
  const authRole = raw?.authRole === true
    || raw?.role === 'auth'
    || raw?.codexRole === 'auth'
    || rt?.authRole === true
    || rt?.role === 'auth'
    || rt?.codexRole === 'auth'
  return { privateBrowsing, userExcluded, authRole }
}

function sanitizePublicCardHost(rawHost, policy = null) {
  if (typeof rawHost !== 'string') return { host: null, opaque: false }
  const trimmed = rawHost.trim()
  if (!trimmed) return { host: null, opaque: false }
  if (isAuthOpaqueOrInvalidHost(rawHost)) return { host: null, opaque: true }
  let parsed
  try {
    parsed = new URL(`https://${trimmed.normalize('NFKC')}/`)
  } catch {
    return { host: null, opaque: true }
  }
  if (isOpaqueCardUrl(parsed.href, policy)) {
    return { host: null, opaque: true }
  }
  return { host: sanitizeText(parsed.host.toLowerCase(), 120) || null, opaque: false }
}

function isOpaqueCardEntry(raw, kindHint = '') {
  if (!plainObject(raw)) return false
  // R6-8: 스냅샷·브리지와 동일한 공용 fail-closed 판정을 직접 재사용해 드리프트를 없앤다.
  if (isPrivateOrOpaqueCanvasEntry(raw)) return true
  const policy = extractCardSecurityPolicy(raw)
  if (raw.opaque === true || policy.privateBrowsing || policy.userExcluded || policy.authRole) {
    return true
  }
  const kind = normalizeTokenText(raw.kind || raw.type || kindHint || '')
  const isBrowser = kind === 'browser'
  const isExplicitNonBrowser = Boolean(raw.kind || raw.type || kindHint)
    && (!raw.kind || isNonBrowserCardKind(raw.kind))
    && (!raw.type || isNonBrowserCardKind(raw.type))
    && (!kindHint || isNonBrowserCardKind(kindHint))
  const rt = plainObject(raw.runtimeState) ? raw.runtimeState : null
  const src = plainObject(raw.sourceRef) ? raw.sourceRef : null
  const urlCandidates = [
    raw.url,
    raw.uri,
    raw.href,
    raw.lastObservedUrl,
    rt?.uri,
    rt?.url,
    rt?.href,
    src?.uri,
    src?.url,
    src?.href,
  ]
  for (const candidate of urlCandidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue
    if (isExplicitNonBrowser && isSafeNonBrowserUri(candidate)) continue
    if (isAuthOpaqueOrInvalidUrl(candidate)) return true
    if (isBrowser) {
      if (isBlockedLiveCardUrl(candidate, policy)) return true
    } else if (/^https?:\/\//i.test(candidate.trim())) {
      if (isOpaqueCardUrl(candidate, policy)) return true
    }
  }
  if (typeof raw.host === 'string' && raw.host.trim()) {
    const checked = sanitizePublicCardHost(raw.host, policy)
    if (checked.opaque) return true
  }
  return false
}

async function readBoundedResponseText(response, { maxBytes = EGDESK_MCP_MAX_RESPONSE_BYTES, signal = null } = {}) {
  const byteCap = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : EGDESK_MCP_MAX_RESPONSE_BYTES
  const body = response?.body
  if (typeof body?.getReader !== 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > byteCap) {
      return { ok: false, tooLarge: true, text: '' }
    }
    return { ok: true, tooLarge: false, text }
  }

  // Stream chunks and bound actual decoded bytes (same pattern as egdesk-decision-client.mjs).
  const reader = body.getReader()
  let cancelled = false
  let complete = false
  const cancel = () => {
    if (cancelled) return
    cancelled = true
    try { void reader.cancel().catch(() => {}) } catch {}
  }
  let bytes = new Uint8Array(0)
  let size = 0
  signal?.addEventListener?.('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted?.()
    for (;;) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted?.()
      if (done) { complete = true; break }
      if (!(value instanceof Uint8Array)) continue
      const nextSize = size + value.byteLength
      if (nextSize > byteCap) {
        return { ok: false, tooLarge: true, text: '' }
      }
      if (nextSize > bytes.length) {
        const next = new Uint8Array(Math.min(byteCap, Math.max(8192, bytes.length * 2, nextSize)))
        next.set(bytes.subarray(0, size))
        bytes = next
      }
      bytes.set(value, size)
      size = nextSize
    }
  } finally {
    signal?.removeEventListener?.('abort', cancel)
    if (!complete) cancel()
    reader.releaseLock()
  }

  try {
    return {
      ok: true,
      tooLarge: false,
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)),
    }
  } catch {
    return { ok: false, tooLarge: false, invalidEncoding: true, text: '' }
  }
}

async function fetchBridgeJson({
  origin,
  pathname,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = EGDESK_MCP_MAX_RESPONSE_BYTES,
  signal = null,
  headers = {},
}) {
  const url = `${origin}${pathname}`
  const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_TIMEOUT_MS
  const signals = [AbortSignal.timeout(safeTimeoutMs)]
  if (signal) signals.push(signal)
  const combined = signals.length === 1 ? signals[0] : AbortSignal.any(signals)

  let response
  try {
    // Match existing local helper bridge calls (egdesk-brief-mcp-core.mjs / guardBridgeRequest):
    // local Node CLI helpers omit browser-only Origin and Sec-Fetch-Site headers.
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: combined,
    })
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    return {
      ok: false,
      networkError: true,
      code: timedOut ? 'EGDESK_BRIDGE_TIMEOUT' : 'EGDESK_BRIDGE_UNREACHABLE',
      message: timedOut
        ? `Timed out reaching EG-Desk bridge at ${origin} after ${timeoutMs}ms.`
        : `Could not connect to EG-Desk bridge at ${origin}.`,
    }
  }

  let bodyRead
  try {
    bodyRead = await readBoundedResponseText(response, { maxBytes: maxResponseBytes, signal: combined })
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    return {
      ok: false,
      networkError: true,
      code: timedOut ? 'EGDESK_BRIDGE_TIMEOUT' : 'EGDESK_BRIDGE_UNREACHABLE',
      message: timedOut
        ? `Timed out reading EG-Desk bridge response at ${origin} after ${timeoutMs}ms.`
        : `Failed reading EG-Desk bridge response at ${origin}.`,
    }
  }

  if (bodyRead.tooLarge) {
    return {
      ok: false,
      status: response.status,
      code: 'EGDESK_BRIDGE_RESPONSE_TOO_LARGE',
      message: `EG-Desk bridge response from ${pathname} exceeded ${maxResponseBytes} bytes.`,
      data: null,
    }
  }

  if (bodyRead.invalidEncoding) {
    return {
      ok: false,
      status: response.status,
      code: 'EGDESK_BRIDGE_INVALID_ENCODING', // 임시 이름
      message: `EG-Desk bridge response from ${pathname} contained invalid UTF-8 bytes.`,
      data: null,
    }
  }

  let data = null
  const text = bodyRead.text
  if (text && text.trim()) {
    try { data = JSON.parse(text) } catch {
      if (response.ok) {
        return {
          ok: false,
          status: response.status,
          code: 'EGDESK_BRIDGE_INVALID_JSON', // 임시 이름
          message: `EG-Desk bridge response from ${pathname} was not valid JSON.`,
          data: null,
        }
      }
      data = null
    }
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      code: extractErrorCode(data) || `HTTP_${response.status}`,
      message: extractErrorText(data?.error) || `EG-Desk bridge returned HTTP ${response.status}`,
      data,
    }
  }
  if (!plainObject(data)) {
    return {
      ok: false,
      status: response.status,
      code: 'EGDESK_BRIDGE_INVALID_JSON', // 임시 이름
      message: `EG-Desk bridge response from ${pathname} was not a valid JSON object.`,
      data: null,
    }
  }
  return { ok: true, status: response.status, data }
}

// 가림(opaque) 카드 id 를 출처별 카드 목록에서 모은다. 지침 컨텍스트(summarizeBridgeContext)와 기존 도구 응답 가림(EGDESK_LEGACY_TOOL_REDACT)이 같이 쓴다.
function collectOpaqueCardIds({ inspectCards = null, screenWindows = null, briefCards = null, deskCards = null } = {}) {
  const entries = [inspectCards, screenWindows, briefCards, deskCards].filter(Array.isArray).flat().filter(plainObject)
  const dropped = collectTransitiveDroppedCanvasIds(entries, { isDroppedEntry: item => isOpaqueCardEntry(item) })
  return new Set([...dropped].map(id => id === null ? null : sanitizeText(id, 160)))
}

// 임시 이름: 지침 컨텍스트의 "방 범위" 단일 판정(R2-B1). 지침에 싣는 카드 목록·선택 카드에서, 다른 보드 소속이 확인된 카드는 뺀다.
// 데스크 상태(/v1/desk/current)는 모든 보드의 카드를 담는다. 보드 식별 규칙은 Antigravity 카드 읽기 도구와 같다
// (resolveCardBoardIdentifiers: 카드 자신의 boardId·board·sourceRef·projection 소속). 소속 표시가 아예 없는 카드는 어느 보드의
// 것으로도 확인되지 않으므로 기존처럼 싣는다. 가림(opaque) 판정은 범위와 무관하게 모든 출처에서 합친다(아래 opaqueCardIds).
function createGuidanceRoomScope({ rawBoard, deskState }) {
  const seeds = new Set()
  for (const value of [rawBoard?.id, rawBoard?.title]) {
    if (typeof value === 'string' && value.trim()) seeds.add(value.trim())
  }
  // 보고서가 보드 이름(제목)만 알려 주면 카드의 boardId 와 견줄 수 없으므로, 그때만 데스크 상태의 활성 보드 식별자를 더한다
  // (activeBoardId·활성 projection 외에, 보드를 고르는 쪽이 쓰는 agenda.id·desk.activeAgendaId 도 같은 보드를 가리킨다).
  if (!(typeof rawBoard?.id === 'string' && rawBoard.id.trim()) && plainObject(deskState)) {
    for (const value of activeDeskBoardIdentifiers(deskState)) seeds.add(value)
    for (const value of [deskState.agenda?.id, deskState.desk?.activeAgendaId]) {
      if (typeof value === 'string' && value.trim()) seeds.add(value.trim())
    }
  }
  const names = seeds.size > 0 ? expandBoardIdentifiers(deskState, seeds) : seeds
  const hasAny = values => {
    for (const value of values) if (names.has(value)) return true
    return false
  }
  let droppedForUnknownRoom = 0
  // 같은 id 의 데스크 상태 기록은 카드가 어느 보드 것인지의 기준이다: 중복 기록도 덮어쓰지 않고 모두 보관한다(R6-9).
  const deskCardsById = new Map()
  // 임시 이름 (Lane ONGOINGROOM): deskCardIdByThreadId -> 중복 스레드 덮어쓰기 방지용 Set 맵
  const deskCardIdsByThreadId = new Map()
  if (Array.isArray(deskState?.cards)) {
    for (const record of deskState.cards) {
      if (!plainObject(record)) continue
      const aliasRes = collectRefAliases(record)
      if (aliasRes.ids.length === 0) continue
      for (const recordId of aliasRes.ids) {
        const list = deskCardsById.get(recordId) || []
        list.push(record)
        deskCardsById.set(recordId, list)
      }
      for (const tid of [
        record.clientThreadId,
        record.clientBindingId,
        record.threadId,
        record.conversationId,
        record.runtimeState?.clientThreadId,
        record.runtimeState?.clientBindingId,
        record.runtimeState?.threadId,
        record.runtimeState?.conversationId,
        record.runtimeState?.threadBinding?.clientThreadId,
        record.runtimeState?.threadBinding?.threadId,
      ]) {
        const key = normalizeRefIdCanonical(tid, 160)
        if (key) {
          const set = deskCardIdsByThreadId.get(key) || new Set()
          for (const rid of aliasRes.ids) set.add(rid)
          deskCardIdsByThreadId.set(key, set)
        }
      }
    }
  }
  // 임시 이름 (Lane ONGOINGROOM): collectBoardHint
  const collectBoardHint = (value, out) => {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) out.push(trimmed)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) collectBoardHint(item, out)
    }
  }
  // 임시 이름 (Lane ONGOINGROOM): extraBoardHints
  const extraBoardHints = rawItem => {
    if (!plainObject(rawItem)) return null
    const hints = []
    if (plainObject(rawItem.board)) {
      collectBoardHint(rawItem.board.id, hints)
      collectBoardHint(rawItem.board.title, hints)
    }
    collectBoardHint(rawItem.agendaId, hints)
    collectBoardHint(rawItem.placeBoardId, hints)
    collectBoardHint(rawItem.roomBoardId, hints)
    collectBoardHint(rawItem.boardTitle, hints)
    if (typeof rawItem.roomScope === 'string' && rawItem.roomScope.trim() && rawItem.roomScope.trim() !== 'active') {
      hints.push(rawItem.roomScope.trim())
    } else if (plainObject(rawItem.roomScope)) {
      collectBoardHint(rawItem.roomScope.boardId, hints)
      collectBoardHint(rawItem.roomScope.board, hints)
      collectBoardHint(rawItem.roomScope.boardIds, hints)
      collectBoardHint(rawItem.roomScope.allowedBoardIds, hints)
      collectBoardHint(rawItem.roomScope.boards, hints)
    }
    collectBoardHint(rawItem.project?.boardId, hints)
    collectBoardHint(rawItem.projectScope?.boardId, hints)
    collectBoardHint(rawItem.binding?.boardId, hints)
    return hints.length > 0 ? hints : null
  }
  // 임시 이름 (Lane ONGOINGROOM): resolveWorkCardId
  const resolveWorkCardId = rawItem => {
    if (!plainObject(rawItem)) return null
    for (const cid of [rawItem.cardId, rawItem.targetCardId]) {
      const norm = normalizeRefIdCanonical(cid, 160)
      if (norm) return norm
    }
    for (const tid of [rawItem.clientThreadId, rawItem.clientBindingId, rawItem.threadId, rawItem.conversationId, rawItem.id]) {
      const key = normalizeRefIdCanonical(tid, 160)
      const ids = key ? deskCardIdsByThreadId.get(key) : null
      if (ids && ids.size > 0) {
        return ids.values().next().value
      }
    }
    return null
  }
  const scope = {
    known: names.size > 0,
    // 지금 보드를 몰라 같은 보드인지 확인할 수 없어서 뺀 항목 수(0보다 크면 unavailable 에 사실대로 알린다).
    droppedForUnknownRoom: () => droppedForUnknownRoom,
    resolveWorkCardId,
    // 보고서(inspect·brief context·screen snapshot)가 말하는 보드가 지금 보드와 같은지: 'yes' | 'no' | 'unknown'(보드 표시 없음).
    reportVerdict(reportBoard) {
      const given = typeof reportBoard === 'string' ? [reportBoard] : (plainObject(reportBoard) ? [reportBoard.id, reportBoard.title] : [])
      const stated = given.filter(value => typeof value === 'string' && value.trim())
      if (stated.length === 0 || names.size === 0) return 'unknown'
      // 카드 쪽 식별자와 같은 정규화(expandBoardIdentifiers)를 거쳐 견준다.
      return hasAny(expandBoardIdentifiers(deskState, new Set(stated))) ? 'yes' : 'no'
    },
    // 항목 하나를 지침에 싣는가. 항목 자신의 보드 표시가 있으면 그것이 판정하고(지금 보드가 아니면 뺀다),
    // 없으면 그 목록을 준 보고서가 다른 보드라고 밝힌 경우만 뺀다.
    admits(rawCard, { cardId = null, screen = null, reportVerdict = 'unknown', extraBoards = null } = {}) {
      const hints = extraBoardHints(rawCard)
      const extra = Array.isArray(extraBoards) ? extraBoards.filter(v => typeof v === 'string' && v.trim()) : []
      const mergedScreen = (hints || extra.length > 0)
        ? {
            ...(plainObject(screen) ? screen : {}),
            board: [
              ...(typeof screen?.board === 'string' ? [screen.board] : (Array.isArray(screen?.board) ? screen.board : [])),
              ...(hints || []),
              ...extra,
            ],
          }
        : screen
      const idRes = collectRefAliases([cardId, rawCard])
      if (idRes.overflow) return false
      const candidateCardIds = idRes.ids
      const primaryCardId = candidateCardIds[0] || ''
      const own = resolveCardBoardIdentifiers(deskState, primaryCardId || cardId, rawCard, mergedScreen)
      const matchedRecordOwns = []
      for (const cid of candidateCardIds) {
        // 입력 rawCard 와 분리해 데스크 상태(boardProjections 포함) 기준 소속을 검증한다.
        const projOwn = resolveCardBoardIdentifiers(deskState, cid, null, null)
        if (projOwn.size > 0) matchedRecordOwns.push(projOwn)
        const recs = deskCardsById.get(cid)
        if (!recs) continue
        for (const rec of recs) {
          if (rec === rawCard) continue
          const rOwn = resolveCardBoardIdentifiers(deskState, cid, rec)
          if (rOwn.size > 0) matchedRecordOwns.push(rOwn)
        }
      }
      if (own.size > 0 || matchedRecordOwns.length > 0) {
        if (names.size === 0) { droppedForUnknownRoom += 1; return false }
        if (own.size > 0 && !hasAny(own)) return false
        for (const rOwn of matchedRecordOwns) if (!hasAny(rOwn)) return false
        return true
      }
      return reportVerdict !== 'no'
    },
    // 진행 중 작업(스레드·태스크)을 카드와 같은 방 범위 판정으로 거른다.
    // 임시 이름 (Lane ONGOINGROOM): admitsWork
    admitsWork(rawItem, { reportVerdict = 'unknown' } = {}) {
      if (!plainObject(rawItem)) return false
      const cardId = resolveWorkCardId(rawItem)
      const convBoards = new Set()
      // R6-7: 모든 후보를 clientThreadId·threadId 양쪽 필드로 교차 조회하고, 반환 보드를 개별 검증한다.
      for (const cand of [rawItem.clientThreadId, rawItem.clientBindingId, rawItem.id, rawItem.conversationId, rawItem.threadId]) {
        const key = normalizeRefIdCanonical(cand, 160)
        if (!key) continue
        const byCid = resolveAuthoritativeConversationBoardId({ state: deskState, clientThreadId: key })
        if (byCid) convBoards.add(byCid)
        const byTid = resolveAuthoritativeConversationBoardId({ state: deskState, threadId: key })
        if (byTid) convBoards.add(byTid)
      }
      if (!scope.admits(rawItem, { cardId, reportVerdict, extraBoards: convBoards.size > 0 ? [...convBoards] : null })) {
        return false
      }
      for (const b of convBoards) {
        if (!scope.admits({}, { reportVerdict, extraBoards: [b] })) return false
      }
      for (const extraCid of [rawItem.cardId, rawItem.targetCardId]) {
        const res = collectRefAliases(extraCid, { maxLength: 160 })
        if (res.overflow) return false
        for (const norm of res.ids) {
          if (norm !== cardId && !scope.admits({}, { cardId: norm, reportVerdict })) return false
        }
      }
      for (const tid of [rawItem.clientThreadId, rawItem.clientBindingId, rawItem.threadId, rawItem.conversationId, rawItem.id]) {
        const normTid = normalizeRefIdCanonical(tid, 160)
        const boundIds = normTid ? deskCardIdsByThreadId.get(normTid) : null
        if (!boundIds) continue
        for (const boundCardId of boundIds) {
          if (!scope.admits({}, { cardId: boundCardId, reportVerdict })) return false
        }
      }
      if (Array.isArray(rawItem.cardIds)) {
        for (const cid of rawItem.cardIds) {
          const res = collectRefAliases(cid, { maxLength: 160 })
          if (res.overflow) return false
          for (const norm of res.ids) {
            if (!scope.admits({}, { cardId: norm, reportVerdict })) return false
          }
        }
      }
      return true
    },
  }
  return scope
}

// 임시 이름: 기존 도구 응답 가림(EGDESK_LEGACY_TOOL_REDACT). 지침이 쓰는 판정을 그대로 쓴다: 가림 판정 isOpaqueCardEntry·sanitizePublicCardHost,
// 글자 가림 sanitizeGuidanceText, 방 범위 createGuidanceRoomScope. 새 판정 규칙은 만들지 않는다.
// 대상 action: 카드 목록을 그대로 내보내는 기존 읽기 도구. 방 범위는 보드 표시(board)를 함께 내는 desk/brief 응답에만 적용한다
// (카드 읽기 도구는 대화의 방 범위를 이미 스스로 적용한다).
export const EGDESK_LEGACY_TOOL_REDACT_ACTIONS = Object.freeze(['desk_inspect', 'egdesk_canvas_context', 'egdesk_list_cards', 'egdesk_read_card']) // 임시 이름
const LEGACY_ROOM_SCOPED_ACTIONS = new Set(['desk_inspect', 'egdesk_canvas_context'])
const LEGACY_CARD_LIST_KEYS = Object.freeze(['cards', 'windows', 'visibleCards', 'selectedCards'])
const LEGACY_CARD_URL_KEYS = Object.freeze(['host', 'url', 'uri', 'path', 'lastObservedUrl'])
// 임시 이름 (Lane ONGOINGROOM): LEGACY_CONNECTION_LIST_KEYS, LEGACY_ENDPOINT_OBJECT_KEYS, LEGACY_ENDPOINT_CARD_ID_KEYS, LEGACY_ENDPOINT_FRAME_ID_KEYS, LEGACY_GRAPH_TEXT_KEYS
const LEGACY_CONNECTION_LIST_KEYS = Object.freeze(['connections', 'connectors'])
const LEGACY_ENDPOINT_OBJECT_KEYS = Object.freeze(['from', 'to', 'source', 'target'])
const LEGACY_ENDPOINT_CARD_ID_KEYS = Object.freeze([
  'fromId', 'toId', 'fromCardId', 'toCardId',
  'sourceId', 'targetId', 'sourceCardId', 'targetCardId', 'cardId',
])
const LEGACY_ENDPOINT_FRAME_ID_KEYS = Object.freeze([
  'fromFrameId', 'toFrameId', 'sourceFrameId', 'targetFrameId', 'frameId',
])
const LEGACY_GRAPH_TEXT_KEYS = Object.freeze(['label', 'title', 'name', 'subjectId', 'description'])

// 지침과 같은 글자 가림. 기존 응답의 글자를 지침 길이(140자)로 자르지는 않는다.
const redactLegacyText = text => (typeof text === 'string' && text ? sanitizeGuidanceText(text, text.length + 256) : text)

export function redactLegacyToolPayload(payload, { deskState = null, screenSnapshot = null, roomScoped = false, sourceReadFailed = false } = {}) { // 임시 이름
  if (!plainObject(payload)) return payload
  const state = plainObject(deskState) ? deskState : null
  // 가림 판정은 출처를 합친다(지침과 같은 함수): 데스크 상태·화면 스냅샷·응답 내부 카드/프레임에 로그인·사설 표시가 있으면 같은 응답 내 중복 표시에도 전파한다.
  // 목록의 항목과 페이지 제어값은 카드 본문이 아니다. 본문의 객체·배열 표식은 판정 전까지 보존한다.
  const listKeys = new Set([...LEGACY_CARD_LIST_KEYS, 'frames', ...LEGACY_CONNECTION_LIST_KEYS].filter(key => Array.isArray(payload[key])))
  const pageField = /^(?:(?:next|prev|previous|start|end)?(?:cursor|offset)|total(?:count)?|count|limit|page(?:size|number)?|hasmore)$/i
  const ownFields = Object.fromEntries(Object.entries(payload).filter(([key, value]) =>
    !listKeys.has(key) && !(pageField.test(key) && (value == null || typeof value !== 'object'))))
  const payloadOpaqueCards = []
  for (const key of LEGACY_CARD_LIST_KEYS) {
    if (Array.isArray(payload[key])) payloadOpaqueCards.push(...payload[key])
  }
  const opaqueCardIds = collectOpaqueCardIds({
    inspectCards: payloadOpaqueCards,
    screenWindows: [...(Array.isArray(screenSnapshot?.windows) ? screenSnapshot.windows : []), ...(Array.isArray(payload.frames) ? payload.frames : [])],
    deskCards: state?.cards,
  })

  if (opaqueCardIds.has(null)) return { opaque: true }
  const failClosed = sourceReadFailed === true
  let roomScope = null
  let reportVerdict = 'unknown'
  if (roomScoped) {
    const rawBoard = plainObject(payload.board)
      ? payload.board
      : (typeof payload.board === 'string' && payload.board.trim() ? { id: null, title: payload.board } : null)
    roomScope = createGuidanceRoomScope({ rawBoard, deskState: state })
    reportVerdict = roomScope.reportVerdict(payload.board)
  }

  const addRefIdsToSet = (targetSet, raw) => {
    const res = collectRefAliases(raw, { maxLength: 160 })
    let added = false
    for (const id of res.ids) {
      if (!targetSet.has(id)) {
        targetSet.add(id)
        added = true
      }
    }
    return { added, overflow: res.overflow }
  }
  const hasEffectiveEndpointRef = raw => { // 임시 이름 (hunt-bridge)
    const res = collectRefAliases(raw, { maxLength: 160 })
    return res.overflow || res.hasEffective
  }

  // 가려진 객체를 전개해 반환하면 중첩 메타데이터가 그대로 남는다. 외부 참조에 필요한 스칼라만 남긴다.
  const opaqueFields = (out, graph = false) => {
    for (const key of Object.keys(out)) {
      if (key === 'visibleText') out[key] = []
      else if (LEGACY_CARD_URL_KEYS.includes(key)) out[key] = null
      else if (LEGACY_GRAPH_TEXT_KEYS.includes(key)) out[key] = ''
      else if (!graph && LEGACY_ENDPOINT_OBJECT_KEYS.includes(key)) delete out[key]
      else if (!/^(?:id|cardId|frameId|windowId|viewId|boardId|kind|type|opaque|selected|focused|from|to|source|target|fromCardId|toCardId|fromFrameId|toFrameId|sourceFrameId|targetFrameId|sourceCardId|targetCardId)$/.test(key) || typeof out[key] === 'object') delete out[key]
    }
    out.opaque = true
    return out
  }
  const redactCard = (entry, { scoped }) => {
    if (!plainObject(entry)) return null
    const { ids: candidateIds, overflow: idOverflow } = collectRefAliases(entry)
    if (scoped && roomScope) {
      if (idOverflow) return null
      if (candidateIds.length > 0) {
        if (candidateIds.some(cid => !roomScope.admits(entry, { cardId: cid, reportVerdict }))) return null
      } else if (!roomScope.admits(entry, { cardId: '', reportVerdict })) {
        return null
      }
    }
    const kind = entry.kind || entry.type || ''
    const policy = extractCardSecurityPolicy(entry)
    let opaque = failClosed
      || idOverflow
      || entry.opaque === true
      || candidateIds.some(cid => opaqueCardIds.has(sanitizeText(cid, 160)))
      || isOpaqueCardEntry(entry, kind)
    let safeHost = null
    if (!opaque && typeof entry.host === 'string' && entry.host.trim()) {
      const checked = sanitizePublicCardHost(entry.host, policy)
      if (checked.opaque) opaque = true
      else safeHost = checked.host
    }
    const out = { ...entry }
    if (opaque) return opaqueFields(out)
    if (typeof out.title === 'string') out.title = redactLegacyText(out.title)
    if (typeof entry.host === 'string') out.host = safeHost
    for (const key of ['url', 'uri', 'path', 'lastObservedUrl']) if (typeof out[key] === 'string') out[key] = redactLegacyText(out[key])
    if (Array.isArray(out.visibleText)) out.visibleText = out.visibleText.map(line => redactLegacyText(line))
    else if (typeof out.visibleText === 'string') out.visibleText = redactLegacyText(out.visibleText)
    return out
  }

  const next = { ...payload }
  const droppedIds = new Set()
  const cardStates = new Map()
  for (const key of LEGACY_CARD_LIST_KEYS) {
    if (!Array.isArray(payload[key])) continue
    const states = payload[key].map(entry => {
      const redacted = redactCard(entry, { scoped: true })
      if (redacted === null) {
        addRefIdsToSet(droppedIds, entry)
        return { entry, redacted: null, allowed: false }
      }
      return { entry, redacted, allowed: true }
    })
    cardStates.set(key, states)
  }
  // 카드 하나를 읽은 응답(카드 읽기 도구)은 그 카드 자신에 같은 가림을 적용한다(방 범위는 읽기 도구가 이미 판정).
  const single = listKeys.size === 0
  const ownCard = hasEffectiveEndpointRef(ownFields) || isOpaqueCardEntry(ownFields)
  if (ownCard) {
    // refusedCard의 고정된 제어 응답은 카드 본문이 아니다. 추가 필드는 전달하지 않는다.
    if (single && payload.status === 'refused' && payload.readOnly === true && typeof payload.cardId === 'string'
        && (payload.code === 'BROWSER_CARD_OPAQUE' || payload.code === 'CARD_OUT_OF_SCOPE')) {
      return { status: payload.status, code: payload.code, cardId: payload.cardId, readOnly: true }
    }
    const result = redactCard(ownFields, { scoped: false })
    if (single) return result.opaque ? result : { ...next, ...result }
    // 목록이 붙은 카드도 같은 결과를 쓰되 독립적인 목록과 페이지 제어값은 그대로 둔다.
    for (const key of Object.keys(ownFields)) delete next[key]
    Object.assign(next, result)
  }
  // 임의의 메타데이터에 복제한 비공개 카드가 원본과 함께 다시 출력되지 않도록 한다.
  for (const [key, value] of Object.entries(next)) {
    if (listKeys.has(key) || !value || typeof value !== 'object') continue
    const refs = collectRefAliases({ [key]: value })
    if (refs.overflow || refs.ids.some(id => opaqueCardIds.has(sanitizeText(id, 160)))
        || isPrivateOrOpaqueCanvasEntry({ [key]: value })) delete next[key]
  }
  if (plainObject(next.board) && typeof next.board.title === 'string') {
    next.board = { ...payload.board, title: redactLegacyText(payload.board.title) }
  }
  // 임시 이름 (Lane ONGOINGROOM): admitsCardId
  const admitsCardId = rawId => {
    const res = collectRefAliases(rawId, { maxLength: 160 })
    if (res.overflow) return false
    if (res.ids.length === 0) return true
    for (const id of res.ids) {
      if (droppedIds.has(id)) return false
      if (roomScope && !roomScope.admits({}, { cardId: id, reportVerdict })) return false
    }
    return true
  }
  // desk_inspect 의 frames·connections(및 실응답의 connectors)도 같은 가림과 방 범위를 적용한다.
  // 임시 이름 (Lane ONGOINGROOM): droppedFrameIds, noteDroppedFrame
  const droppedFrameIds = new Set()
  const noteDroppedFrame = frame => addRefIdsToSet(droppedFrameIds, frame).added
  const admitsEndpoint = raw => {
    if (!roomScope) return true
    const refs = collectRefAliases(raw)
    return !refs.overflow && refs.ids.every(id => !droppedFrameIds.has(id) && admitsCardId(id))
  }
  const frameList = Array.isArray(payload.frames) ? payload.frames : null
  const frameAllowed = frameList ? frameList.map(() => true) : []
  const maxPasses = (frameList ? frameList.length : 0) + [...cardStates.values()].reduce((s, a) => s + a.length, 0) + 2
  let changed = true
  for (let pass = 0; pass < maxPasses && changed; pass += 1) {
    changed = false
    if (frameList) {
      for (let i = 0; i < frameList.length; i += 1) {
        if (!frameAllowed[i]) continue
        const frame = frameList[i]
        if (!plainObject(frame)) continue
        const { ids: frameCandidateIds, overflow: frameIdOverflow } = collectRefAliases(frame)
        let drop = false
        if (roomScope) {
          if (frameIdOverflow) drop = true
          if (!drop && frameCandidateIds.length > 0) {
            if (frameCandidateIds.some(fid => !roomScope.admits(frame, { cardId: fid, reportVerdict }))) drop = true
          } else if (!drop && !roomScope.admits(frame, { cardId: null, reportVerdict })) {
            drop = true
          }
          if (!drop && !admitsEndpoint(frame)) drop = true
          if (!drop && Array.isArray(frame.cardIds)) {
            const hadRealIds = frame.cardIds.some(cid => hasEffectiveEndpointRef(cid))
            const keptIds = frame.cardIds.filter(cid => !hasEffectiveEndpointRef(cid) || admitsEndpoint(cid, { kindHint: 'card' }))
            if (hadRealIds && !keptIds.some(cid => hasEffectiveEndpointRef(cid))) drop = true
          }
        }
        if (drop) {
          frameAllowed[i] = false
          noteDroppedFrame(frame)
          changed = true
        }
      }
    }
    if (droppedFrameIds.size > 0 || droppedIds.size > 0) {
      for (const states of cardStates.values()) {
        for (const st of states) {
          if (!st.allowed || !plainObject(st.entry)) continue
          const { ids, overflow } = collectRefAliases(st.entry)
          if (overflow || [...ids].some(id => droppedFrameIds.has(id) || droppedIds.has(id))) {
            st.allowed = false
            addRefIdsToSet(droppedIds, st.entry)
            changed = true
          }
        }
      }
    }
  }
  for (const [key, states] of cardStates.entries()) {
    const kept = states.filter(st => st.allowed).map(st => st.redacted)
    next[key] = kept
    if (key === 'cards' && Number.isSafeInteger(payload.count) && payload.count === payload.cards.length) next.count = kept.length
  }
  if (frameList) {
    const keptFrames = []
    for (let i = 0; i < frameList.length; i += 1) {
      if (!frameAllowed[i]) continue
      const frame = frameList[i]
      if (!plainObject(frame)) continue
      const out = { ...frame }
      if (Array.isArray(frame.cardIds)) {
        out.cardIds = roomScope
          ? frame.cardIds.filter(cid => !hasEffectiveEndpointRef(cid) || admitsEndpoint(cid, { kindHint: 'card' }))
          : [...frame.cardIds]
      }
      const { ids: frameAliasIds, overflow: frameAliasOverflow } = collectRefAliases([frame, frame.cardIds])
      const frameOpaque = failClosed
        || frameAliasOverflow
        || frame.opaque === true
        || frameAliasIds.some(fid => opaqueCardIds.has(sanitizeText(fid, 160)))
        || isOpaqueCardEntry(frame)
      if (frameOpaque) {
        opaqueFields(out, true)
      } else {
        for (const textKey of LEGACY_GRAPH_TEXT_KEYS) if (typeof out[textKey] === 'string') out[textKey] = redactLegacyText(out[textKey])
      }
      keptFrames.push(out)
    }
    next.frames = keptFrames
  }
  for (const key of LEGACY_CONNECTION_LIST_KEYS) {
    if (!Array.isArray(payload[key])) continue
    const keptConns = []
    for (const conn of payload[key]) {
      if (!plainObject(conn)) continue
      if (roomScope) {
        if (!roomScope.admits(conn, { reportVerdict }) || !admitsEndpoint(conn)) continue
        let allowed = true
        for (const epKey of LEGACY_ENDPOINT_OBJECT_KEYS) {
          if (!admitsEndpoint(conn[epKey])) { allowed = false; break }
        }
        if (!allowed) continue
        for (const idKey of LEGACY_ENDPOINT_CARD_ID_KEYS) {
          if (!admitsEndpoint(conn[idKey], { kindHint: 'card' })) { allowed = false; break }
        }
        if (!allowed) continue
        for (const fidKey of LEGACY_ENDPOINT_FRAME_ID_KEYS) {
          if (!admitsEndpoint(conn[fidKey], { kindHint: 'frame' })) { allowed = false; break }
        }
        if (!allowed) continue
        if (Array.isArray(conn.cardIds) && conn.cardIds.some(cid => hasEffectiveEndpointRef(cid) && !admitsEndpoint(cid, { kindHint: 'card' }))) {
          continue
        }
      }
      const out = { ...conn }
      const connRefRes = collectRefAliases([
        conn,
        ...LEGACY_ENDPOINT_OBJECT_KEYS.map(k => conn[k]),
        ...LEGACY_ENDPOINT_CARD_ID_KEYS.map(k => conn[k]),
        ...LEGACY_ENDPOINT_FRAME_ID_KEYS.map(k => conn[k]),
        conn.cardIds,
      ], { maxLength: 160 })
      const connOpaque = failClosed
        || connRefRes.overflow
        || conn.opaque === true
        || connRefRes.ids.some(cid => opaqueCardIds.has(sanitizeText(cid, 160)))
        || isOpaqueCardEntry(conn)
      if (connOpaque) {
        opaqueFields(out, true)
      } else {
        for (const textKey of LEGACY_GRAPH_TEXT_KEYS) if (typeof out[textKey] === 'string') out[textKey] = redactLegacyText(out[textKey])
      }
      keptConns.push(out)
    }
    next[key] = keptConns
  }
  if (droppedIds.size > 0 || roomScope) {
    for (const key of ['selectedCardIds', 'focusedCardIds']) {
      if (Array.isArray(payload[key])) next[key] = payload[key].filter(id => admitsEndpoint(id, { kindHint: 'card' }))
    }
    for (const key of ['selectedCardId', 'activeCardId', 'focusedCardId']) {
      if (payload[key] != null && !admitsEndpoint(payload[key], { kindHint: 'card' })) next[key] = null
    }
  }
  if (droppedFrameIds.size > 0 || roomScope) {
    if (Array.isArray(payload.selectedFrameIds)) {
      next.selectedFrameIds = payload.selectedFrameIds.filter(id => admitsEndpoint(id, { kindHint: 'frame' }))
    }
    if (payload.selectedFrameId != null && !admitsEndpoint(payload.selectedFrameId, { kindHint: 'frame' })) {
      next.selectedFrameId = null
    }
  }
  return next
}

// 임시 이름: MCP 도구 결과({ content:[{type:'text', text}] })의 JSON 본문에 redactLegacyToolPayload 를 적용한다. 본문 형식(들여쓰기 유무)은 원래대로 둔다.
export function redactLegacyToolResult(result, options = {}) { // 임시 이름
  const first = result?.content?.[0]
  if (!plainObject(result) || !Array.isArray(result.content) || first?.type !== 'text' || typeof first.text !== 'string') return result
  let payload
  try { payload = JSON.parse(first.text) } catch { return result }
  if (!plainObject(payload)) return result
  let redacted = redactLegacyToolPayload(payload, options)
  // An opaque selection can strip all top-level metadata. Rebuild only the
  // fixed warning from a known code, never copy the original note or card.
  if (options.toolName === 'desk_inspect' && !result.isError && payload.ok === true && payload.live === true) {
    redacted = withInspectObstruction(redacted, payload.ontologyMapObstruction)
  }
  const text = first.text.startsWith('{\n') ? JSON.stringify(redacted, null, 2) : JSON.stringify(redacted)
  return { ...result, content: [{ ...first, text }, ...result.content.slice(1)] }
}

// 임시 이름: 기존 서버(단일 도구 라우팅·옛 brief/desk stdio)가 함께 쓰는 가림 단계. desk/brief 응답은 데스크 상태와 화면 스냅샷을 브리지에서 다시 읽어
// 지침과 같은 출처로 판정한다. 출처 읽기가 실패하면 닫힌 쪽(sourceReadFailed=true)으로 host·url·제목을 비운다(R5-L4).
export function createLegacyToolRedactor({ // 임시 이름
  origin,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = EGDESK_MCP_MAX_RESPONSE_BYTES,
} = {}) {
  async function readSources(signal) {
    const [deskCurrentRes, screenRes] = await Promise.all([
      fetchBridgeJson({ origin, pathname: '/v1/desk/current', fetchImpl, timeoutMs, maxResponseBytes, signal }),
      fetchBridgeJson({ origin, pathname: '/v1/screen/snapshot', fetchImpl, timeoutMs, maxResponseBytes, signal }),
    ])
    const deskState = deskCurrentRes.ok && plainObject(deskCurrentRes.data?.state) ? deskCurrentRes.data.state : null
    const screenSnapshot = screenRes.ok && plainObject(screenRes.data?.snapshot) ? screenRes.data.snapshot : null
    // /v1/screen/snapshot 은 기본 꺼짐(EGDESK_SCREEN_MAP) 또는 스냅샷 미수신 시 404 를 돌려준다.
    const screenUnavailableExpected = !screenRes.ok && !screenRes.networkError && screenRes.status === 404
    const sourceReadFailed = !deskState || (!screenSnapshot && !screenUnavailableExpected)
    return { deskState, screenSnapshot, sourceReadFailed }
  }
  async function redactResult(toolName, result, { signal = null, deskState = undefined, screenSnapshot = undefined, sourceReadFailed = undefined } = {}) {
    if (!EGDESK_LEGACY_TOOL_REDACT_ACTIONS.includes(toolName)) return result
    const sources = deskState === undefined && screenSnapshot === undefined
      ? await readSources(signal)
      : { deskState: deskState ?? null, screenSnapshot: screenSnapshot ?? null, sourceReadFailed: sourceReadFailed === true }
    return redactLegacyToolResult(result, { ...sources, toolName, roomScoped: LEGACY_ROOM_SCOPED_ACTIONS.has(toolName) })
  }
  // stdio 서버용: tools/call 응답만 가린다(다른 메서드·오류 응답은 그대로).
  async function redactReply(message, reply, { signal = null } = {}) {
    if (!plainObject(message) || message.method !== 'tools/call' || !plainObject(reply) || !plainObject(reply.result)) return reply
    const toolName = typeof message.params?.name === 'string' ? message.params.name : ''
    if (!EGDESK_LEGACY_TOOL_REDACT_ACTIONS.includes(toolName)) return reply
    return { ...reply, result: await redactResult(toolName, reply.result, { signal }) }
  }
  return { redactResult, redactReply }
}

function summarizeBridgeContext({ origin, inspectRes, briefCtxRes, deskCurrentRes, screenRes, stateRes, resourceRes, healthRes }) {
  const responses = [inspectRes, briefCtxRes, deskCurrentRes, screenRes, stateRes, resourceRes]
  const anyReachable = responses.some(r => r && !r.networkError)

  if (!anyReachable) {
    const reason = inspectRes?.code || briefCtxRes?.code || 'EGDESK_BRIDGE_UNREACHABLE'
    return {
      bridgeOrigin: origin,
      reachable: false,
      status: 'unreachable',
      screenEvidence: { source: 'unavailable', image: false },
      note: `EG-Desk 브리지(${origin})에 연결할 수 없어 현재 보드, 보이는 카드, 선택 카드, 진행 중 작업을 읽지 못했습니다(${reason}). EG-Desk 실행 여부나 EGDESK_BRIDGE_PORT를 확인하세요.`,
      board: null,
      boardRead: false,
      visibleCards: [],
      visibleCardsCount: 0,
      visibleCardsRead: false,
      selectedCards: [],
      selectedCardsRead: false,
      ongoingWork: null,
      ongoingWorkRead: false,
      unavailable: [
        { field: 'board', reason },
        { field: 'visibleCards', reason },
        { field: 'selectedCards', reason },
        { field: 'ongoingWork', reason },
      ],
    }
  }

  const unavailable = []
  const inspectData = inspectRes?.ok && plainObject(inspectRes.data) ? inspectRes.data : null
  const briefCtxData = briefCtxRes?.ok && plainObject(briefCtxRes.data) ? briefCtxRes.data : null
  const deskState = deskCurrentRes?.ok && plainObject(deskCurrentRes.data?.state) ? deskCurrentRes.data.state : null
  const screenSnap = screenRes?.ok && plainObject(screenRes.data?.snapshot) ? screenRes.data.snapshot : null
  const stateData = stateRes?.ok && plainObject(stateRes.data) ? stateRes.data : null
  const resourceData = resourceRes?.ok && plainObject(resourceRes.data) ? resourceRes.data : null

  // 1) Board
  let board = null
  let rawBoard = null // 방 범위 판정용 원본 식별자(살균 전). 출력에는 쓰지 않는다.
  if (plainObject(briefCtxData?.board) && (briefCtxData.board.id || briefCtxData.board.title)) {
    board = {
      id: typeof briefCtxData.board.id === 'string' ? sanitizeText(briefCtxData.board.id, 128) || null : null,
      title: sanitizeText(briefCtxData.board.title || '', 120),
    }
    rawBoard = briefCtxData.board
  } else if (plainObject(inspectData?.board) && (inspectData.board.id || inspectData.board.title)) {
    board = {
      id: typeof inspectData.board.id === 'string' ? sanitizeText(inspectData.board.id, 128) || null : null,
      title: sanitizeText(inspectData.board.title || '', 120),
    }
    rawBoard = inspectData.board
  } else if (typeof screenSnap?.activeBoard === 'string' && screenSnap.activeBoard.trim()) {
    board = { id: null, title: sanitizeText(screenSnap.activeBoard, 120) }
    rawBoard = { id: null, title: screenSnap.activeBoard }
  } else if (deskState) {
    const id = sanitizeText(deskState.activeBoardId || deskState.agenda?.id || deskState.desk?.activeAgendaId || '', 128) || null
    const title = sanitizeText(deskState.agenda?.title || deskState.activeBoardTitle || '', 120)
    if (id || title) board = { id, title }
    rawBoard = {
      id: deskState.activeBoardId || deskState.agenda?.id || deskState.desk?.activeAgendaId || null,
      title: deskState.agenda?.title || deskState.activeBoardTitle || '',
    }
  }
  const roomScope = createGuidanceRoomScope({ rawBoard, deskState })
  const boardRead = Boolean(board || briefCtxData || inspectData || deskState || screenSnap)
  if (!boardRead) {
    unavailable.push({ field: 'board', reason: '보드 정보를 제공하는 브리지 응답을 읽지 못했습니다.' })
  }

  // 2) A current viewport is a layout observation, not an image. When it is
  // available, saved cards cannot put a closed or hidden widget back on screen.
  const screens = healthRes?.ok ? healthRes.data?.process?.screens : undefined
  const screenOpen = Number.isSafeInteger(screens) && screens >= 0 ? screens > 0 : null
  const obstruction = screenOpen !== false && inspectData?.live === true &&
    ['window-dialog', 'initial-browser'].includes(inspectData.ontologyMapObstruction)
    ? inspectData.ontologyMapObstruction : null
  const inspectVerdict = roomScope.reportVerdict(inspectData?.board)
  const liveLayout = screenOpen !== false && !obstruction && inspectVerdict !== 'no' &&
    inspectData?.ok === true && inspectData.live === true && Array.isArray(inspectData.cards) &&
    (inspectData.cards.length > 0 || plainObject(inspectData.viewport)) &&
    inspectData.cards.every(c => plainObject(c) && typeof c.inView === 'boolean')
  const viewFields = card => {
    if (!liveLayout || typeof card?.inView !== 'boolean') return {}
    if (card.inView) return { inView: true }
    return {
      inView: false,
      ...(Number.isFinite(card.seenPart) && card.seenPart > 0 && card.seenPart < 1 ? { seenPart: card.seenPart } : {}),
      ...(['위쪽', '아래쪽', '왼쪽', '오른쪽'].includes(card.side) ? { side: card.side } : {}),
    }
  }
  // Apply the exact same opaque/login/private masking policy as the read-only card tool:
  // login/auth/private/excluded/non-http browser cards never expose title or host.
  const cardById = new Map()
  const upsertCard = (rawId, entry, rawCard = null) => {
    const cardId = sanitizeText(String(rawId || ''), 160)
    if (!cardId) return
    const prev = cardById.get(cardId) || { cardId, kind: 'card', title: '' }
    const nextKind = sanitizeText(entry.kind || prev.kind || 'card', 40) || 'card'
    const policy = rawCard ? extractCardSecurityPolicy(rawCard) : null
    const aliasRes = collectRefAliases([rawId, rawCard])
    let isOpaque = prev.opaque === true
      || entry.opaque === true
      || aliasRes.overflow
      || opaqueCardIds.has(null)
      || opaqueCardIds.has(cardId)
      || aliasRes.ids.some(aid => opaqueCardIds.has(sanitizeText(aid, 160)))
      || isOpaqueCardEntry(rawCard, nextKind)
    let safeHost = null
    if (!isOpaque) {
      const candidateHost = entry.host || prev.host || null
      if (candidateHost) {
        const checkedHost = sanitizePublicCardHost(candidateHost, policy)
        if (checkedHost.opaque) {
          isOpaque = true
        } else {
          safeHost = checkedHost.host
        }
      }
    }
    const next = {
      cardId,
      kind: nextKind,
      // Some of the sources only know the kind of a card. That is no name, and does not take the place of one.
      title: isOpaque ? '' : sanitizeText(entry.title && entry.title !== nextKind ? entry.title : prev.title || '', 140),
      ...(!isOpaque && safeHost ? { host: safeHost } : {}),
      ...(isOpaque ? { opaque: true } : {}),
      ...(entry.selected === true || prev.selected === true ? { selected: true } : {}),
      ...(entry.focused === true || prev.focused === true ? { focused: true } : {}),
      ...(entry.collapsed === true || prev.collapsed === true ? { collapsed: true } : {}),
      ...viewFields(rawCard),
    }
    cardById.set(cardId, next)
  }

  // 가림 판정은 범위와 무관하게 모든 출처에서 합친다: 한 출처에만 사설·로그인 표시가 있어도 같은 카드는 어느 출처로 들어와도 가린다.
  const opaqueCardIds = collectOpaqueCardIds({
    inspectCards: inspectData?.cards,
    screenWindows: screenSnap?.windows,
    briefCards: briefCtxData?.cards,
    deskCards: deskState?.cards,
  })

  // 열려 있는 책상이 지금 고른 카드를 답했으면(아무것도 안 골랐다는 답도) 그것만 믿는다. 다른 출처는 마지막에 저장된 때의 것이다.
  const choiceIsLive = inspectData?.live === true && ['selectedCardId', 'selectedCardIds', 'activeCardId'].some(key => Object.hasOwn(inspectData, key))
  // 모든 카드 출처는 방 범위(지금 보드)를 거친다: 다른 보드 소속이 확인된 카드는 싣지 않는다.
  if (Array.isArray(inspectData?.cards)) {
    // A live selection can be past the first 60 entries even behind a dialog.
    for (const c of liveLayout || obstruction ? inspectData.cards : inspectData.cards.slice(0, 60)) {
      if (!plainObject(c)) continue
      if (!roomScope.admits(c, { cardId: [c.id, c.cardId], reportVerdict: inspectVerdict })) continue
      upsertCard(c.id ?? c.cardId, {
        kind: c.kind || c.type,
        title: c.title,
        host: c.host,
        opaque: c.opaque === true,
        selected: c.selected === true,
        focused: c.focused === true,
        collapsed: c.collapsed === true,
      }, c)
    }
  }
  const screenVerdict = roomScope.reportVerdict(screenSnap?.activeBoard)
  if (!liveLayout && Array.isArray(screenSnap?.windows)) {
    for (const w of screenSnap.windows.slice(0, 60)) {
      if (!plainObject(w)) continue
      if (!roomScope.admits(w, { cardId: [w.id, w.cardId], screen: w, reportVerdict: screenVerdict })) continue
      upsertCard(w.id, {
        kind: w.kind,
        title: w.title,
        host: w.host,
        opaque: w.opaque === true,
        selected: !choiceIsLive && w.selected === true,
        focused: !choiceIsLive && w.focused === true,
      }, w)
    }
  }
  const briefVerdict = roomScope.reportVerdict(briefCtxData?.board)
  if (!liveLayout && Array.isArray(briefCtxData?.cards)) {
    for (const c of briefCtxData.cards.slice(0, 60)) {
      if (!plainObject(c)) continue
      if (!roomScope.admits(c, { cardId: [c.cardId, c.id], reportVerdict: briefVerdict })) continue
      upsertCard(c.cardId ?? c.id, {
        kind: c.kind || c.type,
        title: c.title,
        host: c.host,
        opaque: c.opaque === true,
        selected: !choiceIsLive && c.selected === true,
        focused: !choiceIsLive && c.focused === true,
      }, c)
    }
  }
  if (!liveLayout && Array.isArray(deskState?.cards)) {
    // 데스크 상태는 모든 보드의 카드를 담는다: 다른 보드 소속(boardId·projection)이 확인된 카드는 싣지 않는다.
    for (const c of deskState.cards) {
      if (!plainObject(c)) continue
      if (!roomScope.admits(c, { cardId: [c.id, c.cardId] })) continue
      upsertCard(c.id, {
        kind: c.type || c.kind,
        title: c.title || c.label || c.name || c.runtimeState?.title || '',
        host: c.host,
        opaque: c.opaque === true,
      }, c)
      if (cardById.size >= 60) break
    }
  }

  const readCards = [...cardById.values()]
  // A dialog can cover a live canvas. Keep the scoped selection below, but never
  // backfill the visible list from an inventory while the canvas is covered.
  const inSight = obstruction ? [] : liveLayout ? readCards.filter(card => card.inView || card.seenPart > 0) : readCards
  const visibleCards = inSight.slice(0, 60)
  const screenEvidence = liveLayout
    ? { source: 'desk_inspect', image: false, onCanvas: readCards.length,
        inView: inSight.filter(card => card.inView).length, partial: inSight.filter(card => !card.inView).length }
    : { source: obstruction ? 'obstructed' : screenOpen === false || inspectData?.live === false ? 'saved' : 'inventory', image: false }
  const visibleCardsRead = !obstruction && Boolean(inspectData || screenSnap || briefCtxData || deskState)
  if (obstruction) {
    unavailable.push({ field: 'visibleCards', reason: '책상이 가려져 지금 보이는 카드를 확인할 수 없습니다.' })
  } else if (!visibleCardsRead) {
    unavailable.push({ field: 'visibleCards', reason: '보이는 카드 목록을 제공하는 브리지 응답을 읽지 못했습니다.' })
  }
  const droppedForUnknownRoom = roomScope.droppedForUnknownRoom()
  if (droppedForUnknownRoom > 0) {
    unavailable.push({ field: 'visibleCards', reason: `현재 보드를 알 수 없어, 다른 보드의 카드가 섞이지 않도록 보드 표시가 있는 카드 ${droppedForUnknownRoom}장은 싣지 않았습니다.` })
  }

  // 3) Selected cards
  const selectedIds = new Set()
  const addSelectedId = raw => {
    const id = sanitizeText(String(raw || ''), 160)
    // 방 범위 밖 카드의 id 도 싣지 않는다: 위에서 범위를 통과해 목록에 든 카드만 선택 카드가 될 수 있다.
    if (id && cardById.has(id)) selectedIds.add(id)
  }
  for (const card of readCards) {
    if (card.selected || card.focused) addSelectedId(card.cardId)
  }
  if (Array.isArray(inspectData?.selectedCardIds)) {
    for (const id of inspectData.selectedCardIds) addSelectedId(id)
  }
  if (inspectData?.selectedCardId) addSelectedId(inspectData.selectedCardId)
  if (inspectData?.activeCardId) addSelectedId(inspectData.activeCardId)
  if (!choiceIsLive) {
    for (const list of [deskState?.desk?.selectedCardIds, deskState?.selectedCardIds, briefCtxData?.selectedCardIds]) {
      if (Array.isArray(list)) for (const id of list) addSelectedId(id)
    }
    for (const id of [deskState?.desk?.activeCardId, briefCtxData?.selectedCardId]) if (id) addSelectedId(id)
  }

  const selectedCards = [...selectedIds].map(cardId => {
    const match = cardById.get(cardId)
    return {
      cardId,
      kind: match?.kind || null,
      title: match?.opaque ? '' : (match?.title || ''),
      ...(match?.opaque ? { opaque: true } : {}),
      ...viewFields(match),
    }
  })

  const hasSelectionSource = Boolean(
    screenSnap
    || deskState
    || (inspectData && (
      Object.hasOwn(inspectData, 'selectedCardId')
      || Object.hasOwn(inspectData, 'selectedCardIds')
      || Object.hasOwn(inspectData, 'activeCardId')
      || selectedCards.length > 0
    ))
    || (briefCtxData && (
      Object.hasOwn(briefCtxData, 'selectedCardId')
      || Object.hasOwn(briefCtxData, 'selectedCardIds')
      || selectedCards.length > 0
    )),
  )
  const selectedCardsRead = hasSelectionSource
  if (!selectedCardsRead) {
    unavailable.push({
      field: 'selectedCards',
      reason: '브리지에서 선택 카드 정보를 읽지 못했습니다(screen snapshot 및 desk/current 미응답).',
    })
  }
  if (droppedForUnknownRoom > 0) {
    unavailable.push({ field: 'selectedCards', reason: '현재 보드를 알 수 없어, 보드 표시가 있는 카드는 선택 카드에도 싣지 않았습니다.' })
  }

  // 4) Ongoing work (카드와 같은 방 범위 createGuidanceRoomScope + 글자 가림 sanitizeGuidanceText 적용)
  // 임시 이름 (Lane ONGOINGROOM): droppedBeforeOngoing, stateVerdict, isOpaqueWork
  const droppedBeforeOngoing = roomScope.droppedForUnknownRoom()
  const stateVerdict = roomScope.reportVerdict(stateData?.board)
  const isOpaqueWork = rawItem => {
    if (opaqueCardIds.has(null) || isOpaqueCardEntry(rawItem)) return true
    const linkedCardId = roomScope.resolveWorkCardId(rawItem)
    const refs = collectRefAliases([linkedCardId, rawItem, rawItem.cardIds])
    return refs.overflow || refs.ids.some(id => opaqueCardIds.has(sanitizeText(id, 160)))
  }
  const activeRuns = []
  const rawThreads = Array.isArray(stateData?.chat?.threads) ? stateData.chat.threads : []
  for (const th of rawThreads) {
    if (!plainObject(th)) continue
    const status = typeof th.status === 'string' ? th.status.toLowerCase() : ''
    const isRunning = th.running === true
      || Boolean(th.activeTurnId)
      || status === 'running'
      || status === 'in_progress'
      || status === 'streaming'
    if (!isRunning) continue
    if (!roomScope.admitsWork(th, { reportVerdict: stateVerdict })) continue
    activeRuns.push({
      id: sanitizeText(String(th.id || th.clientThreadId || ''), 96),
      title: isOpaqueWork(th) ? '' : sanitizeText(String(th.title || th.label || ''), 120),
      status: sanitizeText(status || 'running', 32) || 'running',
    })
  }
  const rawTasks = Array.isArray(stateData?.tasks)
    ? stateData.tasks
    : (Array.isArray(stateData?.activeTasks) ? stateData.activeTasks : [])
  let addedTasks = 0
  for (const task of rawTasks) {
    if (!plainObject(task)) continue
    if (!roomScope.admitsWork(task, { reportVerdict: stateVerdict })) continue
    activeRuns.push({
      id: sanitizeText(String(task.id || task.taskId || ''), 96),
      title: isOpaqueWork(task) ? '' : sanitizeText(String(task.title || task.label || ''), 120),
      status: sanitizeText(String(task.status || 'running'), 32) || 'running',
    })
    addedTasks += 1
    if (addedTasks >= 20) break
  }

  const storyline = plainObject(inspectData?.storyline)
    && roomScope.admits(inspectData.storyline, { reportVerdict: inspectVerdict })
    ? {
        id: sanitizeText(String(inspectData.storyline.id || ''), 96) || null,
        playing: inspectData.storyline.playing === true,
      }
    : null
  const activeWorkers = typeof resourceData?.telemetry?.activeWorkers === 'number'
    ? resourceData.telemetry.activeWorkers
    : null
  const rawBacklog = plainObject(resourceData?.backlog)
    ? resourceData.backlog
    : (plainObject(resourceData?.evaluation?.breakdown?.backlog) ? resourceData.evaluation.breakdown.backlog : null)
  const backlog = rawBacklog
    ? {
        activeGoals: Number(rawBacklog.activeGoals) || 0,
        openQuestions: Number(rawBacklog.openQuestions) || 0,
        unresolvedConflicts: Number(rawBacklog.unresolvedConflicts) || 0,
        pendingDreamTurns: Number(rawBacklog.pendingDreamTurns) || 0,
        activeProjects: Number(rawBacklog.activeProjects) || 0,
      }
    : null

  const ongoingWorkRead = Boolean(stateData || resourceData || inspectData)
  const ongoingWork = ongoingWorkRead
    ? { activeRuns, storyline, activeWorkers, backlog }
    : null
  if (!ongoingWorkRead) {
    unavailable.push({ field: 'ongoingWork', reason: '진행 중 작업 상태를 제공하는 브리지 응답을 읽지 못했습니다.' })
  }
  // 임시 이름 (Lane ONGOINGROOM): droppedOngoingForUnknownRoom
  const droppedOngoingForUnknownRoom = roomScope.droppedForUnknownRoom() - droppedBeforeOngoing
  if (droppedOngoingForUnknownRoom > 0) {
    unavailable.push({
      field: 'ongoingWork',
      reason: `현재 보드를 알 수 없어, 다른 보드의 진행 중 작업이 섞이지 않도록 보드 표시가 있는 항목 ${droppedOngoingForUnknownRoom}건은 싣지 않았습니다.`,
    })
  }

  const status = unavailable.length === 0 ? 'ok' : 'partial'
  const missing = unavailable.map(u => u.field).filter(field => !obstruction || field !== 'visibleCards')
  let note
  if (obstruction) {
    const hidden = '지금 보이는 카드 수는 알 수 없습니다. 화면 이미지는 확인하지 않았습니다.'
    note = obstruction === 'window-dialog'
      ? `Firefox 대화상자가 책상을 가리고 있습니다. ${hidden} 약관이나 개인정보에 관한 선택은 사용자에게 맡기고, 창이 닫힌 뒤 다시 확인하세요.`
      : `처음 열린 브라우저가 책상을 덮고 있습니다. ${hidden} 책상으로 들어간 뒤 다시 확인하세요.`
  } else {
    note = liveLayout
      ? `현재 책상 ${screenEvidence.onCanvas}장 중 화면 안에 거의 다 들어온 카드 ${screenEvidence.inView}장, 일부만 걸친 카드 ${screenEvidence.partial}장입니다. 카드 위치를 읽었고 화면 이미지는 확인하지 않았습니다.`
      : '카드 목록을 조회했습니다. 지금 화면에 보이는 범위나 화면 이미지는 확인하지 않았습니다.'
  }
  if (missing.length) note += ` 읽지 못한 항목은 ${missing.join(', ')}입니다.`

  return {
    bridgeOrigin: origin,
    reachable: true,
    status,
    ...(screenOpen === null ? {} : { screenOpen }),
    ...(inspectData ? { ontologyMapReady: !obstruction && screenOpen !== false && inspectData.ok === true && inspectData.live === true && inspectData.capabilities?.ontologyMap === 1 } : {}),
    ...(obstruction ? { ontologyMapObstruction: obstruction } : {}),
    note: screenOpen === false
      ? `${note} 지금 EG-Desk 화면이 열려 있지 않습니다. 위 카드는 마지막으로 저장된 모습이고, 책상을 보거나 바꾸는 desk_* 작업은 화면이 열려 있어야 됩니다. 필요하면 사용자에게 EG-Desk를 열어 달라고 말하세요.`
      : note,
    board,
    boardRead,
    screenEvidence,
    visibleCards,
    visibleCardsCount: inSight.length,
    ...(inSight.length > visibleCards.length ? { visibleCardsTruncated: true, visibleCardsOmitted: inSight.length - visibleCards.length } : {}),
    visibleCardsRead,
    selectedCards,
    selectedCardsRead,
    ongoingWork,
    ongoingWorkRead,
    ...(unavailable.length > 0 ? { unavailable } : {}),
  }
}

export function createEgdeskMcpServer({ // 임시 이름
  baseUrl = null,
  port = null,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = EGDESK_MCP_MAX_RESPONSE_BYTES,
  defaultAgent = 'external',
  readFile = readFileSync,
  cardServer = null,
  cardReader = null,
  customActions = null,
  getGuidanceContext = null,
  getServerCode = null,
  invalidBridgePort = false,
  projectProbe = null,
  alwaysLoad = false,
  rulesBudgetBytes = EGDESK_GUIDANCE_RULES_BUDGET_BYTES, // 임시 이름
  guidanceOutputLimitTokens = null, // 임시 이름: 주어지면 지침 응답 전체가 이 한도(의 EGDESK_GUIDANCE_OUTPUT_MARGIN 비율) 안에 들도록 카드 목록·규칙 절을 줄인다
} = {}) {
  const origin = resolveBriefBridgeOrigin({ baseUrl, port, env })
  const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_TIMEOUT_MS
  const effectiveMaxResponseBytes =
    Number.isSafeInteger(maxResponseBytes) && maxResponseBytes > 0
      ? maxResponseBytes
      : EGDESK_MCP_MAX_RESPONSE_BYTES
  const useCustomActions = Array.isArray(customActions)
  // 임시 이름: EGDESK_LEGACY_TOOL_REDACT(기본 꺼짐). 꺼짐이면 null 이고 action 응답은 기존 핸들러 응답 그대로다.
  const legacyRedactor = isLegacyToolRedactEnabled(env)
    ? createLegacyToolRedactor({ origin, fetchImpl, timeoutMs: effectiveTimeoutMs, maxResponseBytes: effectiveMaxResponseBytes })
    : null

  // Delegate directly to existing MCP servers (no duplicated handler logic).
  const briefServer = useCustomActions
    ? null
    : createBriefMcpServer({
        baseUrl: origin,
        env,
        fetchImpl,
        timeoutMs: effectiveTimeoutMs,
        defaultAgent,
      })
  const deskServer = useCustomActions
    ? null
    : createDeskMcpServer({
        baseUrl: origin,
        env,
        fetchImpl,
        timeoutMs: effectiveTimeoutMs,
        maxResponseBytes: effectiveMaxResponseBytes,
      })

  // Card tools delegation: reuse createAntigravityCardMcpServer + createEgdeskReadOnlyCardReader,
  // or loopback HTTP forwarder when explicit EGDESK_CARD_MCP_URL + NONCE are configured.
  const cardHttpUrl = typeof env?.EGDESK_CARD_MCP_URL === 'string' ? env.EGDESK_CARD_MCP_URL : ''
  const cardHttpNonce = typeof env?.EGDESK_CARD_MCP_NONCE === 'string' ? env.EGDESK_CARD_MCP_NONCE : ''
  const useExternalCardForwarder = !projectProbe && !useCustomActions && !cardServer && !cardReader && isLoopbackMcpUrl(cardHttpUrl) && Boolean(cardHttpNonce)
  const externalCardForwarder = useExternalCardForwarder
    ? createHttpMcpForwarder({ url: cardHttpUrl, nonce: cardHttpNonce, fetchImpl, timeoutMs: effectiveTimeoutMs })
    : null

  const delegatedCardServer = !useCustomActions && (cardServer || cardReader)
    ? (cardServer || createAntigravityCardMcpServer({ cardReader }))
    : null

  const customExecutorByName = new Map()
  let catalog
  if (useCustomActions) {
    const entries = []
    const byName = new Map()
    for (const item of customActions) {
      if (!item || typeof item.action !== 'string' || !item.action || byName.has(item.action) || typeof item.execute !== 'function') {
        continue
      }
      const entry = Object.freeze({
        action: item.action,
        group: typeof item.group === 'string' && item.group ? item.group : 'egdesk',
        description: typeof item.description === 'string' ? item.description : '',
        argsSchema: plainObject(item.argsSchema) ? item.argsSchema : { type: 'object', properties: {} },
        ...(item.annotations ? { annotations: item.annotations } : {}),
      })
      entries.push(entry)
      byName.set(item.action, entry)
      customExecutorByName.set(item.action, item.execute)
    }
    catalog = { list: Object.freeze(entries), byName }
  } else {
    catalog = buildUnifiedActionCatalog({ projectDesk: Boolean(projectProbe) })
  }

  const tool = projectProbe ? Object.freeze({
    ...EGDESK_UNIFIED_MCP_TOOL,
    description: '이 작업 사본 전용 책상입니다. 평소 책상과 카드, 프로필을 공유하지 않습니다. ' + EGDESK_UNIFIED_MCP_TOOL.description,
  }) : EGDESK_UNIFIED_MCP_TOOL
  const exposedTools = Object.freeze([
    alwaysLoad === true
      ? Object.freeze({ ...tool, _meta: Object.freeze({ 'anthropic/alwaysLoad': true }) })
      : tool,
  ])
  const workingRules = loadEgdeskWorkingRules({ readFile })
  const lookFiles = projectProbe ? createDeskLookFiles() : null

  // Per-session guidance state enforced strictly by the server (never process-global).
  const sessions = new Map() // sessionKey -> { guided, token, guidanceLimit }
  let cardRpcSeq = 0

  const resolveSessionKey = sessionId => {
    if (typeof sessionId !== 'string') return 'default'
    const trimmed = sessionId.trim()
    if (!trimmed) return 'default'
    if (trimmed.length <= 160) return `raw:${trimmed}`
    return `sha256:${createHash('sha256').update(trimmed).digest('hex')}`
  }

  const getSession = sessionId => sessions.get(resolveSessionKey(sessionId)) || null

  const getOrCreateSession = sessionId => {
    const key = resolveSessionKey(sessionId)
    let entry = sessions.get(key)
    if (!entry) {
      if (sessions.size >= MAX_TRACKED_SESSIONS) {
        const oldestKey = sessions.keys().next().value
        if (oldestKey !== undefined) sessions.delete(oldestKey)
      }
      entry = { guided: false, token: null, guidanceLimit: null }
      sessions.set(key, entry)
    }
    return entry
  }

  async function refreshBridgeCardSnapshot(signal) {
    const [deskCurrentRes, screenRes, inspectRes, briefCtxRes] = await Promise.all([
      fetchBridgeJson({ origin, pathname: '/v1/desk/current', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
      fetchBridgeJson({ origin, pathname: '/v1/screen/snapshot', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
      fetchBridgeJson({ origin, pathname: '/v1/desk/inspect', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
      fetchBridgeJson({ origin, pathname: '/v1/brief/context', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
    ])

    const allResults = [deskCurrentRes, screenRes, inspectRes, briefCtxRes]
    const allUnreachable = allResults.every(r => r.networkError)
    if (allUnreachable) {
      return {
        ok: false,
        code: deskCurrentRes.code || 'EGDESK_BRIDGE_UNREACHABLE',
        message: deskCurrentRes.message || `Could not connect to EG-Desk bridge at ${origin}.`,
      }
    }
    if (allResults.every(r => !r.ok)) {
      const oversized = allResults.find(r => r.code === 'EGDESK_BRIDGE_RESPONSE_TOO_LARGE')
      if (oversized) {
        return {
          ok: false,
          code: oversized.code,
          message: oversized.message,
        }
      }
      const invalidJson = allResults.find(r => r.code === 'EGDESK_BRIDGE_INVALID_JSON')
      if (invalidJson) {
        return {
          ok: false,
          code: invalidJson.code,
          message: invalidJson.message,
        }
      }
      const invalidEncoding = allResults.find(r => r.code === 'EGDESK_BRIDGE_INVALID_ENCODING')
      if (invalidEncoding) {
        return {
          ok: false,
          code: invalidEncoding.code,
          message: invalidEncoding.message,
        }
      }
    }

    const deskCurrent = deskCurrentRes.ok && plainObject(deskCurrentRes.data) ? deskCurrentRes.data : null
    const deskOk = deskCurrentRes.ok && plainObject(deskCurrentRes.data?.state)
    const screenOk = screenRes.ok && plainObject(screenRes.data?.snapshot)
    const screenUnavailableExpected = !screenRes.ok && !screenRes.networkError && screenRes.status === 404
    const sourceReadFailed = !deskOk || (!screenOk && !screenUnavailableExpected)
    const state = deskCurrent?.state
    const activeBoardId = state?.activeBoardId || state?.agenda?.id || state?.desk?.activeAgendaId || null
    // 보드를 따로 나누지 않은 책상의 카드에는 보드 이름이 없다. 지금 책상에 든 카드는 agenda.memberCardIds 가 말해 준다(다른 보드에 든 카드는 그래도 거절된다).
    const ownCardIds = !state?.activeBoardId && Array.isArray(state?.agenda?.memberCardIds) ? state.agenda.memberCardIds : null
    // 화면이 닫혀 있으면 저장된 카드가 보드의 제목만 달고 온다. 제목은 보드 식별자가 아니므로, 지금 책상에 든 카드에는 식별자를 함께 적는다.
    const savedCards = new Map((Array.isArray(state?.cards) ? state.cards : []).filter(plainObject).map(card => [card.id, card]))
    const ownBoard = id => (ownCardIds?.includes(id) && savedCards.has(id) && resolveCardBoardIdentifiers(state, id, savedCards.get(id)).size === 0
      ? { boardId: activeBoardId }
      : {})
    let screenSnapshot = null
    if (screenOk) {
      screenSnapshot = screenRes.data.snapshot
    } else if (inspectRes.ok && Array.isArray(inspectRes.data?.cards)) {
      const boardTitle = typeof inspectRes.data?.board?.title === 'string' ? inspectRes.data.board.title : ''
      screenSnapshot = {
        activeBoard: boardTitle,
        windows: inspectRes.data.cards.map(c => {
          const opaque = isOpaqueCardEntry(c, c.kind || c.type)
          return {
            id: c.id ?? c.cardId,
            kind: c.kind || c.type || 'card',
            title: opaque ? '' : (c.title || ''),
            ...(opaque ? { opaque: true } : {}),
            board: boardTitle,
            ...ownBoard(c.id ?? c.cardId),
            selected: c.selected === true,
            focused: c.focused === true,
          }
        }),
      }
    } else if (briefCtxRes.ok && Array.isArray(briefCtxRes.data?.cards)) {
      const boardTitle = typeof briefCtxRes.data?.board?.title === 'string' ? briefCtxRes.data.board.title : ''
      screenSnapshot = {
        activeBoard: boardTitle,
        windows: briefCtxRes.data.cards.map(c => {
          const opaque = isOpaqueCardEntry(c, c.kind || c.type)
          return {
            id: c.cardId ?? c.id,
            kind: c.kind || c.type || 'card',
            title: opaque ? '' : (c.title || ''),
            ...(opaque ? { opaque: true } : {}),
            board: boardTitle,
            ...ownBoard(c.id ?? c.cardId),
            selected: c.selected === true,
            focused: c.focused === true,
          }
        }),
      }
    }

    return {
      ok: true,
      sessionContext: activeBoardId ? { boardId: activeBoardId, ...(ownCardIds ? { allowedCardIds: ownCardIds } : {}) } : {},
      deskCurrent,
      screenSnapshot,
      sourceReadFailed,
    }
  }

  async function callCardAction(action, args, actionEntry, { signal = null } = {}) {
    if (externalCardForwarder) {
      try {
        const reply = await externalCardForwarder(
          { jsonrpc: JSONRPC, id: ++cardRpcSeq, method: 'tools/call', params: { name: action, arguments: args } },
          { signal },
        )
        if (reply?.error) {
          return {
            result: toolError('INVALID_ARGS', extractErrorText(reply.error) || 'Card tool call rejected', {
              action,
              argsSchema: actionEntry.argsSchema,
            }),
            bridgeSnapshot: null,
          }
        }
        return {
          result: enrichErrorWithSchema(reply?.result || toolError('CARD_CALL_FAILED', 'Empty card MCP response'), actionEntry),
          bridgeSnapshot: null,
        }
      } catch (err) {
        return {
          result: toolError('EGDESK_CARD_MCP_UNREACHABLE', extractErrorText(err) || 'Failed to reach card MCP server', {
            action,
          }),
          bridgeSnapshot: null,
        }
      }
    }

    let sessionContext = {}
    let bridgeSnapshot = null
    let targetCardServer = delegatedCardServer
    if (!cardServer && !cardReader) {
      const refreshed = await refreshBridgeCardSnapshot(signal)
      if (!refreshed.ok) {
        return {
          result: toolError(refreshed.code, refreshed.message, {
            bridgeOrigin: origin,
            action,
          }),
          bridgeSnapshot: { deskCurrent: null, screenSnapshot: null, sourceReadFailed: true },
        }
      }
      sessionContext = refreshed.sessionContext
      bridgeSnapshot = refreshed
      const callReader = createEgdeskReadOnlyCardReader({
        getDeskStore: () => (refreshed.deskCurrent ? { current: () => refreshed.deskCurrent } : null),
        getScreenSnapshot: () => refreshed.screenSnapshot,
      })
      targetCardServer = createAntigravityCardMcpServer({ cardReader: callReader })
    }

    const rpcReply = await targetCardServer.handleRpc(
      { jsonrpc: JSONRPC, id: ++cardRpcSeq, method: 'tools/call', params: { name: action, arguments: args } },
      sessionContext,
    )
    if (rpcReply?.error) {
      return {
        result: toolError('INVALID_ARGS', extractErrorText(rpcReply.error) || 'Card tool call rejected', {
          action,
          argsSchema: actionEntry.argsSchema,
        }),
        bridgeSnapshot,
      }
    }
    return {
      result: sayWhyNoText(enrichErrorWithSchema(rpcReply?.result || toolError('CARD_CALL_FAILED', 'Empty card MCP response'), actionEntry)),
      bridgeSnapshot,
    }
  }

  async function projectStatus() {
    try {
      const result = await projectProbe(origin)
      if (result === 'compatible' || result === 'absent') return result
    } catch (error) {
      if (error?.code === 'BRIDGE_BUILD_MISMATCH') return 'stale'
    }
    return 'mismatch'
  }

  function projectNote(status) {
    // The desk belongs to one checkout, and an installed release runs this file from another folder. Say which folder opens it.
    const folder = env?.EGDESK_PROJECT_DESK_ROOT || path.resolve(APP_ROOT, '../..')
    const cd = /^[\w@%+=:,./-]+$/.test(folder) ? folder : `'${folder.replaceAll("'", "'\\''")}'`
    const open = `cd ${cd} && node apps/firefox-ui-demo/scripts/run-egdesk-project.mjs 를 백그라운드로 실행해 연 뒤(창을 닫을 때까지 끝나지 않는 명령입니다) egdesk({})로 다시 확인하세요. Firefox가 약관이나 개인정보 선택을 띄우면 사용자가 창에서 선택해야 합니다.`
    if (status === 'absent') return '전용 책상과 서버가 꺼져 있어 카드도 읽을 수 없습니다. ' + open
    if (status === 'closed') return '서버는 연결되어 있습니다. desk_inspect로 마지막 저장 상태를 읽을 수 있고, 카드 변경에는 열린 전용 창이 필요합니다. ' + open
    if (status === 'stale') return '전용 서버와 작업 사본의 판이 다릅니다. 진행 중인 작업을 확인한 뒤 같은 판으로 다시 여세요.'
    return '전용 프로필과 서버의 연결을 확인할 수 없어 카드와 작업을 보내지 않았습니다. 작업 사본의 등록 정보를 확인하세요.'
  }

  const portNote = '책상 포트는 1024에서 65535 사이의 정수로 지정하세요. EGDESK_BRIDGE_PORT와 EGDESK_BRIEF_PORT를 확인한 뒤 다시 연결하세요.'
  async function handleGuidanceCall({ signal = null, sessionId = null, callContext = null } = {}) {
    let context
    const project = projectProbe && !invalidBridgePort ? await projectStatus() : null
    if (invalidBridgePort) {
      context = summarizeBridgeContext({ origin: null, inspectRes: { networkError: true, code: 'INVALID_BRIDGE_PORT' } })
      context.note = portNote
    } else if (project && project !== 'compatible') {
      context = summarizeBridgeContext({ origin })
      context.ontologyMapReady = false
      context.note = projectNote(project)
    } else if (typeof getGuidanceContext === 'function') {
      try {
        context = await getGuidanceContext({ signal, origin, sessionId, callContext })
      } catch {
        context = {
          bridgeOrigin: origin,
          reachable: false,
          status: 'unreachable',
          screenEvidence: { source: 'unavailable', image: false },
          note: '현재 EG-Desk 세션 컨텍스트를 읽지 못했습니다.',
          board: null,
          boardRead: false,
          visibleCards: [],
          visibleCardsCount: 0,
          visibleCardsRead: false,
          selectedCards: [],
          selectedCardsRead: false,
          ongoingWork: null,
          ongoingWorkRead: false,
          unavailable: [
            { field: 'board', reason: 'SESSION_CONTEXT_UNAVAILABLE' },
            { field: 'visibleCards', reason: 'SESSION_CONTEXT_UNAVAILABLE' },
            { field: 'selectedCards', reason: 'SESSION_CONTEXT_UNAVAILABLE' },
            { field: 'ongoingWork', reason: 'SESSION_CONTEXT_UNAVAILABLE' },
          ],
        }
      }
    } else {
      const [inspectRes, briefCtxRes, deskCurrentRes, screenRes, stateRes, resourceRes, healthRes] = await Promise.all([
        fetchBridgeJson({ origin, pathname: '/v1/desk/inspect', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/brief/context', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/desk/current', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/screen/snapshot', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/state', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
        fetchBridgeJson({ origin, pathname: '/v1/resource-utilization', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
        fetchBridgeJson({ origin, pathname: '/health', fetchImpl, timeoutMs, maxResponseBytes: effectiveMaxResponseBytes, signal }),
      ])

      context = summarizeBridgeContext({
        origin,
        inspectRes,
        briefCtxRes,
        deskCurrentRes,
        screenRes,
        stateRes,
        resourceRes,
        healthRes,
      })
    }

    if (project) {
      context.projectDesk = project
      if (project === 'compatible' && context.screenOpen === false) context.note = projectNote('closed')
      if (project === 'compatible' && context.screenOpen === true && !context.ontologyMapObstruction) {
        context.note += ' 실제 모습을 점검할 때는 desk_look으로 이 전용 책상의 화면을 확인하세요.'
      }
    }
    if (signal?.aborted) {
      return toolError('GUIDANCE_ABORTED', '지침 조회가 취소되어 세션을 시작하지 못했습니다.')
    }

    // Mark session guided and issue sessionToken ONLY AFTER bridge/context queries finish,
    // so concurrent `{}` + `action` calls cannot bypass guidance ordering.
    const session = getOrCreateSession(sessionId)
    if (!session.token) {
      session.token = `egd-sess-${randomBytes(16).toString('hex')}`
    }
    session.guided = true
    const sessionToken = session.token

    // Count the release notice in the same budget as the action list and
    // cards. A connection can survive several switches of the installed build.
    const serverCode = getServerCode?.()
    const firstAction = catalog.list[0]?.action || 'desk_inspect'
    const configuredLimit = Number.isSafeInteger(guidanceOutputLimitTokens) && guidanceOutputLimitTokens > 0
      ? guidanceOutputLimitTokens : Infinity
    const guidanceLimit = Math.min(configuredLimit, session.guidanceLimit ?? Infinity)
    const limited = Number.isFinite(guidanceLimit)
    const buildGuidance = (rules, guidanceContext = context, { actionsView = catalog.list, actionsNote = null } = {}) => toolOk({
      ok: true,
      mode: 'guidance',
      sessionToken,
      ...(serverCode && { serverCode }),
      usage: {
        instruction:
          '이후 작업은 egdesk 도구에 { action, args, sessionToken }을 전달해 실행하세요. 현재 상황을 다시 확인하려면 action 없이 {}로 다시 호출하면 됩니다.',
        example: {
          action: firstAction,
          args: {},
          sessionToken,
        },
      },
      context: guidanceContext,
      rules,
      actions: actionsView,
      ...(actionsNote ? { actionsNote } : {}),
    }, limited ? { compact: true } : { format: linedJson })

    // 규칙 절은 문서 길이와 무관하게 예산 안으로 맞춘다(원문 앞부분 + 잘림 표시 + 전체 읽는 법).
    const readFullHow = buildGuidanceReadFullHow({ readSourceAction: catalog.byName.get('egdesk_read_source') || null })
    const fitRules = budget => fitEgdeskWorkingRulesToBudget(workingRules, { budgetBytes: budget, readFullHow })
    const staticBudget = Number.isSafeInteger(rulesBudgetBytes) && rulesBudgetBytes >= 0 ? rulesBudgetBytes : EGDESK_GUIDANCE_RULES_BUDGET_BYTES
    if (!limited) return buildGuidance(fitRules(staticBudget), context, guidanceActionList(catalog.list))

    // 도구 출력 한도가 있는 경로: 실제 응답(JSON 이스케이프 포함)을 직접 재서 한도 안에 든다.
    // 순서: 카드 목록을 카드 몫(EGDESK_GUIDANCE_CARDS_BUDGET_BYTES) 안으로 맞춘 뒤, 남는 한도에서 규칙 원문을 가장 많이 싣는다.
    // 규칙을 최소(절마다 최소 몫)로 줄여도 못 들면 카드 몫을 절반씩 줄여 다시 시도한다(카드 수와 무관하게 전달되도록).
    const target = Math.floor(guidanceLimit * EGDESK_GUIDANCE_OUTPUT_MARGIN)
    // The CLI checks the UTF-8 text itself. Explicit transport budgets still
    // use the more conservative bound including the surrounding MCP envelope.
    const sizeOf = session.guidanceLimit && !Number.isFinite(configuredLimit)
      ? response => utf8Bytes(response.content[0].text)
      : claudeToolResultBound
    const listActionName = ['egdesk_list_cards', 'egdesk_list_context', 'desk_inspect'].find(name => catalog.byName.has(name)) || null
    // action 목록은 전체로 먼저 맞춘다(도구가 적은 보통의 경우는 여기서 끝난다). 한 목록에서 카드 몫을 줄여 가며 규칙을 COMFORT 몫 이상 싣는 조합이
    // 없으면 목록을 한 단계 줄여 다시 한다(규칙 뒷부분은 다시 읽을 길이 없고 action 스키마는 INVALID_ARGS 오류로 다시 받으므로 규칙을 먼저 지킨다).
    // 마지막 단계에서도 COMFORT 몫에 못 미치면 규칙을 가장 많이 싣는 조합(같으면 카드를 더 싣는 쪽)을 쓴다.
    const comfortBytes = Math.min(EGDESK_GUIDANCE_RULES_COMFORT_BYTES, staticBudget)
    const actionsAt = level => {
      const actionsView = compactActionsForGuidance(catalog.list, level)
      // Save space for the current cards before elaborating on legacy tools.
      return { actionsView: level === 'names' && session.guidanceLimit
        ? actionsView.map(a => a.legacy ? { action: a.action, legacy: true, required: a.required, optional: a.optional } : a)
        : actionsView, actionsNote: buildGuidanceActionsNote(level) }
    }
    const staticRules = fitRules(staticBudget)
    let bestAtLastLevel = null
    for (const [levelIndex, level] of EGDESK_GUIDANCE_ACTIONS_LEVELS.entries()) {
      const lastLevel = levelIndex === EGDESK_GUIDANCE_ACTIONS_LEVELS.length - 1
      const actionsOptions = actionsAt(level)
      for (const cardsBudgetBytes of [1, 0.5, 0.25, 0.125, 0].map(ratio => Math.floor(EGDESK_GUIDANCE_CARDS_BUDGET_BYTES * ratio))) {
        const fittedContext = fitGuidanceContextToBudget(context, { cardsBudgetBytes, listActionName })
        const built = new Map()
        const buildFor = budget => {
          if (!built.has(budget)) built.set(budget, buildGuidance(budget === staticBudget ? staticRules : fitRules(budget), fittedContext, actionsOptions))
          return built.get(budget)
        }
        const found = findLargestFeasibleBudget({
          maxBudget: staticBudget,
          targetBytes: target,
          measure: budget => sizeOf(buildFor(budget)),
        })
        // 규칙 최소로도 못 들었다: 같은 목록에서는 카드 몫을 줄여 본다(카드는 action 으로 다시 읽는다).
        if (!found.fits) continue
        if (found.budget >= comfortBytes || (lastLevel && session.guidanceLimit)) {
          // Before cutting the last lines of a short document, see whether
          // shorter action descriptions fit all the rules, schemas and cards.
          if (found.budget < staticBudget && !staticRules.truncated) {
            for (const leaner of EGDESK_GUIDANCE_ACTIONS_LEVELS.slice(levelIndex + 1)) {
              if (leaner === 'names') break
              const complete = buildGuidance(staticRules, fittedContext, actionsAt(leaner))
              if (sizeOf(complete) <= target) return complete
            }
          }
          return buildFor(found.budget)
        }
        if (lastLevel && (!bestAtLastLevel || found.budget > bestAtLastLevel.budget)) bestAtLastLevel = { budget: found.budget, response: buildFor(found.budget) }
      }
    }
    if (bestAtLastLevel) return bestAtLastLevel.response
    // 규칙을 절마다 최소로 줄여도 못 든다(웹 카드 조작을 허락한 말: 도구 23~27개). 이 응답이 오류로 바뀌면 sessionToken 이 가지 않아 그 대화는
    // 어떤 도구도 못 쓴다. 그래서 규칙은 제목과 읽는 자리만 남기고, 그래도 안 되면 action 설명도 빼고 보낸다.
    const rulesAsTitles = guidanceRulesAsTitles(workingRules, readFullHow)
    for (const level of ['names', 'required']) {
      for (const cardsBudgetBytes of [EGDESK_GUIDANCE_CARDS_BUDGET_BYTES, 0]) {
        const response = buildGuidance(rulesAsTitles, fitGuidanceContextToBudget(context, { cardsBudgetBytes, listActionName }),
          { actionsView: compactActionsForGuidance(catalog.list, level), actionsNote: buildGuidanceActionsNote(level) })
        if (sizeOf(response) <= target) return response
      }
    }
    // 그래도 못 든다(도구 수가 비정상으로 많은 경우). 아무것도 쓸데없이 깎지 않은 응답을 돌려주고, 한도 검사(호출하는 쪽)가 그대로 오류로 알리게 한다.
    return buildGuidance(fitRules(staticBudget), fitGuidanceContextToBudget(context, { cardsBudgetBytes: EGDESK_GUIDANCE_CARDS_BUDGET_BYTES, listActionName }))
  }

  async function callTool(name, rawArgs = {}, { signal = null, sessionId = null, callContext = null } = {}) {
    if (name !== EGDESK_UNIFIED_MCP_TOOL_NAME) {
      return toolError(
        'UNKNOWN_TOOL',
        `알 수 없는 도구 '${sanitizeText(String(name), 64)}'입니다. 단일 도구 '${EGDESK_UNIFIED_MCP_TOOL_NAME}'만 사용할 수 있습니다.`,
        {
          expectedTool: EGDESK_UNIFIED_MCP_TOOL_NAME,
          expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
        },
      )
    }

    if (rawArgs !== undefined && !plainObject(rawArgs)) {
      return toolError('INVALID_INPUT', 'egdesk 도구 입력은 객체({ action?, args?, sessionToken? })여야 합니다.', {
        expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
      })
    }

    const input = rawArgs || {}
    const rawAction = input.action
    const hasAction = typeof rawAction === 'string' && rawAction.trim().length > 0
    const topCheck = validateArgsAgainstSchema(input, EGDESK_UNIFIED_MCP_TOOL.inputSchema, 'input', hasAction ? { skipTopKeys: new Set(['args']) } : {})
    if (!topCheck.ok) {
      return toolError('INVALID_INPUT', `잘못된 egdesk 입력입니다: ${topCheck.errors.join('; ')}`, {
        validationErrors: topCheck.errors,
        expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
      })
    }

    // 1) No action -> guidance hook (returns context, rules, action catalog + schemas, session token)
    if (!hasAction) {
      return handleGuidanceCall({ signal, sessionId, callContext })
    }

    // Finish exactly once, including writes. Keep errors, redaction and any
    // attached image intact when a release changed since the first call.
    const result = await callAction(input, { signal, sessionId, callContext })
    const serverCode = getServerCode?.()
    if (!serverCode || serverCode.status === 'unchanged') return result
    const [first, ...rest] = result.content
    if (first?.type === 'text') {
      let data
      try { data = JSON.parse(first.text) } catch { /* plain text */ }
      if (plainObject(data)) {
        return { ...result, content: [{ ...first, text: linedJson({ ...data, serverCode }) }, ...rest] }
      }
    }
    return { ...result, content: [...result.content, { type: 'text', text: JSON.stringify({ serverCode }) }] }
  }

  async function callAction(input, { signal, sessionId, callContext }) {
    const rawAction = input.action
    // 2) Order enforcement: reject any action before this session's initial guidance call completes
    const session = getSession(sessionId)
    if (!session || !session.guided) {
      return toolError(
        'GUIDANCE_REQUIRED',
        '먼저 action 없이 egdesk 도구를 호출({})해 현재 EG-Desk 상황과 작업 지침을 확인한 뒤 action을 실행하세요.',
        {
          nextStep: { tool: EGDESK_UNIFIED_MCP_TOOL_NAME, arguments: {} },
          expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
        },
      )
    }

    // 3) Require and verify per-session sessionToken on every action call
    if (typeof input.sessionToken !== 'string' || !input.sessionToken.trim()) {
      return toolError(
        'SESSION_TOKEN_REQUIRED',
        'action을 실행하려면 먼저 action 없이 egdesk 도구를 호출({})해 받은 sessionToken을 함께 전달해야 합니다.',
        {
          nextStep: { tool: EGDESK_UNIFIED_MCP_TOOL_NAME, arguments: {} },
          expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
        },
      )
    }
    if (!safeEqual(input.sessionToken, session.token)) {
      return toolError(
        'INVALID_SESSION_TOKEN',
        '유효하지 않은 sessionToken입니다. 먼저 action 없이 egdesk 도구를 호출({})해 발급된 세션 토큰을 사용하세요.',
        {
          nextStep: { tool: EGDESK_UNIFIED_MCP_TOOL_NAME, arguments: {} },
        },
      )
    }

    if (invalidBridgePort) return toolError('INVALID_BRIDGE_PORT', portNote)

    // 4) Lookup action
    if (rawAction.trim() === 'desk_look' && !projectProbe) return toolError('PROJECT_DESK_ONLY', DESK_LOOK_UNAVAILABLE)
    const actionName = rawAction.trim()
    const actionEntry = catalog.byName.get(actionName)
    if (!actionEntry) {
      return toolError(
        'UNKNOWN_ACTION',
        `알 수 없는 action '${sanitizeText(actionName, 64)}'입니다. 사용 가능한 action 중 하나를 지정하세요.`,
        {
          availableActions: catalog.list.map(a => ({
            action: a.action,
            group: a.group,
          })),
          expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
        },
      )
    }

    // 5) Validate args against the selected action's schema
    const actionArgs = input.args === undefined ? {} : input.args
    const argsCheck = validateArgsAgainstSchema(actionArgs, actionEntry.argsSchema, 'args')
    if (!argsCheck.ok) {
      return toolError(
        'INVALID_ARGS',
        `action '${actionName}'의 args가 스키마와 일치하지 않습니다: ${argsCheck.errors.join('; ')}`,
        {
          action: actionName,
          validationErrors: argsCheck.errors,
          argsSchema: actionEntry.argsSchema,
        },
      )
    }

    // Additional non-empty string guard for required ID fields
    if (actionName === 'egdesk_read_card' && (!actionArgs.cardId || !actionArgs.cardId.trim())) {
      return toolError('INVALID_ARGS', "action 'egdesk_read_card' requires a non-empty cardId string", {
        action: actionName,
        argsSchema: actionEntry.argsSchema,
      })
    }
    if ((actionName === 'egdesk_brief_dismiss' || actionName === 'egdesk_update_brief') && (!actionArgs.id || !actionArgs.id.trim())) {
      return toolError('INVALID_ARGS', `action '${actionName}' requires a non-empty id string`, {
        action: actionName,
        argsSchema: actionEntry.argsSchema,
      })
    }

    // A long-lived T3 connection can outlive its bridge. Recheck before
    // handing any card data or command to the configured loopback port.
    if (projectProbe) {
      const project = await projectStatus()
      if (project !== 'compatible') return toolError('PROJECT_DESK_UNAVAILABLE', projectNote(project), { projectDesk: project })
    }

    if (actionEntry.group === 'look') {
      const { cardId } = actionArgs
      if (cardId !== undefined && !DESK_LOOK_CARD_ID.test(cardId)) {
        return toolError('INVALID_CARD_ID', 'desk_inspect에서 읽은 카드 ID를 사용하세요.')
      }
      const query = cardId ? '?' + new URLSearchParams({ cardId }) : ''
      const reply = await fetchBridgeJson({ origin, pathname: '/v1/desk/look' + query, fetchImpl, signal,
        headers: { 'X-EGDesk-Project-Profile': env.EGDESK_PROJECT_DESK || '' },
        timeoutMs: Math.max(effectiveTimeoutMs, 6000), maxResponseBytes: Math.min(effectiveMaxResponseBytes, DESK_LOOK_REPLY_LIMIT) })
      if (!reply.ok) {
        const code = reply.data?.code
        if (['DESK_SURFACE_OFFLINE', 'DESK_SURFACE_DISCONNECTED'].includes(code)) return toolError(code, projectNote('closed'))
        if (code === 'CARD_OUTSIDE_VIEW') return toolError(code, '이 카드가 보이는 범위를 찾지 못했습니다. desk_inspect로 현재 보드를 확인하거나 카드 ID 없이 화면을 보세요.')
        return toolError('DESK_LOOK_UNAVAILABLE', '전용 책상 화면을 읽지 못했습니다. 같은 작업 사본에서 전용 창을 연 상태인지 확인하세요.')
      }
      const shot = readDeskLookImage(reply.data)
      if (!shot) return toolError('DESK_LOOK_UNAVAILABLE', '전용 책상에서 사용할 수 있는 화면 그림을 받지 못했습니다.')
      let imagePath
      try { imagePath = lookFiles.save(shot.bytes) }
      catch { return toolError('DESK_LOOK_FILE_UNAVAILABLE', '화면 그림을 저장할 비공개 임시 폴더를 준비하지 못했습니다.') }
      const result = toolOk({ ok: true, imagePath, width: shot.width, height: shot.height,
        screenCheck: shot.obstruction
          ? '책상이 가려져 카드 내용을 확인할 수 없습니다. 가림이 사라진 뒤 desk_look으로 다시 확인하세요.'
          : '그림 없이 경로만 보이면 이 응답의 imagePath를 이미지로 여세요. Antigravity에서는 read_file의 Path에 넣으세요. 그림을 읽지 못하면 화면을 확인하지 못했다고 알려 주세요.',
        ...describeDeskLook(shot) })
      result.content.push({ type: 'image', mimeType: 'image/jpeg', data: shot.data })
      return result
    }

    // 6) Delegate to existing handler (zero handler duplication)
    if (useCustomActions) {
      const exec = customExecutorByName.get(actionName)
      const res = await exec(actionArgs, { signal, sessionId, callContext })
      if (legacyRedactor) {
        // 엔진 경로의 카드 읽기 도구는 방 범위·가림을 스스로 적용한다: 브리지를 다시 읽지 않고 응답 안의 표시로만 같은 규칙을 적용한다.
        return legacyRedactor.redactResult(actionName, enrichErrorWithSchema(res, actionEntry), { signal, deskState: null, screenSnapshot: null })
      }
      return enrichErrorWithSchema(res, actionEntry)
    }
    if (actionEntry.group === 'desk') {
      let res = await deskServer.callTool(actionName, actionArgs, { signal })
      if (projectProbe && res.isError) {
        const body = JSON.parse(res.content[0].text)
        if (['DESK_SURFACE_OFFLINE', 'DESK_SURFACE_DISCONNECTED'].includes(body.code)) {
          res = { ...res, content: [{ type: 'text', text: JSON.stringify({
            ...body, error: projectNote('closed'), projectDesk: 'closed',
          }) }] }
        }
      }
      if (projectProbe && actionName === 'desk_annotate' && !res.isError) {
        const body = JSON.parse(res.content[0].text)
        res = toolOk({ ...body, screenCheck: 'desk_look으로 놓이거나 바뀐 카드를 눈으로 확인하세요.' })
      }
      if (legacyRedactor) return legacyRedactor.redactResult(actionName, enrichErrorWithSchema(res, actionEntry), { signal })
      return enrichErrorWithSchema(res, actionEntry)
    }
    if (actionEntry.group === 'brief') {
      const res = await briefServer.callTool(actionName, actionArgs, { signal })
      if (legacyRedactor) return legacyRedactor.redactResult(actionName, enrichErrorWithSchema(res, actionEntry), { signal })
      return enrichErrorWithSchema(res, actionEntry)
    }
    if (actionEntry.group === 'card') {
      const { result: res, bridgeSnapshot } = await callCardAction(actionName, actionArgs, actionEntry, { signal })
      if (legacyRedactor) {
        // Round 20261215 R9FIX (M1): only the bridge-backed reader re-reads the desk state and screen snapshot inside callCardAction
        // (refreshBridgeCardSnapshot). The external card MCP forwarder and an injected cardServer/cardReader read nothing from the bridge
        // there, so their replies are judged on sources the redactor reads itself: a failed read empties host, url and title (R5-L4, fail
        // closed) instead of passing a never-read snapshot with sourceReadFailed=false. The engine path (customActions) returns above, unchanged.
        if (externalCardForwarder || cardServer || cardReader) return legacyRedactor.redactResult(actionName, res, { signal })
        // 카드 읽기 직전에 다시 읽은 데스크 상태·화면 스냅샷으로 판정한다(같은 출처, 추가 요청 없음, 동시 호출 간 격리).
        return legacyRedactor.redactResult(actionName, res, {
          signal,
          deskState: bridgeSnapshot?.deskCurrent?.state ?? null,
          screenSnapshot: bridgeSnapshot?.screenSnapshot ?? null,
          sourceReadFailed: bridgeSnapshot ? bridgeSnapshot.sourceReadFailed : true,
        })
      }
      return res
    }

    return toolError('UNKNOWN_ACTION', `Unsupported action group for '${actionName}'`, {
      expectedSchema: EGDESK_UNIFIED_MCP_TOOL.inputSchema,
    })
  }

  async function handleMessage(message, { signal = null, sessionId = null, callContext = null } = {}) {
    if (!plainObject(message) || message.jsonrpc !== JSONRPC || typeof message.method !== 'string') {
      return {
        jsonrpc: JSONRPC,
        id: jsonRpcId(message?.id) ?? null,
        error: { code: INVALID_REQUEST, message: 'Invalid JSON-RPC 2.0 request' },
      }
    }
    const id = jsonRpcId(message.id)
    // Notifications have no id and expect no reply.
    if (id === undefined) {
      return null
    }

    switch (message.method) {
      case 'initialize': {
        const paramsObj = plainObject(message.params) ? message.params : null
        const asked = paramsObj?.protocolVersion
        deskServer?.introduce(paramsObj?.clientInfo)
        // A client hint may only narrow output. It grants no access and does
        // not mark this session guided or issue a token.
        if (paramsObj?.clientInfo?.name === 'antigravity-client') {
          getOrCreateSession(sessionId).guidanceLimit = ANTIGRAVITY_INLINE_BYTES
        }
        return {
          jsonrpc: JSONRPC,
          id,
          result: {
            protocolVersion: EGDESK_UNIFIED_MCP_PROTOCOL_VERSIONS.includes(asked)
              ? asked
              : EGDESK_UNIFIED_MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: EGDESK_UNIFIED_MCP_SERVER_NAME,
              version: EGDESK_UNIFIED_MCP_SERVER_VERSION,
            },
            instructions: (projectProbe ? EGDESK_PROJECT_DESK_NOTE : useCustomActions ? '' : EGDESK_USER_DESK_NOTE) + EGDESK_UNIFIED_MCP_INSTRUCTIONS,
          },
        }
      }
      case 'ping':
        return { jsonrpc: JSONRPC, id, result: {} }
      case 'tools/list':
        return { jsonrpc: JSONRPC, id, result: { tools: structuredClone(exposedTools) } }
      case 'tools/call': {
        const params = plainObject(message.params) ? message.params : null
        if (!params || typeof params.name !== 'string' || !params.name) {
          return {
            jsonrpc: JSONRPC,
            id,
            error: { code: INVALID_PARAMS, message: 'tools/call requires params.name' },
          }
        }
        if (params.arguments !== undefined && !plainObject(params.arguments)) {
          return {
            jsonrpc: JSONRPC,
            id,
            error: { code: INVALID_PARAMS, message: 'params.arguments must be an object' },
          }
        }
        const result = await callTool(params.name, params.arguments || {}, { signal, sessionId, callContext })
        return { jsonrpc: JSONRPC, id, result }
      }
      default:
        return {
          jsonrpc: JSONRPC,
          id,
          error: { code: METHOD_NOT_FOUND, message: `Method '${sanitizeText(message.method, 64)}' is not supported` },
        }
    }
  }

  return {
    origin,
    tools: exposedTools,
    actions: catalog.list,
    dispose: () => lookFiles?.dispose(),
    callTool,
    handleMessage,
    isGuided: (sessionId = null) => getSession(sessionId)?.guided === true,
    currentSessionToken: (sessionId = null) => getSession(sessionId)?.token ?? null,
    clearSession: (sessionId = null) => {
      sessions.delete(resolveSessionKey(sessionId))
    },
  }
}
