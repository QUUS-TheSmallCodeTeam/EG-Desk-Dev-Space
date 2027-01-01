// 사람이 앞 답을 되묻거나 나무란 것을 세어, 위키와 훅의 어디를 보강할지 알려 준다. 알려 주기만 하고 스스로 고치지 않는다.
// 말, 인용, 직전 답은 저장하지 않는다. 남기는 것은 확률 하나, 표지, 그때 붙어 있던 쪽과 답이 어긴 기준의 id, 까닭뿐이고,
// 바로잡은 말은 위키에 남았는지 맞춰 보려고 짧게 자른 해시만 14일 동안 둔다.
import { createHash } from 'node:crypto'
import { hasAssistantCitation, spokenMessage, unwrapT3Prompt, withoutAttachments } from './conversation.mjs'
import { WikiError, transaction } from './schema.mjs'
import { spoken } from './selector.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'
import { ANSWER_KINDS, SKIP_KINDS } from './answer-check.mjs'
import { createFixRequests, fixClosed, needsFix, sinceClosed } from './fix-requests.mjs'

/** 까닭: 위키에 없음, 있는데 안 붙음, 붙었는데 낡음, 붙었는데 안 지켜짐, 도구의 고장, 위키와 상관없음. */
export const CAUSES = Object.freeze(['absent', 'unattached', 'outdated', 'unheeded', 'machinery', 'unrelated'])
const PAGE_CAUSES = ['unattached', 'outdated', 'unheeded']
/** 되묻거나 못마땅한 말로 세는 확률(%). 다시 재는 명령(tests/bench/decision.mjs)도 이 값을 쓴다. */
export const REACTION_PCT = 35
const FLOOR = { miss1: 0.6, fix: 0.6, miss2: 0.9, miss3: 0.8, change: 0.8, strong: 0.3, reactionPct: REACTION_PCT, overChange: 50 }
const REACTIONS = ['correction', 'complaint', 'urging', 'unclear']
const KEEP_DAYS = 14
const DAY = 86_400_000
/** 남기지도, 남길 것이 없다고 하지도 않은 말. */
const UNKEPT = ['open', 'reminded']
const TURN = /^([0-9a-f]{16}):([1-9]\d{0,6})$/

/**
 * 결정 모델의 확률로 이번 말을 어떻게 다룰지 정한다. 위에서부터 먼저 맞는 하나다.
 * approvedLine은 한 낱말 동의로 확인된 줄(코드가 글자로 견준다), asked는 직전 답이 위키에 적을지 물었는지다.
 */
export function evaluateTurn(turn, { approvedLine = null, asked = false } = {}) {
  const mass = turn.kind && REACTIONS.reduce((sum, name) => sum + (turn.kind[name] ?? 0), 0)
  const reactionPct = mass === null || turn.blame === null ? null : Math.round(((mass + turn.blame) / 2) * 100)
  const flags = { fix: turn.fix >= FLOOR.fix, miss1: turn.miss1 >= FLOOR.miss1, miss2: turn.miss2 >= FLOOR.miss2, miss3: turn.miss3 >= FLOOR.miss3, approval: approvedLine !== null }
  // 지시 변경 추정은 대조 안내에만 쓴다. 기록 확인에 대한 답은 제외하고 반응 합계와 저장 표지는 그대로 둔다. 반응이 절반을 넘으면 반응으로 본다.
  const change = turn.kind?.change
  const reviewChange = !asked && Number.isFinite(reactionPct) && Number.isFinite(change) && change >= FLOOR.change && change <= 1
  const action = flags.approval ? 'write_approved_line'
    : flags.miss1 && (!asked || flags.fix) ? 'miss_report'
      : flags.fix ? 'correction_flow'
        : !asked && (flags.miss2 || flags.miss3) ? 'count_only_confirm'
          : reactionPct >= (reviewChange ? FLOOR.overChange : FLOOR.reactionPct) ? 'count_only_reaction'
            : reviewChange ? 'review_instruction_change' : 'none'
  return { action, correction: ['miss_report', 'correction_flow'].includes(action), reactionPct, strongly: (turn.strength?.strong ?? 0) >= FLOOR.strong, flags }
}

// Without a model, count only explicit comments about the preceding answer
// or the assistant's own action. Durable instructions still use correctionCue.
export function localTurnReaction(prompt, previousAnswer) {
  if (!previousAnswer) return null
  const text = ownTextOf(prompt).replace(QUOTED, ' ').trim()
  if (!text || ASIDE.some(rule => rule.test(text))) return null
  const explicit = /(?:다시|또)\s*(?:묻|물어|요청하|확인하)|이미\s*(?:답했|말했|알려)|왜\s*[^.!?\n]{0,38}(?:멈|넘기|미루|누락|놓쳤)|(?:답|설명)(?:이|을|에서)\s*[^.!?\n]{0,28}(?:틀렸|잘못|빠졌|헷갈)|\b(?:already answered|why did you stop|why are you asking again)\b/iu
  if (!explicit.test(text)) return null
  const strongly = /[!！]{2,}|(?:몇\s*번|도대체|또\s*왜)/u.test(text)
  return { action: 'count_only_reaction', correction: false, reactionPct: FLOOR.reactionPct, strongly, flags: { localReaction: true } }
}

