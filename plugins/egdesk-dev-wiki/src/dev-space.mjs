// 이지데스크 개발 공간의 지금 상태. 어느 엔진이 어느 작업 폴더에서 시작해도 앱의 온톨로지 한 곳에서 읽는다.
// 재고 적는 일은 앱의 모듈이 한다. 플러그인만 따로 복사해 설치했거나 앱을 켠 적이 없으면 위키가 스스로 아는 것만 붙는다.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { when } from './decision-trouble.mjs'
import { cleanText, containsSecret } from './sanitizer.mjs'

export const DEV_SPACE_MODULE = fileURLToPath(new URL('../../../apps/firefox-ui-demo/helper/egdesk-ontology-dev-space.mjs', import.meta.url))
// 켜거나 끈 바로 뒤에 묻는 일이 가장 많다. 묻거나 시작할 때는 늘 다시 재고, 다른 말에서만 이만큼 지난 뒤에 잰다.
const IDLE = 2 * 60_000

// 상태를 묻는 말은 세 가지다. 임자(서버, 앱, 훅, 온톨로지 같은 것)가 도는지 묻거나, 고친 것이 깔렸는지 묻거나,
// 다른 이야기 없이 "지금 어디까지 됐어?"라고 묻는다. 입력창이 왜 안 되는지, 그래도 되는지, 어떻게 하는지는 화면과 규칙을 묻는 말이다.
const any = (...parts) => new RegExp(parts.join('|'))
const OWNER = '(?:(?<![가-힣])(?:온톨로지|이지데스크|플러그인|브리지|헬퍼|서버|위키|후크|훅|앱|파이어폭스|본 ?저장소)|(?<![a-z0-9-])(?:eg-?desk|firefox|ontology|plugins?|servers?|bridge|hooks?|wiki|mcp|app|t3|main)(?![a-z0-9]))'
const BROKEN = '죽었|죽는|꺼졌|멈췄|먹통|(?:왜|자꾸) ?(?:죽|꺼)|안 ?(?:열[리려렸]|뜨|떠|떴|켜[져졌지]|돼|되|됐|됨|돌|도[냐나니는]|붙)'
const ASK = any('[?？]', '왜|뭐|뭘|무엇|무슨|어떤|어느|어디|언제|얼마나|몇|어때|어떻|궁금|잖아', '(?:[있없하되가돼됐했었았졌떴렸혔]|이|인)(?:냐|니|나|는지|는가|지)고?요?[.!~]*$|됨[.!~]*$',
  '(?:알려|보여|말해|설명해|정리해|보고해|확인해|점검해|봐) ?(?:줘|줄래|주세요|봐)', '(?:현황|상태|상황|버전) ?(?:좀 ?)?(?:보고|확인|점검|정리)?[.!~]*$', String.raw`\b(?:what|which|when|why|is|are|show)\b`)
// 임자가 지금 하고 있거나 이미 한 일. "붙어?"처럼 늘 그런지를 묻는 말은 치지 않는다.
const MOVES = any(BROKEN,
  '(?:켜져|꺼져|떠|열려|닫혀|죽어|살아|붙어|걸려|깔려|멈춰|(?:설치|연결|반영|등록)(?:돼|되어)|돌아가고|[돌되하]고|중이?) ?있|켜졌|켰|껐|떴|열렸|닫혔|붙었|걸렸|깔렸|깔았|돌았|살았|끝났|남았|만들었|바뀌었|바꼈|올라갔|달라졌|합쳐졌|합[쳤친]',
  '(?:돌아가|도)[냐나니요?？]|돌아가는지|돌[리린려]|붙[냐나니는]|되[냐나니는고]|돼[?？요 ]|돼$|됐|됨|쓸 ?수 ?(?:있|없)|(?:설치|반영|배포|연결|구현|적용|등록|완성|작동|동작|구동|실행)(?:[하해했되돼됐된됨중])',
  '상태|현황|상황|버전|최신|그대로|옛날|멀쩡|정상|어디까지|얼마나|문제|어때|어떻습|(?:몇|어느|어떤|무슨) ?판')
