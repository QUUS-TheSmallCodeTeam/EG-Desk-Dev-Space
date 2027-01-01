// 다른 컴퓨터와 나눌 글의 모양. 이 컴퓨터에서 사람의 말로 정한 쪽을 옮길 수 있는 글로 바꾸고, 받은 글을 이 위키의 쪽으로 바꾼다.
// 글을 잘라서 통과시키지 않는다. 갈래와 까닭을 옮길 수 없으면 그 칸을 통째로 빼고, 받는 쪽에는 정한 컴퓨터에 더 있다고 적는다.
import { createHash } from 'node:crypto'
import { hasHashedQuote } from './corrections.mjs'
import { bodyOf, decidedByUser } from './formatter.mjs'
import { teamPrivateText } from './team-decision.mjs'
import { sharedFile, validateSharedPage } from './wiki-sync.mjs'

// 이 컴퓨터에서만 맞는 말. 다른 컴퓨터로 가면 다른 곳을 가리키거나 틀린 말이 된다.
const HERE = [
  /(?<![가-힣])(?:이|내|제)\s?(?:맥(?![락스])|컴퓨터|기기|노트북|데스크톱|PC)/iu,
  /(?:^|[\s(,=:])(?:~|\.{0,2}\/(?:Users|home|root|private|tmp|var|opt|usr|etc|Volumes|Applications|Library|System|mnt|srv)(?![\p{L}\p{N}_-]))/u,
  /\blocalhost\b|\b\d{1,3}(?:\.\d{1,3}){3}\b|포트\s*(?:번호\s*)?\d{2,5}|\d{2,5}\s*번?\s*포트/iu,
  /(?:메모리|램|RAM|디스크|저장\s?공간|스왑|배터리|CPU)[^\n.,]{0,16}\d\s*(?:[KMGT]i?B|메가|기가|테라|%|퍼센트|코어)|부하[^\n.,]{0,8}\d/iu,
  /(?:지금|현재|요즘)[^\n.]{0,20}(?:메모리|디스크|저장\s?공간|스왑|배터리|부하)/u,
]
const here = text => HERE.some(pattern => pattern.test(text))
// 사람 이름. 붙여 쓴 것은 성으로 시작하는 세 글자만 본다. 이용자님처럼 '자'로 끝나는 말과 글씨는 이름이 아니다.
const NAMED = new RegExp('(?<![가-힣])(?:[가-힣]{2,4}\\s+|[강고곽구권기길김남노도류마문민박반방배백변서석선설성소손송신심안양엄여연염오왕우원위유윤이임장전정조주지진차채천최추표하한함허현홍황][가-힣]{2}(?<![자글]))' +
  '(?:님|씨)(?:께서?|에게|한테|의|이|가|은|는|을|를|과|와|도|만|이랑|하고)?(?![가-힣])', 'u')
const personal = text => teamPrivateText(text) || NAMED.test(text)

/** 올리지 않는 까닭. 사람이 team share status에서 읽는다. */
export const UNSHARED = Object.freeze({
  directive: '한 일에만 걸린 지시라 올리지 않아요',
  here: '이 컴퓨터에만 걸리는 말(경로, 주소, 기기 상태)이 있어 올리지 않아요',
  private: '비밀값이나 개인 정보처럼 보이는 글이 있어 올리지 않아요',
  quote: '사람이 한 말이 그대로 들어 있어 올리지 않아요',
  unsafe: '따옴표, 괄호 표식이나 명령처럼 보이는 글이 있어 올리지 않아요',
  refused: '공동 판이 받지 않았어요. 공동 판을 맡은 컴퓨터의 플러그인도 새 판인지 확인해 주세요',
  gone: '공동 판에서 이미 거둔 글이라 다시 올리지 않아요',
})

/** 다른 컴퓨터에서 받아 그대로 둔 쪽. 여기서 사람이 고쳤으면 이 컴퓨터가 정한 글이 된다. */
export const fromElsewhere = page => page.provenance?.record === 'shared' && !page.appEdited
/** 말로 정한 쪽의 번호. 저장소에서 온 쪽은 저장소로 오가므로 공동 판으로 올리지도 덮지도 않는다. */
export const spokenId = id => /^(?:note|fix)\//.test(id)
export const decidedHere = page => spokenId(page.id) && decidedByUser(page) && !fromElsewhere(page)

/** 공동 판에서 쓰는 번호. 앱에서 고치면 이 컴퓨터에서는 번호 뒤에 표시가 붙은 새 쪽이 되지만, 다른 컴퓨터에는 같은 글의 새 판이다. */
export const sharedId = id => id.split(':r')[0]
/** 사람이 말한 때. 앱에서 고친 글은 고친 때다. */
const saidWhen = page => page.saidAt && !(page.appEdited && page.updatedAt > page.saidAt) ? page.saidAt : page.updatedAt

/** 판 번호를 뺀 내용의 지문. 같은 글을 다시 보내거나 다시 들이지 않게 견준다. */
export const printOf = ({ sourceRev, ...page }) => createHash('sha256').update(JSON.stringify(page)).digest('hex').slice(0, 32)

const FOOT = /^(?:근거|읽을 때|바로잡는 쪽|지시 범위): /
const WHY = '까닭: ', NO_WHY = [WHY + '적혀 있지 않음', WHY + '정한 컴퓨터의 위키에 있음. 갈래가 더 있으면 그것도 거기에 있음']
const KEPT = '앞서 이 컴퓨터에 적어 둔 것:'
const oneLine = text => text.replace(/\s+/g, ' ').trim()
/** 요지와 근거 줄을 뺀 나머지 본문. */
function linesOf(page) {
  const [first, ...rest] = bodyOf(page).split(/\n\s*\n/)
  return [...(oneLine(first) === oneLine(page.summary) ? [] : [first]), ...rest].join('\n').split('\n')
    .map(line => line.trimEnd()).filter(line => line.trim() && !FOOT.test(line) && !NO_WHY.includes(line))
}
const detailOf = page => linesOf(page).filter(line => line !== KEPT)

/** 이 컴퓨터의 쪽을 옮길 글로. 옮길 수 없으면 까닭(UNSHARED의 이름)을 준다. */
export function sharedPage(page) {
  const { title, summary, area, kind, readWhen, until, corrects, provenance } = page
  if (provenance.directive) return { ok: false, why: 'directive' }
  const said = texts => Boolean(provenance.quoteHash) && hasHashedQuote(texts.join(' '), provenance)
  // 언제 읽는 글인지는 받은 컴퓨터에서도 제 자리를 가리키므로, '이 맥에서'라고 적혀 있어도 된다.
  if ([title, summary].some(here)) return { ok: false, why: 'here' }
  if ([title, summary, readWhen].some(personal)) return { ok: false, why: 'private' }
  if (said([title, summary, readWhen])) return { ok: false, why: 'quote' }
  const files = page.fileGlobs.filter(sharedFile).slice(0, 20)
  const core = { id: sharedId(page.id), title, summary, readWhen, area, kind, sourceRev: page.rev, saidAt: saidWhen(page),
    ...(until && { until }), ...(corrects && { corrects: sharedId(corrects) }), ...(files.length && { files }) }
  const detail = detailOf(page)
  const whole = !detail.some(line => here(line) || personal(line)) && !said(detail) && validateSharedPage({ ...core, detail })
  const checked = whole && whole.ok ? whole : validateSharedPage(core)
  return checked.ok ? checked : { ok: false, why: 'unsafe' }
}

/** 받은 판이 덮을 이 컴퓨터의 쪽에서, 고친 컴퓨터가 보지 못했거나 옮기지 못한 줄. 말없이 없애지 않고 새 판에 함께 적는다. */
export function unseenElsewhere(own, got) {
  if (!own) return []
  const lines = linesOf(own)
  if (fromElsewhere(own)) return lines.includes(KEPT) ? lines.slice(lines.indexOf(KEPT) + 1).filter(line => !line.startsWith(WHY)) : []
  const { ok, page } = sharedPage(own)
  return ok && page.detail && got.detail ? [] : [...(ok ? [] : [own.summary]), ...lines].filter(line => line !== KEPT && !line.startsWith(WHY))
}

/** 받은 글을 이 위키의 쪽으로. kept는 이 컴퓨터에 함께 남길 줄이다. */
export function localPage({ sourceRev, files = [], detail, until, corrects = null, ...page }, print, kept = []) {
  const why = detail?.findLast(line => line.startsWith(WHY)) ?? NO_WHY[detail ? 0 : 1]
  const part = lines => lines.length ? ['', ...lines] : []
  return {
    ...page, corrects, correctionState: corrects ? 'pending' : null,
    body: [page.summary, ...part((detail ?? []).filter(line => line !== why)), ...part(kept.length ? [KEPT, ...kept] : []), '',
      why, '근거: 사람이 한 말 (다른 컴퓨터에서 원문과 대조함)', `읽을 때: ${page.readWhen}`, ...(corrects ? [`바로잡는 쪽: ${corrects}`] : [])].join('\n'),
    aliases: [], fileGlobs: files, pairedTests: [], sources: [], authoredBy: 'ai', decidedBy: 'user', rankTier: 3, pinned: false,
    provenance: { kind: 'said', verified: 'said', record: 'shared', print, ...(until && { until }) },
  }
}