/** 이번 말을 받은 AI에게 붙일 한두 줄. id는 까닭을 남길 때 쓰는 턴 이름표다. cited는 답을 인용해 단 말이라 그 댓글만 남긴다는 뜻이다. */
export function noteFor(action, id, { automatic = false, cited = false } = {}) {
  const cause = automatic ? '' : `앞 답이 왜 어긋났는지 알면 wiki_record_feedback에 turn "${id}"와 까닭(${CAUSES.join(', ')})을 남겨 주세요.`
  const fix = cited ? KEEP_NOTE : `이 말은 바로잡음이거나 앞으로도 지킬 말로 보여요. 이 일이 끝난 뒤에도 남길 내용이면 wiki_record_correction으로 남겨 주세요(userMessage에 이번 말 전체, evidence.quote에 그 말의 한 구절).`
  return {
    write_approved_line: '사람이 직전 답에서 제안한 한 줄을 확인해 주었어요. wiki_record_correction의 note에 그 줄만 그대로 넣고, userMessage에 이번 말, previousAnswer에 직전 답을 넣어 남겨 주세요.',
    miss_report: `${fix}\n${cause}`,
    correction_flow: `${fix}\n${cause}`,
    count_only_confirm: '직전 답에 놓치거나 밀린 일이 드러나 있어요. 앞으로도 지킬 내용이면 바로 적지 말고, 답의 마지막 문단에 "[위키 기록 확인] <남길 한 줄>"을 적어 사람에게 확인받아 주세요.',
    count_only_reaction: `이 말은 앞 답에 대한 되묻기나 불만으로 보여요. 이것만으로 위키나 훅을 고치지 말아 주세요. ${cause}`,
    review_instruction_change: '같은 대상에 대한 앞선 지시와 이번 말의 목적·권한·기한을 대조해 바뀐 조건만 짚으세요. 어느 지시를 따를지 모호할 때만 실행 전에 충돌 내용을 알리세요. 추정만으로 지시를 기록·철회·실행하지 마세요.',
    none: '',
  }[action]?.trimEnd() ?? ''
}

// ---- 바로잡거나 앞으로 지킬 것을 정한 말 ----
// 결정 모델 없이 글자만 본다. 무엇에 관한 말인지가 아니라 바로잡을 때와 정할 때 쓰는 말끝과 이음말만 본다.
// 놓친 말보다 잘못 잡은 말이 나쁘므로 애매하면 잡지 않는다. 남길지는 말을 받은 AI가 정한다.

const QUOTED = /"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|「[^」\n]*」|`[^`\n]*`/gu
const ASIDE = [
  /(?:번역|인용)(?:해|하|한|된)|영작|맞춤법|예문|예를\s*들|(?:^|\s)(?:만약|만일|혹시|가령)(?=\s)|뭐라고|뭐였|무슨\s*(?:말|뜻)/u, // 글을 다루는 부탁, 가정, 앞말을 되묻는 말
  /[라다자냐]고\s*(?:했대|한다던데|하더라|들었)/u,
  /이번(?:만|에만|\s*한\s*번|\s*건만)|(?:오늘|지금)만|당분간|임시로/u, // 그 자리에서 끝나는 부탁
  /(?:클로드|코덱스|안티그래비티|제미나이|claude|codex|antigravity|gemini|gpt|걔|쟤|다른\s*(?:ai|에이전트|작업자|사람|팀|엔진))\S*\s.*(?:[라다냐자]고\s*(?:했|하(?:던|는|더|네|고)|답|말|그러)|(?:래|대)[\s?？!.~]*$|던데)/iu, // 남의 말
]
const AGAIN = /[라다자냐]니[까깐]|[라자]고\s*(?:\S+\s+){0,2}(?:했|말했|얘기했|이야기했|그랬|부탁했)|(?:이미|아까도?|전에도?|방금도?|(?:지난|저|전)번에?도?|몇\s*번(?:이나|을|째)?|또|다시)\s*(?:\S+\s+){0,2}(?:말|얘기|이야기)(?:을|를)?\s*(?:했|드렸|해야|하게|하네|하는)/u