const LANDED = /(?:설치|반영|배포|업데이트)(?:했|됐|되었|되어 ?있|돼 ?있)|깔[려렸았]|main에?도? ?(?:들어갔|있|합)/
// 그래도 되는지, 해야 하는지, 할 수 있는지, 어떻게 하는지, 그러면 어떻게 되는지, 왜 만들었는지를 묻는 말은 지금 상태가 아니라 정한 것과 방법, 까닭을 묻는다.
const RULE = any('(?<!서버|브리지|헬퍼|온톨로지|이지데스크|플러그인|위키|[훅앱])도 ?(?:안 ?)?(?:되|돼|될|괜찮)', '(?:면|야만?) ?(?:안 ?)?(?:되|돼|될|된|됨|하|해|할|좋)', '(?<!쓸 ?)수 ?(?:있|없)',
  '[가-힣]까요?[?？.!~]*$', '뜻이[야에]|뜻인가|보여야|(?:게|쪽이) (?:좋|나[아은을])', '어떻게 ?(?:하|해|알|만|고|(?:돼|되)(?! ?(?:가|고|었)))',
  '[가-힣]면 .*(?:(?<![있없었았졌했됐렸갔])[어아]|[여려져혀해돼]|[되하가켜꺼][나니냐])[?？]*$',
  '(?:왜|어째서|하러|하려고|때문에|(?:까닭|이유)(?:로|에서)).*(?:만[들든]|생[겼긴])')
// 임자와 함께 나와도 상태가 아니라 만들 것을 말하는 낱말.
const MAKING = /코드|함수|문서|문구|파일|시험|테스트|단추|버튼|메뉴|카드|목록|글자|색|아이콘|표시|이름|형식|문단|로그인|로딩/
// 이 낱말뿐이면 달리 찾을 주제가 없는 말이다.
const PLAIN = new RegExp(`^(?:${OWNER}|` + [
  '지금|현재|요즘|이제|아직|오늘|어제|그제|방금|최근|이번|그동안|여태|벌써|앞으로|다음|예전|이전|과거|언제|다|좀|또|잘|왜|안|못|그럼|그러면|근데|아니|일단|전부|모두|대체|도대체|정확히|제대로|자꾸|둘|우리|혹시|이|여기|맥|컴퓨터',
  '뭐|뭘|뭔|무엇|무슨|어떤|어느|몇|어디|어떻|어때|얼마나|상태|현황|상황|진행|버전|판|계획|목표|문제|화면|할|일|거|것|게|건|새|옛날|최신|그대로|고친|바뀐|달라진|남은|설치|반영|배포|업데이트',
  '되|돼|됐|된|됨|될|했|하[고면는나냐니]|해|끝|남[았은]|켜|켰|꺼|껐|깔|바뀌|바꼈|달라|있|없|죽|살|떠|떴|뜨|돌|도[냐나니는]|열[려렸리]|닫|붙|걸|적혀|작동|동작|구동|실행|연결|가[고나니냐]?$',
  '알려|보여|정리|보고|설명|확인|점검|요약|말|궁금|줘|주세요|봐|what|which|when|is|are|the|version|installed|running|working|status|now|current|changed|up|down',
].join('|') + ')')
const PLAIN_STATE = any(
  '상태|현황|상황|버전|어디까지|얼마나 ?(?:됐|했|남)|계획|할 ?일|로드맵|[켜꺼][져졌]|켰|껐|설치|반영|배포|업데이트|깔[려렸았린]|최신|옛날|예전 ?(?:거|것|판|화면)|그대로|끝났|남[은았]|문제|안 ?(?:열|뜨|떠|켜|바뀌|바꼈)|달라[졌진]|바뀌|바뀐|바꼈|(?:돌아가고|돌고|떠) ?있',
  '(?:이제|다|언제|지금|아직|잘) ?(?:안 ?|잘 ?)?(?:돼|되|됐|됨)|(?<![가-힣])판(?:이|은|을|으로)?(?![가-힣])|(?:앞으로|다음|이제|지금)(?:에?는|은|엔|에)? ?(?:뭐|뭘|무엇|어때|어떻)|(?:지금|현재|요즘) ?(?:이지데스크|온톨로지)|적혀 ?있',
  String.raw`\b(?:status|version|installed|running|working|up|down)\b`)
const START = new RegExp(`${OWNER}\\S{0,2} ?(?:좀 ?|다시 ?)?(?:켜|열어|띄워|살려|시작해|구동해) ?(?:줘|주세요|봐|라|$)`)
const owned = new RegExp(OWNER), broken = new RegExp(BROKEN)
// 임자를 부르기만 한 말(훅은?)과 임자가 있는지 묻는 말(훅이 없어?).
const called = any(`${OWNER}(?:은|는|이|가|도|에)?[?？]`, `${OWNER}(?:이|가|은|는|도)? ?(?:있|없)[어냐나니는지]`)