// 바로잡는 말끝을 빌려 쓰지만 바로잡음이 아닌 말: 칭찬과 인사, 안심시키는 말, 제가 틀렸다는 말
const KIND_WORDS = /(?:^|\s)잘(?!\s*(?:못|안))|좋[다아은네았]|완벽|훌륭|멋[지진있져]|[예이]쁘|괜찮|대단|최고|고마|고맙|감사|수고|급한|별\s*[거것]|중요한\s*[거것]|걱정|신경|(?:^|\s)무리|부담|서두[르를]|반갑|(?:내가|제가)\s*(?:틀|잘못|착각)/u
/** 앞 답이나 결과가 뜻과 다르다고 짚는 말. */
const DENIAL = [
  /(?:같은\s*거(?:여)?야|하나여야|같아야)\s*하는데|(?:있|줬|보냈|올렸|말했)는데[, ]*안\s*(?:봤|읽었|했|찾았)지[?？!]+$/u,
  /(?:안\s*\S+고\s+.{0,40}안\s*\S+(?:\s+주)?|왜\s+.{0,40}(?:묻|넘기|미루|하고\s*있|시키|그러))냐[?？.!~]*$/u,
  /^(?!.*(?:내가|제가|나는|저는|우리|이제|나중|내일|오늘|일단)).+(?:에서|대로|부터|먼저|직접|해서)\s*.+봐야\s*(?:지|죠)[\s.!~]*$/u,
  /잖(?:아|니|습니까|냐)|(?:거|것|건|게)\s*아(?:니(?:야|니(?!까)|었|지|에요|예요)|닌가|냐)|\S\s*아니냐|지\s*않(?:냐|니|나(?=[\s?？!.~]*$))|말이\s*되냐/u,
  /(?:그게|그건|그거|이게|이건|말은|말이)\s*아니(?:라(?!서|면)|고|야)/u,
  /^[^?？]*(?:[가-힣][이가]|[게건거것])\s*아니(?:라(?!서|면)|고)[\s,]+[^?？]+(?<!지)[\s.!~]*$/u, // '가 아니라 나'. 물음이면 확인하는 말이다.
  /(?:[가-힣][이가]|[게건거것])\s*아니라고?[\s.!~]*$/u, // 앞뒤 문장에 맞는 것을 따로 적고 '가 아니라.'로 끊은 말
  /^[^?？]*(?:(?:^|\s)틀렸|잘못\s*(?:이해|알[아았]|읽|봤|짚|잡았|썼|적었|했|됐))[^?？]*$/u,
  /^[^?？]*(?:내가|제가)\s*(?:말한|얘기한|이야기한|원한|원하는|부탁한|시킨)\s*(?:건|게|거는|것은)\s[^?？]*$|(?:말한|얘기한|뜻한)\s*(?:거야|거라고|거예요|건데)[\s.!~]*$/u,
]
/** '아니'로 말을 열어도 사양하거나 놀라거나 물음에 답한 것이면 바로잡음이 아니다. */
const NO = /^(?:아니|아냐|아뇨|아닌데|아니지|아니거든|아니야|아니에요)요?(?:[\s,.!?~]+(.*))?$/u
const NO_THANKS = /^(?:됐|없|필요\s*없|아직|나중|충분|몰라|모르|맞아|다\s*(?:했|됐)|안\s*\S+도\s*[돼되]|(?:못|안)\s*\S*[았었했봤됐왔갔]어|그대로|그냥)|벌써|이미|나중에|말이?\s*맞|진짜|정말|대박|세상에|어떻게\s*이렇게/u
// '왜 자꾸'는 시킨 대로 하지 않은 것을 나무랄 때만 잡는다. 멈추거나 느린 까닭을 물으면 고칠 일이지 지킬 일이 아니다.
const WHY = /(?:^|\s)왜\s*(?:\S+\s+){0,3}?(?:자꾸|또|맨날|매번|굳이)\s+(.*)$/u
const FAULT = /에러|오류|버그|멈[추춰췄]|느[리려]|깨[지져졌]|죽[어는었]|튕|끊[기겨겼]|꺼[지져졌]|실패|사라[지져졌]|이상[하해한]|안\s*[되돼떠뜨나보열눌]|오래\s*걸/u
const DEED = /[을를]\s|[가-힣]로\s|(?:^|\s)(?:묻|물어|하[니냐는]|했|그래|그러|만들|바꾸|바꿔|고치|고쳐|지우|지워|넣|빼|쓰|써)/u
/** 했어야 할 일을 짚는 말. '올려야지'처럼 이제 할 일을 말하는 것은 빼고, 부탁(줘야지)이나 마땅한 모습(있어야지, 여야지)이거나 견주는 말이 있을 때만 잡는다. */
const SHOULD = [
  /(?:줘|있어|없어|이어|여|[했됐였었았]어|돼|되어|알아|같아)야\s*(?:지|죠)[\s!.~]*$|(?:아니라|아니고|말고|대신|부터|먼저|대로|맞게|맞춰서?|따라서?|입각해서?)\s.*야\s*(?:지|죠|하지)[\s!.~]*$|면\s*안\s*(?:되지|되는데|된다|됨)/u,
  /^(?!.*(?:내가|나는|우리|지금|이제|이번|오늘|내일|빨리|까지)).*(?:[가-힣](?:은|는|엔)\s.*야|(?<![따새바서별대])로\s*(?:해|써|돌려|맞춰|바꿔)야)\s*(?:돼|된다|한다|해|함|됨)[\s!.~]*$/u,
  /(?:냐고|라고)[\s?？!.~]*$/u,
]

// 앞으로 지킬 것은 언제나 '언제부터, 얼마나 자주'와 시키는 말끝이 함께 온다. 어느 한쪽만 있으면 이번 부탁이거나 사정을 알리는 말이다.
const ONCE = /이번(?!\S*\s*\S*부터)|(?:오늘|지금|내일)은|오늘\s*안|빨리|아직|일단|잠깐|잠시|(?:^|\s)우선\s|하던\s*대로/u
const FROM_NOW = /(?:^|[\s,])(?:앞으로(?:는|도)?|다음부터(?:는|라도)?|다음부턴|이후로(?:는|도)?|향후(?:에는)?|(?:이제|지금|오늘)부터(?:는|라도)|(?:이제|지금|오늘)부턴|이제는(?=\s.*(?:말고|대신)\s)|(?:이제|지금|오늘)부터(?=\s.*(?:[은는]|[가-힣]로만?|게|씩|만|대로|지)\s*\S))(?=[\s,])/u
const AHEAD = /앞으로(?:는|도)?\s*(?:남은|할\s|해야\s*할|진행할|어떻게|뭐|뭘|무엇|얼마|며칠|몇)|앞으로\s+(?:\S+\s+)?(?:가져|보내|옮|당기|당겨|나오|나와|이동|밀|끌|꺼내|와)|맨\s*앞으로|부탁(?:해|드려|드립니다)요?[\s.!~]*$/u // 남은 일을 묻는 말, 카드를 앞으로 옮기라는 말, 인사
const EVERY = /(?:^|[\s,])(?:항상|언제나|늘|매번|매일|매주|매달|무조건|되도록|가급적|웬만하면|절대로?(?!\s*(?:경로|위치|좌표|값|시각)))(?=[\s,])|때마다(?=[\s,])/u
const WHENEVER = /(?<!그\s?)(?:때(?:는|엔|에는)|땐)(?=[\s,])|전에[는]\s.*(?:꼭|반드시|먼저|부터)\s/u
const DEFAULT = /(?:^|\s)(?:기본값?|디폴트)[은는]\s|(?:^|\s)기본\s*[가-힣]+[은는]\s.*(?:[가-힣]로|게)\s|[을를은는]\s(?:\S+\s+){0,2}기본(?:값)?으로\s(?!.*(?:되돌|돌려|복구|바꿔|초기화))/u
// '항상 켜 두는 창'처럼 뒤의 말을 꾸미면 시키는 말이 아니고, '할 때마다 멈추는데 고쳐 줘'는 이번에 고칠 일이다.
const DESCRIBING = new RegExp(`(?:하|있|없|되|쓰|두|보|뜨|나오|내|돌리|돌아가|걸리)는\\s|니까|는데|길래|거든|${FAULT.source}`, 'u')
const TOLD = /(?:줘|주세요|주라|세요|십시오|[해써여려춰켜꺼겨눠워쳐펴라빼둬놔내]|적어|넣어|물어|봐|골라|묶어|읽어|열어|닫아|만들어|풀어|모아|담아|잡아|막아|손대|찾아|따라|\s가|자|렴|지\s*마|말\s*것|[할줄]\s*것|도록|된다|한다|않는다|도\s*돼)(?:요|라)?[\s.!~]*$/u
const FEELING = /(?:실패|부탁|필요|중요|비슷|불안|궁금|답답|이상|편|심|급|당연|가능|복잡|애매|못|좋아|싫어|잘)\s*해요?[\s.!~]*$|보여요?[\s.!~]*$/u
const MANNER = /(?:[가-힣]로만?|만|씩|대로|없이|기|하고|쓰고)[\s.!~]*$/u
/** '짧게'는 시키는 말이고 '볼게'는 제가 하겠다는 말이다. 받침 ㄹ 뒤의 '게'가 약속이다. */
const briefly = line => { const word = /(\S*)게[\s.!~]*$/u.exec(line)?.[1]; return Boolean(word) && (/[길멀]$/u.test(word) || (word.charCodeAt(word.length - 1) - 0xAC00) % 28 !== 8) }
const RULED = /(?:[은는을를면로게]\s.*(?<![있없맞되]|(?:지금|원래|평소|제가|내가)\s*쓰)는|없던)\s*(?:거|걸|것)으?로(?:\s*(?:해|하자|하죠|할게|가자)\S*)?[\s.!~]*$|[가-힣](?:로|게)\s*통일/u
const NAMED = /^(?!.*(?:그건|이건|저건|이거|그거|순서|점심|회의))\S.*[가-힣][은는]\s+(?!.*(?:번째?|안|쪽|[거걸것]|시|일|내일|나중|다음)으?로\s)(?:.*\s)?\S+로\s*(?:하자|가자|쓰자|하죠)[\s.!~]*$/u
/** 누가 무엇을 맡을지, 얼마까지인지, 무엇을 기준과 목표로 볼지 정하는 말. */
const ALLOTTED = /(?:[은는]\s.*로\s*(?:하고|두고|쓰고|맡기고)|[가-힣][이가]\s.*(?:하고|맡고)),?\s.*(?:[은는]|만)\s.*(?<![따새바서별대])로\s*(?:해|하자|가자|하죠|맡기자)(?:\s*줘)?[\s.!~]*$/u
// "항상"이 없어도 기준이나 역할을 직접 정할 수 있다. 비교식, 질문, 일회성 선택과 분리한다.
function assigns(line) {
  const s = line.replace(/[\s.!~]+$/u, '')
  if (/(?:어디|무엇|뭐|언제|누구|얼마|어떻게|이게\s*맞|한\s*번만|오늘|내일)/u.test(s)) return false
  if (/^[^=]{1,60}\s=\s[^=]{1,100}$/u.test(s) && (/(?:기준|한도|조건|담당자?|책임자)\s*=/u.test(s)
    || /^[a-z][a-z\d _-]{1,40}\s=\s[a-z][a-z\d _-]{1,48}로$/iu.test(s))) return true
  if (/[을를은는]\s+.{1,48}로\s*(?:보고|표기|집계|통일|환산)해(?:\s*줘|주세요)?$/u.test(s)) return true
  if (/(?:하면|되면|으면|쓰면|나면|그\s*때는)\s+.{1,72}로\s*(?:(?:바꾸|전환하|돌리|넘기|교체하|쓰)(?:도록\s*해\s*줘|고|기|자)|바꿔(?:\s*줘)?)$/u.test(s)) return true
  if (/(?:부터|이제는)\s+.{1,48}(?:도|를|을)\s+.{0,24}(?:참여|배정|포함)시켜(?:\s*줘)?$/u.test(s)) return true
  if (/(?:하고|맡고|맡기고),?\s+.{1,54}[은는]\s+.{1,44}로$/u.test(s)) return true
  return /계속해서\s+.{1,96}(?:이용|사용|활용)해서\s+.{0,36}(?:하자|해\s*보자구?|해\s*줘)$/u.test(s)
}
const COUNT = '(?:\\d+|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무)\\s*(?:개|명|줄|자|글자|장|번|쪽|문장|칸|분|시간)'
const LIMIT = new RegExp(`(?:[은는엔]\\s|동시\\s?).*${COUNT}\\s*(?:까지만|(?:[을를]\\s*)?넘(?:기지|지)|이[하내]로|안으로)\\s(?!.*(?:보여|찾아|알려|뽑아|골라))`, 'u')
const MEASURE = /(?:기준은\s(?!.*(?:뭐|뭔|무엇|무슨|어디|언제|얼마|어떻|어떤|왜)).*(?:이?야|이다|입니다|이에요|예요)|목표는\s.*(?:야\s*(?:돼|된다|한다|해|함|됨)|는\s*(?:거|것)(?:야|이야|이다|임)?))[\s.!~]*$/u
/** 일하는 방식을 고쳐 주는 말. */
const MANNERS = /(?:[그이]렇게|[그이]런\s*식으로)[은는]?\s(?:\S+\s+){0,2}\S*지\s*(?:마|말)|(?:묻|물어보|물어|질문하|확인\s*받|허락\s*받|승인\s*받)지\s*(?:마|말)|(?:매번|일일이|더\s*이상|더는)\s.*(?:안\s*\S+도|않아도)\s*(?:돼|됩니다|된다)/u
/** 앞서 정한 것을 거두는 말. */
const TAKEN_BACK = /(?:정한|정했던|정해\s*둔|하기로\s*(?:한|했던)|[라자]고\s*(?:한|했던))\s*(?:\S+\s+){0,5}\S*(?:취소|철회|없던|잊어|폐기|그만|안\s*지켜|지키지\s*않|안\s*해도|하지\s*않아도)/u

/**
 * 사람이 새로 쓴 글. T3 인용이면 댓글만이다. 붙여 넣은 자료가 대부분인 긴 글은 누구의 말인지 알 수 없어 보지 않는다.
 * tangled면 앱의 표가 섞여 사람의 말만 가려낼 수 없는 글도 앱이 끼운 덩어리만 떼고 준다.
 */