/** 말을 문장으로 나눈다. 물음은 문장마다 가린다. */
export const sentences = text => String(text ?? '').slice(0, 4000).normalize('NFC').toLowerCase().split(/(?<=[.!?。？！])\s|\n/u).map(line => line.trim()).filter(Boolean)
/** 묻거나 알려 달라는 문장인지. */
export const asks = line => ASK.test(line)
function isState(line) {
  if (START.test(line) && !MAKING.test(line)) return true
  const words = line.replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(Boolean)
  const asked = ASK.test(line), tail = line.split(/\s+/).slice(-4).join(' ')
  if (asked && words.every(word => PLAIN.test(word)) && (PLAIN_STATE.test(line) || (owned.test(line) && MOVES.test(line)) || called.test(line))) return true
  if (RULE.test(line)) return false
  if (asked && LANDED.test(tail)) return true
  return owned.test(line) && !MAKING.test(line) && (asked ? MOVES.test(tail) || called.test(tail) : words.length < 8 && broken.test(tail))
}
/** 지금 상태를 묻거나 켜 달라는 말인지. 한 문장이라도 그러면 그렇다. */
export const asksState = text => sentences(text).some(isState)
/** 앞으로 할 일이나 어디까지 왔는지를 묻는 말인지. 사람이 정한 것이 있어야 답이 된다. */
export const asksAhead = text => /앞으로|계획|다음|예정|미래|할 ?일|목표|로드맵|이제 ?뭐|언제 ?(?:돼|되|쯤|끝)|어디까지|얼마나|남[은았]|끝났|(?:이제|다) ?(?:됐|돼)|plan|next|future|roadmap/i.test(String(text ?? ''))

/** 앱의 온톨로지가 없는 컴퓨터에서 줄 것. 앱의 상태는 모르므로 있다거나 없다고도 적지 않고, 위키가 아는 줄(정리 담당, 위키 판, 구독 잔량)만 줄 단위로 싣는다. */
function wikiOnly(facts, usage, now) {
  if (!facts.length && !usage.length) return null
  return {
    name: '개발 위키',
    view: { measuredAt: new Date(now).toISOString(), parts: [] },
    describe({ max = 1000, more = [] } = {}) {
      let text = `개발 위키의 지금 상태 (${when(now)}에 이 맥에서 봄)`
      for (const line of [...facts.map(fact => `- ${fact}`), ...usage, ...more]) if (text.length + 1 + line.length <= max) text += '\n' + line
      return containsSecret(text) ? '' : cleanText(text, max)
    },
  }
}

/** 기한 안에 재지 못하면 마지막으로 적힌 상태를 준다. 던지지 않는다. facts는 위키가 아는 사실이라 온톨로지에 적지 않고 맨 앞에 얹기만 한다. */
export async function devSpace({ env, root, asked = true, budgetMs = 1000, facts = [] }) {
  // 훅 명령에 개발용 온톨로지가 적혀 있어도 이 상태는 앱의 저장소에서 읽는다.
  const { EGDESK_DEV_WIKI_ONTOLOGY_DIR: _dir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: _profile, ...own } = env
  let timer
  try {
    const [app, { usageRows }] = await Promise.all([existsSync(DEV_SPACE_MODULE) && import(DEV_SPACE_MODULE), import('./usage-left.mjs')])
    const now = Date.now()
    const usage = asked ? usageRows(env) : [] // 묻지 않았으면 달라진 상태만 보므로 잔량은 읽지 않는다.
    if (!app) return wikiOnly(facts, usage, now)
    const { refreshDevSpace, describeDevSpace } = app
    const read = (maxAgeMs, budget) => refreshDevSpace({ env: own, root, now, maxAgeMs, budgetMs: budget })
    const late = new Promise(resolve => { timer = setTimeout(resolve, budgetMs + 200) })
    const { view } = await Promise.race([read(asked ? 0 : IDLE, budgetMs).catch(() => null), late]) ?? await read(Infinity, 0)
    if (!view) return wikiOnly(facts, usage, now)
    return {
      name: '이지데스크',
      view,
      describe({ max = 1000, query = '', at = now, of = view, more = [] } = {}) {
        const text = cleanText(describeDevSpace(facts.length ? { ...of, open: [...facts, ...of.open ?? []] } : of, { now: at, max, query, more: [...usage, ...more] }), max)
        return containsSecret(text) ? '' : text
      },
    }
  } catch { return wikiOnly(facts, [], Date.now()) } finally { clearTimeout(timer) }
}