function ownTextOf(prompt, tangled = false) {
  if (typeof prompt !== 'string') return ''
  const text = withoutAttachments(spokenMessage(prompt).text)
  const { classification, ownText } = splitSpeechPieces(tangled ? spoken(text) : text)
  return hasAssistantCitation(text) || !['human_own', tangled && 'mixed_marker'].includes(classification) || ownText.length > 2000 ? '' : ownText.normalize('NFC')
}
const sentencesOf = text => text.split(/(?<=[.!?。！？])\s+|\n+/u).map(line => line.trim()).filter(Boolean)

function corrects(line) {
  if (KIND_WORDS.test(line)) return false
  const [, answer] = NO.exec(line) ?? []
  const [, deed] = WHY.exec(line) ?? []
  return Boolean(answer && !NO_THANKS.test(answer)) || Boolean(deed && DEED.test(deed) && !FAULT.test(deed)) || [...DENIAL, ...SHOULD].some(rule => rule.test(line))
}
function settles(line) {
  if (/[?？]/u.test(line) || ONCE.test(line) || KIND_WORDS.test(line)) return false
  if (MANNERS.test(line) || TAKEN_BACK.test(line) || RULED.test(line) || NAMED.test(line) || ALLOTTED.test(line) || MEASURE.test(line) || assigns(line)) return true
  const told = TOLD.test(line) && !FEELING.test(line)
  if (LIMIT.test(line) && told) return true
  if (FROM_NOW.test(line) && !AHEAD.test(line)) return told || briefly(line) || MANNER.test(line)
  if (DEFAULT.test(line)) return told || briefly(line) || MANNER.test(line) || /(?:이?야|이?다|예요|이에요|입니다)[\s.!~]*$/u.test(line)
  const every = EVERY.exec(line) ?? WHENEVER.exec(line)
  return Boolean(every) && !DESCRIBING.test(line.slice(every.index + every[0].length)) && (told || briefly(line))
}

/** 바로잡거나 앞으로 지킬 것을 정한 말이면 { again }, 아니면 null. again은 이미 한 말을 다시 한다는 표현이 있는지다. 직접 한 말인지는 호출자가 가린다. */
export function correctionCue(prompt, { tangled = false } = {}) {
  // '아니.' 뒤의 말까지 봐야 사양인지 바로잡음인지 안다.
  const text = ownTextOf(prompt, tangled).replace(QUOTED, ' ').replace(/(^|\n)(\s*아(?:니|냐|뇨|니요))[.!?~]+\s+/gu, '$1$2, ')
  const lines = sentencesOf(text).filter(line => !ASIDE.some(rule => rule.test(line)))
  if (lines.some(line => AGAIN.test(line))) return { again: true }
  // 역할을 두 문장에 나누어 맡기는 경우. 질문 한 줄의 조건을 다른 문장에 이월하지 않는다.
  if (/(?:에서|쪽에)\s*[^.!?？\n]{1,60}야\s*하고[.! ]+\s*[^.!?？\n]{1,40}[은는]\s+.{1,30}에서\s*(?:처리|담당|관리)하고[.! ]*$/u.test(text)
    && !ONCE.test(text) && !ASIDE.some(rule => rule.test(text))) return { again: false }
  return lines.some(line => corrects(line) || settles(line)) ? { again: false } : null
}

// 말 전체와 문장마다 글자만 남긴 해시의 앞부분. 봉투나 줄바꿈이 달라도, 여러 문장 가운데 하나만 옮겨 와도 같은 말로 알아본다.
// "아니." 같은 짧은 문장은 다른 말에도 나오므로 쓰지 않는다.
function marksOf(prompt) {
  const text = ownTextOf(prompt) || ownTextOf(prompt, true)
  const letters = [text, ...sentencesOf(text).filter(part => part.length >= 10)].map(part => part.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
  return [...new Set(letters)].slice(0, 40).map(part => createHash('sha256').update(part).digest('hex').slice(0, 16))
}
const sameMarks = (marks = [], others) => marks.some(mark => others.includes(mark))
/** 적어 둔 표지(marks)가 이 말의 것인지. */
export const saidThis = (marks, text) => sameMarks(marks, marksOf(text))

export const KEEP_NOTE = '이번 말에는 바로잡음이나 앞으로도 지킬 것이 들어 있어 보여요. 다음 대화에서도 지킬 내용이면 시킨 일을 하면서 이 차례 안에 wiki_record_correction으로 남겨 주세요(userMessage에 이번 말 전체, 답을 인용해 단 댓글이면 댓글만, 질문 카드에 고른 답이면 답만. evidence는 kind said와 그 말의 한 구절, note에는 그 구절을 옮기지 않고 뜻, 쪽의 kind는 어떤 일에나 늘 지킬 것이면 rule, 한 가지 일에 걸린 것이면 decision). 앞서 남긴 결정을 거두는 말이면 directive에 source user, action withdraw와 그 쪽 id(previousId)를 넣어요. 이번 한 번만의 부탁이면 남기지 않아요. 이 일로 사용자에게 묻거나 알리지 마세요.'

const BY_HAND = '사람이 보고 정한다. 자동으로 고치지 않는다'
const BY_AGENT = '대화의 AI에게 하루에 한 번 넘긴다. 자동으로 고치지 않는다'
const PROPOSALS = {
  unheeded: [1, 'hook_guard', '붙었는데 지켜지지 않았다. 파일을 고치기 직전에 붙는 규칙이나 점검 시험을 보강하는 변경'],
  machinery: [2, 'machinery', '도구가 고장 나 위키가 제대로 붙지 못했다. doctor의 결정 모델 줄과 앱의 상태 확인'],
  outdated: [3, 'page_body', '글이 낡았다. 원문을 읽고 wiki_record_correction으로 바로잡기'],
  unattached: [4, 'read_when', '있는데 붙지 않았다. 씨앗의 제목, 읽을 때, 별칭에 사람이 쓴 낱말 더하기'],
  absent: [5, 'new_page', '위키에 없다. 새 쪽 만들기'],
}

/** 훅이 알아보지 못한 말을 도구로 남겼을 때 세는 자리. */
const BY_TOOL = 'wiki_record_correction'
const digestOfPrompt = prompt => createHash('sha256').update(unwrapT3Prompt(prompt)).digest('hex')
export const feedbackSession = id => createHash('sha256').update(id).digest('hex').slice(0, 16)

export function matchesFeedback(turn, row) {
  if (!row.native) return false
  // 도구로 남길 때 센 말은 어느 대화인지 적혀 있지 않다. 남기기 전에 한 말 가운데 글이 같은 것이다.
  if (turn.byTool) return row.at <= turn.at && marksOf(row.text).includes(turn.mark)
  if (feedbackSession(row.native) !== turn.session) return false
  const age = Math.abs(Date.parse(row.at) - Date.parse(turn.at))
  if (age > 120_000) return false
  if (turn.digest) return turn.digest === row.digest
  if (turn.mark) return turn.mark === marksOf(row.text)[0]
  // Earlier installations only recorded the session and timestamp for some reactions.
  return age <= 15_000
}

export function createFeedbackTracker(db, now = Date.now) {
  const iso = (at = now()) => new Date(at).toISOString()
  const { takeFix, closeFix } = createFixRequests(db, now)

  const sessionOf = feedbackSession
  const saidIn = row => { try { return JSON.parse(row.flags_json).said } catch { return undefined } }
  const since = days => iso(now() - days * DAY)
  /** 최근 바로잡은 말을 나중 것부터. */
  const saidRows = (days = KEEP_DAYS) => db.prepare("SELECT rowid AS id, session_hash, turn_no, recorded_at, flags_json FROM turn_feedback WHERE recorded_at >= ? AND flags_json LIKE '%\"said\"%' ORDER BY rowid DESC").all(since(days))
    .map(row => ({ id: row.id, session: row.session_hash, turn: `${row.session_hash}:${row.turn_no}`, at: row.recorded_at, said: saidIn(row) })).filter(row => row.said)
  const setSaid = (id, said) => db.prepare("UPDATE turn_feedback SET flags_json = json_set(flags_json, '$.said', json(?)) WHERE rowid = ?").run(JSON.stringify(said), id)

  /**
   * 턴 하나를 적고 이름표를 준다. result는 evaluateTurn의 답이고, 결정 모델이 답하지 못했거나 부르지 않았으면 null이다. attached는 이 말을 듣기 전에 붙어 있던 쪽의 id다.
   * 바로잡은 말이면 cue(correctionCue의 답)와 prompt를 함께 준다. prompt는 해시로만 남는다.
   */
  function recordTurn({ sessionId, result, attached = [], cause = null, cue = null, prompt, at = iso(), state = 'open', answerKinds, answerRules, answerUncompared, answerSkipped, engine, waitingFollowup }) {
    const session = sessionOf(sessionId)
    const flags = { ...result?.flags,
      ...(typeof prompt === 'string' && prompt.length <= 8000 && result?.reactionPct >= FLOOR.reactionPct && { reactionDigest: digestOfPrompt(prompt) }),
      ...(cue && { said: { state, again: cue.again, ...(cue.tangled && { tangled: true }), marks: marksOf(prompt) } }) }
    if (Array.isArray(answerKinds)) flags.answer = ANSWER_KINDS.filter(kind => answerKinds.includes(kind))
    if (answerRules?.length) flags.answerRules = answerRules
    if (answerUncompared) flags.answerUncompared = answerUncompared
    if (SKIP_KINDS.includes(answerSkipped)) flags.answerSkipped = answerSkipped
    if (engine) flags.engine = engine
    if (waitingFollowup) flags.waitingFollowup = true
    return transaction(db, () => {
      const turnNo = (db.prepare('SELECT max(turn_no) AS last FROM turn_feedback WHERE session_hash = ?').get(session).last ?? 0) + 1
      db.prepare('INSERT INTO turn_feedback (session_hash, turn_no, recorded_at, reaction_pct, strongly, flags_json, attached_pages_json, cause) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(session, turnNo, at, result?.reactionPct ?? null, result?.strongly ? 1 : 0, JSON.stringify(flags), JSON.stringify(attached.slice(0, 100)), cause)
      return `${session}:${turnNo}`
    })
  }

  // 종료 시점에 이미 재검토를 요청했으면 다음 직접 요청에서 거듭 재촉하지 않는다.
  function unrecorded(sessionId, turnNo, remind) {
    const row = db.prepare('SELECT rowid AS id, flags_json FROM turn_feedback WHERE session_hash = ? AND turn_no = ?').get(sessionOf(sessionId), turnNo)
    const said = row && saidIn(row)
    if (said?.state !== 'open') return false
    if (remind) setSaid(row.id, { ...said, state: 'reminded', told: iso() })
    return true
  }

  /**
   * 이 대화에서 정했는데 아직 남지 않은 말을 나중 것부터 준다. 처음에는 다음 말에서 바로, 그 뒤로는 남기거나 남길 것이 없다고 적을 때까지 하루에 한 번이다.
   * 준 것은 알린 것으로 적는다.
   */
  function takeUnkept(sessionId) {
    return transaction(db, () => {
      const left = saidRows().filter(row => row.session === sessionOf(sessionId) && UNKEPT.includes(row.said.state))
      const told = left.map(({ said, at }) => (said.state === 'open' ? null : Date.parse(said.told ?? at)))
      if (!left.length || (!told.includes(null) && Math.max(...told) > now() - DAY)) return []
      for (const { id, said } of left) setSaid(id, { ...said, state: 'reminded', told: iso() })
      return left.map(({ turn, at, said }) => ({ turn, at, marks: said.marks, tangled: said.tangled }))
    })
  }

  /** 이번 한 번만의 부탁이라 남길 것이 없는 말. 더는 알리지 않는다. */
  function nothingToKeep(turn) {
    const row = saidRows().find(item => item.turn === turn)
    if (!row) throw new WikiError('NOT_FOUND', '그 턴에는 남기라고 알린 말이 없어요. 훅이 알려 준 턴 이름표를 그대로 넣어 주세요')
    if (UNKEPT.includes(row.said.state)) setSaid(row.id, { ...row.said, state: 'none' })
    return { turn, kept: row.said.state === 'kept' }
  }

  const rowSaying = prompt => { const marks = marksOf(prompt); return saidRows().find(({ said }) => sameMarks(said.marks, marks)) }

  /** 정리 담당이 읽고 적을 것이 없다고 본 말. */
  function nothingIn(prompt) {
    const row = rowSaying(prompt)
    if (row && UNKEPT.includes(row.said.state)) setSaid(row.id, { ...row.said, state: 'none' })
  }

  /** 앱의 표가 섞여 훅도 정리 담당도 사람의 말만 가려내지 못한 말. 그 대화의 AI가 풀어 남기도록 알릴 말로 적는다. */
  function missed({ native, text, at }) {
    if (native && marksOf(text).length && !rowSaying(text)) recordTurn({ sessionId: native, result: null, cue: { again: false, tangled: true }, prompt: text, at })
  }

  /** 이 말을 근거로 위키에 남겼거나(again이면 이미 있는 뜻임을 확인했음) 알린다. 훅이 알아보지 못한 말이었으면 그 말도 함께 센다. */
  function keep(prompt, { again = false } = {}) {
    transaction(db, () => {
      const row = rowSaying(prompt)
      if (row) setSaid(row.id, { ...row.said, state: 'kept', again: row.said.again || again })
      return row
    }) ?? recordTurn({ sessionId: BY_TOOL, result: null, cue: { again: again || Boolean(correctionCue(prompt)?.again) }, prompt, state: 'kept' })
  }

  /** 훅이 사람에게서 받은 말 가운데 이 말이 있는지. 위키에 남길 때 센 줄과 사람의 말만 가려내지 못한 줄은 훅이 받은 말이 아니다. */
  function heard(prompt) {
    const marks = marksOf(prompt)
    return saidRows().some(({ session, said }) => session !== sessionOf(BY_TOOL) && !said.tangled && sameMarks(said.marks, marks))
  }

  /** 날짜는 이 컴퓨터의 날짜다. */
  function hasKept(prompt) {
    const [exact] = marksOf(prompt)
    return Boolean(exact && saidRows().some(({ said }) => said.state === 'kept' && said.marks?.[0] === exact))
  }

  function correctionDays(days) {
    const count = rows => {
      const none = rows.filter(({ said }) => said.state === 'none').length
      return { said: rows.length, kept: rows.filter(({ said }) => said.state === 'kept').length, again: rows.filter(({ said }) => said.again).length, ...(none && { none }) }
    }
    const dateOf = ({ at }) => { const day = new Date(at); return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0')).join('-') }
    const rows = saidRows(days)
    return { ...count(rows), byDay: Object.entries(Object.groupBy(rows, dateOf)).map(([date, list]) => ({ date, ...count(list) })) }
  }

  /** 까닭을 적을 말인지. 되묻거나 나무란 말뿐 아니라 바로잡거나 앞으로 지킬 것을 정한 말도 든다. */
  const asksWhy = row => row.reaction_pct >= FLOOR.reactionPct || Boolean(saidIn(row))
  // 살펴봤지만 모르는 것은 아직 안 본 것과 다르다. 까닭 칸은 여섯 가지만 받으므로 표지로 적는다.
  const isUnknown = row => !row.cause && JSON.parse(row.flags_json).causeUnknown === true

  /** 까닭을 아직 살펴보지 않은 말. 오래된 것부터. */
  function unclassified() {
    return db.prepare('SELECT * FROM turn_feedback WHERE cause IS NULL AND recorded_at >= ? ORDER BY recorded_at, turn_no').all(since(KEEP_DAYS))
      .filter(row => asksWhy(row) && !isUnknown(row)).slice(0, 40).map(row => {
      const flags = JSON.parse(row.flags_json)
      return { id: `${row.session_hash}:${row.turn_no}`, session: row.session_hash, at: row.recorded_at,
        digest: flags.reactionDigest, mark: flags.said?.marks?.[0], attached: JSON.parse(row.attached_pages_json), ...(row.session_hash === sessionOf(BY_TOOL) && { byTool: true }) }
    })
  }

  /** 살펴봤지만 까닭을 가를 수 없는 말. 나중에 누가 까닭을 알면 recordCause가 덮어쓴다. */
  function unknownCause(turn) {
    const [, session, turnNo] = TURN.exec(turn)
    db.prepare("UPDATE turn_feedback SET flags_json = json_set(flags_json, '$.causeUnknown', json('true')) WHERE session_hash = ? AND turn_no = ? AND cause IS NULL").run(session, Number(turnNo))
  }

  /** 까닭을 적는다. 지켜지지 않은 쪽은 마지막 제안 뒤로 두 번째이거나 반응이 거셌으면 고칠 일로 표시한다. fix는 넘긴 고칠 일을 닫을 때만 온다. */
  function recordCause({ turn, cause, pageId = null, fix }, { automatic = false, apply = null } = {}) {
    const bad = message => { throw new WikiError('INVALID_INPUT', message) }
    const [, session, turnNo] = TURN.exec(turn) ?? bad('turn은 훅이 알려 준 턴 이름표여야 해요')
    if (!CAUSES.includes(cause)) bad(`cause는 ${CAUSES.join(', ')} 가운데 하나여야 해요`)
    const page = PAGE_CAUSES.includes(cause) ? pageId ?? bad(`${cause}이면 어느 쪽인지 pageId를 적어 주세요`) : cause === 'machinery' ? pageId : null
    return transaction(db, () => {
      const row = db.prepare('SELECT rowid AS id, * FROM turn_feedback WHERE session_hash = ? AND turn_no = ?').get(session, Number(turnNo))
      if (!row) throw new WikiError('NOT_FOUND', '그 턴의 기록이 없어요')
      if (fix) {
        if (row.cause !== cause || row.cause_page !== page) bad('그 턴에 적힌 까닭과 달라요. 알림에 적힌 cause와 pageId를 그대로 넣어 주세요')
        closeFix(row, fix)
        return { turn, cause, ...(page ? { pageId: page } : {}), fix }
      }
      if (automatic && row.cause) return { turn, cause: row.cause, proposed: false, duplicate: true }
      if (row.cause === cause && row.cause_page === page) return { turn, cause, proposed: false, duplicate: true }
      const { last } = db.prepare("SELECT coalesce(max(rowid), 0) AS last FROM turn_feedback WHERE cause = 'unheeded' AND cause_page = ? AND proposed_fix = 1 AND rowid != ?").get(page, row.id)
      const { n } = db.prepare("SELECT count(*) AS n FROM turn_feedback WHERE cause = 'unheeded' AND cause_page = ? AND rowid > ? AND rowid != ?").get(page, last, row.id)
      const proposed = cause === 'unheeded' && (n >= 1 || row.strongly === 1)
      if (apply) apply()
      db.prepare('UPDATE turn_feedback SET cause = ?, cause_page = ?, proposed_fix = ? WHERE rowid = ?').run(cause, page, proposed ? 1 : 0, row.id)
      if (automatic && apply) db.prepare("UPDATE turn_feedback SET flags_json = json_set(flags_json, '$.routingUpdated', 1) WHERE rowid = ?").run(row.id)
      return { turn, cause, ...(page ? { pageId: page } : {}), proposed }
    })
  }

  function summary(days = 14) {
    const rows = db.prepare('SELECT rowid AS id, * FROM turn_feedback WHERE recorded_at >= ? ORDER BY rowid').all(since(days))
    const measured = rows.filter(row => row.reaction_pct !== null)
    const reactions = measured.filter(row => row.reaction_pct >= FLOOR.reactionPct)
    let waitingFollowups = 0, localReactionTurns = 0
    const skipped = Object.fromEntries(SKIP_KINDS.map(kind => [kind, 0])), byEngine = {}, broken = {}, uncompared = { answers: 0, rules: 0 }
    const reviews = rows.flatMap(row => {
      try {
        const { answer, answerRules = [], answerUncompared, answerSkipped, engine, waitingFollowup, localReaction } = JSON.parse(row.flags_json)
        for (const id of answerRules) broken[id] = (broken[id] ?? 0) + 1
        if (answerUncompared) { uncompared.answers++; uncompared.rules += answerUncompared }
        if (answerSkipped) skipped[answerSkipped]++
        if (engine) (byEngine[engine] ??= { checked: 0, skipped: 0 })[answerSkipped ? 'skipped' : 'checked']++
        if (waitingFollowup === true) waitingFollowups++
        if (localReaction === true) localReactionTurns++
        return Array.isArray(answer) ? [answer] : []
      } catch { return [] }
    })
    const groups = Object.groupBy(rows.filter(row => row.cause && row.cause !== 'unrelated' && !fixClosed(row) && !JSON.parse(row.flags_json).routingUpdated), row => `${row.cause}\n${row.cause_page ?? ''}`)
    const proposals = Object.values(groups).flatMap(group => {
      const { cause, cause_page: pageId } = group[0]
      const open = group.findLast(needsFix)
      if (cause === 'unheeded' && !open) return []
      const [priority, kind, what] = PROPOSALS[cause]
      return [{ priority, kind, cause, pageId, count: cause === 'unheeded' ? sinceClosed(rows, open).filter(row => row.id <= open.id).length : group.length,
        ...(open && { turn: `${open.session_hash}:${open.turn_no}` }), action: `${what} (${open ? BY_AGENT : BY_HAND})` }]
    })
    return {
      windowDays: days, corrections: correctionDays(days), measuredTurns: measured.length, reactionTurns: reactions.length, reactionRatePct: measured.length ? Math.round((reactions.length / measured.length) * 1000) / 10 : 0,
      ...(localReactionTurns && { localReactionTurns }),
      strongTurns: measured.filter(row => row.strongly === 1).length, unclassifiedReactionTurns: reactions.filter(row => !row.cause && !isUnknown(row)).length,
      uncheckedTurns: rows.filter(row => asksWhy(row) && !row.cause && !isUnknown(row)).length,
      byCause: { ...Object.fromEntries(CAUSES.map(cause => [cause, rows.filter(row => row.cause === cause).length])), unknown: rows.filter(isUnknown).length },
      answerChecks: { checked: reviews.length, flagged: reviews.filter(list => list.length).length, waitingFollowups,
        byKind: Object.fromEntries(ANSWER_KINDS.map(kind => [kind, reviews.filter(list => list.includes(kind)).length])),
        byRule: Object.fromEntries(Object.entries(broken).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))), uncompared, skipped, byEngine },
      proposals: proposals.sort((a, b) => a.priority - b.priority || b.count - a.count || (String(a.pageId) < String(b.pageId) ? -1 : 1)).slice(0, 10),
    }
  }

  function prune(days = 180) {
    db.prepare('DELETE FROM turn_feedback WHERE recorded_at < ?').run(since(days))
    db.prepare("UPDATE turn_feedback SET flags_json = json_remove(flags_json, '$.said.marks', '$.reactionDigest') WHERE recorded_at < ? AND (json_type(flags_json, '$.said.marks') IS NOT NULL OR json_type(flags_json, '$.reactionDigest') IS NOT NULL)").run(since(KEEP_DAYS))
  }

  return { recordTurn, takeUnkept, nothingToKeep, nothingIn, missed, unrecorded, keep, heard, hasKept, recordCause, unknownCause, takeFix, unclassified, summary, prune }
}
